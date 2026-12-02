# Módulos modificados — Preparación Northflank, usuario único y edición de jugadas

Registro paso a paso de los cambios aplicados en `morsevibe-server` manteniendo compatibilidad total con el modo local y `npm test`.

---

## Paso 1 — Configuración y variables de entorno ([config.js](file:///home/baff/Documentos/ChessMorseVibeGithub/morsevibe-server/config.js))
- **Qué cambió**:
  - Se añadieron campos por defecto seguros para el modo local (`allow_remote_http: false`, `trust_proxy: false`, `public_host: null`, `transmitter_key: null`, `allowed_device_id: null`, `receiver_token: null`).
  - Se añadieron utilidades de lectura/saneado desde variables de entorno (`envBool`, `envInt`, `envStr`):
    - `OPEN_BROWSER` (`false` en contenedor).
    - `ALLOW_REMOTE_HTTP` (`true` en Northflank para permitir UI/WS fuera de loopback).
    - `TRUST_PROXY` (`true` para resolver IP real desde `X-Forwarded-For`).
    - `PUBLIC_HOST` (dominio público asignado por Northflank, p. ej. `mi-app.northflank.app`).
    - `PAIRING_CODE` (código numérico de 4–12 dígitos).
    - `TRANSMITTER_KEY` (clave secreta para autenticar el transmisor en Internet).
    - `ALLOWED_DEVICE_ID` y `RECEIVER_TOKEN` (bloqueo estricto a **1 solo usuario Android**).
    - `TRANSMITTER_TIMEOUT_MS` y `RECEIVER_TIMEOUT_MS` (ajuste de timeouts para red móvil/Internet).
  - Se asegura la creación recursiva del directorio padre de `CONFIG_PATH` (útil con volúmenes montados vía `MORSEVIBE_CONFIG`).
  - Los secretos inyectados por variables de entorno se aplican en memoria después de guardar `config.json` para no escribir credenciales en disco.
  - El servidor falla al cargar la configuración si `ALLOW_REMOTE_HTTP=true` y no se ha configurado `TRANSMITTER_KEY`.

---

## Paso 2 — Utilidad de proxy IP ([devices.js](file:///home/baff/Documentos/ChessMorseVibeGithub/morsevibe-server/devices.js))
- **Qué cambió**:
  - Se añadió y exportó `clientIp(req, trustProxy)`: cuando `trustProxy` es `true`, extrae el último valor válido de `X-Forwarded-For` (el añadido por el load balancer de Northflank) en lugar de usar siempre la IP del balanceador.

---

## Paso 3 — Extensión del protocolo WebSocket ([protocol.js](file:///home/baff/Documentos/ChessMorseVibeGithub/morsevibe-server/protocol.js))
- **Qué cambió**:
  - `OUTGOING`: añadidos `'PATTERN'` y `'CANCEL'` para receptores con capacidad `'pattern'`.
  - `TYPES` y `ALLOWED.transmitter`: añadidos `'SILENT_MOVE'`, `'UNDO_MOVE'` y `'PULSE_MOVE'`.
  - `VALIDATORS.CONNECT`: valida campos opcionales de tipo string `token` (receptor) y `tx_key` (transmisor).
  - `VALIDATORS.SILENT_MOVE` y `VALIDATORS.PULSE_MOVE`: reutilizan la validación estricta de casillas y coronación de `VALIDATORS.SELECT`.

---

## Paso 4 — Retroceso seguro en la sesión ([session.js](file:///home/baff/Documentos/ChessMorseVibeGithub/morsevibe-server/session.js))
- **Qué cambió**:
  - Se añadió `ChessSession.prototype.undo()`, que retira la última semijugada de `this.moves` y reconstruye `this.game` reproduciendo la secuencia desde la posición inicial para preservar de forma exacta enroques, captura al paso, relojes y claves de triple repetición. Devuelve `{ ok: false, error: 'no_moves' }` si no hay jugadas.

---

## Paso 5 — Servidor HTTP/WS, seguridad y nuevos handlers ([server.js](file:///home/baff/Documentos/ChessMorseVibeGithub/morsevibe-server/server.js))
- **Qué cambió**:
  - **Healthcheck**: `GET /healthz` responde `200 {"ok":true}` independientemente de `allow_remote_http`.
  - **Acceso HTTP y CSP**: si `cfg.allow_remote_http` es `true`, permite servir los 4 recursos estáticos cerrados fuera de loopback; `CHESS_CSP` incluye `wss:` en `connect-src`.
  - **Upgrade WS**: limpia query string al comprobar `/ws` (`(req.url || '').split('?')[0]`) y guarda `ip` vía `clientIp(req, cfg.trust_proxy)` y `host` en `ws.meta`.
  - **Seguridad del transmisor**: `isValidTransmitterOrigin(meta)` valida `Origin` contra `Host`/`PUBLIC_HOST` en modo remoto; el modo remoto requiere `TRANSMITTER_KEY` y exige `tx_key` (con `safeEqual` y `AttemptLimiter`, respondiendo `auth_required` / cierre `4003`).
  - **Receptor único por ID o token**: en `handleConnect` (`role: 'receiver'`), valida `cfg.allowed_device_id` contra `m.device_id` (`bad_device_id`) y `cfg.receiver_token` contra `m.token` (`bad_token`) usando `safeEqual`, además de `pairing_code` (`bad_code`, opcional si el cliente autentica con `receiver_token`).
  - **Modo `PATTERN` / `CANCEL`**: si `m.caps` incluye `'pattern'`, marca `dm.receiver.patternCapable = true`. Al encolar jugadas (`enqueuePulses`), envía un único mensaje `PATTERN` con `timings[]` sin emitir `PRESS`/`RELEASE` individuales; `cancelPulseQueue()` envía `CANCEL` al receptor.
  - **Nuevos handlers de ajedrez**:
    - `handleSilentMove`: aplica la jugada del turno actual (`'w'` o `'b'`) sin enviar pulsos ni disparar `autoReply()`, devolviendo el patrón Morse precalculado.
    - `handleUndoMove`: llama a `session.undo()` y emite `GAME_STATE`.
    - `handlePulseMove`: codifica y encola los pulsos Morse de la jugada solicitada sin mutar el estado de la partida.
  - **`statusPayload()` y arranque**: incluye `public_ws` (`wss://<PUBLIC_HOST>/ws`) cuando `PUBLIC_HOST` está configurado y evita imprimir secretos en consola cuando hay `TRANSMITTER_KEY`.

---

## Paso 6 — Interfaz web (`public/index.html`, `public/chess.html`, `public/chess.js`)
- **[public/index.html](file:///home/baff/Documentos/ChessMorseVibeGithub/morsevibe-server/public/index.html)**:
  - Usa `wss://` automáticamente cuando la página carga sobre `https://`.
  - Añade tarjeta de autenticación (`#authCard`, `#txKeyInput`, `#btnAuth`) guardada en `sessionStorage` cuando el servidor exige `TRANSMITTER_KEY`.
  - Muestra `Endpoint Android` (`wss://.../ws`) y `443 (WSS)` cuando el servidor reporta `public_ws`.
- **[public/chess.html](file:///home/baff/Documentos/ChessMorseVibeGithub/morsevibe-server/public/chess.html)** y **[public/chess.js](file:///home/baff/Documentos/ChessMorseVibeGithub/morsevibe-server/public/chess.js)**:
  - Usa `wss://` en HTTPS y modal de autenticación `#authBox` si el servidor responde `auth_required`.
  - Añade botón **`✎ Edición de jugada`** (`#btnEdit`): permite mover piezas blancas y negras en el tablero sin enviar pulsos (`SILENT_MOVE`), mostrando el banner `#editBanner` y manteniendo visible el selector de coronación `#promoWrap`.
  - Añade botón **`↶ Retroceder`** (`#btnUndo`): envía `UNDO_MOVE` para deshacer semijugadas paso a paso.
  - Añade botón **`Mover sin vibrar`** (`#btnSilent`): aplica una jugada previsualizada sin enviar pulsos.
  - Añade botón **`▷ Vibrar jugada`** (`#btnPulseMove`): envía `PULSE_MOVE` para vibrar únicamente la jugada actual elegida (`game.last_move`) con sincronización visual en el tablero.

---

## Paso 7 — Contenedor Docker y pruebas ([Dockerfile](file:///home/baff/Documentos/ChessMorseVibeGithub/morsevibe-server/Dockerfile), [.dockerignore](file:///home/baff/Documentos/ChessMorseVibeGithub/morsevibe-server/.dockerignore), [test/northflank-edit.test.js](file:///home/baff/Documentos/ChessMorseVibeGithub/morsevibe-server/test/northflank-edit.test.js), [package.json](file:///home/baff/Documentos/ChessMorseVibeGithub/morsevibe-server/package.json))
- **Archivos creados**:
  - `Dockerfile`: imagen `node:22-alpine`, `npm ci --omit=dev`, `EXPOSE 8765`, `HEALTHCHECK` sobre `/healthz`.
  - `.dockerignore`: excluye `node_modules`, `dist`, `config.json`, `.git`, `.env*`, `test`, `tools`, `*.bat`, `*.md`.
  - `test/northflank-edit.test.js`: valida `/healthz`, CSP `wss:`, rechazo/aceptación de `TRANSMITTER_KEY` y `Origin`, bloqueo por `ALLOWED_DEVICE_ID` + `RECEIVER_TOKEN`, `AttemptLimiter` detrás de `X-Forwarded-For`, modo `PATTERN`/`CANCEL`, `SILENT_MOVE`, `UNDO_MOVE` y `PULSE_MOVE`.
- **`package.json`**: agregado `node test/northflank-edit.test.js` al script `npm test`.

---

## Variables recomendadas en Northflank

```env
PORT=8765
OPEN_BROWSER=false
ALLOW_REMOTE_HTTP=true
TRUST_PROXY=true
PUBLIC_HOST=<tu-subdominio>.northflank.app
TRANSMITTER_KEY=<clave-larga-para-tu-navegador>
ALLOWED_DEVICE_ID=<id-unico-de-tu-android>
RECEIVER_TOKEN=<token-largo-unico-para-tu-android>
PAIRING_CODE=<8-a-12-digitos>
TRANSMITTER_TIMEOUT_MS=8000
RECEIVER_TIMEOUT_MS=15000
```

## Verificación ejecutada
- `npm test` ejecutado tras todas las modificaciones: todas las suites (`engine.test.js`, `morse.test.js`, `pulse-queue.test.js`, `package.test.js`, `e2e.js`, `e2e-chess.js` y `northflank-edit.test.js`) finalizaron con código de salida `0`.
