'use strict';
// Comprobaciones estáticas para el empaquetado con pkg (no sustituyen a probar el .exe real):
//  - todos los require relativos del servidor existen (pkg los incluye automáticamente),
//  - public/** está en pkg.assets (chess.html y chess.js se sirven desde el .exe),
//  - nada en la interfaz depende de Internet (sin CDN: debe funcionar offline),
//  - el servidor solo sirve una lista cerrada de archivos que existen.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
let failed = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${cond ? '' : ' ' + extra}`);
  if (!cond) failed++;
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
check('pkg.assets incluye public/**/*', (pkg.pkg.assets || []).includes('public/**/*'));
check('dependencias de producción: solo ws', Object.keys(pkg.dependencies).join() === 'ws');
check('script build:exe apunta a node22-win-x64', /node22-win-x64/.test(pkg.scripts['build:exe']));

const serverFiles = fs.readdirSync(root).filter((f) => f.endsWith('.js'));
let unresolved = [];
for (const f of serverFiles) {
  const src = fs.readFileSync(path.join(root, f), 'utf8');
  for (const m of src.matchAll(/require\('(\.[^']+)'\)/g)) {
    const target = path.join(root, m[1]);
    if (!fs.existsSync(target) && !fs.existsSync(target + '.js')) unresolved.push(`${f} -> ${m[1]}`);
  }
}
check('todos los require relativos existen', unresolved.length === 0, unresolved.join(', '));

const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const served = [...serverSrc.matchAll(/file: '([^']+)'/g)].map((m) => m[1]);
check('server.js sirve index.html, chess.html y chess.js', ['index.html', 'chess.html', 'chess.js'].every((f) => served.includes(f)), served.join());
check('los archivos servidos existen en public/', served.every((f) => fs.existsSync(path.join(root, 'public', f))));

for (const f of fs.readdirSync(path.join(root, 'public'))) {
  const src = fs.readFileSync(path.join(root, 'public', f), 'utf8');
  const ext = [...src.matchAll(/(?:src|href)\s*=\s*["'](https?:)?\/\/[^"']+["']|url\(\s*["']?https?:|@import\s+["']?https?:|import\s+[^;]*from\s+["']https?:/g)];
  check(`public/${f} no carga recursos externos (sin CDN)`, ext.length === 0, ext.map((e) => e[0]).join(' | '));
}
check('el cliente no usa módulos npm ni require()', !/\brequire\s*\(/.test(fs.readFileSync(path.join(root, 'public', 'chess.js'), 'utf8')));

console.log(failed ? `\n${failed} prueba(s) de empaquetado fallaron` : '\nTodas las pruebas de empaquetado pasaron');
process.exit(failed ? 1 : 0);
