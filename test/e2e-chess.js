'use strict';
// Pruebas e2e de MorseChess. Las llama test/e2e.js sobre el mismo servidor y con los mismos ayudantes.
const morse = require('../morse');
const { checkGameState } = require('../protocol');

module.exports = async function chessTests({ client, check, sleep, PORT, CODE }) {
  const ORIGIN = { Origin: `http://localhost:${PORT}` };
  const allTimings = [];
  async function newReceiver(caps, id = 'android_01') {
    const rx = client();
    await rx.open();
    rx.send({ type: 'CONNECT', role: 'receiver', device_id: id, code: CODE, ...(caps ? { caps } : {}) });
    await sleep(150);
    const hb = setInterval(() => rx.ws.readyState === 1 && rx.send({ type: 'HEARTBEAT', device_id: id }), 1000);
    rx.stop = () => clearInterval(hb);
    rx.unsupportedMessages = () => rx.msgs.filter((m) => m.type === 'PATTERN' || m.type === 'CANCEL');
    return rx;
  }

  let reqN = 0;
  async function newTx() {
    const tx = client(ORIGIN);
    await tx.open();
    tx.send({ type: 'CONNECT', role: 'transmitter', device_id: 'pc_ui' });
    await sleep(150);
    tx.hb = setInterval(() => tx.ws.readyState === 1 && tx.send({ type: 'HEARTBEAT', device_id: 'pc_ui' }), 300);
    // pide y espera el ACK correspondiente
    tx.call = async (type, fields = {}) => {
      const req = ++reqN;
      tx.send({ type, device_id: 'pc_ui', req, ...fields });
      for (let i = 0; i < 40; i++) {
        const a = tx.msgs.find((m) => m.type === 'ACK' && m.req === req);
        if (a) { await sleep(40); return a; } // deja llegar el GAME_STATE/STATUS posterior al ACK
        await sleep(25);
      }
      return null;
    };
    tx.game = () => tx.last('GAME_STATE');
    tx.stop = () => clearInterval(tx.hb);
    return tx;
  }

  const move = async (tx, from, to, promotion) => {
    const ack = await tx.call('SEND_MOVE', { from, to, ...(promotion ? { promotion } : {}) });
    if (ack && ack.ok && ack.timings) allTimings.push(ack.timings);
    return ack;
  };
  const rival = (tx, from, to) => tx.call('EMULATE_ENEMY', { action: 'move', from, to });
  const settle = () => sleep(120);

  // Limpieza: cualquier receptor anterior de las pruebas originales ya cerró; reiniciamos
  const rx = await newReceiver();
  const tx = await newTx();
  await tx.call('SETTINGS', { mode: 'binary', unit_ms: 150, queue_policy: 'queue', auto_reply: 'off', allow_without_receiver: false });

  // ===== 1. Estado inicial y GAME_STATE =====
  await tx.call('NEW_GAME', { color: 'white' });
  await settle();
  let g = tx.game();
  check('GAME_STATE tiene la forma del protocolo', checkGameState(g) === null, String(checkGameState(g)));
  check('partida nueva: FEN inicial, turno blancas', g.fen.startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq') && g.turn === 'w');
  check('STATUS no depende de anunciar capacidades del receptor', tx.last('STATUS').receiver_connected && !('receiver_pattern_capable' in tx.last('STATUS')));

  // ===== 2. Partida completa simulada: mate del pastor, jugando con blancas =====
  rx.msgs.length = 0;
  let a = await move(tx, 'e2', 'e4');
  check('movimiento propio aceptado y enviado', a.ok && a.sent && a.pattern === '-....- -...--');
  await settle();
  check('el Android recibe eventos PRESS/RELEASE, sin comandos de patrón', rx.has('PRESS') && rx.unsupportedMessages().length === 0);
  check('la cola del servidor mantiene la jugada en curso', tx.last('STATUS').pulse_queue === 1);
  check('GAME_STATE tras mover: turno negras, last_move del jugador', tx.game().turn === 'b' && tx.game().last_move.by === 'me' && tx.game().last_move.to === 'e4');

  // movimiento del rival: se aplica, pero no se agrega a la cola de pulsos
  const before = tx.last('STATUS').pulse_queue;
  a = await rival(tx, 'e7', 'e5');
  await settle();
  check('movimiento del rival aplicado', a.ok && tx.game().last_move.by === 'rival' && tx.game().turn === 'w');
  check('el movimiento del rival no agrega pulsos a la cola', tx.last('STATUS').pulse_queue === before);

  await tx.call('CANCEL'); // limpia la cola
  await move(tx, 'f1', 'c4'); await rival(tx, 'b8', 'c6');
  await move(tx, 'd1', 'h5'); await rival(tx, 'g8', 'f6');
  a = await move(tx, 'h5', 'f7');
  await settle();
  g = tx.game();
  check('partida completa: jaque mate detectado', g.status.checkmate === true && g.status.over === true && g.status.winner === 'w', g.status.text);
  check('solo los movimientos propios generan jugadas vibradas', tx.last('STATUS').pulse_queue === 3, String(tx.last('STATUS').pulse_queue));
  check('el servidor mantiene la lista de movimientos (7 semijugadas, 4 propias)', g.moves.length === 7 && g.moves.filter((m) => m.by === 'me').length === 4, String(g.moves.length));
  a = await move(tx, 'a2', 'a3');
  check('tras el mate no se aceptan más movimientos', a.ok === false && a.error === 'game_over');
  check('el movimiento posterior al mate no agrega pulsos', tx.last('STATUS').pulse_queue === 3);

  // ===== 3. Movimiento ilegal rechazado =====
  await tx.call('NEW_GAME', { color: 'white' });
  rx.msgs.length = 0;
  a = await move(tx, 'e2', 'e5');
  check('movimiento ilegal rechazado con mensaje claro', a.ok === false && a.error === 'illegal_move' && /no puede ir/.test(a.message), a.message);
  a = await move(tx, 'e7', 'e5');
  check('mover una pieza rival se rechaza', a.ok === false && a.error === 'wrong_color');
  a = await move(tx, 'e4', 'e5');
  check('casilla vacía se rechaza', a.ok === false && a.error === 'no_piece');
  a = await tx.call('EMULATE_ENEMY', { action: 'move', from: 'e7', to: 'e5' });
  check('rival: no es su turno (mueven blancas)', a.ok === false && a.error === 'not_rival_turn');
  await settle();
  check('los rechazos no agregan pulsos ni cambian la partida', tx.last('STATUS').pulse_queue === 0 && tx.game().moves.length === 0);
  tx.send({ type: 'SEND_MOVE', device_id: 'pc_ui', from: 'e9', to: 'e4' });
  await sleep(150);
  check('SEND_MOVE con casilla inválida => ACK bad_request', tx.last('ACK').ok === false && tx.last('ACK').error === 'bad_request');
  await move(tx, 'e2', 'e4');
  a = await move(tx, 'd2', 'd4');
  check('no es tu turno', a.ok === false && a.error === 'not_your_turn');
  a = await rival(tx, 'e7', 'e4');
  check('el rival tampoco puede hacer jugadas ilegales', a.ok === false && /no puede ir|ilegal/i.test(a.message), a.message);

  // ===== 4. Jugando con negras: solo vibran los movimientos negros =====
  await tx.call('CANCEL');
  await tx.call('NEW_GAME', { color: 'black' });
  rx.msgs.length = 0;
  check('con negras, el jugador empieza esperando (turno blancas)', tx.game().player_color === 'b' && tx.game().turn === 'w');
  a = await move(tx, 'e7', 'e5');
  check('con negras no se puede mover antes de tiempo', a.ok === false && a.error === 'not_your_turn');
  a = await rival(tx, 'e2', 'e4');
  await settle();
  check('el movimiento blanco del rival no se envía al Android', a.ok && !rx.has('PRESS'));
  a = await move(tx, 'e7', 'e5');
  await settle();
  check('el movimiento negro propio se codifica como e7->e5', a.ok && JSON.stringify(morse.decode(a.timings, { mode: 'binary', T: 150 })) === JSON.stringify({ from: 'e7', to: 'e5' }));

  // ===== 5. Enroque (movimiento del rey) =====
  await tx.call('CANCEL');
  await tx.call('NEW_GAME', { color: 'white' });
  rx.msgs.length = 0;
  for (const [f, t, r1, r2] of [['e2', 'e4', 'e7', 'e5'], ['g1', 'f3', 'b8', 'c6'], ['f1', 'c4', 'f8', 'c5']]) {
    await move(tx, f, t); await rival(tx, r1, r2); await tx.call('CANCEL');
  }
  rx.msgs.length = 0;
  a = await move(tx, 'e1', 'g1');
  await settle();
  check('enroque corto aceptado como movimiento del rey', a.ok && a.move.from === 'e1' && a.move.to === 'g1');
  check('enroque: la secuencia codifica e1->g1', JSON.stringify(morse.decode(a.timings, { mode: 'binary', T: 150 })) === JSON.stringify({ from: 'e1', to: 'g1' }));
  check('enroque: la torre pasa a f1', tx.game().fen.split(' ')[0].split('/')[7] === 'RNBQ1RK1');
  await tx.call('CANCEL');

  // ===== 6. Captura al paso =====
  await tx.call('NEW_GAME', { color: 'white' });
  await move(tx, 'e2', 'e4'); await rival(tx, 'a7', 'a6'); await move(tx, 'e4', 'e5'); await rival(tx, 'd7', 'd5');
  await tx.call('CANCEL');
  rx.msgs.length = 0;
  a = await move(tx, 'e5', 'd6');
  await settle();
  check('captura al paso aceptada', a.ok);
  check('al paso: la secuencia codifica e5->d6', JSON.stringify(morse.decode(a.timings, { mode: 'binary', T: 150 })) === JSON.stringify({ from: 'e5', to: 'd6' }));
  check('al paso: el peón negro de d5 desaparece', tx.game().fen.split(' ')[0].split('/')[3] === '8' || !tx.game().fen.split(' ')[0].split('/')[3].includes('p'));

  // ===== 7. Coronación: dama automática y subpromoción =====
  async function promotionGame(promo) {
    await tx.call('NEW_GAME', { color: 'white' });
    const script = [['h2', 'h4', 'g7', 'g5'], ['h4', 'g5', 'h7', 'h6'], ['g5', 'h6', 'g8', 'f6'], ['h6', 'h7', 'f6', 'g8']];
    for (const [f, t, r1, r2] of script) {
      const x = await move(tx, f, t);
      if (!x.ok) return { setupFail: `${f}${t}: ${x.message}` };
      const y = await rival(tx, r1, r2);
      if (!y.ok) return { setupFail: `${r1}${r2}: ${y.message}` };
      await tx.call('CANCEL');
    }
    rx.msgs.length = 0;
    const r = await move(tx, 'h7', 'g8', promo);
    await settle();
    return { r, timings: r.timings, fen: tx.game().fen };
  }
  let pr = await promotionGame(undefined);
  check('coronación por defecto: dama, sin sufijo', !pr.setupFail && pr.r.ok && pr.fen.split(' ')[0].split('/')[0].includes('Q') && JSON.stringify(morse.decode(pr.timings, { mode: 'binary', T: 150 })) === JSON.stringify({ from: 'h7', to: 'g8' }), pr.setupFail || '');
  check('dama: la secuencia tiene 12 pulsos (sin sufijo)', pr.timings && pr.timings.filter((v, i) => i % 2 === 1 && v > 0).length === 12);
  pr = await promotionGame('n');
  check('subpromoción a caballo aceptada', !pr.setupFail && pr.r.ok && pr.fen.split(' ')[0].split('/')[0].includes('N'));
  check('subpromoción: la secuencia añade el sufijo n', pr.timings && JSON.stringify(morse.decode(pr.timings, { mode: 'binary', T: 150 })) === JSON.stringify({ from: 'h7', to: 'g8', promotion: 'n' }));
  check('subpromoción: 14 pulsos (12 + 2 bits)', pr.timings && pr.timings.filter((v, i) => i % 2 === 1 && v > 0).length === 14);
  a = await tx.call('SEND_MOVE', { from: 'a2', to: 'a3', promotion: 'q' });
  check('coronación pedida en un movimiento que no corona se rechaza', a.ok === false);

  // ===== 8. Los tres modos de codificación llegan decodificables =====
  await tx.call('CANCEL');
  for (const mode of ['standard', 'hybrid', 'binary']) {
    await tx.call('NEW_GAME', { color: 'white' });
    await tx.call('SETTINGS', { mode, unit_ms: 100 });
    rx.msgs.length = 0;
    a = await move(tx, 'g1', 'f3');
    await settle();
    const dec = a.timings && morse.decode(a.timings, { mode, T: 100 });
    check(`modo ${mode}: la secuencia codifica g1->f3`, a.ok && dec && dec.from === 'g1' && dec.to === 'f3');
    await tx.call('CANCEL');
  }
  await tx.call('SETTINGS', { mode: 'binary', unit_ms: 150 });

  // ===== 9. Validación de ajustes =====
  a = await tx.call('SETTINGS', { unit_ms: 79 });
  check('velocidad fuera de 80–300 rechazada (79)', a.ok === false);
  a = await tx.call('SETTINGS', { unit_ms: 301 });
  check('velocidad fuera de 80–300 rechazada (301)', a.ok === false);
  a = await tx.call('SETTINGS', { mode: 'morse' });
  check('modo desconocido rechazado', a.ok === false);
  a = await tx.call('SETTINGS', { queue_policy: 'otra' });
  check('política desconocida rechazada', a.ok === false);
  check('los ajustes no cambiaron tras los rechazos', tx.last('STATUS').settings.unit_ms === 150 && tx.last('STATUS').settings.mode === 'binary');

  // ===== 10. Política cola / reemplazo =====
  await tx.call('NEW_GAME', { color: 'white' });
  await tx.call('SETTINGS', { queue_policy: 'queue' });
  await tx.call('CANCEL');
  rx.msgs.length = 0;
  await move(tx, 'e2', 'e4'); await rival(tx, 'e7', 'e5'); await move(tx, 'g1', 'f3');
  await settle();
  check('cola: el servidor mantiene 2 jugadas en espera', tx.last('STATUS').pulse_queue === 2);
  await tx.call('CANCEL');
  check('CANCEL vacía la cola local sin enviar comandos adicionales a Android', tx.last('STATUS').pulse_queue === 0 && rx.unsupportedMessages().length === 0);

  // cola llena (máx. 5) con REPEAT_LAST
  rx.msgs.length = 0;
  let ok = 0, full = null;
  for (let i = 0; i < 7; i++) {
    const r = await tx.call('REPEAT_LAST');
    if (r.ok) ok++; else { full = r; break; }
  }
  check(`cola: 5 jugadas y la 6.ª rechazada (${ok}, ${full && full.error})`, ok === 5 && full && full.error === 'queue_full');
  await tx.call('CANCEL');

  await tx.call('SETTINGS', { queue_policy: 'replace' });
  rx.msgs.length = 0;
  for (let i = 0; i < 3; i++) await tx.call('REPEAT_LAST');
  await settle();
  check('reemplazo: el servidor solo mantiene 1 jugada pendiente', tx.last('STATUS').pulse_queue === 1);
  await tx.call('CANCEL');
  await tx.call('SETTINGS', { queue_policy: 'queue' });

  // ===== 11. Emulación del rival: aleatorio, secuencia, PGN, respuesta automática =====
  await tx.call('CANCEL');
  await tx.call('NEW_GAME', { color: 'white' });
  await move(tx, 'e2', 'e4');
  rx.msgs.length = 0;
  a = await tx.call('EMULATE_ENEMY', { action: 'random' });
  await settle();
  check('rival aleatorio: se aplica sin agregar más pulsos', a.ok && tx.game().moves.length === 2 && tx.game().moves[1].by === 'rival' && tx.last('STATUS').pulse_queue === 1);

  await tx.call('NEW_GAME', { color: 'white' });
  a = await tx.call('EMULATE_ENEMY', { action: 'load', moves: ['e7e5', 'b8c6', 'g8f6'] });
  check('secuencia en lista cargada (3 jugadas)', a.ok && a.total === 3 && tx.game().sequence.total === 3);
  await move(tx, 'e2', 'e4');
  rx.msgs.length = 0;
  a = await tx.call('EMULATE_ENEMY', { action: 'next' });
  check('"Siguiente" aplica e7e5 sin pulsos del rival', a.ok && tx.game().last_move.from === 'e7' && tx.game().sequence.index === 1 && tx.last('STATUS').pulse_queue === 1);
  a = await tx.call('EMULATE_ENEMY', { action: 'next' });
  check('"Siguiente" fuera de turno se rechaza y no avanza', a.ok === false && a.error === 'not_rival_turn' && tx.game().sequence.index === 1);
  await tx.call('NEW_GAME', { color: 'white' });
  await tx.call('EMULATE_ENEMY', { action: 'load', moves: ['e7e5', 'e5e3'] });
  await move(tx, 'e2', 'e4'); await tx.call('EMULATE_ENEMY', { action: 'next' }); await move(tx, 'g1', 'f3');
  a = await tx.call('EMULATE_ENEMY', { action: 'next' });
  check('secuencia con jugada ilegal: se rechaza con mensaje claro', a.ok === false && /jugada 2/.test(a.message), a.message);
  a = await tx.call('EMULATE_ENEMY', { action: 'load', moves: ['e7e9'] });
  check('lista con formato inválido rechazada', a.ok === false);

  await tx.call('NEW_GAME', { color: 'white' });
  a = await tx.call('EMULATE_ENEMY', { action: 'load', pgn: '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6' });
  check('PGN cargado: solo las jugadas del rival (negras)', a.ok && a.total === 3, JSON.stringify(a));
  a = await tx.call('EMULATE_ENEMY', { action: 'load', pgn: '1. e4 e5 2. Nf6' });
  check('PGN con jugada ilegal rechazado', a.ok === false && /PGN/.test(a.message), a.message);

  await tx.call('SETTINGS', { auto_reply: 'sequence' });
  await tx.call('CANCEL');
  rx.msgs.length = 0;
  a = await move(tx, 'e2', 'e4');
  await settle();
  check('respuesta automática (secuencia): el rival responde e7e5 tras mi movimiento', a.ok && a.auto_reply && a.auto_reply.ok && a.auto_reply.move.from === 'e7' && tx.game().turn === 'w');
  check('...y la respuesta del rival no agrega otra jugada a la cola', tx.last('STATUS').pulse_queue === 1);
  await tx.call('SETTINGS', { auto_reply: 'random' });
  await tx.call('CANCEL');
  rx.msgs.length = 0;
  a = await move(tx, 'g1', 'f3');
  await settle();
  check('respuesta automática (aleatoria) no agrega pulsos del rival', a.ok && a.auto_reply && a.auto_reply.ok && tx.last('STATUS').pulse_queue === 1);
  await tx.call('SETTINGS', { auto_reply: 'off' });

  // ===== 12. Cancelar con la cola y pulsar el botón manual =====
  await tx.call('CANCEL');
  await tx.call('NEW_GAME', { color: 'white' });
  await move(tx, 'e2', 'e4');
  rx.msgs.length = 0;
  tx.send({ type: 'PRESS', device_id: 'pc_ui' });
  await sleep(150);
  check('PRESS manual cancela la cola local y vibra sin comando extra', rx.has('PRESS') && tx.last('STATUS').pulse_queue === 0 && rx.unsupportedMessages().length === 0);
  tx.send({ type: 'RELEASE', device_id: 'pc_ui' });
  await sleep(120);
  check('RELEASE manual sigue funcionando', rx.has('RELEASE'));
  a = null;
  tx.send({ type: 'PRESS', device_id: 'pc_ui' });
  await sleep(100);
  const blocked = await tx.call('SEND_MOVE', { from: 'e7', to: 'e5' });
  check('no se envía un patrón con el botón Vibrar pulsado', blocked.ok === false);
  tx.send({ type: 'RELEASE', device_id: 'pc_ui' });
  await sleep(100);

  // ===== 13. Pérdida del receptor a mitad de patrón =====
  await tx.call('CANCEL');
  await tx.call('NEW_GAME', { color: 'white' });
  rx.msgs.length = 0;
  await move(tx, 'e2', 'e4');
  await sleep(100);
  check('cola de pulsos en curso antes de cortar la conexión', tx.last('STATUS').pulse_queue === 1);
  rx.ws.terminate();
  rx.stop();
  await sleep(300);
  check('al perder el receptor: STATUS desconectado y cola vacía', tx.last('STATUS').receiver_connected === false && tx.last('STATUS').pulse_queue === 0);
  const fenBefore = tx.game().fen;
  await rival(tx, 'e7', 'e5');
  a = await move(tx, 'g1', 'f3');
  check('sin receptor: el movimiento NO se aplica ni se envía (no_receiver)', a.ok === false && a.error === 'no_receiver');
  check('...la partida no cambió por el intento', tx.game().moves.length === 2, String(tx.game().moves.length));
  await tx.call('SETTINGS', { allow_without_receiver: true });
  a = await move(tx, 'g1', 'f3');
  check('"Jugar sin Android": se aplica sin enviar nada', a.ok && a.sent === false && !!a.warning);
  await tx.call('SETTINGS', { allow_without_receiver: false });

  // el receptor vuelve: no recibe nada atrasado
  const rxBack = await newReceiver();
  await sleep(500);
  check('al reconectar, el receptor NO recibe pulsos atrasados', !rxBack.has('PRESS') && tx.last('STATUS').pulse_queue === 0);
  rxBack.ws.terminate(); rxBack.stop();
  await sleep(200);

  // ===== 14. Android sin anuncio de capacidades =====
  const rxOld = await newReceiver(null);
  await sleep(150);
  check('el receptor conecta sin anunciar capacidades', tx.last('STATUS').receiver_connected);
  await tx.call('NEW_GAME', { color: 'white' });
  a = await move(tx, 'e2', 'e4');
  check('sin capacidades: la jugada se traduce a eventos compatibles', a.ok && a.sent && rxOld.unsupportedMessages().length === 0);
  tx.send({ type: 'PRESS', device_id: 'pc_ui' });
  await sleep(120);
  tx.send({ type: 'RELEASE', device_id: 'pc_ui' });
  await sleep(100);
  check('PRESS/RELEASE manuales siguen funcionando', rxOld.has('PRESS') && rxOld.has('RELEASE'));
  rxOld.ws.terminate(); rxOld.stop();
  await sleep(200);

  // ===== 15. Transmisor sin señal con una cola pendiente =====
  const rx3 = await newReceiver();
  await tx.call('NEW_GAME', { color: 'white' });
  tx.stop(); // el transmisor deja de enviar heartbeats (la pestaña se congela, se cuelga el PC...)
  rx3.msgs.length = 0;
  a = await move(tx, 'e2', 'e4');
  await sleep(200);
  check('la jugada se programa sin enviar un paquete de patrón', a.ok && a.sent && tx.last('STATUS').pulse_queue === 1 && rx3.unsupportedMessages().length === 0);
  await sleep(1600); // transmitter_timeout_ms = 800 en las pruebas
  check('transmisor sin señal: el servidor vacía la cola manual', tx.last('STATUS').pulse_queue === 0);
  tx.hb = setInterval(() => tx.ws.readyState === 1 && tx.send({ type: 'HEARTBEAT', device_id: 'pc_ui' }), 300);
  await sleep(200);

  // ===== 16. Seguridad: roles, tamaño y HTTP =====
  const rx4 = rx3;
  rx4.msgs.length = 0;
  const n0 = 0;
  rx4.send({ type: 'SEND_MOVE', device_id: 'android_01', from: 'e2', to: 'e4' });
  rx4.send({ type: 'NEW_GAME', device_id: 'android_01', color: 'black' });
  rx4.send({ type: 'EMULATE_ENEMY', device_id: 'android_01', action: 'random' });
  await sleep(200);
  check('el receptor no puede enviar comandos de ajedrez (se ignoran)', rx4.msgs.length === n0 || rx4.msgs.slice(n0).every((m) => m.type === 'HEARTBEAT'));
  const evil = client({ Origin: 'http://evil.example.com' });
  await evil.open();
  evil.send({ type: 'CONNECT', role: 'transmitter' });
  await sleep(150);
  check('transmisor con Origin ajeno sigue rechazado', evil.last('CONNECT')?.ok === false);
  const big = client();
  await big.open();
  big.send({ type: 'CONNECT', role: 'receiver', device_id: 'x_1', code: '000000', pad: 'x'.repeat(2000) });
  await sleep(200);
  check('un cliente no transmisor con mensaje > 1024 bytes es cerrado', big.closeCode === 1009);
  const longPgn = '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7 '.repeat(1);
  await tx.call('NEW_GAME', { color: 'white' });
  a = await tx.call('EMULATE_ENEMY', { action: 'load', pgn: longPgn + ' '.repeat(1100) });
  check('el transmisor local sí puede cargar un PGN largo (> 1 KB)', a && a.ok === true, JSON.stringify(a));

  let r = await fetch(`http://127.0.0.1:${PORT}/chess.html`);
  let body = await r.text();
  check('GET /chess.html: interfaz de ajedrez', r.status === 200 && body.includes('MorseChess') && /text\/html/.test(r.headers.get('content-type')));
  check('chess.html con Content-Security-Policy', /script-src 'self'/.test(r.headers.get('content-security-policy') || ''));
  r = await fetch(`http://127.0.0.1:${PORT}/chess.js`);
  body = await r.text();
  check('GET /chess.js: JavaScript local', r.status === 200 && /javascript/.test(r.headers.get('content-type')) && body.includes('MorseChess'));
  for (const bad of ['/server.js', '/config.json', '/../config.json', '/%2e%2e/config.json', '/public/chess.js', '/session.js']) {
    r = await fetch(`http://127.0.0.1:${PORT}${bad}`);
    check(`${bad} no se sirve (lista cerrada)`, r.status === 404);
  }
  r = await fetch(`http://127.0.0.1:${PORT}/`);
  check('GET / sigue devolviendo el panel original con enlace a chess.html', (await r.text()).includes('/chess.html'));

  // ===== Validación global =====
  const invalid = allTimings.filter((values) => morse.checkTimings(values));
  check(`todas las secuencias Morse programadas cumplen sus límites (${allTimings.length} secuencias)`, allTimings.length > 20 && invalid.length === 0);

  rx3.stop();
  rx.stop();
  tx.stop();
};
