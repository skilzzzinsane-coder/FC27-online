/* ============================================================================
   FC26 ONLINE — netcode client
   ----------------------------------------------------------------------------
   Model: host-authoritative lockstep-ish.
     * HOST  runs the real match simulation and broadcasts state snapshots.
     * GUEST runs no simulation at all. It sends its controller state upstream
       and renders interpolated snapshots, so both screens always agree.
   The guest still constructs an identical match object (same seed => same
   rosters, names, kits, numbers) purely so the renderer/HUD have something to
   draw; every dynamic value is overwritten from the host snapshot.
   ========================================================================== */
var NETCFG = {
  home: 'RVR', away: 'NTH', competition: 'PRIME LEAGUE',
  seed: 1337, team: 0, humans: [true, false]
};

var NET = (function () {
  var qs = new URLSearchParams(location.search);
  var room = (qs.get('room') || '').toUpperCase();
  var myName = qs.get('name') || 'Player';
  var solo = !room || qs.get('mode') === 'solo';

  var SNAP_HZ = 20;            // host broadcast rate
  var INPUT_HZ = 30;           // guest upstream rate
  var INTERP_DELAY = 0.12;     // seconds of buffer the guest renders behind

  var api = {
    isHost: false,
    isGuest: false,
    solo: solo,
    myTeam: 0,
    room: room,
    connected: false,
    peerName: '—'
  };

  var ws = null;
  var readyResolve = null;
  var readyPromise = new Promise(function (r) { readyResolve = r; });
  var configured = false;
  var goResolve = null;
  var startFn = null;
  var iAmReady = false;
  var remoteInput = null;
  var lastSnapSent = 0;
  var lastInputSent = 0;
  var buf = [];                 // guest snapshot buffer
  var pendingEvents = [];
  var banner = null, bannerText = null, bannerSub = null;

  /* ------------------------------------------------------------------ UI --*/
  function ensureBanner() {
    if (banner || !document.body) return;
    banner = document.createElement('div');
    banner.style.cssText =
      'position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:400;' +
      'padding:8px 18px;border-radius:10px;background:rgba(8,12,18,.86);' +
      'border:1px solid rgba(255,255,255,.12);backdrop-filter:blur(10px);' +
      'font-family:"Saira Condensed",system-ui,sans-serif;color:#fff;text-align:center;' +
      'box-shadow:0 6px 18px rgba(0,0,0,.55);pointer-events:none;letter-spacing:.04em';
    bannerText = document.createElement('div');
    bannerText.style.cssText = 'font-size:17px;font-weight:700';
    bannerSub = document.createElement('div');
    bannerSub.style.cssText = 'font-size:13px;color:rgba(169,180,191,.9);margin-top:2px';
    banner.appendChild(bannerText);
    banner.appendChild(bannerSub);
    document.body.appendChild(banner);
  }
  function say(main, sub, hold) {
    ensureBanner();
    if (!banner) return;
    banner.style.display = 'block';
    bannerText.textContent = main;
    bannerSub.textContent = sub || '';
    if (!hold) {
      clearTimeout(banner._t);
      banner._t = setTimeout(function () { banner.style.display = 'none'; }, 3200);
    } else {
      clearTimeout(banner._t);
    }
  }
  function status(msg) {
    var el = document.getElementById('start-status');
    if (el) el.textContent = msg;
  }
  function showStartScreen() {
    var el = document.getElementById('start');
    if (el) { el.style.display = 'flex'; }
  }

  /* -------------------------------------------------------------- solo -- */
  if (solo) {
    api.myTeam = 0;
    NETCFG.team = 0;
    NETCFG.humans = [true, false];
    NETCFG.seed = 1337 + (Date.now() % 9999);
    document.addEventListener('DOMContentLoaded', function () {
      showStartScreen();
      status('Ready — offline practice vs AI');
    });
    readyResolve();
  } else {
    /* ------------------------------------------------------------ online */
    document.addEventListener('DOMContentLoaded', function () {
      showStartScreen();
      status('Connecting…');
      say('ROOM ' + room, 'Connecting to server…', true);
    });
    connect();
  }

  function relayBase() {
    // Explicit override wins: ?relay=... for quick testing, else relay.js.
    var q = qs.get('relay');
    var r = q || (typeof window !== 'undefined' && window.FC26_RELAY) || '';
    return String(r).trim().replace(/\/+$/, '');
  }

  // A static host (Netlify, GitHub Pages, Vercel static...) serves the game but
  // cannot run the relay. Detect "no server here and none configured" so we can
  // say so plainly instead of retrying a socket that will never connect.
  function relayUnavailable() {
    if (relayBase()) return false;                 // relay configured
    return !!(window.FC26_STATIC_HOST);            // set by the page if known
  }

  function wsURL() {
    var base = relayBase();
    if (base) {
      return base.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:') + '/ws';
    }
    var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return proto + '//' + location.host + '/ws';
  }

  function connect() {
    var url;
    try { url = wsURL(); } catch (e) { url = null; }
    if (!url) { onNoServer(); return; }

    try {
      ws = new WebSocket(url);
    } catch (e) { onNoServer(); return; }

    // If the socket never opens, the host almost certainly can't do WebSockets.
    var opened = false;
    setTimeout(function () { if (!opened && !api.connected) onNoServer(); }, 8000);

    ws.onopen = function () {
      opened = true;
      api.connected = true;
      ws.send(JSON.stringify({ t: 'join', room: room, name: myName }));
    };
    ws.onmessage = function (ev) {
      var m;
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      handle(m);
    };
    ws.onclose = function () {
      api.connected = false;
      if (!opened) { onNoServer(); return; }
      say('DISCONNECTED', 'Lost connection to the server', true);
      status('Disconnected');
    };
    ws.onerror = function () { /* surfaced by onclose */ };
  }

  var toldNoServer = false;
  function onNoServer() {
    if (toldNoServer) return;
    toldNoServer = true;
    api.connected = false;
    say('ONLINE UNAVAILABLE',
        'No match server reachable at this address', true);
    status('No server — use Practice vs AI, or see relay.js');
    var btn = document.getElementById('start-btn');
    if (btn) { btn.disabled = false; btn.textContent = 'PRACTICE VS AI'; }
    // Let the player fall back to a local match rather than being stuck.
    solo = true;
    api.solo = true;
    NETCFG.humans = [true, false];
    NETCFG.team = 0;
    if (!configured) { configured = true; readyResolve(); }
  }


  function handle(m) {
    switch (m.t) {
      case 'joined':
        api.myTeam = m.team;
        api.isHost = m.role === 'host';
        api.isGuest = m.role === 'guest';
        NETCFG.team = m.team;
        say('ROOM ' + room, m.role === 'host'
          ? 'You are HOME. Waiting for opponent…'
          : 'You are AWAY. Syncing…', true);
        status(m.role === 'host' ? 'Waiting for opponent to join…' : 'Joining match…');
        break;

      case 'full':
        say('ROOM FULL', 'That match already has two players', true);
        status('Room full');
        break;

      case 'config':
        NETCFG.home = m.home;
        NETCFG.away = m.away;
        NETCFG.competition = m.competition;
        NETCFG.seed = m.seed;
        NETCFG.humans = [true, true];
        api.peerName = m.peer || 'Opponent';
        if (!configured) { configured = true; readyResolve(); }
        say('OPPONENT CONNECTED', api.peerName + ' joined — press KICK OFF', false);
        status('Ready — press KICK OFF');
        var btn = document.getElementById('start-btn');
        if (btn) btn.disabled = false;
        break;

      case 'peerready':
        say('OPPONENT READY', 'Waiting for you to kick off', false);
        break;

      case 'go':
        say('KICK OFF', '', false);
        if (startFn) { startFn(); startFn = null; }
        break;

      case 'i':
        remoteInput = m.d;
        break;

      case 's':
        if (api.isGuest) receiveSnapshot(m.d);
        break;

      case 'peerleft':
        say('OPPONENT LEFT', 'Waiting for them to rejoin…', true);
        break;

      case 'peerback':
        say('OPPONENT RECONNECTED', '', false);
        break;

      case 'reload':
        location.reload();
        break;
    }
  }

  /* --------------------------------------------------------- host output */
  function encode(g) {
    var P = [];
    for (var i = 0; i < g.players.length; i++) {
      var p = g.players[i];
      P.push(
        Math.round(p.x * 100) / 100,
        Math.round(p.z * 100) / 100,
        Math.round(p.facing * 1000) / 1000,
        Math.round(p.speed * 100) / 100,
        Math.round((p.animKick || 0) * 1000) / 1000,
        Math.round(p.stamina * 1000) / 1000,
        Math.round((p._slideTackle || 0) * 1000) / 1000
      );
    }
    var b = g.ball;
    return {
      p: P,
      b: [
        Math.round(b.x * 100) / 100, Math.round(b.y * 100) / 100, Math.round(b.z * 100) / 100,
        Math.round(b.vx * 10) / 10, Math.round(b.vz * 10) / 10
      ],
      sc: [g.scoreA, g.scoreB],
      ph: g.phase,
      pe: g.period,
      re: Math.round(g.realElapsed * 100) / 100,
      ci: [g.controlledIds[0], g.controlledIds[1]],
      ch: [
        [g.charges[0].active ? 1 : 0, Math.round(g.charges[0].value * 100) / 100, g.charges[0].kind],
        [g.charges[1].active ? 1 : 0, Math.round(g.charges[1].value * 100) / 100, g.charges[1].kind]
      ],
      ev: pendingEvents.splice(0, pendingEvents.length),
      ts: performance.now()
    };
  }

  api.publish = function (g) {
    if (!api.isHost || !ws || ws.readyState !== 1) return;
    var now = performance.now();
    if (now - lastSnapSent < 1000 / SNAP_HZ) return;
    lastSnapSent = now;
    ws.send(JSON.stringify({ t: 's', d: encode(g) }));
  };

  // Host: capture events before the local HUD drains them, so we can relay a copy.
  api.captureEvents = function (evts) {
    if (api.isHost) for (var i = 0; i < evts.length; i++) pendingEvents.push(evts[i]);
  };

  api.hostInputs = function (local) {
    var arr = [null, null];
    arr[api.myTeam] = local;
    if (!solo) arr[1 - api.myTeam] = remoteInput;
    return arr;
  };

  /* -------------------------------------------------------- guest input */
  api.sendInput = function (a) {
    if (!ws || ws.readyState !== 1) return;
    var now = performance.now();
    if (now - lastInputSent < 1000 / INPUT_HZ) return;
    lastInputSent = now;
    ws.send(JSON.stringify({
      t: 'i',
      d: {
        moveX: Math.round(a.moveX * 1000) / 1000,
        moveZ: Math.round(a.moveZ * 1000) / 1000,
        sprint: !!a.sprint,
        shootHeld: !!a.shootHeld,
        passHeld: !!a.passHeld,
        through: !!a.through,
        throughHeld: !!a.throughHeld,
        lob: !!a.lob,
        lobHeld: !!a.lobHeld,
        tackle: !!a.tackle,
        switchPlayer: !!a.switchPlayer
      }
    }));
  };

  /* ------------------------------------------------------ guest playback */
  function receiveSnapshot(s) {
    s._recv = performance.now() / 1000;
    buf.push(s);
    if (buf.length > 30) buf.shift();
    if (s.ev && s.ev.length) for (var i = 0; i < s.ev.length; i++) pendingEvents.push(s.ev[i]);
  }

  function angLerp(a, b, k) {
    var d = b - a;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return a + d * k;
  }

  api.applySnapshot = function (g) {
    // Hand any relayed match events to the local HUD/audio queue.
    if (pendingEvents.length) {
      for (var i = 0; i < pendingEvents.length; i++) g.events.push(pendingEvents[i]);
      pendingEvents.length = 0;
    }
    if (!buf.length) return;

    var target = performance.now() / 1000 - INTERP_DELAY;
    var a = null, b = null;
    for (var j = 0; j < buf.length - 1; j++) {
      if (buf[j]._recv <= target && buf[j + 1]._recv >= target) { a = buf[j]; b = buf[j + 1]; break; }
    }
    var k = 0;
    if (!a) { a = b = buf[buf.length - 1]; }
    else { var span = b._recv - a._recv; k = span > 1e-6 ? (target - a._recv) / span : 0; }

    for (var i2 = 0; i2 < g.players.length; i2++) {
      var p = g.players[i2], o = i2 * 7;
      if (a.p.length <= o + 6) break;
      p.x = a.p[o] + (b.p[o] - a.p[o]) * k;
      p.z = a.p[o + 1] + (b.p[o + 1] - a.p[o + 1]) * k;
      p.facing = angLerp(a.p[o + 2], b.p[o + 2], k);
      p.speed = a.p[o + 3] + (b.p[o + 3] - a.p[o + 3]) * k;
      p.animKick = b.p[o + 4];
      p.stamina = b.p[o + 5];
      p._slideTackle = b.p[o + 6];
    }
    g.ball.x = a.b[0] + (b.b[0] - a.b[0]) * k;
    g.ball.y = a.b[1] + (b.b[1] - a.b[1]) * k;
    g.ball.z = a.b[2] + (b.b[2] - a.b[2]) * k;
    g.ball.vx = b.b[3];
    g.ball.vz = b.b[4];

    g.scoreA = b.sc[0]; g.scoreB = b.sc[1];
    g.phase = b.ph; g.period = b.pe; g.realElapsed = b.re;
    g.controlledIds[0] = b.ci[0]; g.controlledIds[1] = b.ci[1];
    for (var c = 0; c < 2; c++) {
      g.charges[c].active = !!b.ch[c][0];
      g.charges[c].value = b.ch[c][1];
      g.charges[c].kind = b.ch[c][2];
    }
    g._syncLocal();
  };

  /* -------------------------------------------------------- lifecycle -- */
  api.ready = function () { return readyPromise; };

  // Offline: start immediately like the original build. Online: hold on the
  // start screen until both players have pressed KICK OFF.
  api.autoStart = function (fn) {
    if (solo) { fn(); return; }
    status(configured ? 'Ready — press KICK OFF' : 'Waiting for opponent to join…');
  };

  api.requestStart = function (fn) {
    if (solo) { fn(); return; }
    if (iAmReady) return;
    iAmReady = true;
    startFn = fn;
    status('Waiting for opponent to kick off…');
    say('READY', 'Waiting for ' + api.peerName + '…', true);
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ t: 'ready' }));
  };

  api.rematch = function () {
    if (solo) { location.reload(); return; }
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ t: 'rematch' }));
    else location.reload();
  };

  /* --------------------------------------------------------------------
     Background-tab keepalive.
     Browsers clamp requestAnimationFrame to ~1Hz (or stop it entirely) in a
     hidden tab. For the HOST that would stall the authoritative sim and
     freeze the match on BOTH screens; for the GUEST it stalls input upload.
     A Web Worker timer is not throttled the same way, so when the page is
     hidden we drive the frame function from the worker instead (simulation
     only — no rendering, nothing is visible anyway).
  -------------------------------------------------------------------- */
  function startKeepalive() {
    if (solo) return;
    var src = 'var h=null;onmessage=function(e){' +
              'if(e.data==="on"&&!h){h=setInterval(function(){postMessage(0)},33)}' +
              'else if(e.data==="off"&&h){clearInterval(h);h=null}};';
    var worker;
    try {
      worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    } catch (e) { return; }

    worker.onmessage = function () {
      if (document.hidden && window.__fc26Tick) {
        // skipRender = true: advance physics/netcode without touching WebGL.
        window.__fc26Tick(performance.now(), true);
      }
    };
    document.addEventListener('visibilitychange', function () {
      worker.postMessage(document.hidden ? 'on' : 'off');
    });
    if (document.hidden) worker.postMessage('on');
  }
  document.addEventListener('DOMContentLoaded', startKeepalive);

  /* Persistent corner tag: who am I, and am I still connected? */
  api.mountTag = function () {
    if (solo) return;
    var tag = document.createElement('div');
    tag.style.cssText =
      'position:fixed;top:14px;right:14px;z-index:400;padding:7px 13px;border-radius:9px;' +
      'background:rgba(8,12,18,.86);border:1px solid rgba(255,255,255,.12);' +
      'font-family:"Saira Condensed",system-ui,sans-serif;font-size:14px;color:#fff;' +
      'letter-spacing:.06em;pointer-events:none;box-shadow:0 4px 14px rgba(0,0,0,.5)';
    document.body.appendChild(tag);
    setInterval(function () {
      var side = api.myTeam === 0 ? 'HOME' : 'AWAY';
      var col = api.connected ? '#39e0ff' : '#e2103a';
      tag.innerHTML =
        '<span style="color:' + col + ';font-weight:800">' + side + '</span>' +
        ' &nbsp;ROOM ' + room +
        ' &nbsp;<span style="color:rgba(169,180,191,.85)">vs ' + api.peerName + '</span>';
    }, 500);
  };
  document.addEventListener('DOMContentLoaded', api.mountTag);

  /* Online matches must not pause — a paused host freezes the guest. */
  if (!solo) {
    window.addEventListener('keydown', function (e) {
      if (e.code === 'Escape' || e.code === 'KeyP') {
        e.stopImmediatePropagation();
        e.preventDefault();
        say('PAUSE DISABLED', 'Online matches run in real time', false);
      }
    }, true);
  }

  return api;
})();
