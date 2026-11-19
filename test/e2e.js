'use strict';
// Prueba de extremo a extremo con clientes simulados (receptor Android + transmisor).
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

const PORT = 18765;
const CODE = '424242';
const cfgPath = path.join(os.tmpdir(), `morsevibe-test-${process.pid}.json`);
fs.writeFileSync(
  cfgPath,
  JSON.stringify({ port: PORT, pairing_code: CODE, open_browser: false, max_press_ms: 1500, transmitter_timeout_ms: 800 })
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
function check(name, cond) {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}`);
  if (!cond) failed++;
}

function client(headers = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers });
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
  const srv = spawn('node', [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, MORSEVIBE_CONFIG: cfgPath },
    stdio: 'ignore',
  });
  await sleep(800);

  try {
    // 1. HTTP: interfaz local OK
    const r = await fetch(`http://127.0.0.1:${PORT}/`);
    check('GET / devuelve la interfaz', r.status === 200 && (await r.text()).includes('MorseVibe Server'));

    // 2. Receptor con código incorrecto
    const bad = client();
    await bad.open();
    bad.send({ type: 'CONNECT', role: 'receiver', device_id: 'android_01', code: '000000' });
    await sleep(200);
    check('código incorrecto rechazado y cerrado', bad.last('CONNECT')?.ok === false && bad.closeCode === 4001);

    // 3. Comandos sin CONNECT
    const anon = client();
    await anon.open();
    anon.send({ type: 'PRESS', device_id: 'x' });
    await sleep(200);
    check('PRESS sin autenticar cierra la conexión', anon.closeCode === 4003);

    // 4. Receptor válido
    const rx = client();
    await rx.open();
    rx.send({ type: 'CONNECT', role: 'receiver', device_id: 'android_01', code: CODE });
    await sleep(200);
    check('receptor con código correcto autorizado', rx.last('CONNECT')?.ok === true);

    // 5. Transmisor desde origen extraño (página web maliciosa) rechazado
    const evil = client({ Origin: 'http://evil.example.com' });
    await evil.open();
    evil.send({ type: 'CONNECT', role: 'transmitter' });
    await sleep(200);
    check('transmisor con Origin ajeno rechazado', evil.last('CONNECT')?.ok === false);

    // 6. Transmisor legítimo + PRESS/RELEASE
    const tx = client({ Origin: `http://localhost:${PORT}` });
    await tx.open();
    tx.send({ type: 'CONNECT', role: 'transmitter', device_id: 'pc_ui' });
    await sleep(200);
    check('transmisor recibe STATUS con receptor conectado', tx.last('STATUS')?.receiver_connected === true);

    tx.send({ type: 'PRESS', device_id: 'pc_ui' });
    await sleep(100);
    check('receptor recibe PRESS', rx.has('PRESS'));
    tx.send({ type: 'RELEASE', device_id: 'pc_ui' });
    await sleep(100);
    check('receptor recibe RELEASE', rx.has('RELEASE'));
    check('eventos con timestamp y seq', rx.last('PRESS')?.timestamp > 0 && rx.last('RELEASE')?.seq > rx.last('PRESS')?.seq);

    // 7. El receptor no puede inyectar PRESS
    const before = rx.msgs.filter((m) => m.type === 'PRESS').length;
    rx.send({ type: 'PRESS', device_id: 'android_01' });
    await sleep(100);
    check('receptor no puede enviar PRESS', rx.msgs.filter((m) => m.type === 'PRESS').length === before);

    // 8. Transmisor cae con PRESS activo => RELEASE
    rx.msgs.length = 0;
    tx.send({ type: 'PRESS', device_id: 'pc_ui' });
    await sleep(100);
    tx.ws.terminate();
    await sleep(300);
    check('caída del transmisor envía RELEASE', rx.has('PRESS') && rx.has('RELEASE'));

    // 9. Transmisor sin heartbeat => RELEASE por timeout
    const tx2 = client({ Origin: `http://localhost:${PORT}` });
    await tx2.open();
    tx2.send({ type: 'CONNECT', role: 'transmitter' });
    await sleep(150);
    rx.msgs.length = 0;
    tx2.send({ type: 'PRESS' });
    await sleep(1400);
    check('timeout del transmisor suelta la pulsación', rx.has('RELEASE'));

    // 10. Duración máxima de pulsación
    tx2.send({ type: 'RELEASE' });
    await sleep(100);
    rx.msgs.length = 0;
    const hb = setInterval(() => tx2.send({ type: 'HEARTBEAT' }), 300);
    tx2.send({ type: 'PRESS' });
    await sleep(2100);
    clearInterval(hb);
    check('máximo de pulsación fuerza RELEASE', rx.has('RELEASE'));

    // 11. Heartbeat del servidor hacia el receptor
    check('servidor envía HEARTBEAT al receptor', rx.has('HEARTBEAT'));

    // 12. Segundo receptor reemplaza al primero
    const rx2 = client();
    await rx2.open();
    rx2.send({ type: 'CONNECT', role: 'receiver', device_id: 'android_01', code: CODE });
    await sleep(200);
    check('un solo receptor: el nuevo reemplaza al anterior', rx2.last('CONNECT')?.ok === true && rx.closeCode === 4002);

    // 13. Receptor cierra => STATUS desconectado
    rx2.ws.terminate();
    await sleep(300);
    check('transmisor ve al Android desconectado', tx2.last('STATUS')?.receiver_connected === false);

    // ================= MorseChess (ver test/e2e-chess.js) =================
    tx2.ws.terminate();
    await sleep(100);
    await require('./e2e-chess')({ client, check, sleep, PORT, CODE });
  } catch (e) {
    console.error('Error en prueba:', e);
    failed++;
  } finally {
    srv.kill();
    fs.rmSync(cfgPath, { force: true });
  }
  console.log(failed ? `\n${failed} prueba(s) fallaron` : '\nTodas las pruebas pasaron');
  process.exit(failed ? 1 : 0);
})();
