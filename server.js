/* ============================================================================
   FC26 ONLINE — relay / room server
   ----------------------------------------------------------------------------
   Deliberately thin: the HOST client owns the authoritative simulation, so the
   server only needs to pair players into rooms and forward two message types
   ("i" guest input upstream, "s" host snapshots downstream). That keeps CPU
   flat regardless of how many matches are running.
   ========================================================================== */
const path = require('path');
const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const app = express();

app.disable('x-powered-by');

// Caching policy, split by file type:
//   play.html  — 18 MB and slow to download, so cache it, but with
//                must-revalidate so a rebuilt game is picked up immediately
//                (the ETag makes that recheck a cheap 304, not a re-download).
//   index.html — tiny lobby page; never serve it from cache without checking.
//                Caching this for an hour meant UI fixes appeared not to apply.
app.use(express.static(path.join(__dirname, 'public'), {
  etag: true,
  lastModified: true,
  setHeaders(res, filePath) {
    if (filePath.endsWith('play.html')) {
      res.setHeader('Cache-Control', 'public, max-age=3600, must-revalidate');
    } else if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=300');
    }
  }
}));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

/** roomCode -> { code, seed, home, away, competition, players:[sock,sock] } */
const rooms = new Map();

const TEAMS = ['RVR', 'NTH', 'AZC'];

function makeRoom(code) {
  return {
    code,
    seed: (Math.floor(Math.random() * 90000) + 1000) | 0,
    home: 'RVR',
    away: 'NTH',
    competition: 'PRIME LEAGUE',
    players: [null, null],
    ready: [false, false]
  };
}

function send(sock, obj) {
  if (sock && sock.readyState === 1) {
    try { sock.send(JSON.stringify(obj)); } catch (_) { /* peer vanished */ }
  }
}

function other(room, sock) {
  return room.players[0] === sock ? room.players[1] : room.players[0];
}

function broadcastConfig(room) {
  if (!room.players[0] || !room.players[1]) return;
  for (let i = 0; i < 2; i++) {
    send(room.players[i], {
      t: 'config',
      seed: room.seed,
      home: room.home,
      away: room.away,
      competition: room.competition,
      peer: (room.players[1 - i] && room.players[1 - i].pname) || 'Opponent'
    });
  }
}

wss.on('connection', (sock) => {
  sock.isAlive = true;
  sock.on('pong', () => { sock.isAlive = true; });

  sock.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch (_) { return; }

    /* ---------------------------------------------------------- join ---- */
    if (m.t === 'join') {
      const code = String(m.room || '').toUpperCase().slice(0, 8);
      if (!code) return;
      let room = rooms.get(code);
      if (!room) { room = makeRoom(code); rooms.set(code, room); }

      let slot = -1;
      if (!room.players[0]) slot = 0;
      else if (!room.players[1]) slot = 1;

      if (slot === -1) { send(sock, { t: 'full' }); return; }

      room.players[slot] = sock;
      sock.room = room;
      sock.slot = slot;
      sock.pname = String(m.name || 'Player').slice(0, 16);

      // Slot 0 hosts (runs the sim) and plays HOME/team 0.
      send(sock, { t: 'joined', role: slot === 0 ? 'host' : 'guest', team: slot, room: code });

      const peer = other(room, sock);
      if (peer) {
        send(peer, { t: 'peerback' });
        broadcastConfig(room);
      }
      console.log(`[room ${code}] ${sock.pname} joined as ${slot === 0 ? 'HOST' : 'GUEST'}`);
      return;
    }

    const room = sock.room;
    if (!room) return;

    /* ------------------------------------------------- gameplay relay --- */
    if (m.t === 'i') {                    // guest -> host input
      const peer = other(room, sock);
      if (peer) send(peer, { t: 'i', d: m.d });
      return;
    }
    if (m.t === 's') {                    // host -> guest snapshot
      const peer = other(room, sock);
      if (peer) send(peer, { t: 's', d: m.d });
      return;
    }

    /* --------------------------------------------------------- ready ---- */
    if (m.t === 'ready') {
      room.ready[sock.slot] = true;
      const peer = other(room, sock);
      if (peer) send(peer, { t: 'peerready' });
      if (room.ready[0] && room.ready[1]) {
        send(room.players[0], { t: 'go' });
        send(room.players[1], { t: 'go' });
        console.log(`[room ${room.code}] kick off`);
      }
      return;
    }

    if (m.t === 'rematch') {
      room.ready = [false, false];
      room.seed = (Math.floor(Math.random() * 90000) + 1000) | 0;
      send(room.players[0], { t: 'reload' });
      send(room.players[1], { t: 'reload' });
      return;
    }
  });

  sock.on('close', () => {
    const room = sock.room;
    if (!room) return;
    room.players[sock.slot] = null;
    room.ready[sock.slot] = false;
    const peer = other(room, sock);
    if (peer) send(peer, { t: 'peerleft' });
    if (!room.players[0] && !room.players[1]) {
      rooms.delete(room.code);
      console.log(`[room ${room.code}] closed`);
    }
  });
});

// Drop half-open sockets so rooms don't stay "full" forever.
setInterval(() => {
  wss.clients.forEach((s) => {
    if (s.isAlive === false) return s.terminate();
    s.isAlive = false;
    try { s.ping(); } catch (_) {}
  });
}, 30000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`FC26 Online listening on http://0.0.0.0:${PORT}`);
});
