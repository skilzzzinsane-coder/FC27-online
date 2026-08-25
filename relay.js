/* ============================================================================
   RELAY SERVER ADDRESS
   ----------------------------------------------------------------------------
   Leave this empty when the game is served BY server.js (localhost, Render,
   Railway, Fly, a LAN machine...). The client then just talks to whatever host
   served the page, which is the normal case.

   Set it when the game is hosted somewhere STATIC that cannot run Node or hold
   a WebSocket open — Netlify, GitHub Pages, Vercel static, S3, itch.io. Those
   hosts can serve the game fine, but online play needs the relay running
   elsewhere.

   How to get a relay URL (free, ~3 minutes):
     1. Push this project to GitHub.
     2. On https://render.com -> New -> Web Service -> pick the repo.
        Build command:  npm install
        Start command:  npm start
     3. Render gives you e.g.  https://fc26-relay.onrender.com
     4. Paste that below, redeploy the static site, done.

   Use the https:// address — the game converts it to wss:// itself.
   ========================================================================== */
window.FC26_RELAY = "";
