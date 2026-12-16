// Apex Grand Prix: serves the game and runs the multiplayer rooms.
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

const GH = { token: process.env.GITHUB_TOKEN || '', api: process.env.GH_API || 'https://api.github.com', id: process.env.GIST_ID || null, ready: false, busy: false, fails: 0, err: '' };
const GIST_MAIN = 'apex-gp-boards.json', gistGhosts = k => 'apex-gp-ghosts-' + k + '.json';
const gh = (u, o = {}) => fetch(/^https?:/.test(u) ? u : GH.api + u, { ...o, headers: { Authorization: 'Bearer ' + GH.token, Accept: 'application/vnd.github+json', 'User-Agent': 'apex-grand-prix-server', 'X-GitHub-Api-Version': '2022-11-28', ...(o.body ? { 'Content-Type': 'application/json' } : {}) } });
async function gistFind() { // the gist this server made before, or a new secret one
  if (GH.id) return GH.id;
  for (let page = 1; page <= 10; page++) {
    const r = await gh('/gists?per_page=100&page=' + page); if (!r.ok) throw new Error('GitHub said ' + r.status + ' when listing gists');
    const a = await r.json(), g = a.find(x => x.files && x.files[GIST_MAIN]); if (g) return g.id; if (a.length < 100) break;
  }
  const r = await gh('/gists', { method: 'POST', body: JSON.stringify({ description: 'Apex Grand Prix leaderboards (saved by the game server, do not edit)', public: false, files: { [GIST_MAIN]: { content: '{}' } } }) });
  if (!r.ok) throw new Error('GitHub said ' + r.status + ' when making the gist'); return (await r.json()).id;
}
async function gistLoad() {
  GH.id = await gistFind();
  const r = await gh('/gists/' + GH.id); if (!r.ok) throw new Error('GitHub said ' + r.status + ' when reading the gist');
  const files = (await r.json()).files || {}, text = async f => f.truncated ? (await (await gh(f.raw_url)).text()) : f.content;
  const main = files[GIST_MAIN] ? JSON.parse(await text(files[GIST_MAIN]) || '{}') : {};
  for (const k in main) { if (!KEY.test(k)) continue; let gs = {}; const gf = files[gistGhosts(k)]; if (gf) try { gs = JSON.parse(await text(gf)); } catch {}
    for (const id in main[k]) mergeIn(k, id, Object.assign({}, main[k][id], gs[id] ? { g: gs[id] } : {})); trim(k); }
  GH.ready = true; console.log('Leaderboards loaded from GitHub gist ' + GH.id + ' (' + [...boards.values()].reduce((n, m) => n + m.size, 0) + ' entries)');
  for (const k of boards.keys()) dirtyKeys.add(k); dirty = true; // write back anything games sent while we were loading
}
async function gistSave() {
  const keys = [...dirtyKeys]; dirtyKeys.clear(); const main = {}, files = {};
  for (const [k, m] of boards) { main[k] = {}; for (const [id, e] of m) { const { g, ...rest } = e; main[k][id] = rest; } }
  files[GIST_MAIN] = { content: JSON.stringify(main) };
  for (const k of keys) { const m = boards.get(k), gs = {}; if (m) for (const [id, e] of m) if (e.g) gs[id] = e.g; if (Object.keys(gs).length) files[gistGhosts(k)] = { content: JSON.stringify(gs) }; }
  const r = await gh('/gists/' + GH.id, { method: 'PATCH', body: JSON.stringify({ files }) });
  if (!r.ok) { keys.forEach(k => dirtyKeys.add(k)); throw new Error('GitHub said ' + r.status + ' when saving'); }
}
async function gistStart() {
  if (!GH.token) { console.log('No GITHUB_TOKEN set: leaderboards are kept in memory and data/leaderboards.json only'); return; }
  for (let i = 0; i < 6 && !GH.ready; i++) { try { await gistLoad(); } catch (e) { GH.err = String(e.message || e); console.log('Could not load leaderboards from GitHub: ' + GH.err); await new Promise(r => setTimeout(r, 5000 * (i + 1))); } }
}
gistStart();
setInterval(async () => {
  if (!dirty || GH.busy) return; dirty = false; const o = {}; for (const [k, m] of boards) o[k] = Object.fromEntries(m);
  fs.mkdir(path.dirname(DATA), { recursive: true }, () => fs.writeFile(DATA, JSON.stringify(o), () => {}));
  if (!GH.ready) return; // never save to the gist before it has been read, so an empty board can't overwrite it
  GH.busy = true; try { await gistSave(); GH.fails = 0; GH.err = ''; } catch (e) { GH.fails++; GH.err = String(e.message || e); dirty = true; console.log('Could not save leaderboards to GitHub: ' + GH.err); } GH.busy = false;
}, 20000);
const KEY = /^(tr-\d{1,2}|wk-\d{4}-W\d{2}|rt)$/;
const hits = new Map();
setInterval(() => hits.clear(), 60000);
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').slice(0, n);
function ranked(k) { const m = boards.get(k); if (!m) return []; const desc = k === 'rt'; return [...m.values()].sort((a, b) => desc ? b.t - a.t : a.t - b.t); }
function trim(k) { const list = ranked(k), m = boards.get(k); list.forEach((e, i) => { if (i >= 300) m.delete(e.id); else if (i >= 50) delete e.g; }); }
function api(req, res, pathname, q) {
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
      if (k === 'rt' ? (t < 100 || t > 4000) : (t < 15 || t > 900)) return json(res, 400, { err: 'range' });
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

// --- website: static files from ./public ---
const server = http.createServer((req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (pathname === '/') pathname = '/index.html';
  if (pathname === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  if (pathname.startsWith('/api/')) return api(req, res, pathname, new URL(req.url, 'http://x').searchParams);
  if (pathname === '/robots.txt') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: https://' + (req.headers.host || 'apex-grand-prix-4h7s.onrender.com') + '/sitemap.xml\n'); }
  if (pathname === '/sitemap.xml') { const h = 'https://' + (req.headers.host || 'apex-grand-prix-4h7s.onrender.com'); res.writeHead(200, { 'Content-Type': 'application/xml' }); return res.end('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' + h + '/</loc><changefreq>weekly</changefreq><priority>1.0</priority></url></urlset>\n'); }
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
      const r = rooms.get(m.room) || new Set();
      if (r.size >= (m.room === 'apexgp-lobby-main' ? 300 : 16)) return send(ws, { t: 'full' });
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
      broadcast(ws.room, ws, { t: 'p', id: ws.id, p: m.p });
    }
  });
  ws.on('close', () => {
    const r = ws.room && rooms.get(ws.room);
    if (!r) return;
    r.delete(ws);
    if (r.size) broadcast(ws.room, ws, { t: 'leave', id: ws.id }); else rooms.delete(ws.room);
  });
});

// drop connections that stopped answering
setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); } }, 15000);

server.listen(PORT, () => console.log(`Apex Grand Prix running on http://localhost:${PORT}`));
