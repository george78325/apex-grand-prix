// Neon Overtake: serves the game and runs the multiplayer rooms.
// Start with `npm install` then `npm start`. Hosts such as Render set PORT for you.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json' };


// --- leaderboards: best laps per destination, the weekly event and online rating ---
// Kept in memory. To keep them for good, set GITHUB_TOKEN on the host (a GitHub token that may
// only make gists): the server then saves the boards into a secret gist on that account and loads
// them back after every restart or deploy. Without it they go to data/leaderboards.json, which
// lasts only on hosts with a lasting disk.
const DATA = path.join(__dirname, 'data', 'leaderboards.json');
// changes every time the server starts, so games know to send their ratings and bests again
const BOOT = Date.now().toString(36);
const boards = new Map(); // key -> Map(id -> entry)
const dirtyKeys = new Set();
let dirty = false;
const better = (k, a, b) => k === 'rt' ? (a.at || 0) >= (b.at || 0) : a.t < b.t; // is a better than b?
function mergeIn(k, id, e) { // put a saved entry back without overwriting anything newer
  const b = boards.get(k) || new Map(); boards.set(k, b); const cur = b.get(id);
  if (!cur || better(k, e, cur)) b.set(id, Object.assign({}, e, { g: e.g || (cur && cur.t === e.t ? cur.g : undefined) }));
  const x = b.get(id); if (!x.g) delete x.g;
}
try { const j = JSON.parse(fs.readFileSync(DATA, 'utf8')); for (const k in j) for (const id in j[k]) mergeIn(k, id, j[k][id]); } catch {}

// --- players: everyone who opens the game (seen in the online lobby). Shown on the owner page /admin ---
// Kept: player id, name (and up to 5 old names), country, level, rating, first and last seen, visits, time online. No IP addresses.
const PLAYERS = path.join(__dirname, 'data', 'players.json');
const players = new Map(); // pid -> entry
let playersDirty = false;
function mergePlayer(e) { if (!e || typeof e.pid !== 'string') return; const cur = players.get(e.pid);
  if (!cur) { players.set(e.pid, Object.assign({ names: [], sessions: 0, secs: 0 }, e)); return; }
  cur.first = Math.min(cur.first || Infinity, e.first || Infinity); cur.sessions = Math.max(cur.sessions || 0, e.sessions || 0); cur.secs = Math.max(cur.secs || 0, e.secs || 0);
  if ((e.last || 0) > (cur.last || 0)) { cur.last = e.last; if (!cur.live) Object.assign(cur, { nm: e.nm, ct: e.ct, lv: e.lv, rt: e.rt }); }
  for (const n of e.names || []) if (n !== cur.nm && !cur.names.includes(n)) cur.names.push(n); cur.names = cur.names.slice(0, 5); }
try { const j = JSON.parse(fs.readFileSync(PLAYERS, 'utf8')); for (const id in j) mergePlayer(j[id]); } catch {}
// --- unique driver names: each name belongs to the first player who used it ---
// "George W", "george_w" and "GEORGE W" all count as the same name. A name nobody has used for 60 days becomes free again.
const names = new Map(); // key -> { pid, nm, at }
const nameKey = n => String(n || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
// IndexNow: after each deploy, tell Bing (and other search engines that share IndexNow) the site has changed, so it gets
// looked at within hours instead of whenever Bing next wanders by. The key is public on purpose: it's served at /KEY.txt.
const INDEXNOW = 'cb2a512f3adf125d015ee00cbba0fd34';
if (process.env.RENDER_EXTERNAL_HOSTNAME) setTimeout(async () => { const host = process.env.RENDER_EXTERNAL_HOSTNAME;
  try { const r = await fetch('https://api.indexnow.org/indexnow', { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host, key: INDEXNOW, keyLocation: 'https://' + host + '/' + INDEXNOW + '.txt', urlList: ['https://' + host + '/'] }) });
    console.log('Told search engines about https://' + host + '/ (IndexNow answered ' + r.status + ')'); } catch (e) { console.log('IndexNow ping failed: ' + (e.message || e)); } }, 60000);
const LOBBY = 'neon-lobby-main'; // everyone online meets here
const RESERVED = new Set(['driver', 'player', 'you', 'host', 'admin', 'owner', 'bot', 'neonovertake', 'moderator', 'georgewang']);
const NAME_TTL = 60 * 86400000;
function nameOwner(key) { const e = names.get(key); if (!e) return null;
  const pl = players.get(e.pid); if (Date.now() - Math.max(e.at || 0, pl && pl.last || 0) > NAME_TTL && !(pl && pl.live)) { names.delete(key); return null; } return e; }
function nameCheck(pid, nm) { const key = nameKey(nm);
  if (key.length < 2) return { ok: false, err: 'short' };
  if (RESERVED.has(key)) return { ok: false, err: 'reserved' };
  const o = nameOwner(key); if (o && o.pid !== pid) return { ok: false, err: 'taken', suggest: nameSuggest(nm) };
  return { ok: true, key }; }
function nameClaim(pid, nm) { const c = nameCheck(pid, nm); if (!c.ok) return c;
  for (const [k, e] of names) if (e.pid === pid && k !== c.key) names.delete(k); // your old name is free again
  names.set(c.key, { pid, nm: clean(nm, 24), at: Date.now() }); playersDirty = true; return { ok: true }; }
function nameSuggest(nm) { const base = clean(nm, 24).replace(/\s*\d+$/, '').slice(0, 12).trim() || 'Driver';
  for (let i = 2; i < 1000; i++) { const t = base + ' ' + i, k = nameKey(t); if (!RESERVED.has(k) && !nameOwner(k)) return t; } return ''; }
function namesSeed() { // give each name to whoever was first seen with it
  for (const e of [...players.values()].sort((a, b) => (a.first || 0) - (b.first || 0))) { const k = nameKey(e.nm);
    if (k.length >= 2 && !RESERVED.has(k) && !names.has(k) && ![...names.values()].some(x => x.pid === e.pid)) names.set(k, { pid: e.pid, nm: e.nm, at: e.last || Date.now() }); } }
const NAMES = path.join(__dirname, 'data', 'names.json');
// --- friends the owner makes from /admin: waiting here until each player's game picks them up ---
const LINKS = path.join(__dirname, 'data', 'links.json');
let links = { owner: null, pending: {}, rename: {}, merged: {} }; // merged: old pid -> the account it was merged into // pending: pid -> [{ pid, nm, ct, at }]; rename: pid -> { nm, at }
try { const j = JSON.parse(fs.readFileSync(LINKS, 'utf8')); if (j && j.pending) links = Object.assign({ rename: {}, merged: {} }, j); } catch {}
function purgeMerged() { const mg = links.merged || {}; for (const id in mg) { players.delete(id); for (const [k, b] of boards) if (b.delete(id)) { dirtyKeys.add(k); dirty = true; } for (const [k, e] of names) if (e.pid === id) names.delete(k); } }
purgeMerged();
// friends either way round, or already waiting to be made friends by the owner
function areFriends(a, b) { const A = players.get(a) || {}, B = players.get(b) || {};
  return (A.fr || []).includes(b) || (B.fr || []).includes(a) || (links.pending[a] || []).some(x => x.pid === b) || (links.pending[b] || []).some(x => x.pid === a); }
function linkAdd(to, fr) { const e = players.get(fr) || {}; const l = links.pending[to] || (links.pending[to] = []);
  if (!l.some(x => x.pid === fr)) l.push({ pid: fr, nm: e.nm || 'Driver', ct: e.ct || '', at: Date.now(), owner: fr === links.owner }); playersDirty = true; }
try { const j = JSON.parse(fs.readFileSync(NAMES, 'utf8')); for (const k in j) names.set(k, j[k]); } catch {}

function playerSeen(ws, p) {
  if (ws.room !== LOBBY || !p || typeof p.pid !== 'string' || !/^[a-z0-9]{6,24}$/.test(p.pid)) return;
  if (links.merged && links.merged[p.pid]) return; // retired account: its game switches over to the new one on its next check-in
  const now = Date.now(); if (ws.pid && ws.pid !== p.pid) playerGone(ws);
  let e = players.get(p.pid);
  if (!e) { if (players.size >= 20000) return; e = { pid: p.pid, first: now, last: now, sessions: 0, secs: 0, names: [] }; players.set(p.pid, e); }
  if (ws.pid !== p.pid) { ws.pid = p.pid; ws.since = now; ws.start = now; if (!onlineSockets(p.pid, ws).length && now - (e.last || 0) > 5 * 60000) e.sessions++; if (!e.sessions) e.sessions = 1; }
  const nm = clean(p.nm, 24) || 'Driver';
  if (e.nm && e.nm !== nm && !e.names.includes(e.nm)) { e.names.unshift(e.nm); e.names = e.names.slice(0, 5); }
  { const k = nameKey(nm), o = names.get(k); if (o && o.pid === p.pid) o.at = now; else if (!o && k.length >= 2 && !RESERVED.has(k) && ![...names.values()].some(x => x.pid === p.pid)) names.set(k, { pid: p.pid, nm, at: now }); }
  if (Array.isArray(p.fp)) e.fr = p.fp.filter(x => typeof x === 'string' && /^[a-z0-9]{6,24}$/.test(x)).slice(0, 60);
  e.nm = nm; e.ct = clean(p.ct, 3); e.lv = Math.max(0, Math.min(999, p.lv | 0)); e.rt = Math.max(0, Math.min(4000, p.rt | 0)); e.last = now; e.live = true; playersDirty = true;
}
namesSeed();
function playerGone(ws) { const e = ws.pid && players.get(ws.pid); if (e) { const now = Date.now(); e.secs = (e.secs || 0) + Math.round((now - (ws.since || now)) / 1000); e.last = now; playersDirty = true; ws.pid = null; if (!onlineSockets(e.pid).length) e.live = false; } ws.pid = null; }
function onlineSockets(pid, except) { const r = rooms.get(LOBBY); return r ? [...r].filter(o => o !== except && o.pid === pid && o.readyState === 1) : []; }
// count the time of everyone still online, so a restart doesn't lose it
function flushLive() { const r = rooms.get(LOBBY), now = Date.now(); if (!r) return false; let any = false;
  for (const o of r) { const e = o.pid && players.get(o.pid); if (!e) continue; e.secs = (e.secs || 0) + Math.round((now - (o.since || now)) / 1000); o.since = now; e.last = now; any = true; }
  if (any) playersDirty = true; return any; }
const playersOut = () => { const o = {}; for (const [id, e] of players) { const { live, ...rest } = e; o[id] = rest; } return o; }; // includes fr (their friends list)

const GH = { token: process.env.GITHUB_TOKEN || '', api: process.env.GH_API || 'https://api.github.com', id: process.env.GIST_ID || null, ready: false, busy: false, fails: 0, err: '' };
const GIST_MAIN = 'neon-overtake-boards.json', GIST_PLAYERS = 'neon-overtake-players.json', GIST_NAMES = 'neon-overtake-names.json', GIST_LINKS = 'neon-overtake-links.json', gistGhosts = k => 'neon-overtake-ghosts-' + k + '.json';
const GIST_DESC = 'Neon Overtake leaderboards (saved by the game server, do not edit)';
// Files saved before the rename are read once, written under the new names, then removed from the gist
const OLD_PFX = 'apex' + '-gp-', OLD_ROOM = 'apex' + 'gp-', oldName = n => n.replace('neon-overtake-', OLD_PFX);
const gh = (u, o = {}) => fetch(/^https?:/.test(u) ? u : GH.api + u, { ...o, headers: { Authorization: 'Bearer ' + GH.token, Accept: 'application/vnd.github+json', 'User-Agent': 'neon-overtake-server', 'X-GitHub-Api-Version': '2022-11-28', ...(o.body ? { 'Content-Type': 'application/json' } : {}) } });
async function gistFind() { // the gist this server made before, or a new secret one
  if (GH.id) return GH.id;
  for (let page = 1; page <= 10; page++) {
    const r = await gh('/gists?per_page=100&page=' + page); if (!r.ok) throw new Error('GitHub said ' + r.status + ' when listing gists');
    const a = await r.json(), g = a.find(x => x.files && (x.files[GIST_MAIN] || x.files[oldName(GIST_MAIN)])); if (g) return g.id; if (a.length < 100) break;
  }
  const r = await gh('/gists', { method: 'POST', body: JSON.stringify({ description: GIST_DESC, public: false, files: { [GIST_MAIN]: { content: '{}' } } }) });
  if (!r.ok) throw new Error('GitHub said ' + r.status + ' when making the gist'); return (await r.json()).id;
}
async function gistLoad() {
  GH.id = await gistFind();
  const r = await gh('/gists/' + GH.id); if (!r.ok) throw new Error('GitHub said ' + r.status + ' when reading the gist');
  const gj = await r.json(), all = gj.files || {}, text = async f => f.truncated ? (await (await gh(f.raw_url)).text()) : f.content;
  GH.old = Object.keys(all).filter(n => n.startsWith(OLD_PFX)); GH.desc = gj.description !== GIST_DESC;
  const files = new Proxy(all, { get: (o, n) => o[n] || o[oldName(String(n))] }); // new name first, else the old one
  const main = files[GIST_MAIN] ? JSON.parse(await text(files[GIST_MAIN]) || '{}') : {};
  for (const k in main) { if (!KEY.test(k)) continue; let gs = {}; const gf = files[gistGhosts(k)]; if (gf) try { gs = JSON.parse(await text(gf)); } catch {}
    for (const id in main[k]) mergeIn(k, id, Object.assign({}, main[k][id], gs[id] ? { g: gs[id] } : {})); trim(k); }
  if (files[GIST_PLAYERS]) try { const pj = JSON.parse(await text(files[GIST_PLAYERS])); for (const id in pj) mergePlayer(pj[id]); } catch {}
  if (files[GIST_NAMES]) try { const nj = JSON.parse(await text(files[GIST_NAMES])); for (const k in nj) { names.set(k, nj[k]); /* the saved owner wins over anyone seen while loading */ } } catch {}
  if (files[GIST_LINKS]) try { const lj = JSON.parse(await text(files[GIST_LINKS])); if (lj && lj.pending) { links.owner = links.owner || lj.owner; links.rename = Object.assign({}, lj.rename || {}, links.rename || {}); links.merged = Object.assign({}, lj.merged || {}, links.merged || {}); for (const id in lj.pending) for (const x of lj.pending[id]) { const l = links.pending[id] || (links.pending[id] = []); if (!l.some(y => y.pid === x.pid)) l.push(x); } } } catch {}
  purgeMerged();
  namesSeed();
  playersDirty = true;
  GH.ready = true; console.log('Players: ' + players.size + '. Leaderboards loaded from GitHub gist ' + GH.id + ' (' + [...boards.values()].reduce((n, m) => n + m.size, 0) + ' entries)');
  for (const k of boards.keys()) dirtyKeys.add(k); dirty = true; playersDirty = true; // write back anything games sent while we were loading
}
async function gistSave(withBoards, withPlayers) {
  const keys = [...dirtyKeys]; dirtyKeys.clear(); const main = {}, files = {};
  if (withBoards) { for (const [k, m] of boards) { main[k] = {}; for (const [id, e] of m) { const { g, ...rest } = e; main[k][id] = rest; } }
    files[GIST_MAIN] = { content: JSON.stringify(main) }; }
  if (withPlayers) { files[GIST_PLAYERS] = { content: JSON.stringify(playersOut()) }; files[GIST_NAMES] = { content: JSON.stringify(Object.fromEntries(names)) }; files[GIST_LINKS] = { content: JSON.stringify(links) }; }
  for (const k of keys) { const m = boards.get(k), gs = {}; if (m) for (const [id, e] of m) if (e.g) gs[id] = e.g; if (Object.keys(gs).length) files[gistGhosts(k)] = { content: JSON.stringify(gs) }; }
  const tidy = withBoards && withPlayers && GH.old && GH.old.length ? GH.old : []; // everything is being written under the new names, so the old files can go
  for (const n of tidy) if (!files[n]) files[n] = null;
  const body = { files }; if (GH.desc) body.description = GIST_DESC;
  const r = await gh('/gists/' + GH.id, { method: 'PATCH', body: JSON.stringify(body) });
  if (!r.ok) { keys.forEach(k => dirtyKeys.add(k)); throw new Error('GitHub said ' + r.status + ' when saving'); }
  if (tidy.length) { GH.old = []; console.log('Renamed ' + tidy.length + ' saved files in the gist to the new names'); } GH.desc = false;
}
async function gistStart() {
  if (!GH.token) { console.log('No GITHUB_TOKEN set: leaderboards are kept in memory and data/leaderboards.json only'); return; }
  for (let i = 0; i < 6 && !GH.ready; i++) { try { await gistLoad(); } catch (e) { GH.err = String(e.message || e); console.log('Could not load leaderboards from GitHub: ' + GH.err); await new Promise(r => setTimeout(r, 5000 * (i + 1))); } }
}
gistStart();
// Daily Rush boards: keep the last 8 days only
function pruneDaily() { const cut = new Date(Date.now() - 8 * 864e5).toISOString().slice(0, 10).replace(/-/g, '');
  for (const k of [...boards.keys()]) if (k.startsWith('dr-') && k.slice(3) < cut) { boards.delete(k); dirty = true; } }
setInterval(async () => {
  if (GH.busy) return; flushLive(); pruneDaily(); if (!dirty && !playersDirty) return; const b = dirty, pl = playersDirty; dirty = false; playersDirty = false;
  fs.mkdir(path.dirname(DATA), { recursive: true }, () => {
    if (b) { const o = {}; for (const [k, m] of boards) o[k] = Object.fromEntries(m); fs.writeFile(DATA, JSON.stringify(o), () => {}); }
    if (pl) { fs.writeFile(PLAYERS, JSON.stringify(playersOut()), () => {}); fs.writeFile(NAMES, JSON.stringify(Object.fromEntries(names)), () => {}); fs.writeFile(LINKS, JSON.stringify(links), () => {}); } });
  if (!GH.ready) return; // never save to the gist before it has been read, so an empty board can't overwrite it
  GH.busy = true; try { await gistSave(b, pl); GH.fails = 0; GH.err = ''; } catch (e) { GH.fails++; GH.err = String(e.message || e); if (b) dirty = true; if (pl) playersDirty = true; console.log('Could not save to GitHub: ' + GH.err); } GH.busy = false;
}, 20000);
const KEY = /^(tr-\d{1,2}|rc-\d{1,2}-(3|5|10)|wk-\d{4}-W\d{2}|dr-\d{8}|rt)$/; // dr-YYYYMMDD = Daily Rush · rc-TRACK-LAPS = full-race times
const hits = new Map();
setInterval(() => hits.clear(), 60000);
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').slice(0, n);
function ranked(k) { const m = boards.get(k); if (!m) return []; const desc = k === 'rt'; return [...m.values()].sort((a, b) => desc ? b.t - a.t : a.t - b.t); }
function trim(k) { const list = ranked(k), m = boards.get(k); list.forEach((e, i) => { if (i >= 300) m.delete(e.id); else if (i >= 50) delete e.g; }); }
const ADMIN = process.env.ADMIN_PASSWORD || '';
const adminFails = new Map(); setInterval(() => adminFails.clear(), 10 * 60000);
const sha = v => require('crypto').createHash('sha256').update(String(v)).digest();
function adminOk(req, ip) {
  if ((adminFails.get(ip) || 0) >= 10) return 'wait';
  const given = req.headers['x-admin-key'] || '';
  if (ADMIN && given && require('crypto').timingSafeEqual(sha(given), sha(ADMIN))) return 'ok';
  adminFails.set(ip, (adminFails.get(ip) || 0) + 1); return 'no';
}
const nameHits = new Map(); setInterval(() => nameHits.clear(), 60000);
const STATUS = { menu: 'In the menu', playing: 'Playing solo', room: 'In a party', racing: 'Racing online' };
function api(req, res, pathname, q) {
  if (pathname === '/api/name') { // check (GET) or take (POST) a driver name
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    if ((nameHits.get(ip) || 0) > 60) return json(res, 429, { ok: false, err: 'slow' }); nameHits.set(ip, (nameHits.get(ip) || 0) + 1);
    const done = (pid, nm, take) => { if (typeof pid !== 'string' || !/^[a-z0-9]{6,24}$/.test(pid) || typeof nm !== 'string' || nm.length > 24) return json(res, 400, { ok: false, err: 'bad' });
      const rn = links.rename && links.rename[pid]; if (take && rn && nameKey(rn.nm) !== nameKey(nm)) return json(res, 200, { ok: true, waiting: rn.nm });
      return json(res, 200, take ? nameClaim(pid, nm) : (({ key, ...r }) => r)(nameCheck(pid, nm))); };
    if (req.method !== 'POST') return done(q.get('pid'), q.get('nm'), false);
    let body = ''; req.on('data', c => { body += c; if (body.length > 2000) req.destroy(); });
    req.on('end', () => { let m; try { m = JSON.parse(body); } catch { return json(res, 400, { ok: false, err: 'bad' }); } done(m.pid, m.nm, true); }); return;
  }
  if (pathname === '/api/friendlinks') { // a game collects the friends the owner made for it, then says which it added
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    if ((nameHits.get(ip) || 0) > 60) return json(res, 429, { links: [] }); nameHits.set(ip, (nameHits.get(ip) || 0) + 1);
    const okPid = v => typeof v === 'string' && /^[a-z0-9]{6,24}$/.test(v);
    if (req.method !== 'POST') { const pid = q.get('pid'); if (!okPid(pid)) return json(res, 400, { links: [] }); const mg = links.merged || {}, me = mg[pid] ? { to: mg[pid], nm: (players.get(mg[pid]) || {}).nm || 'Driver' } : null;
      const merged = {}; for (const a in mg) merged[a] = { to: mg[a], nm: (players.get(mg[a]) || {}).nm || 'Driver', ct: (players.get(mg[a]) || {}).ct || '' };
      return json(res, 200, { links: me ? [] : (links.pending[pid] || []), rename: me ? null : ((links.rename && links.rename[pid]) || null), owner: !!links.owner && (links.owner === pid || (me && me.to === links.owner)), me, merged }); } // owner: this game is the owner's (gets the Neon Phantom)
    let body = ''; req.on('data', c => { body += c; if (body.length > 4000) req.destroy(); });
    req.on('end', () => { let m; try { m = JSON.parse(body); } catch { return json(res, 400, { ok: false }); }
      if (!okPid(m.pid) || !Array.isArray(m.got)) return json(res, 400, { ok: false });
      if (m.renamed && links.rename && links.rename[m.pid] && links.rename[m.pid].nm === m.renamed) { delete links.rename[m.pid]; playersDirty = true; }
      const l = links.pending[m.pid]; if (l) { links.pending[m.pid] = l.filter(x => !m.got.includes(x.pid)); if (!links.pending[m.pid].length) delete links.pending[m.pid]; playersDirty = true; }
      json(res, 200, { ok: true }); }); return;
  }
  if (pathname === '/api/admin/friends' || pathname === '/api/admin/owner' || pathname === '/api/admin/rename' || pathname === '/api/admin/merge') { // owner only: make friends / say which player is you
    if (!ADMIN) return json(res, 503, { err: 'Set ADMIN_PASSWORD first.' });
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(), ok = adminOk(req, ip);
    if (ok === 'wait') return json(res, 429, { err: 'Too many wrong passwords. Try again in 10 minutes.' });
    if (ok !== 'ok') return json(res, 401, { err: 'Wrong password' });
    if (req.method !== 'POST') return json(res, 405, { err: 'POST only' });
    let body = ''; req.on('data', c => { body += c; if (body.length > 4000) req.destroy(); });
    req.on('end', () => { let m; try { m = JSON.parse(body); } catch { return json(res, 400, { err: 'bad' }); }
      const known = id => typeof id === 'string' && (players.has(id) || [...boards.values()].some(b => b.has(id)));
      if (pathname === '/api/admin/rename') { // owner renames a player: the name is reserved for them now, their game switches when online
        if (!known(m.pid) || typeof m.nm !== 'string') return json(res, 400, { err: 'Unknown player' });
        const nm = clean(m.nm, 16).replace(/\s+/g, ' ').trim(), c = nameClaim(m.pid, nm);
        if (!c.ok) return json(res, 400, { err: c.err === 'taken' ? '“' + nm + '” is already someone else’s name' + (c.suggest ? '. Try “' + c.suggest + '”.' : '.') : c.err === 'reserved' ? '“' + nm + '” is a reserved name.' : 'Names need at least 2 letters or numbers.' });
        const e = players.get(m.pid); if (e) { if (e.nm && e.nm !== nm && !e.names.includes(e.nm)) { e.names.unshift(e.nm); e.names = e.names.slice(0, 5); } e.nm = nm; }
        for (const [k, b] of boards) { const x = b.get(m.pid); if (x) { x.nm = nm; dirtyKeys.add(k); dirty = true; } } // leaderboards show the new name straight away
        for (const id in links.pending) for (const x of links.pending[id]) if (x.pid === m.pid) x.nm = nm;
        links.rename[m.pid] = { nm, at: Date.now() }; playersDirty = true; return json(res, 200, { ok: true, nm });
      }
      if (pathname === '/api/admin/merge') { // move an old account of the owner's into the owner's account, then retire it
        const from = m.from, to = links.owner; flushLive();
        if (!to) return json(res, 400, { err: 'Tick “This is me” on your own row first.' });
        if (!known(from) || from === to) return json(res, 400, { err: 'Pick another player to merge into your account.' });
        let times = 0, fr = 0;
        for (const [k, b] of boards) { const e = b.get(from); if (!e) continue; const o = b.get(to), oe = players.get(to) || {};
          if (!o || (k !== 'rt' && e.t < o.t)) { /* rating board = current rating, so the account you play on now keeps its own */ b.set(to, Object.assign({}, e, { id: to, nm: (o && o.nm) || oe.nm || e.nm, ct: (o && o.ct) || oe.ct || e.ct, num: o ? o.num : e.num })); times++; }
          b.delete(from); dirtyKeys.add(k); dirty = true; }
        const P = players.get(from) || {}, O = players.get(to) || (players.set(to, { pid: to, names: [], sessions: 0, secs: 0 }), players.get(to));
        O.secs = (O.secs || 0) + (P.secs || 0); O.sessions = (O.sessions || 0) + (P.sessions || 0); if (P.first) O.first = Math.min(O.first || Infinity, P.first);
        for (const n of [P.nm, ...(P.names || [])]) if (n && n !== O.nm && !O.names.includes(n)) O.names.push(n); O.names = O.names.slice(0, 5);
        // the old account's friends become friends with the owner's account
        const theirs = new Set(P.fr || []); for (const e of players.values()) if ((e.fr || []).includes(from)) theirs.add(e.pid);
        for (const x of links.pending[from] || []) theirs.add(x.pid); for (const id in links.pending) if (links.pending[id].some(x => x.pid === from)) theirs.add(id);
        theirs.delete(to); theirs.delete(from);
        for (const f of theirs) if (players.has(f) && !areFriends(to, f)) { linkAdd(to, f); linkAdd(f, to); fr++; }
        delete links.pending[from]; for (const id in links.pending) { links.pending[id] = links.pending[id].filter(x => x.pid !== from); if (!links.pending[id].length) delete links.pending[id]; }
        for (const [k, e] of names) if (e.pid === from) names.delete(k); // the old name is free again
        if (links.rename) delete links.rename[from];
        players.delete(from); links.merged = links.merged || {}; links.merged[from] = to; playersDirty = true;
        return json(res, 200, { ok: true, times, friends: fr, from: P.nm || 'Player', to: O.nm || 'you' });
      }
      if (pathname === '/api/admin/owner') { if (m.pid !== null && !known(m.pid)) return json(res, 400, { err: 'Unknown player' }); links.owner = m.pid; playersDirty = true; return json(res, 200, { ok: true, owner: links.owner }); }
      const ids = [...new Set(Array.isArray(m.pids) ? m.pids : [])].filter(known).slice(0, 12);
      if (ids.length < 2) return json(res, 400, { err: 'Pick at least two players.' });
      let n = 0, skip = 0; for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) { if (areFriends(ids[i], ids[j])) { skip++; continue; } linkAdd(ids[i], ids[j]); linkAdd(ids[j], ids[i]); n++; }
      if (!n) { const nm = id => (players.get(id) || {}).nm || 'Player'; return json(res, 400, { err: ids.length === 2 ? nm(ids[0]) + ' and ' + nm(ids[1]) + ' are already friends.' : 'They are all already friends with each other.' }); }
      json(res, 200, { ok: true, pairs: n, skipped: skip }); }); return;
  }
  if (pathname === '/api/admin/players') {
    if (!ADMIN) return json(res, 503, { err: 'Set ADMIN_PASSWORD in Render → Environment to turn on the owner page.' });
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(), ok = adminOk(req, ip);
    if (ok === 'wait') return json(res, 429, { err: 'Too many wrong passwords. Try again in 10 minutes.' });
    if (ok !== 'ok') return json(res, 401, { err: 'Wrong password' });
    const now = Date.now(), online = [], r = rooms.get(LOBBY);
    if (r) for (const o of r) if (o.pid && o.readyState === 1) online.push({ pid: o.pid, since: o.start || o.since, part: o.since, s: STATUS[o.p && o.p.s] || 'Online', code: o.p && o.p.code || null });
    const onSet = new Set(online.map(o => o.pid)), list = [];
    for (const e of players.values()) { const { live, ...rest } = e; const on = onSet.has(e.pid), extra = on ? online.filter(o => o.pid === e.pid).reduce((t, o) => t + (now - o.part) / 1000, 0) : 0;
      list.push(Object.assign(rest, { online: on, secs: Math.round((e.secs || 0) + extra) })); }
    // players who only appear on the leaderboards (from before this list existed)
    for (const m of boards.values()) for (const e of m.values()) if (!players.has(e.id) && !list.some(x => x.pid === e.id)) list.push({ pid: e.id, nm: e.nm, ct: e.ct, first: e.at, last: e.at, sessions: 0, secs: 0, names: [], fromLb: true });
    const fmap = new Map(), addF = (a, b) => { if (a === b) return; (fmap.get(a) || fmap.set(a, new Set()).get(a)).add(b); (fmap.get(b) || fmap.set(b, new Set()).get(b)).add(a); };
    for (const e of players.values()) for (const f of e.fr || []) addF(e.pid, f);
    for (const id in links.pending) for (const x of links.pending[id]) addF(id, x.pid);
    for (const e of list) e.friends = [...(fmap.get(e.pid) || [])];
    for (const e of list) { const w = links.pending[e.pid]; if (w && w.length) e.waiting = w.map(x => x.nm); const rn = links.rename && links.rename[e.pid]; if (rn) e.renameTo = rn.nm; }
    return json(res, 200, { now, online, players: list, owner: links.owner, saved: GH.ready ? 'github' : 'memory' });
  }
  if (pathname === '/api/lb/ping') return json(res, 200, { ok: 1, boot: BOOT, saved: GH.ready ? 'github' : GH.token ? 'github-not-ready' : 'memory', err: GH.err || undefined });
  if (req.method === 'GET' && pathname === '/api/lb') {
    const k = q.get('k'); if (!KEY.test(k || '')) return json(res, 400, { err: 'board' });
    const n = Math.min(100, Math.max(1, +q.get('n') || 50)), list = ranked(k);
    const me = q.get('id'), mi = me ? list.findIndex(e => e.id === me) : -1;
    const out = e => ({ id: e.id, nm: e.nm, ct: e.ct, num: e.num, t: e.t, car: e.car, g: !!e.g, at: e.at });
    return json(res, 200, { k, total: list.length, top: list.slice(0, n).map(out), me: mi >= 0 ? { rank: mi + 1, ...out(list[mi]) } : null });
  }
  if (req.method === 'GET' && pathname === '/api/ghost') {
    const m = boards.get(q.get('k') || ''), e = m && m.get(q.get('id') || '');
    return e && e.g ? json(res, 200, { g: e.g, nm: e.nm, t: e.t }) : json(res, 404, { err: 'none' });
  }
  if (req.method === 'POST' && pathname === '/api/lb') {
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    const h = (hits.get(ip) || 0) + 1; hits.set(ip, h); if (h > 40) return json(res, 429, { err: 'slow down' });
    let body = '', big = false;
    req.on('data', c => { body += c; if (body.length > 20000) { big = true; req.destroy(); } });
    req.on('end', () => {
      if (big) return;
      let m; try { m = JSON.parse(body); } catch { return json(res, 400, { err: 'json' }); }
      const k = m && m.k, t = +m.t, id = clean(m.id, 24);
      if (!KEY.test(k || '') || !/^[a-z0-9]{6,24}$/.test(id) || !isFinite(t)) return json(res, 400, { err: 'bad' });
      if (links.merged && links.merged[id]) return json(res, 200, { ok: 1, merged: true });
      if (k === 'rt' ? (t < 100 || t > 4000) : k.startsWith('rc-') ? (t < 30 || t > 7200) : (t < 15 || t > 900)) return json(res, 400, { err: 'range' }); // a whole race can take up to 2 hours
      const g = typeof m.g === 'string' && m.g.length <= 16000 && /^[A-Za-z0-9_-]*$/.test(m.g) ? m.g : null;
      const b = boards.get(k) || new Map(); boards.set(k, b);
      const old = b.get(id), better = !old || (k === 'rt' ? true : t < old.t);
      const e = { id, nm: clean(m.nm, 24) || 'Driver', ct: clean(m.ct, 3), num: Math.max(0, Math.min(99, m.num | 0)), car: clean(m.car, 24), at: Date.now(),
        t: better ? t : old.t, g: better ? (g || null) : (old.g || g || null) };
      if (!e.g) delete e.g; b.set(id, e); trim(k); dirty = true; dirtyKeys.add(k);
      const rank = ranked(k).findIndex(x => x.id === id) + 1;
      json(res, 200, { ok: 1, rank, best: e.t });
    });
    return;
  }
  json(res, 404, { err: 'not found' });
}

// Render sends SIGTERM before a deploy or restart: save everything first
let stopping = false;
async function shutdown() { if (stopping) return; stopping = true; flushLive();
  try { const o = {}; for (const [k, m] of boards) o[k] = Object.fromEntries(m); fs.mkdirSync(path.dirname(DATA), { recursive: true }); fs.writeFileSync(DATA, JSON.stringify(o)); fs.writeFileSync(PLAYERS, JSON.stringify(playersOut())); fs.writeFileSync(NAMES, JSON.stringify(Object.fromEntries(names))); fs.writeFileSync(LINKS, JSON.stringify(links)); } catch {}
  if (GH.ready) { for (let i = 0; i < 40 && GH.busy; i++) await new Promise(r => setTimeout(r, 250)); try { await gistSave(true, true); console.log('Saved to GitHub before stopping'); } catch (e) { console.log('Could not save before stopping: ' + (e.message || e)); } }
  process.exit(0); }
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);

// --- website: static files from ./public ---
const server = http.createServer((req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (pathname === '/') pathname = '/index.html';
  if (pathname === '/admin' || pathname === '/admin/') { return fs.readFile(path.join(__dirname, 'admin.html'), (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' }); res.end(data); }); }
  if (pathname === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  if (pathname.startsWith('/api/')) return api(req, res, pathname, new URL(req.url, 'http://x').searchParams);
  if (pathname === '/' + INDEXNOW + '.txt') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end(INDEXNOW); } // proves to Bing the IndexNow pings are ours
  if (pathname === '/robots.txt') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /admin\nSitemap: https://' + (req.headers.host || 'neon-overtake.onrender.com') + '/sitemap.xml\n'); }
  if (pathname === '/sitemap.xml') { const h = 'https://' + (req.headers.host || 'neon-overtake.onrender.com'); res.writeHead(200, { 'Content-Type': 'application/xml' }); return res.end('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' + h + '/</loc><changefreq>weekly</changefreq><priority>1.0</priority></url></urlset>\n'); }
  const file = path.resolve(PUBLIC, '.' + pathname);
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

// --- multiplayer: rooms of up to 16 players (the shared 'who is online' lobby takes 300); each player shares one small state object ---
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8 * 1024 });
const rooms = new Map();
let next = 1;
const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
const broadcast = (room, from, msg) => { const r = rooms.get(room); if (!r) return; const s = JSON.stringify(msg); for (const o of r) if (o !== from && o.readyState === 1) o.send(s); };

wss.on('connection', ws => {
  ws.id = (next++).toString(36) + Math.random().toString(36).slice(2, 7);
  ws.room = null; ws.p = {}; ws.alive = true;
  let count = 0, windowStart = Date.now();
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', raw => {
    const now = Date.now();
    if (now - windowStart > 1000) { windowStart = now; count = 0; }
    if (++count > 60) return; // at most 60 messages a second per player
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'join' && !ws.room && typeof m.room === 'string' && /^[a-z0-9-]{1,40}$/.test(m.room)) {
      if (m.room.startsWith(OLD_ROOM)) m.room = 'neon-' + m.room.slice(OLD_ROOM.length); // a tab opened before the rename joins the same room as everyone else
      const r = rooms.get(m.room) || new Set();
      if (r.size >= (m.room === LOBBY ? 300 : 16)) return send(ws, { t: 'full' });
      rooms.set(m.room, r);
      ws.room = m.room;
      send(ws, { t: 'welcome', id: ws.id, peers: [...r].map(o => ({ id: o.id, p: o.p })) });
      r.add(ws);
      broadcast(ws.room, ws, { t: 'p', id: ws.id, p: ws.p });
    } else if (m.t === 'hb') {
      ws.alive = true;
      send(ws, { t: 'hb' }); // heartbeat: lets the game notice a dead connection and reconnect
    } else if (m.t === 'p' && ws.room && m.p && typeof m.p === 'object' && !Array.isArray(m.p)) {
      if (JSON.stringify(m.p).length > 4096) return;
      ws.p = m.p;
      playerSeen(ws, m.p);
      broadcast(ws.room, ws, { t: 'p', id: ws.id, p: m.p });
    }
  });
  ws.on('close', () => {
    const r = ws.room && rooms.get(ws.room);
    if (r) r.delete(ws);
    playerGone(ws);
    if (!r) return;
    r.delete(ws);
    if (r.size) broadcast(ws.room, ws, { t: 'leave', id: ws.id }); else rooms.delete(ws.room);
  });
});

// drop connections that stopped answering
setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); } }, 15000);

server.listen(PORT, () => console.log(`Neon Overtake running on http://localhost:${PORT}`));
