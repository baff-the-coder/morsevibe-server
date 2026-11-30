# MorseVibe en Northflank — Plan de adaptación

Objetivo: desplegar `morsevibe-server` en Northflank de modo que (1) el transmisor (paneles `index.html` / `chess.html`) funcione desde cualquier navegador en Internet de forma segura y (2) la app Android (receptor, **no está en este repo**) reciba las vibraciones con la menor latencia y jitter posibles.

---

## 1. Lo que se rompe al pasar de red local a Internet

El servidor está diseñado para red local. Estas son las incompatibilidades exactas (con archivo y línea verificada) que hay que resolver:

| Rompe | Dónde | Por qué |
|---|---|---|
| HTTP devuelve `403 Forbidden` a todo lo que no sea loopback | `server.js:50-53` (`isLoopback(req.socket.remoteAddress)`) | El navegador del usuario ya no está en el mismo PC que el servidor. |
| El transmisor exige `isLoopback(ip)` y `Origin` `http://localhost:PORT` o `http://127.0.0.1:PORT` | `server.js:451-458` | En el despliegue el origen será `https://<dns-público>` y la IP será la del cliente o la del proxy. |
| **Brecha de seguridad al abrir HTTP/transmisor a Internet** | `server.js:107-118`, `index.html:101`, `chess.js:365`, `server.js:449-468` | Al quitar el bloqueo de loopback sin añadir autenticación de transmisor, **cualquier persona en Internet** que abra la URL podrá mover el tablero, vibrar tu Android y leer `cfg.pairing_code` en `STATUS.code`. |
| `ws.meta.ip = req.socket.remoteAddress` | `server.js:87` | Detrás del load balancer de Northflank esa IP es la del LB, no la del cliente → `AttemptLimiter` (5 fallos/60 s) bloquearía a todos los usuarios a la vez. Hay que extraer la IP real desde `X-Forwarded-For` cuando hay proxy de confianza. |
| `ws://` hardcodeado en el cliente web | `chess.js:561` e `index.html:91` (`ws://${location.host}/ws`) | Una página servida por HTTPS en Northflank solo permite `wss://` (mixed content bloqueado). Hay que elegir `wss:` si `location.protocol === 'https:'`. |
| Comprobación estricta de `req.url !== '/ws'` en el upgrade WS | `server.js:80` | Si algún proxy o cliente añade query string (`/ws?token=...`), `req.url !== '/ws'` destruye el socket. Conviene comparar `(req.url \|\| '').split('?')[0] !== '/ws'`. |
| El panel muestra IPs LAN y puerto interno | `server.js:109-110`, `index.html:99-100`, `chess.js:362-364` | En contenedor `localIPs()` devuelve la IP interna del pod (`10.x.x.x`) y `PORT` (`8765`), cuando Android debe conectarse por `wss://<host-publico>/ws` (puerto 443 externo). |
| `config.json` se escribe junto al código | `config.js:7-8, 50` | El filesystem del contenedor es efímero: en cada re-despliegue se pierde la config y se regenera un `pairing_code` nuevo → el Android quedaría desvinculado. |
| `open_browser: true` por defecto | `config.js:16`, `server.js:543-547` | En el contenedor Linux no hay navegador (`xdg-open` falla silenciosamente). Además falta override por variable de entorno para `open_browser` y `pairing_code`. |
| Sin endpoint `/healthz` | `server.js:40-45, 69-70` | Un health check HTTP de Northflank contra `/` descargaría todo `index.html` (o fallaría si `/` requiere autenticación). |
| Cada jugada envía N pares `PRESS`/`RELEASE` temporizados | `devices.js:72-75` (`PulseQueue`) y `server.js:131-152` | En LAN el RTT es ~1 ms. Por Internet, una jugada en `binary` son 24 eventos WS (`12` pulsos × 2) y en `standard` 30–40+. El jitter de red móvil/Internet deforma las duraciones de puntos, rayas y pausas. |
| Timeouts agresivos para red móvil | `config.js:14-15`, `server.js:506-527` | `transmitter_timeout_ms: 3000` y `receiver_timeout_ms: 5000` pueden disparar falsos cortes con microcortes de 4G/5G o balanceadores HTTP. |

---

## 2. Qué modificar exactamente (archivo por archivo)

Se recomienda mantener compatibilidad **dual** (modo local por defecto y modo nube/Northflank activado por variables de entorno) para no romper `npm test` ni el `.exe` local.

### A. `config.js` — Variables de entorno para despliegue sin estado
Actualmente solo existen `PORT` (`server.js:14`) y `MORSEVIBE_CONFIG` (`config.js:8`). Añadir soporte en `config.js` (antes/después de fusionar `DEFAULTS`):
1. `OPEN_BROWSER`: si `process.env.OPEN_BROWSER === 'false'` (o `'0'`), forzar `open_browser: false`.
2. `PAIRING_CODE`: si `process.env.PAIRING_CODE` cumple `/^\d{4,12}$/`, usarlo como `pairing_code` (evita depender obligatoriamente de un volumen persistente si solo quieres código fijo en secretos de Northflank).
3. `PUBLIC_HOST` / `PUBLIC_URL`: opcional, para mostrar en la UI el endpoint real (`wss://<PUBLIC_HOST>/ws`) en lugar de la IP privada del pod.
4. `ALLOW_REMOTE_HTTP` / `TRUST_PROXY` (o `MORSEVIBE_PUBLIC=1`): flags booleanos para habilitar acceso HTTP/transmisor desde Internet y lectura de `X-Forwarded-For`.
5. `TRANSMITTER_KEY` (o `ADMIN_PASS`): secreto para autenticar al transmisor cuando el servidor está expuesto a Internet.
6. `TRANSMITTER_TIMEOUT_MS` y `RECEIVER_TIMEOUT_MS`: permitir override numérico para subirlos en nube (ej. `8000` y `15000`).

### B. `server.js` — Red, proxy, seguridad y `/healthz`
1. **Endpoint de salud (`/healthz`)**:
   - Antes de cualquier auth o check de loopback en `httpServer` (`server.js:49`), responder `200 OK` JSON/texto (`{"ok":true}`) a `GET /healthz`. Sirve para los liveness/readiness probes de Northflank sin ensuciar logs ni depender de auth.
2. **Acceso HTTP (`server.js:50-53`)**:
   - Solo exigir `isLoopback(req.socket.remoteAddress)` cuando `ALLOW_REMOTE_HTTP` sea `false`.
   - Si está expuesto a Internet, proteger el acceso web (ver Sección 4: Basic Auth en Northflank o en `server.js` + token en WS).
3. **IP real detrás de Load Balancer (`server.js:87`)**:
   - Helper `clientIp(req)`: si `TRUST_PROXY` está activo y existe `req.headers['x-forwarded-for']`, tomar la IP correspondiente añadida por el proxy de Northflank (con 1 proxy delante que anexa al final, la última IP de la lista separada por comas; o si se normaliza, validar formato IP y quitar `::ffff:`). Si no, usar `req.socket.remoteAddress`.
4. **Upgrade WebSocket (`/ws`) (`server.js:80`)**:
   - Cambiar `if (req.url !== '/ws')` por `const wsPath = (req.url || '').split('?')[0]; if (wsPath !== '/ws')`.
5. **Autenticación de transmisor en `handleConnect` (`server.js:449-468`)**:
   - En modo local (`!ALLOW_REMOTE_HTTP`): mantener `isLoopback(ip) && originOk`.
   - En modo Northflank (`ALLOW_REMOTE_HTTP`):
     - Validar `Origin` contra el host público: `!ws.meta.origin` o `originHost === reqHost` (o lista blanca en `ALLOWED_ORIGINS`, ej. `https://mi-app.northflank.app`).
     - **Imprescindible**: exigir autenticación para `role === 'transmitter'` (ej. comparar `m.tx_key` o `m.code` con `TRANSMITTER_KEY` usando `safeEqual`, o validar cookie/Basic Auth en el upgrade HTTP). También aplicar `AttemptLimiter` al transmisor si se autentica por clave.
6. **CSP de `chess.html` (`server.js:46-47`)**:
   - `connect-src 'self' ws://localhost:* ws://127.0.0.1:*;` ya cubre `wss://<mismo-host>` gracias a `'self'` en navegadores modernos sobre HTTPS, pero por claridad y compatibilidad conviene dejar `'self' wss: ws://localhost:* ws://127.0.0.1:*`.
7. **`statusPayload()` y arranque (`server.js:105-119, 537-542`)**:
   - Si `PUBLIC_HOST` está definido, incluir `public_ws: 'wss://' + PUBLIC_HOST + '/ws'` (o evitar filtrar la IP interna del pod `10.x.x.x` en `ips` si se desea) y ajustar el `console.log` de arranque.
   - Nota de seguridad: si el panel web está protegido, `statusPayload()` puede seguir enviando `code`; si no, considera ocultar o enmascarar `code` salvo que el transmisor esté autenticado con `TRANSMITTER_KEY`.

### C. `public/index.html` y `public/chess.js` — WebSocket `wss://` y UI en la nube
1. **Esquema WebSocket dinámico**:
   - En `public/index.html:91` y `public/chess.js:561`, reemplazar:
     ```js
     ws = new WebSocket(`ws://${location.host}/ws`);
     ```
     por:
     ```js
     const proto = location.protocol === 'https:' ? 'wss' : 'ws';
     ws = new WebSocket(`${proto}://${location.host}/ws`);
     ```
2. **Autenticación del transmisor en la UI** (si se implementa `TRANSMITTER_KEY` en el WS):
   - Leer la clave desde un input/prompt en la UI (guardada en `sessionStorage`) y enviarla en `{ type: 'CONNECT', role: 'transmitter', device_id: 'pc_ui', code: txKey }`. (Si en cambio proteges toda la app con **Basic Auth nativa de Northflank**, el navegador envía la cabecera automáticamente al cargar `/` y `/chess.html`, aunque el receptor Android también tendría que enviar esa Basic Auth o estar excluido por path `/ws`—por eso es más limpio autenticar el transmisor en `/ws` + `/` o poner Basic Auth solo a `/`, `/index.html`, `/chess.html`, `/chess.js` dejando `/ws` con su `pairing_code` y `tx_key`).
3. **Mostrar URL pública de conexión para Android**:
   - En `index.html:99-100` y `chess.js:362-364`, si `m.public_ws` existe, mostrar la URL `wss://...` en lugar de `10.x.x.x` + puerto interno `8765`.
4. **Heartbeats y reconexión**:
   - En `chess.js:567` e `index.html:97` se envía `HEARTBEAT` cada `1000 ms`. En Internet funciona bien, siempre que `transmitter_timeout_ms` en el servidor tenga margen suficiente (ej. `6000–8000 ms` en nube para absorber picos de latencia sin disparar `cancelPulseQueue('transmisor sin señal')`).

### D. `protocol.js` y `devices.js` — Modo `PATTERN` para eliminar el jitter de Internet
Ver Sección 3 abajo: `protocol.js:56-60` **ya tiene** soporte para sanear `caps` en `CONNECT` (y `test/e2e-chess.js:16, 62, 330` ya documenta que el receptor puede o no anunciar capacidades). Aprovechar `caps: ['pattern']` es la forma limpia de no romper receptores antiguos.

---

## 3. Optimización crítica para Internet: `PATTERN` vs `PRESS`/`RELEASE`

En LAN (`GUIA_LOCAL.md:188`), el servidor ejecuta `PulseQueue` y envía eventos discretos `PRESS` y `RELEASE`. Por Internet (Wi-Fi → Northflank LB → 4G/5G Android), enviar 16–40 paquetes WS individuales introduce jitter variable en cada pulso: un punto de `150 ms` y una raya de `450 ms` pueden volverse indistinguibles si dos paquetes llegan juntos o con 250 ms de retraso.

**Solución recomendada (compatible hacia atrás usando `caps`):**
1. **En `CONNECT` del Android**: el APK envía `"caps": ["pattern"]`.
2. **En `server.js`**:
   - Si el receptor conectado tiene `caps.includes('pattern')`:
     - Al validar `SEND_MOVE` o `REPEAT_LAST`, en lugar de emitir 24–40 eventos `PRESS`/`RELEASE` por red, enviar **un único mensaje** `PATTERN`:
       ```json
       {
         "type": "PATTERN",
         "device_id": "android_01",
         "id": 12,
         "timings": [0, 450, 150, 150, 150, 150, ...],
         "total_ms": 4650,
         "queue_policy": "queue",
         "timestamp": 1730000000000,
         "seq": 42
       }
       ```
       (`morse.js` ya construye `timings[]` exactamente con el formato que espera `VibrationEffect.createWaveform(timings, -1)` en Android).
     - Al ejecutar `CANCEL`, `NEW_GAME`, `PRESS` manual o desconexión de transmisor, enviar `{"type": "CANCEL", "device_id": "android_01", "seq": 43}` al receptor para detener la vibración en curso inmediatamente.
     - Mantener `PulseQueue` en el servidor (o un temporizador equivalente) para saber cuándo termina la reproducción y actualizar `STATUS.pulse_playing` / `STATUS.pulse_queue` en la UI.
   - Si el receptor **no** anuncia `"pattern"`, mantener el comportamiento actual de `PRESS`/`RELEASE`.
   - Para el botón manual **Vibrar / TRANSMITIR**, seguir usando `PRESS`/`RELEASE` (es tiempo real manual).
3. **Impacto en `protocol.js`**:
   - Añadir `'PATTERN'` y `'CANCEL'` a `OUTGOING` (`protocol.js:12`) cuando se implemente este modo, y actualizar `test/e2e-chess.js` (donde actualmente líneas 16 y 69 asumen que nunca se envía `PATTERN`/`CANCEL` al receptor).

---

## 4. Seguridad al exponer MorseVibe en Internet

| Riesgo | Mitigación recomendada |
|---|---|
| Cualquiera abre `https://<host>/chess.html` y ve `pairing_code` + controla el tablero | Proteger rutas HTTP (`/`, `/index.html`, `/chess.html`, `/chess.js`) con **Basic Auth** (en Northflank **Security rules por path** excluyendo `/ws` y `/healthz`, o en `server.js`) **Y/O** exigir `TRANSMITTER_KEY` en el `CONNECT` del transmisor WebSocket. |
| Fuerza bruta contra `pairing_code` detrás de proxy | Parsear `X-Forwarded-For` correctamente para que `AttemptLimiter` (5 fallos / 60 s) bloquee solo la IP atacante y no a todo el tráfico del LB. Usar un `pairing_code` de 8–12 dígitos en nube en lugar de 6. |
| Conexión WS desde otra web maliciosa (CSWSH) | En `handleConnect` (`role === 'transmitter'`), validar estrictamente `ws.meta.origin` contra `https://${req.headers.host}` o `ALLOWED_ORIGINS`. |
| Tráfico sin cifrar | Northflank termina TLS en el Load Balancer (Let's Encrypt automático). Usar siempre `https://` y `wss://` desde navegador y Android. |

---

## 5. Empaquetado Docker y configuración en Northflank

### `Dockerfile` recomendado (en `morsevibe-server/Dockerfile`)
```dockerfile
FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY server.js session.js protocol.js devices.js morse.js game.js chessengine.js config.js ./
COPY public ./public
ENV NODE_ENV=production
ENV PORT=8765
ENV OPEN_BROWSER=false
EXPOSE 8765
CMD ["node", "server.js"]
```

### `.dockerignore` recomendado
```text
node_modules
dist
config.json
.git
.env
.env.*
test
tools
*.bat
*.md
```

### Configuración en el Dashboard de Northflank (`app.northflank.com`)
1. **Proyecto y Servicio**:
   - Crear servicio **Combined** conectado al repo Git (rama deseada, context/build path si `morsevibe-server/` es subcarpeta, o raíz si el repo es `morsevibe-server`).
   - Build type: **Dockerfile**.
2. **Networking (Puertos)**:
   - **Configure → Networking → Add port**:
     - Port: `8765`
     - Protocol: **HTTP** (Northflank enruta tráfico HTTP/WebSocket externo por **80/443** con TLS automático hacia el puerto `8765` del contenedor).
     - Publicly accessible: **Yes**.
   - **Importante sobre la URL en Android**: aunque el puerto interno sea `8765`, desde fuera Northflank expone HTTPS/WSS estándar en el puerto `443`. Por tanto Android debe conectar a:
     `wss://<subdominio>.northflank.app/ws` (**sin** `:8765`).
3. **Variables de entorno (Runtime)**:
   - `PORT=8765`
   - `OPEN_BROWSER=false`
   - `PAIRING_CODE=<codigo_8_a_12_digitos>` (si añades soporte en `config.js`)
   - `TRANSMITTER_KEY=<clave_secreta>` (si añades auth de transmisor en `server.js`)
   - `ALLOW_REMOTE_HTTP=true`
   - `TRUST_PROXY=true`
   - `MORSEVIBE_CONFIG=/data/config.json` (solo si montas volumen)
4. **Almacenamiento persistente (opcional si usas `PAIRING_CODE` por env)**:
   - Si quieres que `config.json` sobreviva a re-despliegues sin fijar `PAIRING_CODE` en env vars: crear un volumen **Single Read/Write (`ReadWriteOnce`)** montado en `/data` y definir `MORSEVIBE_CONFIG=/data/config.json`. (Ten en cuenta que `ReadWriteOnce` limita el servicio a 1 réplica, lo cual es lo correcto porque el estado de la partida en `ChessSession` y el slot único `dm.receiver` viven en memoria de un solo proceso Node.js).
   - **No escalar a >1 réplica**: la sesión de ajedrez y las conexiones WS están en memoria del proceso (`server.js` / `session.js` / `devices.js`), así que siempre debe haber exactamente **1 instancia**.
5. **Health Check**:
   - Configurar HTTP Readiness/Liveness probe en `/healthz` puerto `8765` una vez añadido ese endpoint en `server.js`.

---

## 6. Checklist de verificación antes y después de adaptar

1. `npm test` sigue pasando localmente al 100 % (modo local por defecto intacto).
2. Probar localmente simulando proxy: `ALLOW_REMOTE_HTTP=true TRUST_PROXY=true OPEN_BROWSER=false PAIRING_CODE=12345678 node server.js`.
3. Verificar que `/healthz` devuelve `200`, `/` pide auth (si está configurada), y un WS sin clave en `transmitter` es rechazado con `4003`.
4. Verificar en Northflank que al abrir `https://<host>/chess.html` el WS conecta por `wss://<host>/ws` sin errores de CSP ni mixed content.
5. Verificar desde el APK Android en datos móviles (4G/5G) que conecta a `wss://<host>/ws`, mantiene el heartbeat estable sin timeouts falsos y vibra con precisión.
