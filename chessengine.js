'use strict';
// Motor de reglas de ajedrez propio (sin dependencias).
// Implementa: movimiento de todas las piezas, enroque, captura al paso, coronación,
// jaque, mate, ahogado, material insuficiente, triple repetición y regla de 50 movimientos.
// Verificado con perft (test/engine.test.js). Ver game.js para la API de alto nivel.

const FILES = 'abcdefgh';
const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const sqName = (i) => FILES[i & 7] + ((i >> 3) + 1);
const sqIndex = (s) => s.charCodeAt(0) - 97 + (s.charCodeAt(1) - 49) * 8;
const isSquare = (s) => typeof s === 'string' && /^[a-h][1-8]$/.test(s);
const isWhitePiece = (p) => p < 'a'; // mayúscula = blancas
const colorOf = (p) => (isWhitePiece(p) ? 'w' : 'b');

const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const KING = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const ROOK_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const BISHOP_DIRS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

class Position {
  constructor() {
    this.board = new Array(64).fill(null);
    this.turn = 'w';
    this.castle = { K: false, Q: false, k: false, q: false };
    this.ep = -1; // casilla "al paso" (destino del peón que captura) o -1
    this.half = 0;
    this.full = 1;
  }
  clone() {
    const p = new Position();
    p.board = this.board.slice();
    p.turn = this.turn;
    p.castle = { ...this.castle };
    p.ep = this.ep;
    p.half = this.half;
    p.full = this.full;
    return p;
  }
}

function fromFen(fen) {
  const parts = String(fen).trim().split(/\s+/);
  if (parts.length < 4) throw new Error('FEN inválido');
  const p = new Position();
  const rows = parts[0].split('/');
  if (rows.length !== 8) throw new Error('FEN inválido: filas');
  for (let r = 0; r < 8; r++) {
    let f = 0;
    for (const ch of rows[7 - r]) {
      if (/[1-8]/.test(ch)) f += Number(ch);
      else if (/[pnbrqkPNBRQK]/.test(ch)) {
        if (f > 7) throw new Error('FEN inválido: fila larga');
        p.board[r * 8 + f++] = ch;
      } else throw new Error('FEN inválido: carácter');
    }
    if (f !== 8) throw new Error('FEN inválido: fila incompleta');
  }
  if (parts[1] !== 'w' && parts[1] !== 'b') throw new Error('FEN inválido: turno');
  p.turn = parts[1];
  for (const c of parts[2] === '-' ? '' : parts[2]) {
    if (!(c in p.castle)) throw new Error('FEN inválido: enroque');
    p.castle[c] = true;
  }
  p.ep = parts[3] === '-' ? -1 : isSquare(parts[3]) ? sqIndex(parts[3]) : -2;
  if (p.ep === -2) throw new Error('FEN inválido: al paso');
  p.half = parts[4] !== undefined ? Number(parts[4]) | 0 : 0;
  p.full = parts[5] !== undefined ? Number(parts[5]) | 0 || 1 : 1;
  const wk = p.board.filter((x) => x === 'K').length;
  const bk = p.board.filter((x) => x === 'k').length;
  if (wk !== 1 || bk !== 1) throw new Error('FEN inválido: reyes');
  return p;
}

function toFen(p, epOverride) {
  const rows = [];
  for (let r = 7; r >= 0; r--) {
    let s = '';
    let empty = 0;
    for (let f = 0; f < 8; f++) {
      const pc = p.board[r * 8 + f];
      if (!pc) empty++;
      else {
        if (empty) s += empty;
        empty = 0;
        s += pc;
      }
    }
    if (empty) s += empty;
    rows.push(s);
  }
  const c = ['K', 'Q', 'k', 'q'].filter((k) => p.castle[k]).join('') || '-';
  const ep = epOverride !== undefined ? epOverride : p.ep;
  return `${rows.join('/')} ${p.turn} ${c} ${ep >= 0 ? sqName(ep) : '-'} ${p.half} ${p.full}`;
}

function attacked(p, sq, by) {
  const f = sq & 7;
  const r = sq >> 3;
  const b = p.board;
  // peones
  const pr = by === 'w' ? r - 1 : r + 1;
  if (pr >= 0 && pr < 8) {
    const pawn = by === 'w' ? 'P' : 'p';
    if (f > 0 && b[pr * 8 + f - 1] === pawn) return true;
    if (f < 7 && b[pr * 8 + f + 1] === pawn) return true;
  }
  const kn = by === 'w' ? 'N' : 'n';
  for (const [df, dr] of KNIGHT) {
    const nf = f + df;
    const nr = r + dr;
    if (nf >= 0 && nf < 8 && nr >= 0 && nr < 8 && b[nr * 8 + nf] === kn) return true;
  }
  const ki = by === 'w' ? 'K' : 'k';
  for (const [df, dr] of KING) {
    const nf = f + df;
    const nr = r + dr;
    if (nf >= 0 && nf < 8 && nr >= 0 && nr < 8 && b[nr * 8 + nf] === ki) return true;
  }
  const q = by === 'w' ? 'Q' : 'q';
  const ro = by === 'w' ? 'R' : 'r';
  const bi = by === 'w' ? 'B' : 'b';
  for (const [df, dr] of ROOK_DIRS) {
    let nf = f + df;
    let nr = r + dr;
    while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
      const pc = b[nr * 8 + nf];
      if (pc) {
        if (pc === ro || pc === q) return true;
        break;
      }
      nf += df;
      nr += dr;
    }
  }
  for (const [df, dr] of BISHOP_DIRS) {
    let nf = f + df;
    let nr = r + dr;
    while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
      const pc = b[nr * 8 + nf];
      if (pc) {
        if (pc === bi || pc === q) return true;
        break;
      }
      nf += df;
      nr += dr;
    }
  }
  return false;
}

const kingSquare = (p, color) => p.board.indexOf(color === 'w' ? 'K' : 'k');
const inCheck = (p, color = p.turn) => attacked(p, kingSquare(p, color), color === 'w' ? 'b' : 'w');

/** Movimientos pseudo-legales (pueden dejar al rey en jaque). */
function pseudoMoves(p) {
  const out = [];
  const us = p.turn;
  const them = us === 'w' ? 'b' : 'w';
  const b = p.board;
  const add = (from, to, piece, flags, promotion) => {
    out.push({ from, to, piece, captured: b[to] || null, flags, promotion });
  };
  for (let from = 0; from < 64; from++) {
    const pc = b[from];
    if (!pc || colorOf(pc) !== us) continue;
    const f = from & 7;
    const r = from >> 3;
    const t = pc.toLowerCase();
    if (t === 'p') {
      const dir = us === 'w' ? 1 : -1;
      const startRank = us === 'w' ? 1 : 6;
      const lastRank = us === 'w' ? 7 : 0;
      const nr = r + dir;
      if (nr < 0 || nr > 7) continue;
      const pushPromo = (to, flags) => {
        if (nr === lastRank) for (const pr of ['q', 'r', 'b', 'n']) add(from, to, pc, flags + 'p', pr);
        else add(from, to, pc, flags);
      };
      if (!b[nr * 8 + f]) {
        pushPromo(nr * 8 + f, 'n');
        if (r === startRank && !b[(r + 2 * dir) * 8 + f]) add(from, (r + 2 * dir) * 8 + f, pc, 'b');
      }
      for (const df of [-1, 1]) {
        const nf = f + df;
        if (nf < 0 || nf > 7) continue;
        const to = nr * 8 + nf;
        const tp = b[to];
        if (tp && colorOf(tp) === them) pushPromo(to, 'c');
        else if (!tp && to === p.ep) add(from, to, pc, 'e');
      }
    } else if (t === 'n' || t === 'k') {
      for (const [df, dr] of t === 'n' ? KNIGHT : KING) {
        const nf = f + df;
        const nr = r + dr;
        if (nf < 0 || nf > 7 || nr < 0 || nr > 7) continue;
        const tp = b[nr * 8 + nf];
        if (!tp) add(from, nr * 8 + nf, pc, 'n');
        else if (colorOf(tp) === them) add(from, nr * 8 + nf, pc, 'c');
      }
      if (t === 'k') {
        const home = us === 'w' ? 0 : 56;
        if (from === home + 4 && !attacked(p, from, them)) {
          const K = us === 'w' ? 'K' : 'k';
          const Q = us === 'w' ? 'Q' : 'q';
          const rook = us === 'w' ? 'R' : 'r';
          if (
            p.castle[K] &&
            b[home + 7] === rook &&
            !b[home + 5] &&
            !b[home + 6] &&
            !attacked(p, home + 5, them) &&
            !attacked(p, home + 6, them)
          )
            add(from, home + 6, pc, 'k');
          if (
            p.castle[Q] &&
            b[home] === rook &&
            !b[home + 1] &&
            !b[home + 2] &&
            !b[home + 3] &&
            !attacked(p, home + 3, them) &&
            !attacked(p, home + 2, them)
          )
            add(from, home + 2, pc, 'q');
        }
      }
    } else {
      const dirs = t === 'r' ? ROOK_DIRS : t === 'b' ? BISHOP_DIRS : ROOK_DIRS.concat(BISHOP_DIRS);
      for (const [df, dr] of dirs) {
        let nf = f + df;
        let nr = r + dr;
        while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
          const tp = b[nr * 8 + nf];
          if (!tp) add(from, nr * 8 + nf, pc, 'n');
          else {
            if (colorOf(tp) === them) add(from, nr * 8 + nf, pc, 'c');
            break;
          }
          nf += df;
          nr += dr;
        }
      }
    }
  }
  return out;
}

/** Aplica un movimiento (ya generado) y devuelve la nueva posición. */
function applyMove(p, mv) {
  const n = p.clone();
  const us = p.turn;
  const piece = n.board[mv.from];
  n.board[mv.from] = null;
  if (mv.flags.includes('e')) n.board[mv.to + (us === 'w' ? -8 : 8)] = null;
  n.board[mv.to] = mv.promotion ? (us === 'w' ? mv.promotion.toUpperCase() : mv.promotion) : piece;
  if (mv.flags.includes('k')) {
    n.board[mv.to - 1] = n.board[mv.to + 1];
    n.board[mv.to + 1] = null;
  } else if (mv.flags.includes('q')) {
    n.board[mv.to + 1] = n.board[mv.to - 2];
    n.board[mv.to - 2] = null;
  }
  if (piece === 'K') n.castle.K = n.castle.Q = false;
  if (piece === 'k') n.castle.k = n.castle.q = false;
  for (const s of [mv.from, mv.to]) {
    if (s === 0) n.castle.Q = false;
    else if (s === 7) n.castle.K = false;
    else if (s === 56) n.castle.q = false;
    else if (s === 63) n.castle.k = false;
  }
  n.ep = mv.flags.includes('b') ? (mv.from + mv.to) >> 1 : -1;
  n.half = piece.toLowerCase() === 'p' || mv.captured ? 0 : p.half + 1;
  if (us === 'b') n.full = p.full + 1;
  n.turn = us === 'w' ? 'b' : 'w';
  return n;
}

function legalMoves(p) {
  const us = p.turn;
  const them = us === 'w' ? 'b' : 'w';
  const res = [];
  for (const mv of pseudoMoves(p)) {
    const n = applyMove(p, mv);
    if (!attacked(n, kingSquare(n, us), them)) res.push(mv);
  }
  return res;
}

function perft(p, depth) {
  if (depth === 0) return 1;
  const moves = legalMoves(p);
  if (depth === 1) return moves.length;
  let total = 0;
  for (const mv of moves) total += perft(applyMove(p, mv), depth - 1);
  return total;
}

module.exports = {
  FILES,
  START_FEN,
  Position,
  fromFen,
  toFen,
  sqName,
  sqIndex,
  isSquare,
  colorOf,
  attacked,
  inCheck,
  kingSquare,
  pseudoMoves,
  applyMove,
  legalMoves,
  perft,
};
