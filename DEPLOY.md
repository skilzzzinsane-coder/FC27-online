# Deploying FC26 Online

## Why Netlify gave you "Page not found"

Two separate problems, and the second is the important one.

**1. The 404.** Netlify published the *repo root*, which has no `index.html` —
the site lives in `public/`. The included `netlify.toml` fixes that
(`publish = "public"`).

**2. The real blocker.** Netlify is a **static** host. It serves files; it can't
run `server.js` and it doesn't support WebSockets. Online 1v1 needs that server
running — it's what pairs the two players and relays the match. So even with the
404 fixed, "Create match" on plain Netlify can't work.

The game splits cleanly in two:

| Part | What it is | Where it can live |
|---|---|---|
| The game | `index.html`, `play.html` — 3D engine, physics, HUD | Anywhere static: **Netlify**, GitHub Pages, Vercel |
| The relay | `server.js` — rooms + message forwarding | Anywhere that runs Node: **Render**, Railway, Fly |

Pick **Option A** (simplest) or **Option B** (keep Netlify).

---

## Option A — Host everything on Render (recommended)

One service, nothing to configure, online play just works.

1. Push this project to GitHub.
2. [render.com](https://render.com) → **New** → **Web Service** → pick the repo.
3. Settings:
   - **Build command:** `npm install`
   - **Start command:** `npm start`
4. Deploy. You get a URL like `https://fc26.onrender.com`.

That URL is the whole game — share it with anyone. Railway and Fly.io work the
same way. (Render's free tier sleeps when idle, so the first load after a quiet
spell takes ~30s to wake.)

---

## Option B — Keep the game on Netlify, relay elsewhere

1. **Deploy the relay** — follow Option A, but you only need the resulting URL,
   e.g. `https://fc26-relay.onrender.com`.

2. **Tell the game where it is.** Edit `public/relay.js`:

   ```js
   window.FC26_RELAY = "https://fc26-relay.onrender.com";
   ```

   Use the `https://` address — the client converts it to `wss://` itself.

3. **Redeploy to Netlify.** With `netlify.toml` present, the publish directory
   is already correct. If you're configuring by hand instead, set:
   - **Publish directory:** `public`
   - **Build command:** *(leave empty)*

Test it before committing by appending `?relay=` to the URL — no redeploy
needed:

```
https://your-site.netlify.app/?relay=https://fc26-relay.onrender.com
```

---

## How you'll know it worked

The lobby probes the relay on load and tells you up front:

- **Relay reachable** → Create/Join enabled, play normally.
- **No relay** → an amber warning appears, Create/Join are disabled, and
  **Practice vs AI stays enabled**. No more creating a room that goes nowhere.

Verified in a browser against a genuine static host with no WebSocket support
(warning shown, buttons disabled, practice still playable) and against the same
static host with a relay configured (warning gone, online enabled).

---

## Other ways to play

- **Local:** `./start.sh` (Mac/Linux) or `start.bat` (Windows) → both players on
  the same wifi, second player uses the printed `192.168.x.x` address.
- **Temporary public link:** with the server running, `npx localtunnel --port
  3000` gives you a shareable URL in seconds.

Details for both in `HOW-TO-PLAY.md`.

---

## Notes

- **Don't deploy the repo root as a static site** — that's the 404. Only
  `public/` is web-facing.
- `play.html` is 18 MB, so the first load takes a moment, then it's cached.
- The relay is deliberately tiny — it never simulates the match, so the free
  tier of any host is plenty.
