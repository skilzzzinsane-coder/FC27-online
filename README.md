# FC26 Online — 1v1

Your uploaded `play.html` was a single-player game: one human, one AI opponent,
everything running in one browser tab. This turns it into a **real online 1v1** —
two people on different machines, in different places, playing the same match.

The original 18 MB file is **not** rewritten by hand. `patch.py` applies 34
surgical transformations to it, so you can re-run the build any time the source
game changes.

---

## Run it

```bash
npm install
npm run build     # patches uploads/play.html -> public/play.html
npm start         # http://localhost:3000
```

Open the site, **Create match**, send your opponent the room link, and both press
**KICK OFF**. First player in the room is **HOME**, second is **AWAY**.
There's also a **Practice vs AI** button that plays exactly like the original.

---

## How the multiplayer works

**Host-authoritative.** The HOME player's browser runs the one true simulation.
The AWAY player sends only their controller state upstream and renders snapshots
coming back. There is exactly one physics simulation in the system, so the two
screens can never disagree about where the ball is.

```
   HOME (host)                    server                    AWAY (guest)
   ───────────                    ──────                    ────────────
   runs the match  ── snapshots 20/s ──────────────────────▶ renders them
   applies inputs  ◀───────────────────── inputs 30/s ────── sends controls
```

* **Server** (`server.js`) is a thin relay: it pairs players into rooms and
  forwards two message types. It never simulates anything, so its CPU cost stays
  flat no matter how many matches are live.
* **Snapshots** are quantised (2 dp positions, 3 dp angles) to about 1.4 KB and
  sent 20×/s.
* **Guest smoothing**: the away client renders 120 ms in the past and
  interpolates between the two surrounding snapshots, including shortest-arc
  interpolation for player facing. That's why movement looks smooth rather than
  stepping at 20 Hz.
* **Shared seed**: the server picks one seed per room, so both clients generate
  byte-identical rosters — same names, numbers, kits, skin/hair — without ever
  sending that data over the wire (verified: same seed ⇒ identical rosters).

### Making the engine two-player

The original engine hard-coded one human: `this.userTeam = 0` and a single
`this.controlledId`. Every one of those was generalised into per-team state:

| single-player | online |
|---|---|
| `userTeam` | `humanTeams[2]` |
| `controlledId` | `controlledIds[2]` |
| `charge` | `charges[2]` |
| `_chargeShoot/_prevShoot/…` | `_chgS[2]`, `_pvS[2]`, … |
| `update(dt, input)` | `update(dt, [input0, input1])` |

Per-team charge meters matter more than they sound: without them, one player
holding **shoot** would drain the other player's pass meter.

`userTeam` still exists and means "which team is this screen watching", which is
what drives the camera, the HUD cards and the radar highlight.

---

## Bugs found in the original (fixed here)

These were all present in the uploaded file and are fixed by the patcher:

1. **Set pieces froze the match.** `update()` dispatched
   `this._updateCornerKick(t)` without forwarding the input object, but that
   handler restarts play only when it sees `e.passHeld`. Any corner, throw-in or
   goal kick awarded to the human team hung the game forever. Reproduced
   headlessly, then fixed — and set pieces now also have an 8-second failsafe so
   an AFK opponent can't stall an online match.
2. **Corrupted steering maths.** In `_think`, the player running onto a pass was
   steered with `this._steerTo(s, target, e, .98)` where `e` is the *input
   object*, not the delta-time the function expects.
3. **Tab didn't switch players.** `_cycleControlled` picked the teammate nearest
   the ball *including the one you were already controlling*, so it frequently
   selected you again. It now excludes the current player.
4. **False "stadium failed to load" error.** The success log referenced
   `scaleX/scaleY/scaleZ`, which are out of scope there. It threw on the last
   line of the GLTF `onLoad` callback, which the loader caught and reported as a
   parse failure — even though the stadium had loaded fine.
5. **Wrong on-screen key prompts** (HUD said Space/L/E/F; actual bindings are
   M/K/I/J).
6. **Dead Cloudflare beacons** left over from wherever the page was saved,
   404-ing and spamming the console.

---

## Online-specific behaviour

* **Pause is disabled online.** A paused host would freeze the guest's match.
* **Background-tab keepalive.** Browsers throttle `requestAnimationFrame` to
  ~1 Hz in a hidden tab — if the host alt-tabbed, *both* players' matches would
  stall. When the page is hidden, the frame function is driven from a Web Worker
  timer instead, simulating without rendering.
* **Reconnect-tolerant rooms.** A dropped player frees their slot and can rejoin
  the same code; the other side is told, and rooms are deleted once empty.
* **Room full** is rejected rather than silently breaking the match.

---

## Controls

| Key | Action |
|---|---|
| `WASD` / arrows | Move |
| `Q` | Sprint |
| `M` | Short pass (hold to charge) |
| `K` | Shoot (hold to charge) |
| `I` | Through ball |
| `J` | Lob / slide tackle |
| `Tab` | Switch player |
| `V` | Camera (broadcast / POV) |

Rebind them in the pause menu in solo play; gamepads work too.

---

## Testing

```bash
npm test          # netcode unit tests (mocked DOM + WebSocket)
```

What was verified during the build:

* **Netcode units** — role assignment, input routing to the right team slot,
  upstream serialisation, snapshot application, event + charge relay.
* **Two real browsers** driven by Puppeteer against the live server: host and
  guest agreed on the ball to within **0.00 m**, players to 0.00 m, identical
  scores and clock, **zero console errors** on both sides.
* **Server protocol** — pairing, shared seed, ready/kick-off sync, input and
  snapshot relay, third-player rejection.
* **Soak** — 5 full 90-minute matches with both teams under human control:
  no NaNs, no stuck phases, all reaching full time.

## Files

| File | Purpose |
|---|---|
| `patch.py` | Build script — transforms the original into the online build |
| `netclient.js` | Netcode injected into the game page |
| `server.js` | Room pairing + message relay |
| `public/index.html` | Lobby / landing page |
| `public/play.html` | Generated online game (do not edit; regenerate) |
| `unittest.js` | Netcode tests |

---

## Deploying

`server.js` must run somewhere that supports Node + WebSockets. A static host
(Netlify, GitHub Pages, Vercel static) can serve the game but **cannot** run the
relay, so online play needs either:

* everything on Render/Railway/Fly (simplest), or
* static host for the game + relay elsewhere, with its URL set in
  `public/relay.js`.

The lobby probes the relay on load and disables Create/Join with a clear warning
when none is reachable, leaving Practice vs AI available.

See **DEPLOY.md** for step-by-step instructions.
