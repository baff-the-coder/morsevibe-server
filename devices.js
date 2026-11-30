'use strict';
const os = require('os');
const crypto = require('crypto');

/** IPv4 locales (no loopback), privadas primero. */
function localIPs() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal) out.push(i.address);
    }
  }
  const isPrivate = (ip) =>
    /^192\.168\./.test(ip) || /^10\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
  out.sort((a, b) => Number(isPrivate(b)) - Number(isPrivate(a)));
  return out;
}

function isLoopback(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

/** Obtiene la IP del cliente; si hay proxy de confianza, toma el último salto de X-Forwarded-For. */
function clientIp(req, trustProxy = false) {
  if (trustProxy) {
    const xff = req.headers && req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
      if (parts.length) return parts[parts.length - 1];
    }
  }
  return (req.socket && req.socket.remoteAddress) || '';
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/** Limita intentos fallidos de código por IP. */
class AttemptLimiter {
  constructor(max = 5, windowMs = 60000) {
    this.max = max;
    this.windowMs = windowMs;
    this.map = new Map();
  }
  blocked(ip) {
    const e = this.map.get(ip);
    if (!e) return false;
    if (Date.now() - e.first > this.windowMs) {
      this.map.delete(ip);
      return false;
    }
    return e.count >= this.max;
  }
  fail(ip) {
    const e = this.map.get(ip);
    if (!e || Date.now() - e.first > this.windowMs) this.map.set(ip, { first: Date.now(), count: 1 });
    else e.count++;
  }
  ok(ip) {
    this.map.delete(ip);
  }
}

/** Cola local que convierte duraciones Morse en eventos PRESS/RELEASE. */
class PulseQueue {
  constructor(onEvent, onChange = () => {}) {
    this.items = []; // { id, startAt, endAt, events }
    this.onEvent = onEvent;
    this.onChange = onChange;
    this.timer = null;
    this.id = 0;
  }
  newId() {
    return ++this.id;
  }
  add(id, timings, now = Date.now()) {
    const totalMs = timings.reduce((sum, value) => sum + value, 0);
    const startAt = this.items.length ? Math.max(now, this.items[this.items.length - 1].endAt) : now;
    const events = [];
    let elapsed = 0;
    timings.forEach((value, index) => {
      if (index % 2 === 1 && value > 0) {
        events.push({ at: startAt + elapsed, type: 'PRESS' });
        events.push({ at: startAt + elapsed + value, type: 'RELEASE' });
      }
      elapsed += value;
    });
    this.items.push({ id, startAt, endAt: startAt + totalMs, events });
    this.schedule();
    return { startAt, startInMs: startAt - now };
  }
  schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.items.length) return;
    const now = Date.now();
    const nextAt = Math.min(...this.items.map((item) => {
      const eventAt = item.events.length ? item.events[0].at : Infinity;
      return Math.min(eventAt, item.endAt);
    }));
    this.timer = setTimeout(() => this.run(), Math.max(0, nextAt - now));
  }
  run() {
    this.timer = null;
    const now = Date.now();
    const due = [];
    for (const item of this.items) {
      while (item.events.length && item.events[0].at <= now) due.push(item.events.shift());
    }
    due.sort((a, b) => a.at - b.at);
    for (const event of due) this.onEvent(event.type);
    const before = this.items.length;
    this.items = this.items.filter((item) => item.endAt > now);
    if (before !== this.items.length) this.onChange();
    this.schedule();
  }
  clear() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const had = this.items.length > 0;
    this.items = [];
    if (had) this.onChange();
    return had;
  }
  get length() {
    return this.items.length;
  }
  playing(now = Date.now()) {
    return this.items.some((item) => item.startAt <= now && now < item.endAt);
  }
}

/** Estado de dispositivos: un solo receptor autorizado + transmisores locales. */
class DeviceManager {
  constructor() {
    this.receiver = null; // { ws, id, lastSeen, ip }
    this.transmitters = new Set();
    this.pressed = false;
    this.manualPressed = false;
    this.pressStart = 0;
    this.lastTxSeen = 0;
    this.seq = 0;
    this.pulses = null;
    this.lastPulseSequence = null; // { timings, total_ms } de la última jugada enviada
  }
  nextSeq() {
    return ++this.seq;
  }
}

module.exports = { localIPs, isLoopback, clientIp, safeEqual, AttemptLimiter, PulseQueue, DeviceManager };
