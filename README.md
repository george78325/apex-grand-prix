# Neon Overtake: your own website with online multiplayer

(The game used to be called Apex Grand Prix. Saves, rooms and leaderboards still use the old `apexgp` ids on purpose, so nobody lost their progress.)

This folder is the whole website: the game (`public/index.html`) and a small
multiplayer server (`server.js`). One person creates a room, friends type
the room code, and everyone races on the same track.

## The circuits

Ten real F1 circuits with their real climbs and drops: Circuit de Monaco,
Silverstone, Spa-Francorchamps, Monza, Suzuka, Interlagos, Marina Bay,
the Red Bull Ring, Barcelona-Catalunya and Circuit Gilles-Villeneuve.
Track layouts come from the open f1-circuits data by Tomislav Bacinger
(github.com/bacinger/f1-circuits, MIT licence); heights are approximate.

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

## Owner page: everyone who has played

Open `/admin` on your site (for example `https://apex-grand-prix-4h7s.onrender.com/admin`) to see
every player, who is online now and what they are doing, when each player first played, when they
were last online, how many visits and how long they have played.

To turn it on, add `ADMIN_PASSWORD` in Render → **Environment** (pick a long password nobody can
guess), then **Manual Deploy → Deploy latest commit**. With `GITHUB_TOKEN` set as well, the player
list is kept for good in the same secret gist as the leaderboards. It stores names, countries,
levels, ratings and times only: no IP addresses.

## How to race a friend

Everyone who has the site open shows up under **Players online** on the
Online screen. Press **Invite** next to someone and they get a pop-up with a
**Join** button. You can still use room codes for friends who aren't on yet:

1. Both open your website, press PLAY GAME, then **Online**.
2. One of you presses **Create a room**, picks the destination, time of day,
   weather and laps, and tells the other the room code.
3. The other types the code and presses **Join**.
4. The host presses **Start race**. Up to 16 drivers per room.

Notes:
- Online races have no AI cars. Each player's own car drives on their own
  screen, and you see the others as they move. Cars don't push each other
  around, so a laggy connection can't wreck your race.
- Rooms disappear when everyone leaves. There are no accounts.

## Leaderboards

The website keeps online leaderboards: the best full-race time at each circuit
(3, 5 and 10 laps), the best Practice lap (with a ghost lap anyone can race),
Daily Rush, the weekly event and the online rating.
Players' names, countries, race numbers and lap times are stored on the
server.

Render's free plan has no lasting disk, so on its own the server forgets the
boards whenever it restarts or redeploys (players' games then send their
bests again the next time they open the site).

### Keep the leaderboards for good

Let the server save the boards into a secret gist on your GitHub account:

1. GitHub → your picture → **Settings** → **Developer settings** →
   **Personal access tokens** → **Tokens (classic)** →
   **Generate new token (classic)**. Name it `Apex GP leaderboard`, set
   **Expiration** to **No expiration**, tick only **gist**, then
   **Generate token** and copy it.
2. Render → your service → **Environment** → **Add Environment Variable**:
   key `GITHUB_TOKEN`, value = the token. **Save**, then
   **Manual Deploy → Deploy latest commit**.
3. Open `/api/lb/ping` on your site. It should say `"saved":"github"`.

Never put the token in the game code or in GitHub files: it only belongs in
Render's Environment.
- Change the port with the `PORT` environment variable (hosts set this
  for you).
