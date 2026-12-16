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
// Kept in memory and saved to data/leaderboards.json when the disk allows. On hosts without a
// lasting disk the boards empty after a restart, and players' games send their bests again.
const DATA = path.join(__dirname, 'data', 'leaderboards.json');
// changes every time the server starts, so games know to send their ratings and bests again
const BOOT = Date.now().toString(36);
const boards = new Map(); // key -> Map(id -> entry)
try { const j = JSON.parse(fs.readFileSync(DATA, 'utf8')); for (const k in j) boards.set(k, new Map(Object.entries(j[k]))); } catch {}
let dirty = false;
setInterval(() => { if (!dirty) return; dirty = false; const o = {}; for (const [k, m] of boards) o[k] = Object.fromEntries(m);
  fs.mkdir(path.dirname(DATA), { recursive: true }, () => fs.writeFile(DATA, JSON.stringify(o), () => {})); }, 20000);
const KEY = /^(tr-\d{1,2}|wk-\d{4}-W\d{2}|rt)$/;
const hits = new Map();
setInterval(() => hits.clear(), 60000);
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').slice(0, n);
function ranked(k) { const m = boards.get(k); if (!m) return []; const desc = k === 'rt'; return [...m.values()].sort((a, b) => desc ? b.t - a.t : a.t - b.t); }
function trim(k) { const list = ranked(k), m = boards.get(k); list.forEach((e, i) => { if (i >= 300) m.delete(e.id); else if (i >= 50) delete e.g; }); }
function api(req, res, pathname, q) {
  if (pathname === '/api/lb/ping') return json(res, 200, { ok: 1, boot: BOOT });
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
      if (!e.g) delete e.g; b.set(id, e); trim(k); dirty = true;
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
