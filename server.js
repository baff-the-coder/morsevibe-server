'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const { WebSocketServer } = require('ws');

const cfg = require('./config').load();
const proto = require('./protocol');
const morse = require('./morse');
const { ChessSession } = require('./session');
const { localIPs, isLoopback, safeEqual, AttemptLimiter, PulseQueue, DeviceManager } = require('./devices');

const PORT = Number(process.env.PORT || cfg.port);
const dm = new DeviceManager();
const limiter = new AttemptLimiter(5, 60000);
dm.pulses = new PulseQueue(
  (type) => (type === 'PRESS' ? press() : release()),
  () => broadcastStatus(),
);

// Constantes de tiempo Morse (se pueden sobrescribir en config.json -> morse_timing).
let timing;
try {
  timing = morse.resolveTiming(cfg.morse_timing);
} catch (e) {
  console.warn(`morse_timing inválido en config.json (${e.message}); se usan los valores por defecto.`);
  timing = morse.resolveTiming({});
}

const session = new ChessSession({
  mode: cfg.morse_mode,
  unit_ms: cfg.unit_ms,
  queue_policy: cfg.queue_policy,
  group_pulses: cfg.group_pulses,
});

// ---------- HTTP: solo sirve la interfaz, y solo en este PC ----------
// Lista cerrada de archivos (nada de rutas arbitrarias).
const STATIC = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/chess.html': { file: 'chess.html', type: 'text/html; charset=utf-8' },
  '/chess.js': { file: 'chess.js', type: 'application/javascript; charset=utf-8' },
};
const CHESS_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://localhost:* ws://127.0.0.1:*; img-src 'self' data:; base-uri 'none'; form-action 'none'";

const httpServer = http.createServer((req, res) => {
  if (!isLoopback(req.socket.remoteAddress)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Forbidden');
  }
  const urlPath = (req.url || '').split('?')[0];
  const entry = req.method === 'GET' ? STATIC[urlPath] : null;
  if (entry) {
    fs.readFile(path.join(__dirname, 'public', entry.file), (err, data) => {
      if (err) {
        res.writeHead(500);
        return res.end(`${entry.file} no encontrado`);
      }
      const headers = { 'Content-Type': entry.type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
      if (entry.file === 'chess.html') headers['Content-Security-Policy'] = CHESS_CSP;
      res.writeHead(200, headers);
      res.end(data);
    });
    return;
  }
  res.writeHead(404);
  res.end();
});

// ---------- WebSocket ----------
// maxPayload amplio solo para que el transmisor local pueda cargar un PGN;
// a cualquier otro cliente se le sigue aplicando el límite original de 1024 bytes.
const MAX_PEER_BYTES = 1024;
const wss = new WebSocketServer({ noServer: true, maxPayload: 16384 });

httpServer.on('upgrade', (req, socket, head) => {
  if (req.url !== '/ws') {
    socket.destroy();
    return;
  }
  socket.setNoDelay(true); // baja latencia
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.meta = {
      ip: req.socket.remoteAddress,
      origin: req.headers.origin || null,
      role: null,
      id: null,
      authed: false,
    };
    wss.emit('connection', ws, req);
  });
});

function send(ws, type, fields) {
  if (ws && ws.readyState === 1) {
    ws.send(proto.build(type, fields));
    return true;
  }
  return false;
}

function statusPayload() {
  const now = Date.now();
  return {
    server: 'running',
    ips: localIPs(),
    port: PORT,
    code: cfg.pairing_code,
    receiver_connected: !!dm.receiver,
    receiver_id: dm.receiver ? dm.receiver.id : null,
    pressed: dm.pressed,
    pulse_playing: dm.pulses.playing(now),
    pulse_queue: dm.pulses.length,
    settings: session.settings,
  };
}

function broadcastStatus() {
  const p = statusPayload();
  for (const t of dm.transmitters) send(t, 'STATUS', p);
}

function broadcastGame() {
  const s = session.state();
  for (const t of dm.transmitters) send(t, 'GAME_STATE', s);
}

function sendToReceiver(type) {
  if (!dm.receiver) return false;
  send(dm.receiver.ws, type, { device_id: dm.receiver.id, timestamp: Date.now(), seq: dm.nextSeq() });
  return true;
}

function press() {
  if (dm.pressed) return;
  dm.pressed = true;
  dm.pressStart = Date.now();
  sendToReceiver('PRESS');
  broadcastStatus();
}

function release(reason) {
  if (!dm.pressed) return;
  dm.pressed = false;
  if (reason) dm.manualPressed = false;
  sendToReceiver('RELEASE');
  if (reason) console.log('[release automático]', reason);
  broadcastStatus();
}

/** Vacía la cola local y detiene cualquier pulsación que ya se haya iniciado. */
function cancelPulseQueue(reason) {
  const had = dm.pulses.clear();
  dm.manualPressed = false;
  if (dm.pressed) release();
  if (had && reason) console.log('[cola de pulsos cancelada]', reason);
  broadcastStatus();
  return had;
}

function dropReceiver(ws, why) {
  if (dm.receiver && dm.receiver.ws === ws) {
    console.log(`[receptor] desconectado (${why})`);
    dm.receiver = null;
    dm.pulses.clear(); // no se reenvía ninguna pulsación pendiente al reconectar
    dm.pressed = false;
    dm.manualPressed = false;
    broadcastStatus();
  }
}

// ---------- Ajedrez ----------

function encodeMove(mv) {
  const s = session.settings;
  return morse.encode(mv.from, mv.to, { mode: s.mode, T: s.unit_ms, promotion: mv.promotion, groupPulses: s.group_pulses, timing });
}

function receiverReady() {
  if (!dm.receiver || dm.receiver.ws.readyState !== 1) return { ok: false, error: 'no_receiver', message: 'El Android no está conectado.' };
  return { ok: true };
}

/** Programa una jugada como una secuencia temporizada de PRESS/RELEASE. */
function enqueuePulses(timings, totalMs) {
  const bad = morse.checkTimings(timings);
  if (bad) return { ok: false, error: 'pattern_invalid', message: `Secuencia de pulsos no válida: ${bad}.` };
  const policy = session.settings.queue_policy;
  if (policy === 'queue' && dm.pulses.length >= cfg.max_queue)
    return { ok: false, error: 'queue_full', message: `Hay ${dm.pulses.length} jugadas en cola (máximo ${cfg.max_queue}). Espera o cancela la cola.` };
  if (policy === 'replace') cancelPulseQueue();
  const id = dm.pulses.newId();
  const t = dm.pulses.add(id, timings);
  dm.lastPulseSequence = { timings, total_ms: totalMs };
  return { ok: true, id, start_in_ms: t.startInMs, mode: policy };
}

function encodeError(e) {
  if (e instanceof morse.MorseError) {
    const tooLong = /máx\./.test(e.message);
    return { ok: false, error: tooLong ? 'pattern_too_long' : 'encode_error', message: `${e.message}.` };
  }
  throw e;
}

function handleSelect(ws, m) {
  const ack = (o) => send(ws, 'ACK', { ref: 'SELECT', req: m.req, ...o });
  const v = session.validate(m.from, m.to, m.promotion, session.playerColor);
  if (!v.ok) return ack(v);
  let enc;
  try {
    enc = encodeMove(v.move);
  } catch (e) {
    return ack(encodeError(e));
  }
  const rdy = receiverReady();
  ack({
    ok: true,
    from: v.move.from,
    to: v.move.to,
    promotion: v.move.promotion && v.move.promotion !== 'q' ? v.move.promotion : null,
    pattern: enc.pattern,
    mode: enc.mode,
    unit_ms: enc.T,
    total_ms: enc.total_ms,
    pulses: enc.pulses,
    receiver_ready: rdy.ok,
    receiver_message: rdy.ok ? null : rdy.message,
  });
}

/** Respuesta automática del rival tras un movimiento propio. */
function autoReply() {
  const mode = session.settings.auto_reply;
  if (mode === 'off') return null;
  if (session.game.status().over || session.game.turn() !== session.rivalColor) return null;
  const v = mode === 'random' ? session.randomRivalMove() : session.nextSequenceMove();
  if (!v.ok) return { ok: false, error: v.error, message: v.message };
  const rec = session.apply(v.move, 'rival');
  if (mode === 'sequence') session.advanceSequence();
  return { ok: true, move: rec };
}

function handleSendMove(ws, m) {
  const ack = (o) => send(ws, 'ACK', { ref: 'SEND_MOVE', req: m.req, ...o });
  const v = session.validate(m.from, m.to, m.promotion, session.playerColor);
  if (!v.ok) return ack(v);
  if (dm.manualPressed) return ack({ ok: false, error: 'busy_pressed', message: 'Suelta el botón Vibrar antes de enviar una jugada.' });
  let enc;
  try {
    enc = encodeMove(v.move);
  } catch (e) {
    return ack(encodeError(e));
  }
  const rdy = receiverReady();
  let sent = null;
  let warning = null;
  if (rdy.ok) {
    sent = enqueuePulses(enc.timings, enc.total_ms);
    if (!sent.ok) return ack(sent); // cola llena, etc.: la jugada NO se aplica
  } else if (session.settings.allow_without_receiver) {
    warning = rdy.message;
  } else {
    return ack(rdy); // sin receptor: ni se envía ni se aplica
  }
  const rec = session.apply(v.move, 'me');
  const reply = autoReply();
  ack({
    ok: true,
    sent: !!sent,
    warning,
    id: sent ? sent.id : null,
    start_in_ms: sent ? sent.start_in_ms : 0,
    queue_mode: sent ? sent.mode : null,
    move: { from: rec.from, to: rec.to, promotion: v.move.promotion && v.move.promotion !== 'q' ? v.move.promotion : null },
    pattern: enc.pattern,
    timings: enc.timings,
    total_ms: enc.total_ms,
    auto_reply: reply,
  });
  broadcastGame();
  broadcastStatus();
}

function handleRepeat(ws, m) {
  const ack = (o) => send(ws, 'ACK', { ref: 'REPEAT_LAST', req: m.req, ...o });
  if (!dm.lastPulseSequence) return ack({ ok: false, error: 'no_last', message: 'Todavía no se ha enviado ninguna jugada.' });
  if (dm.manualPressed) return ack({ ok: false, error: 'busy_pressed', message: 'Suelta el botón Vibrar antes de repetir.' });
  const rdy = receiverReady();
  if (!rdy.ok) return ack(rdy);
  const sent = enqueuePulses(dm.lastPulseSequence.timings, dm.lastPulseSequence.total_ms);
  if (!sent.ok) return ack(sent);
  broadcastStatus();
  ack({ ok: true, sent: true, id: sent.id, start_in_ms: sent.start_in_ms, timings: dm.lastPulseSequence.timings, total_ms: dm.lastPulseSequence.total_ms });
}

function handleEnemy(ws, m) {
  const ack = (o) => send(ws, 'ACK', { ref: 'EMULATE_ENEMY', req: m.req, action: m.action, ...o });
  let v;
  let seq = false;
  switch (m.action) {
    case 'move':
      v = session.validate(m.from, m.to, m.promotion, session.rivalColor);
      break;
    case 'random':
      v = session.randomRivalMove();
      break;
    case 'next':
      v = session.nextSequenceMove();
      seq = true;
      break;
    case 'skip':
      if (!session.peekSequence()) return ack({ ok: false, error: 'sequence_end', message: 'No quedan jugadas en la secuencia.' });
      session.advanceSequence();
      broadcastGame();
      return ack({ ok: true, sequence: session.state().sequence });
    case 'clear':
      session.clearSequence();
      broadcastGame();
      return ack({ ok: true, sequence: session.state().sequence });
    case 'load': {
      const r = session.loadSequence({ moves: m.moves, pgn: m.pgn });
      if (!r.ok) return ack(r);
      broadcastGame();
      return ack({ ok: true, total: r.total, sequence: session.state().sequence });
    }
    default:
      return ack({ ok: false, error: 'bad_request', message: 'Acción desconocida.' });
  }
  if (!v.ok) return ack(v);
  // Movimiento del rival: se aplica y se muestra, pero NUNCA se codifica ni se envía al Android.
  const rec = session.apply(v.move, 'rival');
  if (seq) session.advanceSequence();
  ack({ ok: true, move: rec, sequence: session.state().sequence });
  broadcastGame();
}

function handleNewGame(ws, m) {
  cancelPulseQueue('nueva partida');
  session.newGame(m.color);
  const reply = autoReply(); // si el jugador es negro y hay respuesta automática, mueven las blancas primero
  send(ws, 'ACK', { ref: 'NEW_GAME', req: m.req, ok: true, color: m.color, auto_reply: reply });
  broadcastGame();
}

function handleSettings(ws, m) {
  const patch = {};
  for (const k of ['mode', 'unit_ms', 'queue_policy', 'group_pulses', 'auto_reply', 'allow_without_receiver']) if (m[k] !== undefined) patch[k] = m[k];
  session.updateSettings(patch);
  send(ws, 'ACK', { ref: 'SETTINGS', req: m.req, ok: true, settings: session.settings });
  broadcastStatus();
}

wss.on('connection', (ws) => {
  // Si no se identifica en 5 s, se cierra.
  const authTimer = setTimeout(() => {
    if (!ws.meta.authed) ws.close(4000, 'auth_timeout');
  }, 5000);

  ws.on('message', (raw) => {
    // Límite original de 1024 bytes para todos salvo el transmisor local ya autenticado.
    if (raw.length > MAX_PEER_BYTES && !(ws.meta.authed && ws.meta.role === 'transmitter')) return ws.close(1009, 'too_big');

    const r = proto.parseDetailed(raw);
    if (!r.ok) {
      // Un comando de ajedrez mal formado, del transmisor autenticado, recibe un ACK de error; el resto se ignora.
      if (ws.meta.authed && ws.meta.role === 'transmitter' && r.type && r.type !== 'CONNECT' && proto.ALLOWED.transmitter.has(r.type)) {
        send(ws, 'ACK', { ref: r.type, req: r.req, ok: false, error: 'bad_request', message: `Mensaje ${r.type} no válido (${r.error}).` });
      }
      return;
    }
    const m = r.msg;

    if (!ws.meta.authed) {
      if (m.type !== 'CONNECT') return ws.close(4003, 'connect_required');
      return handleConnect(ws, m);
    }

    if (ws.meta.role === 'receiver') {
      dm.receiver.lastSeen = Date.now();
      if (m.type === 'HEARTBEAT') return send(ws, 'HEARTBEAT', { device_id: 'server', timestamp: Date.now() });
      if (m.type === 'DISCONNECT') return ws.close(1000, 'bye');
      return; // el receptor no puede enviar PRESS/RELEASE ni comandos de ajedrez
    }

    // transmisor
    if (!proto.ALLOWED.transmitter.has(m.type)) return;
    dm.lastTxSeen = Date.now();
    switch (m.type) {
      case 'PRESS':
        if (dm.pulses.length) cancelPulseQueue('pulsación manual');
        dm.manualPressed = true;
        press();
        break;
      case 'RELEASE':
        dm.manualPressed = false;
        release();
        break;
      case 'HEARTBEAT':
        send(ws, 'HEARTBEAT', { device_id: 'server', timestamp: Date.now() });
        break;
      case 'DISCONNECT':
        ws.close(1000, 'bye');
        break;
      case 'NEW_GAME':
        handleNewGame(ws, m);
        break;
      case 'SELECT':
        handleSelect(ws, m);
        break;
      case 'SEND_MOVE':
        handleSendMove(ws, m);
        break;
      case 'REPEAT_LAST':
        handleRepeat(ws, m);
        break;
      case 'EMULATE_ENEMY':
        handleEnemy(ws, m);
        break;
      case 'SETTINGS':
        handleSettings(ws, m);
        break;
      case 'CANCEL':
        cancelPulseQueue('cancelación del usuario');
        send(ws, 'ACK', { ref: 'CANCEL', req: m.req, ok: true });
        break;
    }
  });

  ws.on('close', () => {
    clearTimeout(authTimer);
    if (ws.meta.role === 'receiver') dropReceiver(ws, 'cierre');
    if (ws.meta.role === 'transmitter' && dm.transmitters.delete(ws)) {
      if (dm.transmitters.size === 0) {
        release('transmisor desconectado');
        cancelPulseQueue('transmisor desconectado');
      }
    }
  });
  ws.on('error', () => { });
});

function handleConnect(ws, m) {
  const ip = ws.meta.ip;

  if (m.role === 'transmitter') {
    // La interfaz de transmisión solo es válida desde este mismo PC y desde nuestra página.
    const originOk =
      !ws.meta.origin ||
      ws.meta.origin === `http://localhost:${PORT}` ||
      ws.meta.origin === `http://127.0.0.1:${PORT}`;
    if (!isLoopback(ip) || !originOk) {
      send(ws, 'CONNECT', { ok: false, error: 'forbidden' });
      return ws.close(4003, 'forbidden');
    }
    ws.meta.role = 'transmitter';
    ws.meta.authed = true;
    ws.meta.id = m.device_id || 'pc_ui';
    dm.transmitters.add(ws);
    dm.lastTxSeen = Date.now();
    send(ws, 'CONNECT', { ok: true, role: 'transmitter' });
    send(ws, 'STATUS', statusPayload());
    send(ws, 'GAME_STATE', session.state());
    return;
  }

  // receptor Android
  if (limiter.blocked(ip)) {
    send(ws, 'CONNECT', { ok: false, error: 'too_many_attempts' });
    return ws.close(4029, 'too_many_attempts');
  }
  if (!m.code || !safeEqual(m.code, cfg.pairing_code)) {
    limiter.fail(ip);
    console.log(`[receptor] código incorrecto desde ${ip}`);
    send(ws, 'CONNECT', { ok: false, error: 'bad_code' });
    return ws.close(4001, 'bad_code');
  }
  limiter.ok(ip);

  // Solo un receptor: el nuevo reemplaza al anterior (p. ej. conexión zombi tras cambio de red).
  if (dm.receiver && dm.receiver.ws !== ws) {
    const old = dm.receiver.ws;
    if (dm.pressed) send(old, 'RELEASE', { device_id: dm.receiver.id, timestamp: Date.now(), seq: dm.nextSeq() });
    dm.receiver = null;
    dm.pulses.clear();
    dm.pressed = false;
    dm.manualPressed = false;
    old.close(4002, 'replaced');
  }
  ws.meta.role = 'receiver';
  ws.meta.authed = true;
  ws.meta.id = m.device_id || 'android_01';
  dm.receiver = { ws, id: ws.meta.id, lastSeen: Date.now(), ip };
  dm.pulses.clear();
  dm.pressed = false;
  dm.manualPressed = false;
  console.log(`[receptor] conectado: ${ws.meta.id} (${ip})`);
  send(ws, 'CONNECT', { ok: true, role: 'receiver', device_id: ws.meta.id });
  broadcastStatus();
}

// ---------- Temporizadores de seguridad ----------
setInterval(() => {
  const now = Date.now();
  if (dm.pressed) {
    if (now - dm.pressStart > cfg.max_press_ms) release('máximo de pulsación');
    else if (now - dm.lastTxSeen > cfg.transmitter_timeout_ms) release('transmisor sin señal');
  }
  // Si el transmisor se queda sin dar señales, se cancela todo lo pendiente.
  if (dm.pulses.length && now - dm.lastTxSeen > cfg.transmitter_timeout_ms) cancelPulseQueue('transmisor sin señal');
}, 250);

setInterval(() => {
  // Heartbeat hacia el receptor (le permite detectar caídas) y detección de receptor muerto.
  if (dm.receiver) {
    if (Date.now() - dm.receiver.lastSeen > cfg.receiver_timeout_ms) {
      const ws = dm.receiver.ws;
      dropReceiver(ws, 'timeout');
      ws.terminate();
    } else {
      send(dm.receiver.ws, 'HEARTBEAT', { device_id: 'server', timestamp: Date.now() });
    }
  }
}, 1000);

// ---------- Arranque ----------
// Escucha en la red local (0.0.0.0); no se configura nada hacia Internet.
httpServer.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`El puerto ${PORT} ya está en uso. ¿Ya hay un MorseVibe abierto?`);
  else console.error(e);
  process.exit(1);
});

httpServer.listen(PORT, '0.0.0.0', () => {
  const url = `http://localhost:${PORT}`;
  console.log('MorseVibe Server iniciado');
  console.log(`  Interfaz:  ${url}   (ajedrez: ${url}/chess.html)`);
  for (const ip of localIPs()) console.log(`  Android -> IP ${ip}  puerto ${PORT}`);
  console.log(`  Código de vinculación: ${cfg.pairing_code}`);
  if (cfg.open_browser) {
    const cmd =
      process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
    exec(cmd, () => { });
  }
});

function shutdown() {
  release('apagado');
  cancelPulseQueue('apagado');
  setTimeout(() => process.exit(0), 100);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
