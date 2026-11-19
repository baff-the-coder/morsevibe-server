'use strict';
// PRUEBA OPCIONAL de la interfaz en un navegador real (no forma parte de 'npm test').
// Requiere: npm i --no-save puppeteer-core   y   CHROME_PATH=/ruta/a/chrome (o chrome.exe)
// Hace clic en el tablero, envía e2e4, mueve al rival, cancela, cambia de color y pulsa Vibrar; imprime un resumen JSON.
if (!process.env.CHROME_PATH) { console.error('Define CHROME_PATH con la ruta de Chrome/Chromium.'); process.exit(2); }
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path');
const WebSocket = require('ws');
const puppeteer = require('puppeteer-core');
const S = require('os').tmpdir(), PORT = 18999, CODE = '111222';
const cfg = path.join(S, 'ui-cfg.json');
fs.writeFileSync(cfg, JSON.stringify({ port: PORT, pairing_code: CODE, open_browser: false }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const srv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, MORSEVIBE_CONFIG: cfg }, stdio: 'ignore' });
  await sleep(800);
  const pulseEvents = [];
  const rx = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  rx.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'PRESS' || m.type === 'RELEASE') pulseEvents.push(m); });
  await new Promise((r) => rx.on('open', r));
  rx.send(JSON.stringify({ type: 'CONNECT', role: 'receiver', device_id: 'android_01', code: CODE }));
  const hb = setInterval(() => rx.readyState === 1 && rx.send(JSON.stringify({ type: 'HEARTBEAT', device_id: 'android_01' })), 1000);
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'], headless: true });
  const page = await browser.newPage();
  await page.setViewport({ width: 1180, height: 900, deviceScaleFactor: 1 });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(`http://localhost:${PORT}/chess.html`);
  await sleep(700);
  const click = async (sq) => { const el = await page.$(`.sq[data-sq="${sq}"]`); await el.click(); await sleep(150); };
  const out = {};
  out.title = await page.title();
  out.squares = (await page.$$('.sq')).length;
  out.androidTxt = await page.$eval('#tAnd', (e) => e.textContent);
  out.firstSquareWhite = await page.$eval('#board .sq', (e) => e.dataset.sq); // a8 si blancas abajo
  await click('e2');
  out.targets = (await page.$$('.sq.tgt')).length;
  await click('e4');
  out.pattern = await page.$eval('#pattern', (e) => e.value);
  out.arrowShapes = await page.$$eval('#arrow *', (n) => n.length);
  out.sendDisabled = await page.$eval('#btnSend', (b) => b.disabled);
  out.pulseEventsBeforeSend = pulseEvents.length;
  await page.screenshot({ path: path.join(S, 'ui1.png') });
  await page.click('#btnSend'); await sleep(250);
  out.pulseEventsAfterSend = pulseEvents.length;
  out.firstPulseType = pulseEvents[0]?.type;
  // destello
  let flashSeen = false;
  for (let i = 0; i < 60; i++) { if (await page.$eval('#boardwrap', (e) => e.classList.contains('flash'))) { flashSeen = true; break; } await sleep(50); }
  out.flashSeen = flashSeen;
  await page.screenshot({ path: path.join(S, 'ui2.png') });
  out.moves = await page.$$eval('#moves li', (l) => l.map((x) => x.textContent));
  out.status = await page.$eval('#status', (e) => e.textContent);
  // turno del rival: clic en pieza propia no debe mover
  await click('d2');
  out.toastRivalTurn = await page.$eval('#msg', (e) => e.textContent);
  // rival manual
  await page.click('#rival summary'); await sleep(100);
  await page.type('#rivalMove', 'e7 e5'); await page.keyboard.press('Enter'); await sleep(250);
  out.movesAfterRival = await page.$$eval('#moves li', (l) => l.map((x) => x.textContent));
  out.pulseEventsAfterRival = pulseEvents.length;
  // ilegal
  await page.type('#rivalMove', 'a1 a8'); // ilegal (no hay pieza)
  await page.keyboard.press('Enter'); await sleep(250);
  out.toastIllegal = await page.$eval('#msg', (e) => e.textContent);
  // cancelar
  await page.click('#btnCancel'); await sleep(200);
  out.cancelClearsQueue = await page.$eval('#progbar', (e) => e.style.width === '0%');
  // cambio a negras: orientación
  await page.evaluate(() => (window.confirm = () => true));
  await page.click('#cBlack'); await sleep(400);
  out.firstSquareBlack = await page.$eval('#board .sq', (e) => e.dataset.sq); // h1 si negras abajo
  await page.screenshot({ path: path.join(S, 'ui3.png') });
  // vibrar manual
  await page.mouse.move(0, 0);
  const tx = await page.$('#tx'); const b = await tx.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down(); await sleep(150); await page.mouse.up(); await sleep(150);
  out.pressReceived = pulseEvents.some((p) => p.type === 'PRESS');
  out.errors = errors;
  console.log(JSON.stringify(out, null, 1));
  clearInterval(hb); await browser.close(); srv.kill(); rx.terminate();
})().catch((e) => { console.error(e); process.exit(1); });
