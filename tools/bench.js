'use strict';
// Benchmark de los tres modos Morse sobre el corpus de partidas. Genera ../docs/BENCHMARK.md
// Uso: npm run bench
const fs = require('fs');
const path = require('path');
const M = require('../morse');
const { corpus } = require('../test/games');

const T = M.LIMITS.defaultUnitMs;
const games = corpus({ randomGames: 16 });
const VARIANTS = [
  { id: 'standard', label: 'Morse estándar', opts: { mode: 'standard' } },
  { id: 'binary', label: 'Binario compacto', opts: { mode: 'binary' } },
  { id: 'hybrid', label: 'Híbrido (letra + conteo)', opts: { mode: 'hybrid' } },
  { id: 'hybrid-group', label: 'Híbrido, agrupando pulsos', opts: { mode: 'hybrid', groupPulses: true } },
];

const allMoves = games.flatMap((g) => g.moves);
const stats = VARIANTS.map((v) => {
  const ms = allMoves.map((m) => M.encode(m.from, m.to, { ...v.opts, T, promotion: m.promotion }));
  const durs = ms.map((e) => e.total_ms).sort((a, b) => a - b);
  const sum = durs.reduce((a, b) => a + b, 0);
  const units = ms.reduce((a, e) => a + e.units.reduce((x, y) => x + y, 0), 0) / ms.length;
  return {
    ...v,
    n: durs.length,
    mean: sum / durs.length,
    p95: durs[Math.floor(durs.length * 0.95)],
    max: durs[durs.length - 1],
    total: sum,
    meanUnits: units,
    meanPulses: ms.reduce((a, e) => a + e.pulses, 0) / ms.length,
  };
});

// Peor caso teórico sobre todas las casillas (con sufijo de coronación) a T=300.
const squares = [];
for (const f of 'abcdefgh') for (let r = 1; r <= 8; r++) squares.push(f + r);
// (se codifica con T=80 y se escala a 300 para poder medir también los casos que el codificador rechaza)
const worst = VARIANTS.map((v) => {
  let w = 0;
  for (const a of squares) for (const b of squares) {
    const units = M.encode(a, b, { ...v.opts, T: 80, promotion: 'r' }).units.reduce((x, y) => x + y, 0);
    w = Math.max(w, units * 300);
  }
  return { id: v.id, w };
});

const fmt = (ms) => `${(ms / 1000).toFixed(2)} s`;
const best = stats.filter((s) => s.id !== 'hybrid-group').reduce((a, b) => (b.mean < a.mean ? b : a));
const std = stats.find((s) => s.id === 'standard');
const hyb = stats.find((s) => s.id === 'hybrid');
const pct = (a, b) => `${(((b - a) / b) * 100).toFixed(0)} %`;

const nCastle = allMoves.filter((m) => /[kq]/.test(m.flags)).length;
const nEp = allMoves.filter((m) => m.flags.includes('e')).length;
const nPromo = allMoves.filter((m) => m.promotion).length;

let md = '';
md += '# Benchmark de modos Morse\n\n';
md += `Generado con \`npm run bench\` (\`tools/bench.js\`). Unidad T = ${T} ms (por defecto).\n\n`;
md += '## Corpus\n\n';
md += `- ${games.length} partidas: ${games.length - 16} clásicas (validadas por el motor de reglas) y 16 partidas aleatorias reproducibles (semillas 1–16, máx. 120 semijugadas).\n`;
md += `- ${allMoves.length} movimientos en total (de **ambos** colores; en el uso real solo vibra el color elegido, aproximadamente la mitad). Incluye ${nCastle} enroques, ${nEp} capturas al paso y ${nPromo} coronaciones.\n`;
md += '- Se mide el movimiento completo: origen + destino (+ sufijo si la coronación no es a dama) + pausa final.\n\n';
md += '## Resultados (T = 150 ms)\n\n';
md += '| Modo | Media | p95 | Máxima | Total corpus | Media en unidades T | Pulsos medios |\n|---|---:|---:|---:|---:|---:|---:|\n';
for (const s of stats)
  md += `| ${s.label} | ${fmt(s.mean)} | ${fmt(s.p95)} | ${fmt(s.max)} | ${(s.total / 60000).toFixed(1)} min | ${s.meanUnits.toFixed(1)} T | ${s.meanPulses.toFixed(1)} |\n`;
md += '\n## Escalado con la velocidad\n\n';
md += 'La duración es proporcional a T (la media en unidades T no cambia):\n\n';
md += '| Modo | Media a T=80 | Media a T=150 | Media a T=300 |\n|---|---:|---:|---:|\n';
for (const s of stats) md += `| ${s.label} | ${fmt(s.meanUnits * 80)} | ${fmt(s.meanUnits * 150)} | ${fmt(s.meanUnits * 300)} |\n`;
md += '\n## Peor caso teórico (todas las casillas, con sufijo de coronación, T = 300)\n\n';
md += `Límite del protocolo: ${M.LIMITS.maxTotalMs / 1000} s por patrón.\n\n`;
md += '| Modo | Peor movimiento posible | Margen | Estado |\n|---|---:|---:|---|\n';
for (const w of worst) {
  const over = w.w > M.LIMITS.maxTotalMs;
  md += `| ${VARIANTS.find((v) => v.id === w.id).label} | ${fmt(w.w)} | ${over ? '—' : fmt(M.LIMITS.maxTotalMs - w.w)} | ${over ? '**supera el límite**: el servidor lo rechaza (`pattern_too_long`) y hay que bajar T' : 'cabe'} |\n`;
}
md += '\nEl servidor nunca recorta un patrón: si no cabe en 30 s, lo rechaza con un mensaje claro y no vibra nada. Con T=150 (por defecto) todos los modos caben con mucho margen; solo a velocidades lentas, y sobre todo en el híbrido, algunos movimientos extremos (letras largas como c, b, f o g con fila 7–8) pueden no caber.\n\n';
md += '## Recomendación: modo por defecto\n\n';
md += `**${best.label}.** Es el más corto en media (${fmt(best.mean)} frente a ${fmt(std.mean)} del estándar y ${fmt(hyb.mean)} del híbrido: ${pct(best.mean, std.mean)} menos que el estándar y ${pct(best.mean, hyb.mean)} menos que el híbrido), también en máxima (${fmt(best.max)}) y en total.\n\n`;
md += 'Justificación:\n\n';
md += '1. **Duración fija y predecible.** Cualquier movimiento ocupa exactamente 12 elementos; la duración varía solo por la proporción de rayas y puntos, no por la casilla. El estándar y el híbrido dependen de la letra de columna y del número de fila (el híbrido paga hasta 8 pulsos por fila).\n';
md += '2. **Menos elementos que percibir**: 12 por movimiento frente a ~16 del estándar y ~15 del híbrido.\n';
md += '\n';
md += 'Contrapartidas honestas (el benchmark mide tiempo, no facilidad de aprendizaje):\n\n';
md += '- El binario exige memorizar 3 bits por columna y 3 por fila; **el híbrido es el más fácil de aprender** (una letra Morse y contar pulsos) pero es el más lento.\n';
md += '- El estándar es el mejor si ya se conoce el Morse internacional.\n';
md += '- Las tres opciones están disponibles en Conf > Modo; el cambio es inmediato.\n';
md += '- La agrupación de pulsos del híbrido añade micropausas y **alarga** el patrón (' + fmt(stats[3].mean) + ' de media); solo compensa si se quiere contar con más comodidad.\n';

const out = path.join(__dirname, '..', '..', 'docs', 'BENCHMARK.md');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, md);
console.log(md);
console.log(`\nEscrito ${out}`);
