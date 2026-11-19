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
  // --- ajedrez ---
  morse_mode: 'binary', // 'standard' | 'binary' | 'hybrid' (binary: el más corto, ver docs/BENCHMARK.md)
  unit_ms: 150, // unidad T (80–300)
  queue_policy: 'queue', // 'queue' | 'replace'
  group_pulses: false, // híbrido: agrupar pulsos
  max_queue: 5, // máx. jugadas pendientes en la cola de pulsos
  morse_timing: {}, // sobrescribe constantes de morse.js (en unidades T), p. ej. {"hybridSquareGap": 10}
};

function randomCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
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
  // Saneado de los ajustes de ajedrez (un config.json editado a mano no debe poder romper el servidor).
  if (!['standard', 'binary', 'hybrid'].includes(merged.morse_mode)) merged.morse_mode = DEFAULTS.morse_mode;
  if (!(Number.isInteger(merged.unit_ms) && merged.unit_ms >= 80 && merged.unit_ms <= 300)) merged.unit_ms = DEFAULTS.unit_ms;
  if (!['queue', 'replace'].includes(merged.queue_policy)) merged.queue_policy = DEFAULTS.queue_policy;
  merged.group_pulses = merged.group_pulses === true;
  if (!(Number.isInteger(merged.max_queue) && merged.max_queue >= 1 && merged.max_queue <= 20)) merged.max_queue = DEFAULTS.max_queue;
  if (!merged.morse_timing || typeof merged.morse_timing !== 'object' || Array.isArray(merged.morse_timing)) merged.morse_timing = {};
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2));
  } catch (e) {
    console.warn('No se pudo guardar config.json:', e.message);
  }
  return merged;
}

module.exports = { load, CONFIG_PATH, BASE_DIR };
