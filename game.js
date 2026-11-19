'use strict';
// Partida de ajedrez: API de alto nivel sobre chessengine.js.
// Si algún día se prefiere chess.js, basta con reimplementar esta clase (la usa session.js).

const E = require('./chessengine');

const PIECE_NAMES = { p: 'peón', n: 'caballo', b: 'alfil', r: 'torre', q: 'dama', k: 'rey' };
const SIDE_ES = { w: 'blancas', b: 'negras' };

class Game {
  constructor(fen = E.START_FEN) {
    this.pos = E.fromFen(fen);
    this.initialFen = fen;
    this.history = []; // { from, to, promotion, piece, captured, flags, color }
    this.keys = [this._key(this.pos)];
    this._legal = null;
  }

  turn() {
    return this.pos.turn;
  }

  /** Pieza en la casilla ('P', 'n', ...) o null. */
  get(square) {
    return this.pos.board[E.sqIndex(square)] || null;
  }

  _epCapturable(pos) {
    if (pos.ep < 0) return false;
    return E.legalMoves(pos).some((m) => m.flags.includes('e'));
  }

  _key(pos) {
    const ep = this._epCapturable(pos) ? pos.ep : -1;
    return E.toFen(pos, ep).split(' ').slice(0, 4).join(' ');
  }

  fen() {
    const ep = this._epCapturable(this.pos) ? this.pos.ep : -1;
    return E.toFen(this.pos, ep);
  }

  legal() {
    if (!this._legal) this._legal = E.legalMoves(this.pos);
    return this._legal;
  }

  /** Movimientos legales verbosos (con from/to como nombres de casilla). */
  moves() {
    return this.legal().map((m) => this._verbose(m));
  }

  _verbose(m) {
    return {
      from: E.sqName(m.from),
      to: E.sqName(m.to),
      promotion: m.promotion,
      piece: m.piece,
      captured: m.captured,
      flags: m.flags,
    };
  }

  /** Mapa { origen: [destinos] } del bando que mueve. */
  legalMap() {
    const map = {};
    for (const m of this.legal()) {
      const f = E.sqName(m.from);
      const t = E.sqName(m.to);
      (map[f] = map[f] || []);
      if (!map[f].includes(t)) map[f].push(t);
    }
    return map;
  }

  inCheck() {
    return E.inCheck(this.pos);
  }

  /** Busca el movimiento legal exacto; la coronación por defecto es dama. */
  find(from, to, promotion) {
    if (!E.isSquare(from) || !E.isSquare(to)) return null;
    const cands = this.legal().filter((m) => E.sqName(m.from) === from && E.sqName(m.to) === to);
    if (!cands.length) return null;
    if (cands[0].promotion) return cands.find((m) => m.promotion === (promotion || 'q')) || null;
    if (promotion) return null;
    return cands[0];
  }

  /** Juega un movimiento. Devuelve el movimiento verboso o null si es ilegal. */
  move({ from, to, promotion }) {
    const m = this.find(from, to, promotion);
    if (!m) return null;
    const color = this.pos.turn;
    this.pos = E.applyMove(this.pos, m);
    this._legal = null;
    this.keys.push(this._key(this.pos));
    const v = { ...this._verbose(m), color };
    this.history.push(v);
    return v;
  }

  /** Motivo (en español) por el que from->to no es legal. */
  explain(from, to) {
    if (!E.isSquare(from) || !E.isSquare(to)) return 'Casilla no válida.';
    if (from === to) return 'El origen y el destino son la misma casilla.';
    const piece = this.get(from);
    if (!piece) return `No hay ninguna pieza en ${from}.`;
    const color = E.colorOf(piece);
    if (color !== this.pos.turn) return `La pieza de ${from} es de las ${SIDE_ES[color]} y ahora mueven las ${SIDE_ES[this.pos.turn]}.`;
    const name = PIECE_NAMES[piece.toLowerCase()];
    const target = this.get(to);
    if (target && E.colorOf(target) === color) return `No puedes capturar tu propia pieza en ${to}.`;
    const pseudo = E.pseudoMoves(this.pos).some((m) => E.sqName(m.from) === from && E.sqName(m.to) === to);
    if (pseudo) {
      return E.inCheck(this.pos)
        ? `Ese movimiento de ${name} no quita el jaque a tu rey.`
        : `Ese movimiento de ${name} dejaría a tu rey en jaque.`;
    }
    return `Un ${name} no puede ir de ${from} a ${to}.`;
  }

  _insufficient() {
    const minors = [];
    for (let i = 0; i < 64; i++) {
      const pc = this.pos.board[i];
      if (!pc) continue;
      const t = pc.toLowerCase();
      if (t === 'k') continue;
      if (t === 'p' || t === 'r' || t === 'q') return false;
      minors.push({ t, sq: ((i & 7) + (i >> 3)) & 1 });
    }
    if (minors.length <= 1) return true;
    return minors.every((m) => m.t === 'b' && m.sq === minors[0].sq);
  }

  _repetitions() {
    const cur = this.keys[this.keys.length - 1];
    return this.keys.filter((k) => k === cur).length;
  }

  /** Estado de la partida. */
  status() {
    const turn = this.pos.turn;
    const check = this.inCheck();
    const base = { turn, check, over: false, checkmate: false, stalemate: false, draw: false, reason: null, winner: null, result: '*' };
    const side = SIDE_ES[turn];
    if (!this.legal().length) {
      if (check) {
        const winner = turn === 'w' ? 'b' : 'w';
        return {
          ...base,
          over: true,
          checkmate: true,
          winner,
          result: winner === 'w' ? '1-0' : '0-1',
          reason: 'checkmate',
          text: `Jaque mate: ganan las ${SIDE_ES[winner]}.`,
        };
      }
      return { ...base, over: true, stalemate: true, draw: true, result: '1/2-1/2', reason: 'stalemate', text: 'Tablas por ahogado.' };
    }
    if (this._insufficient())
      return { ...base, over: true, draw: true, result: '1/2-1/2', reason: 'insufficient_material', text: 'Tablas por material insuficiente.' };
    if (this._repetitions() >= 3)
      return { ...base, over: true, draw: true, result: '1/2-1/2', reason: 'threefold_repetition', text: 'Tablas por triple repetición.' };
    if (this.pos.half >= 100)
      return { ...base, over: true, draw: true, result: '1/2-1/2', reason: 'fifty_move_rule', text: 'Tablas por la regla de 50 movimientos.' };
    return { ...base, text: check ? `Jaque a las ${side}.` : `Mueven las ${side}.` };
  }
}

// ---------- SAN / PGN ----------

const RESULT_RE = /^(1-0|0-1|1\/2-1\/2|\*)$/;

/** Resuelve un token SAN contra los movimientos legales. Devuelve {from,to,promotion} o lanza Error. */
function resolveSan(game, token) {
  let s = token.replace(/[!?]+$/g, '').replace(/[+#]+$/g, '').replace(/e\.p\./g, '');
  s = s.replace(/0/g, 'O');
  const legal = game.moves();
  if (/^O-O(-O)?$/.test(s)) {
    const long = s === 'O-O-O';
    const m = legal.find((x) => x.piece.toLowerCase() === 'k' && x.flags.includes(long ? 'q' : 'k'));
    if (!m) throw new Error(`enroque ilegal (${token})`);
    return { from: m.from, to: m.to };
  }
  const re = /^([KQRBN])?([a-h])?([1-8])?x?([a-h][1-8])(?:=?([QRBNqrbn]))?$/.exec(s);
  if (!re) throw new Error(`no entiendo "${token}"`);
  const [, pieceCh, ff, fr, to, promo] = re;
  const type = (pieceCh || 'P').toLowerCase();
  const cands = legal.filter(
    (m) =>
      m.piece.toLowerCase() === type &&
      m.to === to &&
      (!ff || m.from[0] === ff) &&
      (!fr || m.from[1] === fr) &&
      (m.promotion ? m.promotion === (promo || '').toLowerCase() : !promo)
  );
  if (cands.length === 0) throw new Error(`movimiento ilegal (${token})`);
  if (cands.length > 1) throw new Error(`movimiento ambiguo (${token})`);
  return { from: cands[0].from, to: cands[0].to, promotion: cands[0].promotion };
}

/** Quita cabeceras, comentarios, variantes, NAG y números de jugada. */
function pgnTokens(text) {
  let s = String(text);
  s = s.replace(/\r/g, '');
  const fenHeader = /\[\s*FEN\s+"([^"]*)"\s*\]/i.exec(s);
  s = s.replace(/^\s*\[[^\]]*\]\s*$/gm, ' ');
  s = s.replace(/\{[^}]*\}/g, ' ');
  s = s.replace(/;[^\n]*/g, ' ');
  // variantes anidadas
  let depth = 0;
  let out = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0) out += ch;
  }
  out = out.replace(/\$\d+/g, ' ').replace(/\d+\.(\.\.)?/g, ' ');
  const tokens = out.split(/\s+/).filter(Boolean);
  return { tokens, fenHeader: fenHeader ? fenHeader[1] : null };
}

/**
 * Parsea un PGN completo (desde la posición inicial) y devuelve las jugadas en coordenadas.
 * { ok:true, plies:[{from,to,promotion,color}] } | { ok:false, error }
 */
function parsePgn(text) {
  const { tokens, fenHeader } = pgnTokens(text);
  if (fenHeader && fenHeader.split(' ').slice(0, 4).join(' ') !== E.START_FEN.split(' ').slice(0, 4).join(' ')) {
    return { ok: false, error: 'PGN con posición inicial distinta de la estándar: no soportado.' };
  }
  const g = new Game();
  const plies = [];
  for (const tok of tokens) {
    if (RESULT_RE.test(tok)) break;
    const color = g.turn();
    let mv;
    try {
      mv = resolveSan(g, tok);
    } catch (e) {
      return { ok: false, error: `PGN, jugada ${plies.length + 1}: ${e.message}` };
    }
    const done = g.move(mv);
    plies.push({ from: done.from, to: done.to, promotion: done.promotion, color });
  }
  if (!plies.length) return { ok: false, error: 'El PGN no contiene jugadas.' };
  return { ok: true, plies };
}

/** Parsea una lista de movimientos en coordenadas ("e7e5", "e7-e5", "e7 e5", "e7e8q"). */
function parseCoordMove(str) {
  const m = /^([a-h][1-8])[-:]?([a-h][1-8])([qrbn])?$/i.exec(String(str).trim().replace(/\s+/g, ''));
  if (!m) return null;
  return { from: m[1].toLowerCase(), to: m[2].toLowerCase(), promotion: m[3] ? m[3].toLowerCase() : undefined };
}

module.exports = { Game, parsePgn, parseCoordMove, resolveSan, SIDE_ES };
