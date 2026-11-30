'use strict';
// Sesión de partida: el servidor es la única fuente de verdad. Sin red; la usa server.js.
const { Game, parsePgn, parseCoordMove, SIDE_ES } = require('./game');

const other = (c) => (c === 'w' ? 'b' : 'w');

class ChessSession {
  /**
   * @param {object} settings  { mode, unit_ms, queue_policy, group_pulses, auto_reply, allow_without_receiver }
   * @param {function} rng     () => [0,1)
   */
  constructor(settings, rng = Math.random) {
    this.settings = {
      mode: 'binary',
      unit_ms: 150,
      queue_policy: 'queue',
      group_pulses: false,
      auto_reply: 'off',
      allow_without_receiver: false,
      ...settings,
    };
    this.rng = rng;
    this.newGame('white');
  }

  get playerColor() {
    return this._player;
  }
  get rivalColor() {
    return other(this._player);
  }

  newGame(color) {
    this._player = color === 'black' || color === 'b' ? 'b' : 'w';
    this.game = new Game();
    this.moves = []; // { n, color, from, to, promotion, by }
    this.lastMove = null;
    this.sequence = { moves: [], index: 0 };
  }

  updateSettings(patch) {
    for (const k of Object.keys(patch)) if (k in this.settings) this.settings[k] = patch[k];
    return this.settings;
  }

  /** Valida un movimiento de `expected` ('w'|'b') sin aplicarlo. */
  validate(from, to, promotion, expected) {
    const own = expected === this._player;
    const st = this.game.status();
    if (st.over) return { ok: false, error: 'game_over', message: `La partida ha terminado. ${st.text}` };
    if (this.game.turn() !== expected) {
      return own
        ? { ok: false, error: 'not_your_turn', message: `No es tu turno: mueven las ${SIDE_ES[this.game.turn()]}.` }
        : { ok: false, error: 'not_rival_turn', message: `No es el turno del rival: mueven las ${SIDE_ES[this.game.turn()]}.` };
    }
    const piece = this.game.get(from);
    if (!piece) return { ok: false, error: 'no_piece', message: `No hay ninguna pieza en ${from}.` };
    const pieceColor = piece < 'a' ? 'w' : 'b';
    if (pieceColor !== expected) {
      return {
        ok: false,
        error: 'wrong_color',
        message: own
          ? `La pieza de ${from} es del rival (${SIDE_ES[pieceColor]}).`
          : `La pieza de ${from} es tuya; el rival juega con ${SIDE_ES[expected]}.`,
      };
    }
    const found = this.game.find(from, to, promotion);
    if (!found) {
      if (promotion) {
        // coronación pedida en un movimiento legal que no corona
        const plain = this.game.find(from, to);
        if (plain && !plain.promotion) return { ok: false, error: 'bad_promotion', message: 'Ese movimiento no es una coronación.' };
      }
      return { ok: false, error: 'illegal_move', message: `Movimiento ilegal ${from} → ${to}. ${this.game.explain(from, to)}` };
    }
    return {
      ok: true,
      move: { from, to, promotion: found.promotion, piece: found.piece, captured: found.captured, flags: found.flags },
    };
  }

  /** Aplica un movimiento ya validado. */
  apply(mv, by) {
    const color = this.game.turn();
    const done = this.game.move({ from: mv.from, to: mv.to, promotion: mv.promotion });
    if (!done) throw new Error('apply: movimiento no válido (no debería ocurrir tras validate)');
    const rec = { n: this.moves.length + 1, color, from: done.from, to: done.to, promotion: done.promotion, by };
    this.moves.push(rec);
    this.lastMove = rec;
    return rec;
  }

  /** Retrocede una semijugada reconstruyendo el estado desde el inicio para preservar reglas y repeticiones. */
  undo() {
    if (!this.moves.length) {
      return { ok: false, error: 'no_moves', message: 'No hay jugadas para retroceder.' };
    }
    const undone = this.moves.pop();
    const g = new Game();
    for (const m of this.moves) {
      g.move({ from: m.from, to: m.to, promotion: m.promotion });
    }
    this.game = g;
    this.lastMove = this.moves.length ? this.moves[this.moves.length - 1] : null;
    return { ok: true, undone };
  }

  // ---------- Emulación del rival ----------

  randomRivalMove() {
    if (this.game.status().over) return { ok: false, error: 'game_over', message: `La partida ha terminado. ${this.game.status().text}` };
    if (this.game.turn() !== this.rivalColor)
      return { ok: false, error: 'not_rival_turn', message: `No es el turno del rival: mueven las ${SIDE_ES[this.game.turn()]}.` };
    const list = this.game.moves();
    const m = list[Math.floor(this.rng() * list.length)];
    return this.validate(m.from, m.to, m.promotion, this.rivalColor);
  }

  /** Carga una secuencia de jugadas del rival: lista en coordenadas o PGN (se toman las del color rival). */
  loadSequence({ moves, pgn }) {
    const rivalColor = this.rivalColor;
    let list;
    if (pgn !== undefined) {
      const r = parsePgn(pgn);
      if (!r.ok) return { ok: false, error: 'bad_pgn', message: r.error };
      list = r.plies.filter((p) => p.color === rivalColor).map((p) => ({ from: p.from, to: p.to, promotion: p.promotion }));
      if (!list.length) return { ok: false, error: 'bad_pgn', message: `El PGN no tiene jugadas de las ${SIDE_ES[rivalColor]}.` };
    } else {
      list = [];
      for (const [i, s] of moves.entries()) {
        const mv = parseCoordMove(s);
        if (!mv) return { ok: false, error: 'bad_moves', message: `Jugada ${i + 1} no válida: "${s}". Usa el formato e7e5.` };
        list.push(mv);
      }
    }
    this.sequence = { moves: list, index: 0 };
    return { ok: true, total: list.length };
  }

  peekSequence() {
    return this.sequence.moves[this.sequence.index] || null;
  }

  /** Valida (sin aplicar) la siguiente jugada de la secuencia. */
  nextSequenceMove() {
    const mv = this.peekSequence();
    if (!mv) return { ok: false, error: 'sequence_end', message: this.sequence.moves.length ? 'La secuencia ha terminado.' : 'No hay ninguna secuencia cargada.' };
    const v = this.validate(mv.from, mv.to, mv.promotion, this.rivalColor);
    if (!v.ok) return { ...v, message: `Secuencia, jugada ${this.sequence.index + 1} (${mv.from}${mv.to}): ${v.message}` };
    return v;
  }

  advanceSequence() {
    this.sequence.index++;
  }

  clearSequence() {
    this.sequence = { moves: [], index: 0 };
  }

  // ---------- Estado para la interfaz ----------

  state() {
    const g = this.game;
    const status = g.status();
    return {
      fen: g.fen(),
      turn: g.turn(),
      player_color: this._player,
      status,
      last_move: this.lastMove,
      moves: this.moves,
      legal: g.legalMap(),
      sequence: { loaded: this.sequence.moves.length > 0, index: this.sequence.index, total: this.sequence.moves.length },
    };
  }
}

module.exports = { ChessSession };
