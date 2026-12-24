// The game moved. This runs on the OLD address only (when REDIRECT_TO is set).
// Saved progress lives in each player's browser, tied to the web address, so the front page reads it here
// and carries it to the new address inside the link's # part (which never gets sent to any server).
// Everything else (old links, leaderboards API, search engines) gets a permanent 301 redirect.
// No GitHub saving runs here, so it can't overwrite the new server's leaderboards.
const http = require('http');
const TARGET = String(process.env.REDIRECT_TO).replace(/\/+$/, '');
const PORT = process.env.PORT || 3000;
const page = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Neon Overtake has moved</title><meta name="robots" content="noindex"><link rel="canonical" href="${TARGET}/">
<style>body{margin:0;height:100vh;display:grid;place-items:center;background:#0b0a12;color:#fff;font:600 18px system-ui,sans-serif;text-align:center}b{color:#00e5ff;font:italic 900 34px system-ui}</style></head>
<body><div><b>NEON OVERTAKE</b><p>We've moved! Taking you there with your progress&hellip;</p><p><a style="color:#ff2bd6" href="${TARGET}/">Click here if nothing happens</a></p></div>
<script>(function(){var T=${JSON.stringify(TARGET)};try{var d={},n=0;for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);if(k&&(k.indexOf('apex'+'gp')===0||k.indexOf('neonov')===0)){d[k]=localStorage.getItem(k);n++}}
var j=JSON.stringify(d);if(j.length>1500000){for(var k2 in d)if(/ghost|rec|replay/i.test(k2))delete d[k2];j=JSON.stringify(d)}
var h=n?'#migrate='+encodeURIComponent(btoa(unescape(encodeURIComponent(j)))):'';location.replace(T+'/'+h)}catch(e){location.replace(T+'/')}})()</script></body></html>`;
http.createServer((req, res) => {
  const path = (req.url || '/').split('?')[0];
  const bot = /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|embedly|whatsapp|discord/i.test(req.headers['user-agent'] || '');
  if (req.method === 'GET' && (path === '/' || path === '/index.html') && !bot) { // people get the page that carries their progress; search engines get the 301 below
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(page);
  }
  res.writeHead(301, { Location: TARGET + (req.url || '/') });
  res.end();
}).on('upgrade', (req, socket) => socket.destroy()) // old online rooms are closed; the game reconnects on the new address
  .listen(PORT, () => console.log('Neon Overtake moved: redirecting to ' + TARGET));
