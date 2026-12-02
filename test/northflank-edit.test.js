'use strict';
// Pruebas de integración para: modo Northflank (proxy, auth transmisor, 1 receptor por ID/token, PATTERN/CANCEL)
// y edición de tablero (SILENT_MOVE, UNDO_MOVE, PULSE_MOVE).
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

const PORT = 18766;
const CODE = '987654';
const TX_KEY = 'tx-secret-northflank';
const RX_TOKEN = 'rx-token-solo-user';
const DEVICE_ID = 'pixel_juan_01';
const PUBLIC_HOST = 'morsevibe-demo.northflank.app';

const cfgPath = path.join(os.tmpdir(), `morsevibe-nf-test-${process.pid}.json`);
fs.writeFileSync(cfgPath, JSON.stringify({ port: PORT, pairing_code: CODE, open_browser: true }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${cond ? '' : ' ' + extra}`);
  if (!cond) failed++;
}

function client(headers = {}, query = '') {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws${query}`, { headers });
  const msgs = [];
  let closeCode = null;
  ws.on('message', (d) => msgs.push(JSON.parse(d.toString())));
  ws.on('close', (c) => (closeCode = c));
  ws.on('error', () => {});
  return {
    ws,
    msgs,
    get closeCode() { return closeCode; },
    open: () => new Promise((r) => ws.on('open', r)),
    send: (o) => ws.send(JSON.stringify(o)),
    has: (type) => msgs.some((m) => m.type === type),
    last: (type) => [...msgs].reverse().find((m) => m.type === type),
  };
}

(async () => {
  const insecureConfigPath = path.join(os.tmpdir(), `morsevibe-nf-no-key-${process.pid}.json`);
  const insecureStart = spawnSync(process.execPath, ['-e', "require('./config').load()"], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      MORSEVIBE_CONFIG: insecureConfigPath,
      ALLOW_REMOTE_HTTP: 'true',
      TRANSMITTER_KEY: '',
    },
    encoding: 'utf8',
  });
  check(
    'modo remoto sin TRANSMITTER_KEY falla al iniciar',
    insecureStart.status !== 0 && insecureStart.stderr.includes('ALLOW_REMOTE_HTTP=true requiere TRANSMITTER_KEY')
  );
  fs.rmSync(insecureConfigPath, { force: true });

  const srv = spawn('node', [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      MORSEVIBE_CONFIG: cfgPath,
      OPEN_BROWSER: 'false',
      ALLOW_REMOTE_HTTP: 'true',
      TRUST_PROXY: 'true',
      PUBLIC_HOST,
      TRANSMITTER_KEY: TX_KEY,
      ALLOWED_DEVICE_ID: DEVICE_ID,
      RECEIVER_TOKEN: RX_TOKEN,
    },
    stdio: 'ignore',
  });
  await sleep(800);

  try {
    // 1. /healthz y CSP wss:
    const hz = await fetch(`http://127.0.0.1:${PORT}/healthz`);
    check('GET /healthz devuelve 200 {ok:true}', hz.status === 200 && (await hz.json()).ok === true);

    const ch = await fetch(`http://127.0.0.1:${PORT}/chess.html`);
    check('chess.html incluye wss: en CSP', /connect-src[^;]*wss:/.test(ch.headers.get('content-security-policy') || ''));

    // 2. Transmisor sin clave o con origen ajeno rechazado
    const noAuthTx = client({ Origin: `https://${PUBLIC_HOST}`, 'X-Forwarded-For': '203.0.113.10' });
    await noAuthTx.open();
    noAuthTx.send({ type: 'CONNECT', role: 'transmitter' });
    await sleep(150);
    check('transmisor sin TRANSMITTER_KEY rechazado (auth_required)', noAuthTx.last('CONNECT')?.error === 'auth_required' && noAuthTx.closeCode === 4003);

    const evilOriginTx = client({ Origin: 'https://evil.example.com', Host: PUBLIC_HOST });
    await evilOriginTx.open();
    evilOriginTx.send({ type: 'CONNECT', role: 'transmitter', tx_key: TX_KEY });
    await sleep(150);
    check('transmisor con Origin distinto del Host rechazado', evilOriginTx.last('CONNECT')?.error === 'forbidden' && evilOriginTx.closeCode === 4003);

    // 3. Transmisor válido con query en /ws y X-Forwarded-For
    let reqN = 0;
    const tx = client({ Origin: `https://${PUBLIC_HOST}`, Host: PUBLIC_HOST, 'X-Forwarded-For': '198.51.100.5' }, '?v=1');
    await tx.open();
    tx.send({ type: 'CONNECT', role: 'transmitter', device_id: 'pc_ui', tx_key: TX_KEY });
    await sleep(150);
    check('transmisor remoto autenticado y recibe public_ws', tx.last('CONNECT')?.ok === true && tx.last('STATUS')?.public_ws === `wss://${PUBLIC_HOST}/ws`);
    tx.call = async (type, fields = {}) => {
      const req = ++reqN;
      tx.send({ type, device_id: 'pc_ui', req, ...fields });
      for (let i = 0; i < 40; i++) {
        const a = tx.msgs.find((m) => m.type === 'ACK' && m.req === req);
        if (a) { await sleep(30); return a; }
        await sleep(20);
      }
      return null;
    };

    // 4. Receptor único por ID y token
    const badId = client({ 'X-Forwarded-For': '203.0.113.20' });
    await badId.open();
    badId.send({ type: 'CONNECT', role: 'receiver', device_id: 'otro_telefono', token: RX_TOKEN, code: CODE });
    await sleep(150);
    check('receptor con device_id distinto rechazado (bad_device_id)', badId.last('CONNECT')?.error === 'bad_device_id' && badId.closeCode === 4001);

    const badTok = client({ 'X-Forwarded-For': '203.0.113.21' });
    await badTok.open();
    badTok.send({ type: 'CONNECT', role: 'receiver', device_id: DEVICE_ID, token: 'wrong-token', code: CODE });
    await sleep(150);
    check('receptor con token incorrecto rechazado (bad_token)', badTok.last('CONNECT')?.error === 'bad_token' && badTok.closeCode === 4001);

    const rx = client({ 'X-Forwarded-For': '203.0.113.22' });
    await rx.open();
    rx.send({ type: 'CONNECT', role: 'receiver', device_id: DEVICE_ID, token: RX_TOKEN, caps: ['pattern'] });
    await sleep(150);
    check('receptor único autorizado solo con device_id + token', rx.last('CONNECT')?.ok === true && rx.last('CONNECT')?.device_id === DEVICE_ID);

    // 5. AttemptLimiter por IP real tras X-Forwarded-For (no bloquea otras IPs)
    for (let i = 0; i < 5; i++) {
      const bf = client({ 'X-Forwarded-For': '1.2.3.4, 203.0.113.99' });
      await bf.open();
      bf.send({ type: 'CONNECT', role: 'receiver', device_id: DEVICE_ID, token: 'bad' });
      await sleep(60);
    }
    const blockedIp = client({ 'X-Forwarded-For': '203.0.113.99' });
    await blockedIp.open();
    blockedIp.send({ type: 'CONNECT', role: 'receiver', device_id: DEVICE_ID, token: RX_TOKEN });
    await sleep(120);
    check('AttemptLimiter bloquea la IP atacante detrás de proxy', blockedIp.closeCode === 4029);

    // 6. Edición silenciosa (SILENT_MOVE) + retroceso (UNDO_MOVE) + pulso selectivo (PULSE_MOVE) + PATTERN/CANCEL
    rx.msgs.length = 0;
    const s1 = await tx.call('SILENT_MOVE', { from: 'e2', to: 'e4' });
    const s2 = await tx.call('SILENT_MOVE', { from: 'e7', to: 'e5' });
    const s3 = await tx.call('SILENT_MOVE', { from: 'g1', to: 'f3' });
    await sleep(100);
    check('SILENT_MOVE mueve blancas y negras sin enviar pulsos ni PATTERN', s1.ok && s2.ok && s3.ok && !rx.has('PRESS') && !rx.has('PATTERN'));
    check('SILENT_MOVE devuelve patrón Morse precalculado', typeof s3.pattern === 'string' && s3.total_ms > 0);
    check('GAME_STATE refleja 3 semijugadas silenciosas', tx.last('GAME_STATE')?.moves.length === 3);

    const u1 = await tx.call('UNDO_MOVE');
    await sleep(60);
    check('UNDO_MOVE retrocede 1 jugada (vuelve turno blancas)', u1.ok && tx.last('GAME_STATE')?.moves.length === 2 && tx.last('GAME_STATE')?.turn === 'w');

    const s4 = await tx.call('SILENT_MOVE', { from: 'f1', to: 'c4' });
    await sleep(80);
    check('tras retroceder se puede jugar otra variante sin pulsar', s4.ok && tx.last('GAME_STATE')?.last_move.to === 'c4' && !rx.has('PATTERN'));

    const pm = await tx.call('PULSE_MOVE', { from: 'f1', to: 'c4' });
    await sleep(120);
    check('PULSE_MOVE envía único PATTERN para la jugada elegida sin duplicar jugada', pm.ok && pm.sent && tx.last('GAME_STATE')?.moves.length === 3 && rx.has('PATTERN') && !rx.has('PRESS'));

    await tx.call('CANCEL');
    await sleep(80);
    check('CANCEL envía CANCEL al receptor con capacidad pattern', rx.has('CANCEL'));

    // Retroceder hasta el inicio y probar error no_moves
    await tx.call('UNDO_MOVE');
    await tx.call('UNDO_MOVE');
    await tx.call('UNDO_MOVE');
    const uEmpty = await tx.call('UNDO_MOVE');
    check('UNDO_MOVE en posición inicial devuelve no_moves', uEmpty.ok === false && uEmpty.error === 'no_moves');

    tx.ws.terminate();
    rx.ws.terminate();
  } catch (e) {
    console.error('Error en prueba Northflank/Edición:', e);
    failed++;
  } finally {
    srv.kill();
    fs.rmSync(cfgPath, { force: true });
  }
  console.log(failed ? `\n${failed} prueba(s) Northflank/Edición fallaron` : '\nPruebas Northflank y Edición pasaron');
  process.exit(failed ? 1 : 0);
})();
