// Apex Grand Prix: serves the game and runs the multiplayer rooms.
// Start with `npm install` then `npm start`. Hosts such as Render set PORT for you.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json' };

// --- website: static files from ./public ---
const server = http.createServer((req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (pathname === '/') pathname = '/index.html';
  if (pathname === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  const file = path.resolve(PUBLIC, '.' + pathname);
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

// --- multiplayer: rooms of up to 16 players; each player shares one small state object ---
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
      if (r.size >= 16) return send(ws, { t: 'full' });
      rooms.set(m.room, r);
      ws.room = m.room;
      send(ws, { t: 'welcome', id: ws.id, peers: [...r].map(o => ({ id: o.id, p: o.p })) });
      r.add(ws);
      broadcast(ws.room, ws, { t: 'p', id: ws.id, p: ws.p });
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
setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); } }, 30000);

server.listen(PORT, () => console.log(`Apex Grand Prix running on http://localhost:${PORT}`));
