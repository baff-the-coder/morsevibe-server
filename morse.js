'use strict';
// Codificación Morse de un movimiento de ajedrez (casilla origen + casilla destino).
// Módulo independiente: no depende del servidor ni del motor de ajedrez.
//
// Salida de encode():
//   pattern   cadena de puntos y rayas legible ('.' '-' y espacios)
//   durations lista [vibrar, pausa, vibrar, pausa, ...] en ms (termina con la pausa final)
//   timings   formato de red para VibrationEffect.createWaveform: [pausa_inicial=0, vibrar, pausa, ...]
//             (ninguna pausa supera 2000 ms: las largas se parten con segmentos de vibración de 0 ms)
//   total_ms  suma de timings (incluye la pausa final)
//
// Todos los tiempos relativos están en UN SOLO SITIO: DEFAULT_TIMING (en unidades T).

const MODES = Object.freeze(['standard', 'binary', 'hybrid']);

/** Tiempos relativos en unidades T. Editar aquí (o en config.json -> morse_timing). */
const DEFAULT_TIMING = Object.freeze({
  dot: 1, // punto
  dash: 3, // raya
  elementGap: 1, // pausa entre elementos de un mismo símbolo
  symbolGap: 3, // pausa entre símbolos (estándar y binario: también entre casillas y antes del sufijo)
  endGap: 7, // pausa al final del movimiento (estándar y binario)
  // --- modo híbrido (letra + conteo) ---
  hybridLetterCountGap: 5, // entre la letra de columna y los pulsos de fila
  hybridSquareGap: 9, // entre la casilla origen y la destino (y antes del sufijo de coronación)
  hybridEndGap: 12, // al final del movimiento
  hybridGroupGap: 3, // micropausa entre grupos de pulsos (opción "agrupar pulsos")
});

/** Límites de la secuencia Morse que el servidor convierte en eventos PRESS/RELEASE. */
const LIMITS = Object.freeze({
  maxElements: 200,
  maxValueMs: 2000,
  maxTotalMs: 30000,
  minUnitMs: 80,
  maxUnitMs: 300,
  defaultUnitMs: 150,
});

const MORSE = Object.freeze({
  a: '.-', b: '-...', c: '-.-.', d: '-..', e: '.', f: '..-.', g: '--.', h: '....',
  n: '-.', r: '.-.',
  1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..',
});
const MORSE_REV = Object.freeze(Object.fromEntries(Object.entries(MORSE).map(([k, v]) => [v, k])));

/** Sufijo de coronación (solo si no es dama). Estándar: letra Morse. Binario: 2 bits. */
const PROMO_STD = Object.freeze({ r: 'r', b: 'b', n: 'n' });
const PROMO_BITS = Object.freeze({ n: '00', b: '01', r: '10' }); // '11' reservado
const PROMO_BITS_REV = Object.freeze({ '00': 'n', '01': 'b', '10': 'r' });

class MorseError extends Error {}

function resolveTiming(overrides) {
  const t = { ...DEFAULT_TIMING };
  for (const [k, v] of Object.entries(overrides || {})) {
    if (!(k in t)) throw new MorseError(`Tiempo desconocido: ${k}`);
    if (!Number.isInteger(v) || v < 1 || v > 40) throw new MorseError(`Tiempo inválido ${k}=${v} (entero 1–40 unidades T)`);
    t[k] = v;
  }
  if (!(t.dot < t.dash)) throw new MorseError('dot debe ser menor que dash');
  if (!(t.elementGap < t.symbolGap)) throw new MorseError('elementGap debe ser menor que symbolGap');
  if (!(t.symbolGap <= t.endGap)) throw new MorseError('endGap debe ser >= symbolGap');
  if (!(t.elementGap < t.hybridGroupGap && t.hybridGroupGap < t.hybridLetterCountGap && t.hybridLetterCountGap < t.hybridSquareGap))
    throw new MorseError('Híbrido: elementGap < hybridGroupGap < hybridLetterCountGap < hybridSquareGap');
  if (!(t.hybridSquareGap <= t.hybridEndGap)) throw new MorseError('hybridEndGap debe ser >= hybridSquareGap');
  return Object.freeze(t);
}

function checkUnit(T) {
  if (!Number.isInteger(T) || T < LIMITS.minUnitMs || T > LIMITS.maxUnitMs)
    throw new MorseError(`T debe ser un entero entre ${LIMITS.minUnitMs} y ${LIMITS.maxUnitMs} ms`);
}

function parseSquare(sq) {
  if (typeof sq !== 'string' || !/^[a-h][1-8]$/.test(sq)) throw new MorseError(`Casilla inválida: ${sq}`);
  return { file: sq[0], rank: sq[1], f: sq.charCodeAt(0) - 97, r: sq.charCodeAt(1) - 49 };
}

// ---------------------------------------------------------------------------
// Construcción: lista de elementos [on, gapAfter] en unidades T
// ---------------------------------------------------------------------------

function pushCode(els, code, tm, lastGap) {
  for (let i = 0; i < code.length; i++) els.push([code[i] === '.' ? tm.dot : tm.dash, i === code.length - 1 ? lastGap : tm.elementGap]);
}

function bits3(n) {
  return n.toString(2).padStart(3, '0');
}
const bitsToCode = (bits) => bits.replace(/0/g, '.').replace(/1/g, '-');

function buildStandard(a, b, promo, tm) {
  const chars = [a.file, a.rank, b.file, b.rank];
  if (promo) chars.push(PROMO_STD[promo]);
  const els = [];
  const parts = [];
  chars.forEach((ch, i) => {
    pushCode(els, MORSE[ch], tm, i === chars.length - 1 ? tm.endGap : tm.symbolGap);
    parts.push(MORSE[ch]);
  });
  return { els, pattern: parts.join(' ') };
}

function buildBinary(a, b, promo, tm) {
  const codes = [bitsToCode(bits3(a.f) + bits3(a.r)), bitsToCode(bits3(b.f) + bits3(b.r))];
  if (promo) codes.push(bitsToCode(PROMO_BITS[promo]));
  const els = [];
  codes.forEach((c, i) => pushCode(els, c, tm, i === codes.length - 1 ? tm.endGap : tm.symbolGap));
  return { els, pattern: codes.join(' ') };
}

/** Reparte n pulsos en grupos: a partir de 5 y con agrupación, 2 grupos (mitad redondeada hacia arriba): 8=4+4, 7=4+3, 5=3+2. */
function pulseGroups(n, group) {
  if (group && n >= 5) {
    const g1 = Math.ceil(n / 2);
    return [g1, n - g1];
  }
  return [n];
}

function buildHybrid(a, b, promo, tm, group) {
  const els = [];
  const sq = [];
  const squares = [a, b];
  squares.forEach((s, i) => {
    pushCode(els, MORSE[s.file], tm, tm.hybridLetterCountGap);
    const n = Number(s.rank);
    const groups = pulseGroups(n, group);
    groups.forEach((g, gi) => {
      for (let k = 0; k < g; k++) {
        const lastOfGroup = k === g - 1;
        const lastGroup = gi === groups.length - 1;
        let gap = tm.elementGap;
        if (lastOfGroup) gap = lastGroup ? tm.hybridSquareGap : tm.hybridGroupGap;
        els.push([tm.dot, gap]);
      }
    });
    sq.push(`${MORSE[s.file]}  ${groups.map((g) => '.'.repeat(g)).join(' ')}`);
  });
  let pattern = sq.join(' / ');
  if (promo) {
    pushCode(els, MORSE[PROMO_STD[promo]], tm, tm.hybridEndGap);
    pattern += ` / ${MORSE[PROMO_STD[promo]]}`;
  } else {
    els[els.length - 1][1] = tm.hybridEndGap;
  }
  return { els, pattern };
}

/** Parte pausas > 2000 ms en varias pausas separadas por vibraciones de 0 ms. */
function toWire(durations, maxValue = LIMITS.maxValueMs) {
  const wire = [0];
  durations.forEach((ms, i) => {
    if (i % 2 === 0) {
      if (ms > maxValue) throw new MorseError(`Un pulso de ${ms} ms supera ${maxValue} ms (reduce T)`);
      wire.push(ms);
    } else {
      let rest = ms;
      while (rest > maxValue) {
        wire.push(maxValue, 0);
        rest -= maxValue;
      }
      wire.push(rest);
    }
  });
  return wire;
}

/**
 * Codifica un movimiento.
 * @param {string} from  casilla origen ('e2')
 * @param {string} to    casilla destino ('e4')
 * @param {object} opts  { mode, T, promotion ('q'|'r'|'b'|'n'|undefined), groupPulses, timing }
 */
function encode(from, to, opts = {}) {
  const mode = opts.mode || 'standard';
  if (!MODES.includes(mode)) throw new MorseError(`Modo desconocido: ${mode}`);
  const T = opts.T === undefined ? LIMITS.defaultUnitMs : opts.T;
  checkUnit(T);
  const tm = resolveTiming(opts.timing);
  const a = parseSquare(from);
  const b = parseSquare(to);
  let promo = opts.promotion ? String(opts.promotion).toLowerCase() : undefined;
  if (promo !== undefined && !/^[qrbn]$/.test(promo)) throw new MorseError(`Coronación inválida: ${promo}`);
  if (promo === 'q') promo = undefined; // la dama es el valor por defecto: sin sufijo

  let built;
  if (mode === 'standard') built = buildStandard(a, b, promo, tm);
  else if (mode === 'binary') built = buildBinary(a, b, promo, tm);
  else built = buildHybrid(a, b, promo, tm, !!opts.groupPulses);

  const units = built.els.flat(); // [on, gap, on, gap, ...]
  const durations = units.map((u) => u * T);
  const timings = toWire(durations);
  const total_ms = timings.reduce((s, x) => s + x, 0);
  if (timings.length > LIMITS.maxElements) throw new MorseError(`Patrón con ${timings.length} elementos (máx. ${LIMITS.maxElements})`);
  if (total_ms > LIMITS.maxTotalMs) throw new MorseError(`Patrón de ${total_ms} ms (máx. ${LIMITS.maxTotalMs} ms): reduce T`);
  return {
    mode,
    from,
    to,
    promotion: promo,
    T,
    pattern: built.pattern,
    units,
    durations,
    timings,
    total_ms,
    pulses: built.els.length,
  };
}

// ---------------------------------------------------------------------------
// Decodificación (para pruebas de ida y vuelta y para depurar)
// ---------------------------------------------------------------------------

/** Timings de red -> lista de elementos [on_u, gap_u] en unidades T (fusiona los segmentos de 0 ms). */
function elementsFromTimings(timings, T) {
  const segs = [];
  timings.forEach((ms, i) => {
    if (!(ms > 0)) return;
    const on = i % 2 === 1;
    const last = segs[segs.length - 1];
    if (last && last.on === on) last.ms += ms;
    else segs.push({ on, ms });
  });
  if (segs.length && !segs[0].on) segs.shift();
  const els = [];
  for (let i = 0; i < segs.length; i += 2) {
    els.push([Math.round(segs[i].ms / T), segs[i + 1] ? Math.round(segs[i + 1].ms / T) : null]);
  }
  return els;
}

const isDot = (u, tm) => u < (tm.dot + tm.dash) / 2;

function decodeSquare(fileCh, rankCh) {
  if (!/^[a-h]$/.test(fileCh) || !/^[1-8]$/.test(rankCh)) throw new MorseError(`Casilla decodificada inválida: ${fileCh}${rankCh}`);
  return fileCh + rankCh;
}

/** Corta la lista de elementos en grupos donde el hueco posterior cumple pred(gap). */
function splitBy(els, pred) {
  const groups = [];
  let cur = [];
  els.forEach(([on, gap], i) => {
    cur.push(on);
    if (gap !== null && pred(gap) && i !== els.length - 1) {
      groups.push({ ons: cur, gap });
      cur = [];
    }
  });
  if (cur.length) groups.push({ ons: cur, gap: null });
  return groups;
}

/**
 * Decodifica timings de red de vuelta a {from,to,promotion}.
 * opts: { mode, T, timing }
 */
function decode(timings, opts = {}) {
  const mode = opts.mode || 'standard';
  const T = opts.T === undefined ? LIMITS.defaultUnitMs : opts.T;
  const tm = resolveTiming(opts.timing);
  const els = elementsFromTimings(timings, T);
  if (!els.length) throw new MorseError('Patrón vacío');
  const code = (ons) => ons.map((u) => (isDot(u, tm) ? '.' : '-')).join('');

  if (mode === 'standard') {
    const groups = splitBy(els, (g) => g >= tm.symbolGap);
    if (groups.length !== 4 && groups.length !== 5) throw new MorseError(`Se esperaban 4 o 5 símbolos y hay ${groups.length}`);
    const ch = groups.map((g) => MORSE_REV[code(g.ons)]);
    if (ch.some((c) => c === undefined)) throw new MorseError('Símbolo Morse desconocido');
    const out = { from: decodeSquare(ch[0], ch[1]), to: decodeSquare(ch[2], ch[3]) };
    if (groups.length === 5) {
      if (!['r', 'b', 'n'].includes(ch[4])) throw new MorseError(`Sufijo de coronación inválido: ${ch[4]}`);
      out.promotion = ch[4];
    }
    return out;
  }

  if (mode === 'binary') {
    const groups = splitBy(els, (g) => g >= tm.symbolGap);
    if (groups.length !== 2 && groups.length !== 3) throw new MorseError(`Se esperaban 2 o 3 grupos y hay ${groups.length}`);
    const sq = (g) => {
      if (g.ons.length !== 6) throw new MorseError('Una casilla binaria necesita 6 elementos');
      const bits = g.ons.map((u) => (isDot(u, tm) ? '0' : '1')).join('');
      return decodeSquare('abcdefgh'[parseInt(bits.slice(0, 3), 2)], String(parseInt(bits.slice(3), 2) + 1));
    };
    const out = { from: sq(groups[0]), to: sq(groups[1]) };
    if (groups.length === 3) {
      if (groups[2].ons.length !== 2) throw new MorseError('El sufijo binario son 2 elementos');
      const p = PROMO_BITS_REV[groups[2].ons.map((u) => (isDot(u, tm) ? '0' : '1')).join('')];
      if (!p) throw new MorseError('Sufijo de coronación binario reservado');
      out.promotion = p;
    }
    return out;
  }

  if (mode === 'hybrid') {
    // Los huecos >= hybridLetterCountGap separan bloques; >= hybridSquareGap separan casillas/sufijo.
    const blocks = splitBy(els, (g) => g >= tm.hybridLetterCountGap);
    // Estructura: letra, conteo, letra, conteo, [letra de coronación]
    if (blocks.length !== 4 && blocks.length !== 5) throw new MorseError(`Se esperaban 4 o 5 bloques y hay ${blocks.length}`);
    const expectGap = [tm.hybridLetterCountGap, tm.hybridSquareGap, tm.hybridLetterCountGap, tm.hybridSquareGap];
    for (let i = 0; i < blocks.length - 1; i++) {
      if (blocks[i].gap !== expectGap[i]) throw new MorseError(`Pausa inesperada tras el bloque ${i + 1}: ${blocks[i].gap}T (esperada ${expectGap[i]}T)`);
    }
    const letter = (b) => MORSE_REV[code(b.ons)];
    const count = (b) => {
      if (b.ons.some((u) => !isDot(u, tm))) throw new MorseError('Los pulsos de fila deben ser puntos');
      return b.ons.length;
    };
    const out = {
      from: decodeSquare(letter(blocks[0]), String(count(blocks[1]))),
      to: decodeSquare(letter(blocks[2]), String(count(blocks[3]))),
    };
    if (blocks.length === 5) {
      const p = letter(blocks[4]);
      if (!['r', 'b', 'n'].includes(p)) throw new MorseError(`Sufijo de coronación inválido: ${p}`);
      out.promotion = p;
    }
    return out;
  }
  throw new MorseError(`Modo desconocido: ${mode}`);
}

/** Comprueba los tiempos Morse antes de programar los eventos PRESS/RELEASE. */
function checkTimings(timings) {
  if (!Array.isArray(timings)) return 'timings no es una lista';
  if (timings.length < 1 || timings.length > LIMITS.maxElements) return `número de elementos fuera de 1–${LIMITS.maxElements}`;
  let total = 0;
  for (const v of timings) {
    if (!Number.isInteger(v) || v < 0 || v > LIMITS.maxValueMs) return `valor fuera de 0–${LIMITS.maxValueMs} ms`;
    total += v;
  }
  if (total > LIMITS.maxTotalMs) return `total de ${total} ms supera ${LIMITS.maxTotalMs} ms`;
  if (!timings.some((v, i) => i % 2 === 1 && v > 0)) return 'no hay ninguna vibración';
  return null;
}

module.exports = {
  MODES,
  DEFAULT_TIMING,
  LIMITS,
  MORSE,
  MorseError,
  resolveTiming,
  encode,
  decode,
  checkTimings,
  elementsFromTimings,
  pulseGroups,
};
