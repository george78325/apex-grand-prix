// Neon Overtake: start-up.
// Normally this runs the game server (game-server.js).
// On the OLD Render service only, set REDIRECT_TO to the new address (e.g. https://neon-overtake.onrender.com):
// that service then just sends everyone to the new address and brings their saved progress with them (redirect.js).
if (process.env.REDIRECT_TO) require('./redirect.js');
else require('./game-server.js');
