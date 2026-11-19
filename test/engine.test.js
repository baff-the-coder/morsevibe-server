'use strict';
// Verificación del motor de reglas con perft (cifras de referencia publicadas) y casos de reglas.
const E = require('../chessengine');
const { Game, parsePgn, parseCoordMove } = require('../game');

let failed = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${cond ? '' : ' ' + extra}`);
  if (!cond) failed++;
}

// [nombre, fen, [nodos por profundidad 1..n]]
const PERFT = [
  ['inicial', E.START_FEN, [20, 400, 8902, 197281]],
  ['kiwipete', 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', [48, 2039, 97862]],
  ['posición 3', '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', [14, 191, 2812, 43238]],
  ['posición 4', 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', [6, 264, 9467]],
  ['posición 5', 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', [44, 1486, 62379]],
  ['posición 6', 'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10', [46, 2079, 89890]],
];
for (const [name, fen, expected] of PERFT) {
  const p = E.fromFen(fen);
  expected.forEach((n, i) => {
    const got = E.perft(p, i + 1);
    check(`perft ${name} d${i + 1} = ${n}`, got === n, `(obtenido ${got})`);
  });
}

// --- Reglas concretas ---
const play = (g, list) => list.forEach(([f, t, p]) => { if (!g.move({ from: f, to: t, promotion: p })) throw new Error(`ilegal ${f}${t}`); });

{ // mate del pastor
  const g = new Game();
  play(g, [['e2', 'e4'], ['e7', 'e5'], ['f1', 'c4'], ['b8', 'c6'], ['d1', 'h5'], ['g8', 'f6'], ['h5', 'f7']]);
  const s = g.status();
  check('mate del pastor: jaque mate, ganan blancas', s.checkmate && s.winner === 'w' && s.over);
  check('tras el mate no hay movimientos legales', g.moves().length === 0);
}
{ // enroque corto y largo, y su notación como movimiento del rey
  const g = new Game('r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1');
  const mv = g.moves().filter((m) => m.flags.includes('k') || m.flags.includes('q')).map((m) => m.from + m.to).sort();
  check('enroque blancas: e1g1 y e1c1', mv.join() === 'e1c1,e1g1', mv.join());
  const r = g.move({ from: 'e1', to: 'g1' });
  check('enroque corto mueve la torre a f1', r && g.get('f1') === 'R' && g.get('h1') === null && g.get('g1') === 'K');
  const r2 = g.move({ from: 'e8', to: 'c8' });
  check('enroque largo negro mueve la torre a d8', r2 && g.get('d8') === 'r' && g.get('a8') === null && g.get('c8') === 'k');
}
{ // no se puede enrocar saliendo de un jaque ni cruzando casilla atacada
  const g = new Game('4k3/8/8/8/8/8/4r3/R3K2R w KQ - 0 1');
  check('no se enroca estando en jaque', !g.find('e1', 'g1') && !g.find('e1', 'c1'));
  const g2 = new Game('4k3/8/8/8/8/8/5r2/R3K2R w KQ - 0 1');
  check('no se enroca cruzando casilla atacada (f1)', !g2.find('e1', 'g1') && !!g2.find('e1', 'c1'));
}
{ // captura al paso
  const g = new Game();
  play(g, [['e2', 'e4'], ['a7', 'a6'], ['e4', 'e5'], ['d7', 'd5']]);
  check('FEN anuncia casilla al paso d6', g.fen().split(' ')[3] === 'd6');
  const r = g.move({ from: 'e5', to: 'd6' });
  check('captura al paso retira el peón de d5', r && r.flags.includes('e') && g.get('d5') === null && g.get('d6') === 'P');
}
{ // al paso solo vale un turno
  const g = new Game();
  play(g, [['e2', 'e4'], ['a7', 'a6'], ['e4', 'e5'], ['d7', 'd5'], ['h2', 'h3'], ['h7', 'h6']]);
  check('al paso caduca tras un turno', !g.find('e5', 'd6'));
}
{ // coronación
  const g = new Game('8/P6k/8/8/8/8/7K/8 w - - 0 1');
  check('coronación por defecto: dama', g.find('a7', 'a8').promotion === 'q');
  check('coronación: 4 variantes legales', g.moves().filter((m) => m.from === 'a7').length === 4);
  const r = g.move({ from: 'a7', to: 'a8', promotion: 'n' });
  check('subpromoción a caballo', r && g.get('a8') === 'N');
  const g2 = new Game('8/P6k/8/8/8/8/7K/8 w - - 0 1');
  check('promoción sobre movimiento normal se rechaza', !g2.find('h2', 'g2', 'q'));
}
{ // ahogado
  const g = new Game('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
  const s = g.status();
  check('ahogado detectado', s.stalemate && s.draw && s.over);
}
{ // material insuficiente
  check('K vs K', new Game('8/8/8/4k3/8/3K4/8/8 w - - 0 1').status().reason === 'insufficient_material');
  check('K+N vs K', new Game('8/8/8/4k3/8/3K4/8/6N1 w - - 0 1').status().reason === 'insufficient_material');
  check('K+B vs K+B mismo color', new Game('8/8/8/4kb2/8/3K4/8/5B2 w - - 0 1').status().reason === 'insufficient_material');
  check('K+R vs K no es insuficiente', !new Game('8/8/8/4k3/8/3K4/8/6R1 w - - 0 1').status().over);
}
{ // triple repetición
  const g = new Game();
  const cyc = [['g1', 'f3'], ['g8', 'f6'], ['f3', 'g1'], ['f6', 'g8']];
  play(g, cyc);
  play(g, cyc);
  check('triple repetición detectada', g.status().reason === 'threefold_repetition');
}
{ // 50 movimientos
  const g = new Game('8/8/8/4k3/8/3K4/8/6R1 w - - 100 80');
  check('regla de 50 movimientos', g.status().reason === 'fifty_move_rule');
}
{ // mensajes de ilegalidad
  const g = new Game();
  check('explica pieza inexistente', /No hay ninguna pieza/.test(g.explain('e4', 'e5')));
  check('explica pieza rival', /son de las blancas|es de las negras/.test(g.explain('e7', 'e5')));
  check('explica movimiento imposible', /no puede ir/.test(g.explain('e2', 'e5')));
  const g2 = new Game('4k3/8/8/8/8/8/r7/4K3 w - - 0 1');
  check('explica rey que se pone en jaque', /dejaría a tu rey en jaque/.test(g2.explain('e1', 'e2')), g2.explain('e1', 'e2'));
  const g3 = new Game('4k3/8/8/8/8/8/4r3/4K3 w - - 0 1');
  check('explica que no se quita el jaque', /no quita el jaque/.test(g3.explain('e1', 'f2')), g3.explain('e1', 'f2'));
}
{ // PGN con comentarios, variantes y desambiguación
  const pgn = `[Event "x"]\n[Result "1-0"]\n\n1. e4 {comentario} e5 2. Nf3 (2. f4 exf4) Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 1-0`;
  const r = parsePgn(pgn);
  check('PGN con comentarios y variantes', r.ok && r.plies.length === 16, r.error);
  const bad = parsePgn('1. e4 e5 2. Nf6');
  check('PGN con jugada ilegal da error claro', !bad.ok && /jugada 3/.test(bad.error), JSON.stringify(bad));
  check('coordenadas: e7e5, e7-e5, e7e8q', parseCoordMove('e7e5') && parseCoordMove('e7-e5') && parseCoordMove('e7e8q').promotion === 'q' && !parseCoordMove('e9e5'));
}

console.log(failed ? `\n${failed} prueba(s) del motor fallaron` : '\nTodas las pruebas del motor pasaron');
process.exit(failed ? 1 : 0);
