# MorseVibe Server — Resumen para IA

## Qué es

Node.js (>=18) que expone una interfaz web local y conecta el navegador (PC) con un receptor Android vía WebSocket. Escucha en `0.0.0.0:8765`, así que es accesible desde cualquier equipo de la red local.

**Función principal:** transmitir pulsaciones manuales y secuencias MorseChess (tablero de ajedrez que vibra en Morse) hacia la app Android. El servidor actúa como **transmisor**; Android es el **receptor**. Solo un receptor Android puede conectarse a la vez.

## Archivos ordenados por importancia

El orden refleja cuánto contribuye cada archivo al flujo principal (recibir una jugada, validarla, codificarla y enviar la vibración), no el orden de carga de Node.js. Los archivos de las prioridades iniciales implementan ese flujo; la interfaz depende de ellos; configuración, pruebas y herramientas permiten ejecutar, verificar y mantener el programa.

### Prioridad 1 — núcleo del flujo
1. `server.js` — Punto de entrada HTTP + WebSocket; coordina el servidor.
2. `session.js` — Mantiene el estado de la partida, valida jugadas y coordina la cola y auto_reply.
3. `protocol.js` — Define y valida mensajes, tipos y roles del protocolo WebSocket.
4. `devices.js` — Gestiona conexiones, cola de pulsos, límites de intentos y utilidades de red.
5. `morse.js` — Codifica jugadas en patrones y tiempos de vibración.
6. `game.js` — API de alto nivel para las operaciones de ajedrez.
7. `chessengine.js` — Motor de ajedrez: FEN, jugadas legales y flags.

### Prioridad 2 — interacción con el usuario
8. `public/chess.js` — Lógica del panel de ajedrez.
9. `public/chess.html` — Interfaz del tablero interactivo.
10. `public/index.html` — Panel principal para pulsaciones manuales.

### Prioridad 3 — configuración y dependencias
11. `config.js` — Carga y sanea la configuración; genera pairing_code cuando hace falta.
12. `config.json` — Configuración persistida, creada en la primera ejecución.
13. `package.json` — Define scripts y dependencias (`ws` runtime; `@yao-pkg/pkg` dev).
14. `package-lock.json` — Fija versiones exactas de dependencias para instalaciones reproducibles.

### Prioridad 4 — verificación del comportamiento
15. `test/e2e-chess.js` — Pruebas end-to-end del flujo de ajedrez.
16. `test/e2e.js` — Pruebas end-to-end del servidor y WebSocket.
17. `test/pulse-queue.test.js` — Pruebas de la cola de pulsos.
18. `test/morse.test.js` — Pruebas de codificación Morse.
19. `test/engine.test.js` — Pruebas del motor de ajedrez.
20. `test/package.test.js` — Pruebas de package y empaquetado.
21. `test/ui-smoke.js` — Pruebas smoke de la interfaz.
22. `test/games.js` — Datos de partidas utilizados por las pruebas.

### Prioridad 5 — apoyo, ejecución y mantenimiento
23. `tools/bench.js` — Benchmark de rendimiento.
24. `start.bat` — Instala dependencias e inicia el programa en Windows.
25. `build-exe.bat` — Compila el ejecutable portable (Node 22).
26. `GUIA_LOCAL.md` — Guía de configuración y uso local.
27. `.gitignore` — Define archivos excluidos del control de versiones.

## Protocolo de comunicación (WebSocket en /ws)

**Mensajes que el cliente (transmisor) envía:**
- `CONNECT` — autenticación con role, pairing_code, device_id, caps
- `PRESS` / `RELEASE` — pulsación manual (solo transmisor)
- `NEW_GAME` — nueva partida (elige color)
- `SELECT` — seleccionar color para auto_reply
- `SEND_MOVE` — jugada validada (from, to, promotion)
- `EMULATE_ENEMY` — simular movimiento del rival (move, random, load PGN, next, skip, clear)
- `SETTINGS` — cambiar morse_mode, unit_ms, queue_policy, group_pulses, auto_reply
- `CANCEL` — vaciar cola de pulsos
- `REPEAT_LAST` — repetir la última jugada
- `HEARTBEAT` / `DISCONNECT`

**Mensajes que el servidor envía:**
- `PRESS` / `RELEASE` — vibración hacia Android (eventos discretos, no el patrón Morse completo)
- `STATUS` — estado del servidor (receiver_connected, pressed, pulse_playing, settings)
- `GAME_STATE` — estado completo de la partida (FEN, movimientos legales, turno, cola)
- `ACK` — confirmación de jugada

**Restricciones de seguridad:**
- HTTP: solo sirve 3 archivos (index.html, chess.html, chess.js). Lista cerrada. CSP en chess.html.
- WebSocket: solo transmisores desde loopback (localhost). Android se conecta como receptor desde otra IP.
- pairing_code: 4–12 dígitos. safeEqual (SHA-256 + timingSafeEqual). AttemptLimiter: 5 fallos por IP en 60 s.
- maxPayload: 1024 bytes para el receptor, 16384 para el transmisor local (carga PGN).
- max_press_ms: 30000 ms. transmitter_timeout: 3 s → RELEASE. receiver_timeout: 5 s → desconectar.

## Configuración (config.json)

```json
{
  "port": 8765,
  "pairing_code": null,          // se auto-genera si no es 4–12 dígitos
  "max_press_ms": 30000,
  "transmitter_timeout_ms": 3000,
  "receiver_timeout_ms": 5000,
  "open_browser": true,
  "morse_mode": "binary",       // "standard" | "binary" | "hybrid"
  "unit_ms": 150,              // unidad T (80–300)
  "queue_policy": "queue",     // "queue" | "replace"
  "group_pulses": false,       // solo para hybrid
  "max_queue": 5,              // 1–20 jugadas pendientes
  "morse_timing": {}           // override de tiempos de morse.js (en unidades T)
}
```

**Saneado:** un config.json mal editado a mano no rompe el servidor (config.js valida y corrige).
**OVERRIDES:** `PORT=9000 npm start` (Linux) o `$env:PORT=9000; npm start` (PowerShell). `MORSEVIBE_CONFIG` (path alternativo).

## Modos Morse (morse.js)

| Modo | Descripción |
|---|---|
| `standard` | Puntos y rayas clásicos. Sufijo de coronación: letra Morse. |
| `binary` | 1 pulso = 1 bit. Sufijo de coronación: 2 bits (00=N, 01=B, 10=R, 11=reservado). **El más corto** (recomendado por defecto). |
| `hybrid` | Letra Morse para la columna + pulsos para la fila. group_pulses agrupa pulsos. |

**Tiempos (en unidades T):** dot=1, dash=3, elementGap=1, symbolGap=3, endGap=7, hybridLetterCountGap=5, hybridSquareGap=9, hybridEndGap=12, hybridGroupGap=3.
**Límites:** maxElements=200, maxValueMs=2000, maxTotalMs=30000, unit_ms 80–300.
**timings[]** (para VibrationEffect.createWaveform): [pausa_inicial=0, vibrar, pausa, ...]. Pausas >2000 ms se parten en segmentos de vibración de 0 ms.

## Flujo de una jugada de ajedrez

1. Usuario selecciona casilla origen → destino en chess.html.
2. chess.js envía `SEND_MOVE {from, to, promotion}`.
3. `protocol.js` valida (casilla, promotion, turno).
4. `session.js` valida contra el estado de la partida.
5. `morse.encode(from, to, {mode, T, promotion, groupPulses, timing})` → `timings[]` + `total_ms`.
6. `enqueuePulses(timings, totalMs)`: chequea límites, aplica queue_policy, programa la secuencia.
7. `PulseQueue` genera eventos `PRESS`/`RELEASE` temporizados hacia el receptor.
8. `broadcastStatus()` + `broadcastGame()` a los transmisores.

**Cola de pulsos:**
- `queue`: acumula hasta `max_queue` jugadas.
- `replace`: cancela la cola anterior y programa la nueva.
- Al perder el receptor: `dropReceiver()` → `pulses.clear()`, `pressed=false`.

**auto_reply:** `off` | `random` (movimiento aleatorio del rival) | `sequence` (secuencia de PGN).

## Comportamiento

- **Panel principal (index.html):** pulsación manual. Botones PRESS/RELEASE → eventos al receptor.
- **Panel de ajedrez (chess.html):** tablero interactivo. Valida movimientos, genera secuencias Morse, administra cola.
- **Receptor Android:** solo recibe eventos `PRESS` y `RELEASE`. No recibe patrones Morse completos.
- **Rival:** los movimientos del rival se muestran en el tablero pero **no** generan vibraciones hacia Android.

## Comandos

| Comando | Acción |
|---|---|
| `npm ci` | Instala dependencias de producción |
| `npm install --omit=dev` | Igual, pero sin devDependencies |
| `npm start` | `node server.js` |
| `npm test` | Todas las pruebas (engine, morse, pulse-queue, package, e2e) |
| `npm run test:engine` | Solo motor de ajedrez |
| `npm run test:morse` | Solo codificación Morse |
| `npm run bench` | Benchmark |
| `npm run build:exe` | Compila a `dist/MorseVibe.exe` (pkg, Node 22, sin Node.js en destino) |
| `PORT=9000 npm start` | Cambiar puerto sin editar config |
| `MORSEVIBE_CONFIG=/ruta/config.json` | Path alternativo para config |

## Firewalls

- **Linux (ufw):** `sudo ufw allow 8765/tcp` / `sudo ufw delete allow 8765/tcp`
- **Windows:** regla de entrada TCP 8765 en Firewall. Verificar con `Test-NetConnection localhost -Port 8765`.

## Solución de problemas

| Problema | Causa probable / solución |
|---|---|
| Puerto 8765 ocupado | Cambiar `port` en config.json o `PORT=xxxx npm start` |
| Android no conecta | Misma red, pairing_code, IP/puerto, firewall, aislamiento Wi-Fi |
| La página no carga | `curl http://127.0.0.1:8765/` debe devolver 200 |
| Secuencia de pulsos inválida | `morse.checkTimings()`: supera máx. de elementos o tiempo |

## Desplegar en Northflank

Northflank es una PaaS para contenedores/microservicios: no hay que gestionar servidores ni Kubernetes. Los docs completos están en `northflank.com/docs` (formato `.md` apto para IA: se añade `.md` a cualquier URL).

### Flujo de despliegue (aplicación)

1. Crear **proyecto** en el dashboard (app.northflank.com).
2. **Vincular cuenta Git** (GitHub/GitLab).
3. Crear servicio tipo **combined** (build + deploy en un solo paso, CI/CD autocontenido):
   - Nombre, repositorio y rama.
   - Tipo de build: **Dockerfile** (si el repo trae uno; indicar path si no está en la raíz) o **buildpacks** (detección automática del lenguaje).
   - Opcional: variables de entorno, archivos secretos, puertos, health checks, volúmenes.
4. Al crear el servicio, CI/CD queda activado por defecto: cada commit a la rama se **compila y despliega automáticamente**. Controles en el header: CI, CD, reiniciar, escalar, pausar.
   - Para flujos más complejos (build y deploy separados, canary, migraciones, previews) se usa un **pipeline**.

### Puertos, red y WebSockets

- En el servicio: **Configure → Networking → Add port** (protocolo, visibilidad, nombre).
- **Ingreso público**: solo HTTP/HTTP/2. **WebSockets y gRPC funcionan sobre HTTP/HTTP/2**.
- El tráfico entra por el load balancer en **80/443** (TLS auto con Let's Encrypt) y se enruta al puerto que escucha la app dentro del contenedor. La app debe exponer ese puerto (Dockerfile `EXPOSE 8765`, proceso que escucha en `0.0.0.0:8765`).
- Los puertos **privados** (internos al proyecto) admiten también **TCP/UDP**.
- **Dominios**: se añaden a la cuenta y se vinculan a un puerto público; TLS automático.
- Seguridad por puerto: IP allow/deny, Basic Auth, SSO, reglas por path.
- **MorseVibe:** el receptor Android usa WebSocket (`/ws`), que vuela sobre HTTP → se declara un puerto público HTTP `8765` y Android conecta a `wss://<host>:8765/ws` (o `https://…/ws` si el puerto público es 443).

### Variables de entorno

- **Variables de runtime**: pares clave/valor o JSON (`{"PORT": "8765"}`); también se puede subir un `.env`. En Node se leen con `process.env.PORT`.
- **Secret groups**: secretos compartidos por varios servicios/jobs del proyecto.
- **Secret files**: archivos montados en el sistema de archivos del contenedor (certificados, config, etc.) — no van al repo.
- **MorseVibe:** `PORT` se inyecta como variable de entorno (el servidor ya la respeta); `MORSEVIBE_CONFIG` puede apuntar a un path dentro del volumen.

### Almacenamiento persistente

- Los addons (PostgreSQL, MongoDB, Redis, MinIO, RabbitMQ…) son **gestionados**: desplegar con un clic, conexión con TLS, backups, scaling, importación desde dump o conexión a un BD vivo.
- **Volúmenes persistentes** para lo que no cubre ningún addon: se **adjuntan a un servicio** y los datos sobreviven a reinicios y re-despliegues.
  - **Single Read/Write** (`ReadWriteOnce`, clase `nvme`): solo 1 pod a la vez → el servicio queda limitado a 1 instancia; en cada despliegue el contenedor viejo se termina **antes** de arrancar el nuevo (microinterrupción).
  - **Multi Read/Write** (`ReadWriteMany`, clase `nf-multi-rw`, mín. 5 GB): varios pods lo montan a la vez (replicas, HA, jobs paralelos).
  - **Montaje**: a un path del contenedor; se pueden montar varios paths sobre el mismo volumen (cada uno a un directorio del volumen).
  - **Permisos**: el grupo dueño del volumen se toma del `USER` del Dockerfile; si la app escribe como otro usuario, `chown -R` en el entrypoint o montar solo el path exacto.
  - El almacenamiento **no se puede reducir**, solo crecer. Un volumen se puede **desadjuntar y adjuntar a otro servicio**.
- **MorseVibe:** `config.json` (y `pairing_code`) se escriben al lado del código, que en contenedor es efímero → montar el volumen en el directorio del proyecto (ej. `/app` o `/app/config`) para que la config y el código de vinculación **no se pierdan al re-desplegar**.

### Adaptar MorseVibe para Northflank (checklist)

| Necesidad | Solución en Northflank |
|---|---|
| Servir la app | Dockerfile: `FROM node:22-alpine` → `npm ci` → `EXPOSE 8765` → `CMD node server.js` (o buildpack Node) |
| Puerto 8765 | Puerto público HTTP; Android usa `wss://<host>:8765/ws` |
| config.json persistente | Volumen Single Read/Write montado en el directorio del código |
| pairing_code estable | Vive en `config.json` → persiste con el volumen; el receptor Android no cambia |
| `open_browser` | `false` (el contenedor no tiene navegador) |
| `PORT` | Variable de entorno de runtime (ya es compatible con el código) |
| Sin navegador/interfaz local | El transmisor se hace desde el PC; el receptor Android se conecta a la URL pública |
| Cola llena (queue) | `queue_full`: esperar o cancelar cola |



## 12. importancia de archivos: criterio de lectura
La lista de la seccion 2 esta ordenada segun cuanto afecta cada archivo al funcionamiento principal del programa, no segun el orden en que Node.js los carga.
Prioridad 1: server.js, session.js, protocol.js, devices.js, morse.js, game.js y chessengine.js. Juntos reciben las conexiones, procesan mensajes, mantienen la partida, validan movimientos y convierten las jugadas en vibraciones. Si uno falla, la funcion central puede dejar de funcionar.
Prioridad 2: public/chess.js, public/chess.html y public/index.html. Son las interfaces que permiten al usuario hacer jugadas y pulsaciones; dependen de los servicios del servidor.
Prioridad 3: config.js, config.json, package.json y package-lock.json. Configuran el inicio y las dependencias del programa; son importantes para ejecutarlo correctamente, aunque no implementan por si solos el flujo de juego y vibracion.
Prioridad 4: los archivos de test/. Comprueban que las funciones principales, la interfaz y el empaquetado sigan funcionando; apoyan la calidad, pero no forman parte del uso normal del programa.
Prioridad 5: tools/bench.js, start.bat, build-exe.bat, GUIA_LOCAL.md y .gitignore. Ayudan a medir, iniciar, empaquetar, configurar localmente o mantener el proyecto, pero no ejecutan el flujo principal durante una partida normal.
Dentro de cada prioridad, conservar el orden exacto de la seccion 2. Para explicar cada archivo, confirmar su funcion leyendo su contenido; el nombre del archivo o esta clasificacion no sustituyen esa comprobacion.

## 13. prompt para ampliar el contexto archivo por archivo
Eres una IA asistente de programacion. Trabaja en el proyecto morsevibe-server y usa temp.md como contexto de referencia.

OBJETIVO
Amplia temp.md con una explicacion util y precisa de cada archivo enumerado en la seccion 2, recorriendolos uno por uno desde el mas importante hasta el menos importante. La seccion 12 explica en lenguaje humano como interpretar las prioridades.

METODO
1. Lee la seccion 2 de temp.md y respeta estrictamente el orden existente.
2. Abre y estudia el contenido real de un solo archivo antes de documentarlo. Despues continua con el siguiente. No deduzcas detalles unicamente por el nombre ni copies explicaciones sin verificarlas.
3. Para cada archivo, agrega detalles concretos sobre su responsabilidad, entradas, salidas, interacciones con otros archivos y comportamiento relevante. Ajusta el nivel de detalle al tipo de archivo: codigo, configuracion, prueba, herramienta, script o documentacion.
4. Actualiza la descripcion correspondiente en la seccion 2, manteniendo el formato de una linea `ruta: descripcion`, el nombre exacto de cada archivo y el orden de importancia actual. No agrupes archivos ni omitas ninguno.
5. Si un dato no puede confirmarse en el contenido disponible, no lo inventes; indica brevemente que no se pudo verificar. No cambies archivos del programa, no alteres otras secciones de temp.md y no agregues recomendaciones especulativas.
6. Al terminar, comprueba que todos los archivos de la seccion 2 fueron revisados, siguen en el mismo orden y mantienen el mismo formato.
7. Solo despues de completar y verificar todos los archivos, agrega exactamente `def cerrado` como ultima linea de temp.md. No agregues esa marca si queda algun archivo sin revisar o algun paso pendiente.

RESULTADO
temp.md debe seguir sirviendo como contexto tecnico: explicaciones claras en español, basadas en el codigo y sin cambiar el orden de prioridad ni el formato de la lista.