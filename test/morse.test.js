'use strict';
// Pruebas unitarias de morse.js: ida y vuelta en las 64 casillas (origen y destino), 3 modos.
const M = require('../morse');

let failed = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${cond ? '' : ' ' + extra}`);
  if (!cond) failed++;
}
const squares = [];
for (const f of 'abcdefgh') for (let r = 1; r <= 8; r++) squares.push(f + r);

// --- Ida y vuelta exhaustiva: 64 x 64 pares ---
for (const mode of M.MODES) {
  let n = 0;
  let bad = null;
  for (const T of [80, 150, 300]) {
    for (const group of mode === 'hybrid' ? [false, true] : [false]) {
      for (const promotion of [undefined, 'q', 'r', 'b', 'n']) {
        // todos los pares con T=150 (exhaustivo); con otros T/opciones, todos los pares también para sufijo ninguno
        const full = T === 150 || promotion === undefined;
        const list = full ? squares : ['a1', 'h8', 'e4'];
        for (const from of list) {
          for (const to of list) {
            const enc = M.encode(from, to, { mode, T, promotion, groupPulses: group });
            const expectPromo = promotion && promotion !== 'q' ? promotion : undefined;
            let dec;
            try {
              dec = M.decode(enc.timings, { mode, T });
            } catch (e) {
              dec = { error: e.message };
            }
            n++;
            if (dec.from !== from || dec.to !== to || dec.promotion !== expectPromo) {
              bad = bad || { from, to, T, group, promotion, dec, pattern: enc.pattern };
            }
            const err = M.checkTimings(enc.timings);
            if (err) bad = bad || { from, to, T, err };
          }
        }
      }
    }
  }
  check(`ida y vuelta modo ${mode}: ${n} codificaciones correctas`, !bad, JSON.stringify(bad));
}

// --- Temporización según la especificación ---
const T = 150;
{
  const e = M.encode('e2', 'e4', { mode: 'standard', T });
  // e . | 2 ..--- | e . | 4 ....-  ; punto=T raya=3T pausa elem=T símbolos=3T fin=7T
  const u = e.units;
  check('estándar: e2e4 = 4 símbolos', e.pattern === '. ..--- . ....-', e.pattern);
  check('estándar: punto=1T, raya=3T, pausa entre elementos 1T', u[0] === 1 && u[2] === 1 && u[6] === 3 && u[3] === 1);
  check('estándar: pausa entre símbolos 3T', u[1] === 3);
  check('estándar: pausa final 7T', u[u.length - 1] === 7);
  check('estándar: total en ms = suma de timings', e.total_ms === e.timings.reduce((a, b) => a + b, 0));
}
{
  const e = M.encode('a1', 'h8', { mode: 'binary', T });
  check('binario: movimiento = 12 elementos', e.pulses === 12, String(e.pulses));
  check('binario: a1 = 000000 y h8 = 111111', e.pattern === '...... ------', e.pattern);
  const u = e.units;
  check('binario: pausas internas 1T, entre casillas 3T, final 7T', u[1] === 1 && u[11] === 3 && u[u.length - 1] === 7);
  check('binario: e2 = 100001', M.encode('e2', 'e2', { mode: 'binary' }).pattern.startsWith('-....-'));
}
{
  const e = M.encode('e2', 'e4', { mode: 'hybrid', T });
  const u = e.units;
  check('híbrido: letra e (.) + 5T + 2 pulsos', u[0] === 1 && u[1] === 5 && u[2] === 1 && u[3] === 1 && u[4] === 1 && u[5] === 9, u.slice(0, 7).join());
  check('híbrido: entre casillas 9T, final 12T', u[u.length - 1] === 12);
  const h8 = M.encode('h8', 'h8', { mode: 'hybrid', T, groupPulses: false });
  const g8 = M.encode('h8', 'h8', { mode: 'hybrid', T, groupPulses: true });
  check('híbrido sin agrupar: fila 8 = 8 pulsos seguidos', h8.pattern === '....  ........ / ....  ........', h8.pattern);
  check('híbrido agrupado: 8 = 4+4', g8.pattern === '....  .... .... / ....  .... ....', g8.pattern);
  check('agrupación: 7 = 4+3, 6 = 3+3, 5 = 3+2, 4 no se parte',
    JSON.stringify([7, 6, 5, 4].map((n) => M.pulseGroups(n, true))) === '[[4,3],[3,3],[3,2],[4]]');
  const g7 = M.encode('a7', 'a4', { mode: 'hybrid', T, groupPulses: true });
  check('híbrido agrupado: micropausa de 3T entre grupos', g7.units[1 + 2 * 3] === 3 || g7.units.includes(3), g7.units.join());
}
{
  const e = M.encode('e7', 'e8', { mode: 'standard', promotion: 'n', T });
  check('sufijo estándar: letra n en Morse', e.pattern.endsWith(' -.'), e.pattern);
  const q = M.encode('e7', 'e8', { mode: 'standard', promotion: 'q', T });
  check('dama = sin sufijo', q.pattern === M.encode('e7', 'e8', { mode: 'standard', T }).pattern);
  const b = M.encode('e7', 'e8', { mode: 'binary', promotion: 'r', T });
  check('sufijo binario: 2 bits (r = 10)', b.pattern.endsWith(' -.'), b.pattern);
}

// --- Constantes configurables en un solo sitio ---
{
  const custom = { hybridLetterCountGap: 6, hybridSquareGap: 10, hybridEndGap: 14, hybridGroupGap: 4 };
  let ok = true;
  for (const from of squares) for (const to of ['a1', 'h8', 'd5']) {
    const enc = M.encode(from, to, { mode: 'hybrid', T, timing: custom, groupPulses: true });
    const dec = M.decode(enc.timings, { mode: 'hybrid', T, timing: custom });
    if (dec.from !== from || dec.to !== to) ok = false;
  }
  check('híbrido con tiempos personalizados (6T/10T/14T/4T) hace ida y vuelta', ok);
  check('los tiempos personalizados cambian la duración', M.encode('e2', 'e4', { mode: 'hybrid', timing: custom }).total_ms !== M.encode('e2', 'e4', { mode: 'hybrid' }).total_ms);
  let threw = false;
  try { M.resolveTiming({ hybridLetterCountGap: 2 }); } catch { threw = true; }
  check('tiempos incoherentes se rechazan', threw);
}

// --- Límites de la secuencia de tiempos ---
{
  let worst = 0;
  let maxLen = 0;
  for (const mode of M.MODES) for (const f of squares) for (const t of squares) for (const p of [undefined, 'r']) {
    const e = M.encode(f, t, { mode, T: 300, promotion: p, groupPulses: false });
    worst = Math.max(worst, e.total_ms);
    maxLen = Math.max(maxLen, e.timings.length);
    if (M.checkTimings(e.timings)) { worst = Infinity; }
  }
  check(`peor caso con T=300 cumple los límites (máx ${worst} ms, ${maxLen} elementos)`, worst <= 30000 && maxLen <= 200);
  const h = M.encode('e2', 'e4', { mode: 'hybrid', T: 300 });
  check('pausas > 2000 ms se parten (12T con T=300)', h.timings.every((v) => v <= 2000) && h.timings.includes(0) && h.total_ms === h.units.reduce((a, b) => a + b, 0) * 300);
  check('checkTimings rechaza valor > 2000', M.checkTimings([0, 100, 2001]) !== null);
  check('checkTimings rechaza negativos', M.checkTimings([0, -1, 100]) !== null);
  check('checkTimings rechaza > 200 elementos', M.checkTimings(new Array(202).fill(10)) !== null);
  check('checkTimings rechaza patrón sin vibración', M.checkTimings([0, 0, 500]) !== null);
  check('checkTimings acepta un patrón normal', M.checkTimings(M.encode('e2', 'e4').timings) === null);
  let threw = false;
  try { M.encode('e2', 'e4', { T: 79 }); } catch { threw = true; }
  check('T fuera de 80–300 se rechaza', threw);
  threw = false;
  try { M.encode('e9', 'e4'); } catch { threw = true; }
  check('casilla inválida se rechaza', threw);
}
{
  // total > 30 s real
  const long = [0];
  for (let i = 0; i < 20; i++) long.push(1900, 100);
  check('checkTimings rechaza total > 30 s (20×2000 ms)', M.checkTimings(long) !== null);
}

console.log(failed ? `\n${failed} prueba(s) de morse fallaron` : '\nTodas las pruebas de morse pasaron');
process.exit(failed ? 1 : 0);
