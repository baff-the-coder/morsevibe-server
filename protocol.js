'use strict';
// Protocolo MorseVibe (JSON sobre WebSocket). Ver docs/PROTOCOL.md

// Tipos que el servidor acepta de un cliente.
const TYPES = new Set([
  // originales
  'CONNECT', 'PRESS', 'RELEASE', 'HEARTBEAT', 'DISCONNECT',
  // transmisor -> servidor (ajedrez y edición)
  'NEW_GAME', 'SELECT', 'SEND_MOVE', 'SILENT_MOVE', 'UNDO_MOVE', 'PULSE_MOVE', 'EMULATE_ENEMY', 'SETTINGS', 'CANCEL', 'REPEAT_LAST',
]);
// Tipos que solo envía el servidor (se documentan y validan al construirlos).
const OUTGOING = new Set(['CONNECT', 'PRESS', 'RELEASE', 'PATTERN', 'CANCEL', 'HEARTBEAT', 'STATUS', 'GAME_STATE', 'ACK']);

const ROLES = new Set(['receiver', 'transmitter']);
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
const SQUARE_RE = /^[a-h][1-8]$/;
const REQ_RE = /^[A-Za-z0-9_-]{1,32}$/;
const COORD_MOVE_RE = /^[a-h][1-8][-:]?[a-h][1-8][qrbnQRBN]?$/;

const MODES = ['standard', 'binary', 'hybrid'];
const POLICIES = ['queue', 'replace'];
const AUTO_REPLY = ['off', 'random', 'sequence'];
const ENEMY_ACTIONS = ['move', 'random', 'load', 'next', 'skip', 'clear'];
const MAX_PGN_CHARS = 12000;
const MAX_SEQ_MOVES = 300;

/** Mensajes por rol (lo que cada cliente autenticado puede enviar). */
const ALLOWED = {
  receiver: new Set(['HEARTBEAT', 'DISCONNECT']),
  transmitter: new Set([
    'HEARTBEAT', 'DISCONNECT', 'PRESS', 'RELEASE',
    'NEW_GAME', 'SELECT', 'SEND_MOVE', 'SILENT_MOVE', 'UNDO_MOVE', 'PULSE_MOVE', 'EMULATE_ENEMY', 'SETTINGS', 'CANCEL', 'REPEAT_LAST',
  ]),
};

const isSquare = (s) => typeof s === 'string' && SQUARE_RE.test(s);
const fail = (reason) => ({ ok: false, error: reason });

function normPromotion(p) {
  if (p === undefined || p === null) return { ok: true, value: undefined };
  if (typeof p !== 'string' || !/^[qrbnQRBN]$/.test(p)) return { ok: false };
  return { ok: true, value: p.toLowerCase() };
}

function normColor(c) {
  if (c === 'white' || c === 'w' || c === 'blancas') return 'white';
  if (c === 'black' || c === 'b' || c === 'negras') return 'black';
  return null;
}

/** Validadores específicos por tipo. Devuelven {ok, msg} o {ok:false, error}. */
const VALIDATORS = {
  CONNECT(m) {
    if (!ROLES.has(m.role)) return fail('role');
    if (m.code !== undefined && typeof m.code !== 'string') return fail('code');
    if (m.token !== undefined && typeof m.token !== 'string') return fail('token');
    if (m.tx_key !== undefined && typeof m.tx_key !== 'string') return fail('tx_key');
    if (m.caps !== undefined) {
      // se sanea: lo que no sea una lista de etiquetas válidas se descarta, sin rechazar la conexión
      m.caps = Array.isArray(m.caps)
        ? m.caps.filter((c) => typeof c === 'string' && /^[a-z_]{1,16}$/.test(c)).slice(0, 8)
        : [];
    }
    return { ok: true, msg: m };
  },
  NEW_GAME(m) {
    const color = normColor(m.color);
    if (!color) return fail('color');
    return { ok: true, msg: { ...m, color } };
  },
  SELECT(m) {
    if (!isSquare(m.from) || !isSquare(m.to)) return fail('squares');
    const p = normPromotion(m.promotion);
    if (!p.ok) return fail('promotion');
    return { ok: true, msg: { ...m, promotion: p.value } };
  },
  EMULATE_ENEMY(m) {
    if (!ENEMY_ACTIONS.includes(m.action)) return fail('action');
    if (m.action === 'move') {
      if (!isSquare(m.from) || !isSquare(m.to)) return fail('squares');
      const p = normPromotion(m.promotion);
      if (!p.ok) return fail('promotion');
      return { ok: true, msg: { ...m, promotion: p.value } };
    }
    if (m.action === 'load') {
      const hasMoves = m.moves !== undefined;
      const hasPgn = m.pgn !== undefined;
      if (hasMoves === hasPgn) return fail('load_needs_moves_or_pgn');
      if (hasMoves) {
        if (!Array.isArray(m.moves) || m.moves.length < 1 || m.moves.length > MAX_SEQ_MOVES) return fail('moves');
        if (!m.moves.every((x) => typeof x === 'string' && COORD_MOVE_RE.test(x.replace(/\s+/g, '')))) return fail('moves_format');
      } else if (typeof m.pgn !== 'string' || m.pgn.length < 1 || m.pgn.length > MAX_PGN_CHARS) return fail('pgn');
    }
    return { ok: true, msg: m };
  },
  SETTINGS(m) {
    const out = { ...m };
    const keys = ['mode', 'unit_ms', 'queue_policy', 'group_pulses', 'auto_reply', 'allow_without_receiver'];
    let any = false;
    for (const k of keys) {
      if (m[k] === undefined) continue;
      any = true;
      if (k === 'mode' && !MODES.includes(m.mode)) return fail('mode');
      if (k === 'unit_ms' && !(Number.isInteger(m.unit_ms) && m.unit_ms >= 80 && m.unit_ms <= 300)) return fail('unit_ms');
      if (k === 'queue_policy' && !POLICIES.includes(m.queue_policy)) return fail('queue_policy');
      if (k === 'group_pulses' && typeof m.group_pulses !== 'boolean') return fail('group_pulses');
      if (k === 'auto_reply' && !AUTO_REPLY.includes(m.auto_reply)) return fail('auto_reply');
      if (k === 'allow_without_receiver' && typeof m.allow_without_receiver !== 'boolean') return fail('allow_without_receiver');
    }
    if (!any) return fail('empty');
    return { ok: true, msg: out };
  },
};
VALIDATORS.SEND_MOVE = VALIDATORS.SELECT;
VALIDATORS.SILENT_MOVE = VALIDATORS.SELECT;
VALIDATORS.PULSE_MOVE = VALIDATORS.SELECT;

/** Parsea y valida un mensaje entrante. { ok, msg } o { ok:false, error, type? }. */
function parseDetailed(raw) {
  let m;
  try {
    m = JSON.parse(raw.toString());
  } catch {
    return fail('json');
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return fail('object');
  if (!TYPES.has(m.type)) return fail('type');
  const type = m.type;
  const reqOk = m.req === undefined || (typeof m.req === 'number' ? Number.isInteger(m.req) && m.req >= 0 : typeof m.req === 'string' && REQ_RE.test(m.req));
  const req = reqOk ? m.req : undefined; // se devuelve en los ACK de error para que el cliente los asocie
  if (m.device_id !== undefined && !DEVICE_ID_RE.test(String(m.device_id))) return { ...fail('device_id'), type, req };
  if (!reqOk) return { ...fail('req'), type };
  const v = VALIDATORS[type];
  if (v) {
    const r = v(m);
    if (!r.ok) return { ...r, type, req };
    return r;
  }
  return { ok: true, msg: m };
}

/** Compatibilidad con la API original: objeto o null si es inválido. */
function parse(raw) {
  const r = parseDetailed(raw);
  return r.ok ? r.msg : null;
}

/** Serializa un mensaje saliente. */
function build(type, fields = {}) {
  return JSON.stringify({ type, ...fields });
}

/**
 * Comprueba la forma de un GAME_STATE saliente (la usan las pruebas y es el contrato con la interfaz).
 * Devuelve null si es válido o el motivo.
 */
function checkGameState(g) {
  if (!g || g.type !== 'GAME_STATE') return 'type';
  if (typeof g.fen !== 'string' || g.fen.split(' ').length !== 6) return 'fen';
  if (g.turn !== 'w' && g.turn !== 'b') return 'turn';
  if (g.player_color !== 'w' && g.player_color !== 'b') return 'player_color';
  const s = g.status;
  if (!s || typeof s.over !== 'boolean' || typeof s.check !== 'boolean' || typeof s.text !== 'string') return 'status';
  if (g.last_move !== null) {
    const l = g.last_move;
    if (!l || !isSquare(l.from) || !isSquare(l.to) || (l.by !== 'me' && l.by !== 'rival')) return 'last_move';
  }
  if (!Array.isArray(g.moves)) return 'moves';
  if (!g.legal || typeof g.legal !== 'object') return 'legal';
  return null;
}

module.exports = {
  TYPES,
  OUTGOING,
  ROLES,
  ALLOWED,
  MODES,
  POLICIES,
  AUTO_REPLY,
  ENEMY_ACTIONS,
  parse,
  parseDetailed,
  build,
  checkGameState,
  isSquare,
};
