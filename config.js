'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Junto al .exe cuando está empaquetado; junto al código en desarrollo.
const BASE_DIR = process.pkg ? path.dirname(process.execPath) : __dirname;
const CONFIG_PATH = process.env.MORSEVIBE_CONFIG || path.join(BASE_DIR, 'config.json');

const DEFAULTS = {
  port: 8765,
  pairing_code: null, // se genera la primera vez
  max_press_ms: 30000, // una pulsación nunca dura más que esto
  transmitter_timeout_ms: 3000, // sin señales del transmisor => RELEASE
  receiver_timeout_ms: 5000, // sin señales del receptor => desconectado
  open_browser: true,
  // --- despliegue en nube (Northflank) y control de acceso ---
  allow_remote_http: false,
  trust_proxy: false,
  public_host: null,
  transmitter_key: null,
  allowed_device_id: null,
  receiver_token: null,
  // --- ajedrez ---
  morse_mode: 'binary', // 'standard' | 'binary' | 'hybrid' (binary: el más corto, ver docs/BENCHMARK.md)
  unit_ms: 150, // unidad T (80–300)
  queue_policy: 'queue', // 'queue' | 'replace'
  group_pulses: false, // híbrido: agrupar pulsos
  max_queue: 5, // máx. jugadas pendientes en la cola de pulsos
  morse_timing: {}, // sobrescribe constantes de morse.js (en unidades T), p. ej. {"hybridSquareGap": 10}
};

function envBool(name) {
  const v = process.env[name];
  if (v === undefined || v === '') return undefined;
  const norm = String(v).trim().toLowerCase();
  if (norm === 'true' || norm === '1' || norm === 'yes') return true;
  if (norm === 'false' || norm === '0' || norm === 'no') return false;
  return undefined;
}

function envInt(name, min, max) {
  const v = process.env[name];
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  if (Number.isInteger(n) && n >= min && n <= max) return n;
  return undefined;
}

function envStr(name) {
  const v = process.env[name];
  if (v === undefined) return undefined;
  const trimmed = String(v).trim();
  return trimmed.length ? trimmed : null;
}

function randomCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

function sanitizeOptionalSecret(val) {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  return s.length ? s : null;
}

function load() {
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch {
    /* primera ejecución o archivo inválido */
  }
  const merged = { ...DEFAULTS, ...cfg };
  if (!/^\d{4,12}$/.test(String(merged.pairing_code || ''))) {
    merged.pairing_code = randomCode();
  }
  merged.pairing_code = String(merged.pairing_code);
  merged.open_browser = merged.open_browser !== false;
  merged.allow_remote_http = merged.allow_remote_http === true;
  merged.trust_proxy = merged.trust_proxy === true;
  merged.public_host = sanitizeOptionalSecret(merged.public_host);
  merged.transmitter_key = sanitizeOptionalSecret(merged.transmitter_key);
  merged.allowed_device_id = sanitizeOptionalSecret(merged.allowed_device_id);
  merged.receiver_token = sanitizeOptionalSecret(merged.receiver_token);
  if (!(Number.isInteger(merged.transmitter_timeout_ms) && merged.transmitter_timeout_ms >= 500 && merged.transmitter_timeout_ms <= 60000)) {
    merged.transmitter_timeout_ms = DEFAULTS.transmitter_timeout_ms;
  }
  if (!(Number.isInteger(merged.receiver_timeout_ms) && merged.receiver_timeout_ms >= 1000 && merged.receiver_timeout_ms <= 120000)) {
    merged.receiver_timeout_ms = DEFAULTS.receiver_timeout_ms;
  }
  // Saneado de los ajustes de ajedrez (un config.json editado a mano no debe poder romper el servidor).
  if (!['standard', 'binary', 'hybrid'].includes(merged.morse_mode)) merged.morse_mode = DEFAULTS.morse_mode;
  if (!(Number.isInteger(merged.unit_ms) && merged.unit_ms >= 80 && merged.unit_ms <= 300)) merged.unit_ms = DEFAULTS.unit_ms;
  if (!['queue', 'replace'].includes(merged.queue_policy)) merged.queue_policy = DEFAULTS.queue_policy;
  merged.group_pulses = merged.group_pulses === true;
  if (!(Number.isInteger(merged.max_queue) && merged.max_queue >= 1 && merged.max_queue <= 20)) merged.max_queue = DEFAULTS.max_queue;
  if (!merged.morse_timing || typeof merged.morse_timing !== 'object' || Array.isArray(merged.morse_timing)) merged.morse_timing = {};
  try {
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2));
  } catch (e) {
    console.warn('No se pudo guardar config.json:', e.message);
  }

  // Sobrescrituras por variables de entorno en tiempo de ejecución (no se persisten secretos en disco).
  const envOpenBrowser = envBool('OPEN_BROWSER');
  if (envOpenBrowser !== undefined) merged.open_browser = envOpenBrowser;
  const envRemote = envBool('ALLOW_REMOTE_HTTP');
  if (envRemote !== undefined) merged.allow_remote_http = envRemote;
  const envProxy = envBool('TRUST_PROXY');
  if (envProxy !== undefined) merged.trust_proxy = envProxy;
  const envPairing = envStr('PAIRING_CODE');
  if (envPairing && /^\d{4,12}$/.test(envPairing)) merged.pairing_code = envPairing;
  const envPublicHost = envStr('PUBLIC_HOST');
  if (envPublicHost !== undefined) merged.public_host = envPublicHost;
  const envTxKey = envStr('TRANSMITTER_KEY');
  if (envTxKey !== undefined) merged.transmitter_key = envTxKey;
  const envAllowedDevice = envStr('ALLOWED_DEVICE_ID');
  if (envAllowedDevice !== undefined) merged.allowed_device_id = envAllowedDevice;
  const envRxToken = envStr('RECEIVER_TOKEN');
  if (envRxToken !== undefined) merged.receiver_token = envRxToken;
  const envTxTimeout = envInt('TRANSMITTER_TIMEOUT_MS', 500, 60000);
  if (envTxTimeout !== undefined) merged.transmitter_timeout_ms = envTxTimeout;
  const envRxTimeout = envInt('RECEIVER_TIMEOUT_MS', 1000, 120000);
  if (envRxTimeout !== undefined) merged.receiver_timeout_ms = envRxTimeout;

  if (merged.allow_remote_http && !merged.transmitter_key) {
    throw new Error('ALLOW_REMOTE_HTTP=true requiere TRANSMITTER_KEY para habilitar acceso remoto.');
  }

  return merged;
}

module.exports = { load, CONFIG_PATH, BASE_DIR };
