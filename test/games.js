'use strict';
// Corpus de partidas de ejemplo (compartido por el benchmark y las pruebas).
// Clásicas en SAN (se validan con el motor) + partidas aleatorias reproducibles (semilla fija).
const { Game, parsePgn } = require('../game');

const CLASSICS = {
  'Partida de la Ópera (Morphy–Duque, 1858)':
    '1.e4 e5 2.Nf3 d6 3.d4 Bg4 4.dxe5 Bxf3 5.Qxf3 dxe5 6.Bc4 Nf6 7.Qb3 Qe7 8.Nc3 c6 9.Bg5 b5 10.Nxb5 cxb5 11.Bxb5+ Nbd7 12.O-O-O Rd8 13.Rxd7 Rxd7 14.Rd1 Qe6 15.Bxd7+ Nxd7 16.Qb8+ Nxb8 17.Rd8#',
  'Partida Inmortal (Anderssen–Kieseritzky, 1851)':
    '1.e4 e5 2.f4 exf4 3.Bc4 Qh4+ 4.Kf1 b5 5.Bxb5 Nf6 6.Nf3 Qh6 7.d3 Nh5 8.Nh4 Qg5 9.Nf5 c6 10.g4 Nf6 11.Rg1 cxb5 12.h4 Qg6 13.h5 Qg5 14.Qf3 Ng8 15.Bxf4 Qf6 16.Nc3 Bc5 17.Nd5 Qxb2 18.Bd6 Bxg1 19.e5 Qxa1+ 20.Ke2 Na6 21.Nxg7+ Kd8 22.Qf6+ Nxf6 23.Be7#',
  'Partida Siempreviva (Anderssen–Dufresne, 1852)':
    '1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.b4 Bxb4 5.c3 Ba5 6.d4 exd4 7.O-O d3 8.Qb3 Qf6 9.e5 Qg6 10.Re1 Nge7 11.Ba3 b5 12.Qxb5 Rb8 13.Qa4 Bb6 14.Nbd2 Bb7 15.Ne4 Qf5 16.Bxd3 Qh5 17.Nf6+ gxf6 18.exf6 Rg8 19.Rad1 Qxf3 20.Rxe7+ Nxe7 21.Qxd7+ Kxd7 22.Bf5+ Ke8 23.Bd7+ Kf8 24.Bxe7#',
  'Partida del Siglo (Byrne–Fischer, 1956)':
    '1.Nf3 Nf6 2.c4 g6 3.Nc3 Bg7 4.d4 O-O 5.Bf4 d5 6.Qb3 dxc4 7.Qxc4 c6 8.e4 Nbd7 9.Rd1 Nb6 10.Qc5 Bg4 11.Bg5 Na4 12.Qa3 Nxc3 13.bxc3 Nxe4 14.Bxe7 Qb6 15.Bc4 Nxc3 16.Bc5 Rfe8+ 17.Kf1 Be6 18.Bxb6 Bxc4+ 19.Kg1 Ne2+ 20.Kf1 Nxd4+ 21.Kg1 Ne2+ 22.Kf1 Nc3+ 23.Kg1 axb6 24.Qb4 Ra4 25.Qxb6 Nxd1 26.h3 Rxa2 27.Kh2 Nxf2 28.Re1 Rxe1 29.Qd8+ Bf8 30.Nxe1 Bd5 31.Nf3 Ne4 32.Qb8 b5 33.h4 h5 34.Ne5 Kg7 35.Kg1 Bc5+ 36.Kf1 Ng3+ 37.Ke1 Bb4+ 38.Kd1 Bb3+ 39.Kc1 Ne2+ 40.Kb1 Nc3+ 41.Kc1 Rc2#',
  'Mate de Légal':
    '1.e4 e5 2.Nf3 d6 3.Bc4 Bg4 4.Nc3 g6 5.Nxe5 Bxd1 6.Bxf7+ Ke7 7.Nd5#',
  'Mate del pastor': '1.e4 e5 2.Bc4 Nc6 3.Qh5 Nf6 4.Qxf7#',
  'Mate del loco': '1.f3 e5 2.g4 Qh4#',
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Partida aleatoria reproducible: lista de {from,to,promotion,color,flags}. */
function randomGame(seed, maxPlies = 120) {
  const rng = mulberry32(seed);
  const g = new Game();
  const out = [];
  while (out.length < maxPlies && !g.status().over) {
    const moves = g.moves();
    const m = moves[Math.floor(rng() * moves.length)];
    const done = g.move({ from: m.from, to: m.to, promotion: m.promotion });
    out.push({ from: done.from, to: done.to, promotion: done.promotion, color: done.color, flags: done.flags });
  }
  return out;
}

/** Devuelve [{name, moves:[{from,to,promotion,color,flags}]}] */
function corpus({ randomGames = 16 } = {}) {
  const games = [];
  for (const [name, san] of Object.entries(CLASSICS)) {
    const r = parsePgn(san);
    if (!r.ok) throw new Error(`${name}: ${r.error}`);
    // re-jugamos para obtener flags
    const g = new Game();
    const moves = r.plies.map((p) => {
      const d = g.move(p);
      return { from: d.from, to: d.to, promotion: d.promotion, color: d.color, flags: d.flags };
    });
    games.push({ name, moves });
  }
  for (let i = 1; i <= randomGames; i++) games.push({ name: `Aleatoria #${i} (semilla ${i})`, moves: randomGame(i) });
  return games;
}

module.exports = { CLASSICS, corpus, randomGame, mulberry32 };
