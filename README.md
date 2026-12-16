# Apex Grand Prix: your own website with online multiplayer

This folder is the whole website: the game (`public/index.html`) and a small
multiplayer server (`server.js`). One person creates a room, friends type
the room code, and everyone races on the same track.

## Try it on your computer

1. Install Node.js (version 18 or newer) from nodejs.org.
2. Open a terminal in this folder and run:

       npm install
       npm start

3. Open http://localhost:3000 in your browser.
   Friends on the same Wi-Fi can open http://YOUR-COMPUTER-IP:3000.

## Put it online for free (Render)

1. Make a free account at github.com and create a new repository.
   Upload everything in this folder **except** `node_modules`.
2. Make a free account at render.com and choose **New → Web Service**.
3. Pick your GitHub repository and fill in:
   - Runtime: **Node**
   - Build command: `npm install`
   - Start command: `npm start`
   - Instance type: **Free**
4. Press **Create Web Service**. After a minute or two you get an address like
   `https://apex-grand-prix.onrender.com`. Send it to your friends.

On the free plan the server falls asleep after about 15 minutes with nobody
on it. The first visit after that takes around 30 to 60 seconds to wake it up.

Railway, Fly.io and Glitch work the same way: anything that can run
`npm start` and supports WebSockets. Static-only hosts (Netlify, GitHub Pages)
can show the game, but online races need the server running.

## Keep the leaderboards for good

Free hosts wipe their disk on every restart or deploy. To keep the boards, let the server save them
into a secret gist on your GitHub account:

1. GitHub → your picture → **Settings** → **Developer settings** → **Personal access tokens** →
   **Tokens (classic)** → **Generate new token (classic)**. Name it `Apex GP leaderboard`, set
   **Expiration** to **No expiration**, tick only **gist**, then **Generate token** and copy it.
2. Render → your service → **Environment** → **Add Environment Variable**: key `GITHUB_TOKEN`,
   value = the token. **Save**, then **Manual Deploy → Deploy latest commit**.
3. Open `/api/lb/ping` on your site. It should say `"saved":"github"`.

Never put the token in the game code or in GitHub files: it only belongs in Render's Environment.

## How to race a friend

1. Both open your website, press PLAY GAME, then **Online multiplayer**.
2. One of you presses **Create a room**, picks the destination, time of day,
   weather and laps, and tells the other the room code.
3. The other types the code and presses **Join**.
4. The host presses **Start race**. Up to 16 drivers per room.

Notes:
- Online races have no AI cars. Each player's own car drives on their own
  screen, and you see the others as they move. Cars don't push each other
  around, so a laggy connection can't wreck your race.
- The server keeps nothing: no accounts, no saved data. Rooms disappear
  when everyone leaves.
- Change the port with the `PORT` environment variable (hosts set this
  for you).
