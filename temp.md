# MORSEVIBE-CONTEXT
format: LLM context. Facts only, no prose. All constants are exact.

## 1. architecture
runtime: Node.js >=18.
deps: ws ^8.18.0 (runtime); @yao-pkg/pkg ^6.0.0 (dev, exe build only).
listen: 0.0.0.0:8765 → reachable from any device on the local network.
roles: server = transmitter (PC browser); Android app = receiver.
receiver: exactly 1 Android receiver connected at a time.
purpose: transmit manual presses + MorseChess (chess board that vibrates in Morse) to Android.

## 2. files (root: morsevibe-server/)
server.js: entry point (`http` + `ws.WebSocketServer` on `/ws`), listens `0.0.0.0:PORT` (`process.env.PORT || cfg.port`). Loads `config.js`, `protocol.js`, `morse.js`, `session.js`, `devices.js`. HTTP serves closed whitelist (`/`, `/index.html`, `/chess.html`, `/chess.js`) with `CHESS_CSP` on `chess.html`, loopback-only (`isLoopback`, else 403). WS enforces 5 s `authTimer`, `MAX_PEER_BYTES=1024` (16384 for authed transmitter), loopback+origin check for transmitters, `AttemptLimiter(5,60000)` + `safeEqual(pairing_code)` for single receiver (replacing old with 4002), `PulseQueue` callbacks, chess handlers (`NEW_GAME`, `SELECT`, `SEND_MOVE`, `REPEAT_LAST`, `EMULATE_ENEMY`, `SETTINGS`, `CANCEL`), watchdogs (250 ms `max_press_ms`/`transmitter_timeout_ms`, 1000 ms receiver heartbeat/`receiver_timeout_ms`), optional `open_browser`, `SIGINT`/`SIGTERM` shutdown.
session.js: exports `ChessSession`, server-side source of truth for game state (no network). Holds `Game` (`game.js`), `playerColor`/`rivalColor` (`'w'|'b'`), `moves[]`, `lastMove`, rival `sequence {moves, index}`, and runtime `settings {mode, unit_ms, queue_policy, group_pulses, auto_reply, allow_without_receiver}` (`auto_reply='off'` and `allow_without_receiver=false` are not in `config.json`). Implements `newGame(color)`, `updateSettings(patch)`, `validate(from, to, promotion, expected)`, `apply(mv, by)`, `randomRivalMove()`, `loadSequence({moves, pgn})`, `peekSequence()`, `nextSequenceMove()`, `advanceSequence()`, `clearSequence()`, `state()` (sent in `GAME_STATE`).
protocol.js: JSON-over-WS protocol validator and serializer. Exports `TYPES`, `OUTGOING`, `ROLES`, `ALLOWED` (per-role command allowlist), `MODES`, `POLICIES`, `AUTO_REPLY`, `ENEMY_ACTIONS`, `parse`, `parseDetailed`, `build`, `checkGameState`, `isSquare`. Validates `CONNECT` (sanitizes `caps` to <=8 tags `[a-z_]{1,16}`), `NEW_GAME` (color normalization), `SELECT`/`SEND_MOVE` (squares + promotion `[qrbn]`), `EMULATE_ENEMY` (`move|random|load|next|skip|clear`, `MAX_PGN_CHARS=12000`, `MAX_SEQ_MOVES=300`), `SETTINGS` (`unit_ms` int 80–300, etc.), `device_id`/`req` regexes, and `GAME_STATE` schema. Comment references `docs/PROTOCOL.md` (not present in repo).
devices.js: network, security, and pulse-scheduling primitives. Exports `localIPs` (non-internal IPv4 sorted with RFC1918 private first), `isLoopback` (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`), `safeEqual` (SHA-256 + `crypto.timingSafeEqual`), `AttemptLimiter(max=5, windowMs=60000)` per-IP failure window, `PulseQueue` (schedules `timings[]` via `setTimeout` into discrete `PRESS`/`RELEASE` callbacks `onEvent` + `onChange`, supports `add`/`clear`/`playing`/`length`), and `DeviceManager` (holds single `receiver`, `transmitters` Set, `pressed`, `manualPressed`, `pressStart`, `lastTxSeen`, `seq`, `pulses`, `lastPulseSequence`).
morse.js: standalone Morse encoder/decoder with zero server/chess deps. Exports `MODES`, `DEFAULT_TIMING` (in units T), `LIMITS` (`maxElements=200`, `maxValueMs=2000`, `maxTotalMs=30000`, `minUnitMs=80`, `maxUnitMs=300`, `defaultUnitMs=150`), `MORSE`, `MorseError`, `resolveTiming`, `encode`, `decode`, `checkTimings`, `elementsFromTimings`, `pulseGroups`. Encodes `from`/`to`/`promotion` across `standard`, `binary` (6 bits/square + 2-bit suffix, default), and `hybrid` (Morse file + rank pulses, optional `groupPulses`). Prepends initial `0` pause and splits pauses >2000 ms with `0` ms vibrations (`toWire`) for `VibrationEffect.createWaveform`.
game.js: high-level chess API over `chessengine.js`, exporting `Game`, `parsePgn`, `parseCoordMove`, `resolveSan`, `SIDE_ES`. `Game` tracks `pos`, `history`, `keys` (threefold repetition key factoring legal en-passant capture), cached `_legal`, and exposes `turn`, `get`, `fen`, `legal`, `moves`, `legalMap`, `inCheck`, `find` (default promotion `'q'`), `move`, `explain` (Spanish illegality messages), and `status` (checkmate, stalemate, insufficient material, threefold repetition, 50-move rule). `parsePgn` strips headers/comments/nested variations/NAGs (rejects non-standard `FEN` header) and resolves SAN via `resolveSan`.
chessengine.js: pure dependency-free chess rules engine exporting `FILES`, `START_FEN`, `Position`, `fromFen`, `toFen`, `sqName`, `sqIndex`, `isSquare`, `colorOf`, `attacked`, `inCheck`, `kingSquare`, `pseudoMoves`, `applyMove`, `legalMoves`, `perft`. Uses 64-element board array, implements castling rights and attacked-square rules, en passant, promotions, halfmove/fullmove clocks, FEN round-trip, and `perft` move generation counting.
public/chess.js: browser IIFE client for `chess.html` with zero external deps. Connects to `ws://${location.host}/ws` as `role: 'transmitter'`, sends 1 s `HEARTBEAT`, reconnects with 500–4000 ms backoff. Renders flipped 8x8 board, SVG move arrow, click + pointer drag-and-drop, promotion selector, `SELECT` preview, `SEND_MOVE`, `REPEAT_LAST`, `CANCEL`, `NEW_GAME`, `SETTINGS`, `EMULATE_ENEMY` (manual/random/list/PGN/auto-reply), manual `PRESS`/`RELEASE` button + Spacebar (released on blur/visibilitychange/beforeunload), and 20 ms `tick()` flash/progress bar synced to `timings[]`.
public/chess.html: interactive MorseChess HTML page served at `/chess.html` (with `CHESS_CSP` restricting scripts to `'self'`). Contains inline dark/light CSS, 8x8 `#board` + `#arrow` SVG overlay, color radio buttons, `#pattern` preview, `#btnSend`, `#promoWrap`, `#autoSend`, `#progbar`, `#btnRepeat`/`#btnCancel`/`#btnNew`, `#moves` list, manual `#tx` ("Vibrar") button, Conf card (`#ips`, `#port`, `#code`, `#tAnd`, `#mode`, `#unit`, `#policy`, `#group`, `#noRx`), `#rival` panel (manual/random/sequence/PGN/`#autoReply`), `#msg` toast, `#offline` overlay, and `<script src="/chess.js">`.
public/index.html: standalone main control panel HTML+CSS+inline JS served at `/` and `/index.html`. Displays server status, local IPs (`#ips`), port (`#port`), `pairing_code` (`#code`), Android connection state, link to `/chess.html`, and manual `#tx` ("TRANSMITIR") button + Spacebar handler. Connects to `ws://${location.host}/ws` as `role: 'transmitter'`, sends 1 s `HEARTBEAT`, syncs active UI from `STATUS.pressed`, and sends `PRESS`/`RELEASE` with pointer-capture/blur/visibility guards.
config.js: config loader/sanitizer exporting `load`, `CONFIG_PATH`, `BASE_DIR`. Sets `BASE_DIR` next to `process.execPath` when `process.pkg` else `__dirname`, and `CONFIG_PATH` via `process.env.MORSEVIBE_CONFIG || path.join(BASE_DIR, 'config.json')`. `load()` reads JSON, merges `DEFAULTS`, auto-generates 6-digit `pairing_code` via `crypto.randomInt` if invalid (not 4–12 digits), clamps/sanitizes `morse_mode`, `unit_ms` (80–300), `queue_policy`, `group_pulses`, `max_queue` (1–20), `morse_timing`, and writes back `config.json`. Comment references `docs/BENCHMARK.md` (not present in repo).
config.json: persisted runtime JSON config generated/updated by `config.js` (gitignored, present locally with `port: 8765`, `pairing_code: "571237"`, `max_press_ms: 30000`, `transmitter_timeout_ms: 3000`, `receiver_timeout_ms: 5000`, `open_browser: true`, `morse_mode: "binary"`, `unit_ms: 150`, `queue_policy: "queue"`, `group_pulses: false`, `max_queue: 5`, `morse_timing: {}`).
package.json: npm manifest (`morsevibe-server` v2.0.0, MIT). Scripts: `start` (`node server.js`), `test` (runs `engine.test.js`, `morse.test.js`, `pulse-queue.test.js`, `package.test.js`, `e2e.js`), `test:engine`, `test:morse`, `bench`, `build:exe` (`pkg . --targets node22-win-x64 --output dist/MorseVibe.exe`). `pkg.assets` bundles `public/**/*`. Deps: `ws ^8.18.0` (runtime), `@yao-pkg/pkg ^6.0.0` (dev).
package-lock.json: npm lockfile pinning exact resolved versions and integrity hashes for `ws`, `@yao-pkg/pkg`, and transitive dependencies for reproducible `npm ci` builds.
test/e2e-chess.js: async MorseChess E2E test suite invoked by `test/e2e.js`. Tests 16 flows over WS/HTTP: `GAME_STATE` schema, Scholar's mate, rival moves producing zero pulses, illegal move errors, black orientation, castling, en passant, queen default & subpromotion, all 3 Morse modes decoded via `morse.decode`, settings validation, `queue` (5 max -> `queue_full`) vs `replace`, `EMULATE_ENEMY` (random/list/PGN/`auto_reply`), manual `PRESS` cancelling queue, receiver drop & `allow_without_receiver`, receiver without `caps`, transmitter timeout clearing queue, role/payload security, closed HTTP whitelist + `CHESS_CSP`, and global `checkTimings`.
test/e2e.js: standalone E2E runner spawning `server.js` on port `18765` with temp `MORSEVIBE_CONFIG` (`open_browser: false`, `max_press_ms: 1500`, `transmitter_timeout_ms: 800`). Verifies `GET /`, bad `pairing_code` (`4001`), unauthenticated `PRESS` (`4003`), valid receiver, evil `Origin` rejection, manual `PRESS`/`RELEASE` with `timestamp`/`seq`, receiver blocked from sending `PRESS`, transmitter disconnect/timeout/max_press forcing `RELEASE`, server `HEARTBEAT` to receiver, receiver replacement (`4002`), receiver disconnect `STATUS`, then runs `test/e2e-chess.js`.
test/pulse-queue.test.js: unit test for `PulseQueue` (`devices.js`) using Node `assert`. Verifies queuing two timing arrays (`length=2`, `playing()=true`, ordered `PRESS`/`RELEASE` callbacks, end state) and `clear()` aborting a 200 ms active pulse before `RELEASE`.
test/morse.test.js: unit test for `morse.js`. Runs 64x64 square `encode`->`decode` round-trips + `checkTimings` across `standard`, `binary`, `hybrid` (with `groupPulses`, promotions, T=80/150/300), verifies unit durations, `pulseGroups`, custom `resolveTiming` overrides, coherent timing validation errors, splitting pauses >2000 ms, and `checkTimings` rejections (>2000 ms, negative, >200 elements, no vibration, >30 s total).
test/engine.test.js: unit test for `chessengine.js` and `game.js`. Verifies `perft` node counts on 6 reference positions (initial d1–d4, kiwipete d1–d3, positions 3–6), Scholar's mate, castling & attacked-path checks, en passant & 1-turn expiry, promotion/subpromotion, stalemate, insufficient material, threefold repetition, 50-move rule, Spanish `explain()` reasons, and `parsePgn`/`parseCoordMove`.
test/package.test.js: static packaging verification for `@yao-pkg/pkg`. Checks `package.json` (`pkg.assets` includes `public/**/*`, production deps = `ws`, `build:exe` uses `node22-win-x64`), all relative `require()` paths resolve in root `.js` files, `server.js` closed file list matches `public/`, zero external CDN/HTTP URLs in `public/*`, and no `require()` in `public/chess.js`.
test/ui-smoke.js: optional headless Chrome smoke test (excluded from `npm test`; requires `puppeteer-core` and `CHROME_PATH`). Spawns `server.js` on port `18999` + mock WS receiver, opens `/chess.html`, clicks `e2`->`e4`, saves screenshots (`ui1.png`–`ui3.png` in `os.tmpdir()`), tests flash animation, manual/illegal rival moves, `#btnCancel`, black orientation switch, manual `#tx` press, and zero console/page errors.
test/games.js: shared test/benchmark game corpus exporting `CLASSICS` (7 SAN games: Morphy Opera, Immortal, Evergreen, Byrne–Fischer, Légal, Scholar's, Fool's), `mulberry32` deterministic PRNG, `randomGame(seed, maxPlies=120)`, and `corpus({randomGames=16})`. Consumed by `tools/bench.js`.
tools/bench.js: benchmark script (`npm run bench`). Encodes all moves from `test/games.js` (`corpus({randomGames: 16})`) at `T=150` across `standard`, `binary`, `hybrid`, and `hybrid-group`, computes mean/p95/max/total times, speed scaling (T=80/150/300), worst-case all-squares promotion at T=300, and writes `../docs/BENCHMARK.md` (outside `morsevibe-server/`).
start.bat: Windows batch launcher; changes dir to `%~dp0`, checks `node` availability, runs `npm install --omit=dev` if `node_modules` is absent, executes `node server.js`, and pauses on exit.
build-exe.bat: Windows batch build script; changes dir to `%~dp0`, runs `npm install` and `npm run build:exe` to generate `dist\MorseVibe.exe`, pausing on error or completion.
GUIA_LOCAL.md: Spanish local setup and operation guide covering prerequisites (Node >=18, same LAN, TCP 8765), Linux/Windows startup, `.exe` build, `config.json` & `PORT` env overrides, Android pairing, `ufw`/Windows Firewall configuration, runtime behavior, and troubleshooting.
.gitignore: excludes `node_modules/`, `dist/`, `config.json`, `.env`, `.env.*` (except `!.env.example`), and `npm-debug.log*` from git.

## 3. protocol (WebSocket /ws)
transmitter→server:
CONNECT: role, pairing_code, device_id, caps.
PRESS|RELEASE: manual press (transmitter only).
NEW_GAME: choose color.
SELECT: choose color for auto_reply.
SEND_MOVE: validated move {from, to, promotion}.
EMULATE_ENEMY: simulate opponent. mode = move|random|load PGN|next|skip|clear.
SETTINGS: change morse_mode, unit_ms, queue_policy, group_pulses, auto_reply.
CANCEL: clear pulse queue.
REPEAT_LAST: repeat last move.
HEARTBEAT.
DISCONNECT.
server→transmitter:
PRESS|RELEASE: discrete vibration events to Android (never the full Morse pattern).
STATUS: receiver_connected, pressed, pulse_playing, settings.
GAME_STATE: full game state (FEN, legal moves, turn, queue).
ACK: move confirmed.
security:
http: closed whitelist = {index.html, chess.html, chess.js}. CSP in chess.html.
ws: transmitters only from loopback (127.0.0.1). Android connects as receiver from another IP.
pairing_code: 4-12 digits. safeEqual = SHA-256 + timingSafeEqual. AttemptLimiter = 5 failures per IP per 60 s.
max_payload: 1024 B (receiver); 16384 B (local transmitter, PGN load).
max_press_ms: 30000.
transmitter_timeout: 3000 ms → forced RELEASE.
receiver_timeout: 5000 ms → disconnect.

## 4. config (config.json)
{
  "port": 8765,
  "pairing_code": null,          // auto-generated if not 4-12 digits
  "max_press_ms": 30000,
  "transmitter_timeout_ms": 3000,
  "receiver_timeout_ms": 5000,
  "open_browser": true,
  "morse_mode": "binary",       // "standard" | "binary" | "hybrid"
  "unit_ms": 150,              // unit T (80-300)
  "queue_policy": "queue",     // "queue" | "replace"
  "group_pulses": false,       // hybrid only
  "max_queue": 5,              // 1-20 pending moves
  "morse_timing": {}           // override morse.js timings (in units T)
}
sanitize: a hand-edited bad config.json never breaks the server (config.js validates and fixes).
overrides: PORT env var (Linux: PORT=9000 npm start; PowerShell: $env:PORT=9000; npm start). MORSEVIBE_CONFIG env var = alternate config path.
## 5. morse modes
standard: classic dots/dashes. promotion suffix = Morse letter.
binary: 1 pulse = 1 bit. promotion suffix = 2 bits (00=N, 01=B, 10=R, 11=reserved). shortest → default.
hybrid: column = Morse letter; row = pulses. group_pulses groups pulses.
timings (in units T): dot=1, dash=3, element_gap=1, symbol_gap=3, end_gap=7, hybrid_letter_count_gap=5, hybrid_square_gap=9, hybrid_end_gap=12, hybrid_group_gap=3.
limits: max_elements=200, max_value_ms=2000, max_total_ms=30000, unit_ms in [80,300].
timings[] (for VibrationEffect.createWaveform): [pause_initial=0, vibrate, pause, ...]. pause >2000 ms → split into 0 ms vibration segments.

## 6. chess move flow
1. user picks from→to square in chess.html.
2. chess.js sends SEND_MOVE {from, to, promotion}.
3. protocol.js validates (square, promotion, turn).
4. session.js validates against game state.
5. morse.encode(from, to, {mode, T, promotion, groupPulses, timing}) → timings[] + total_ms.
6. enqueuePulses(timings, totalMs): check limits, apply queue_policy, schedule sequence.
7. PulseQueue emits timed PRESS/RELEASE events to the receiver.
8. broadcastStatus() + broadcastGame() to transmitters.
pulse_queue:
queue: accumulate up to max_queue moves.
replace: cancel previous queue, schedule the new one.
on receiver loss: dropReceiver() → pulses.clear(), pressed=false.
auto_reply: off | random (random opponent move) | sequence (PGN).

## 7. behavior
index.html: manual press. PRESS/RELEASE buttons → events to receiver.
chess.html: interactive board. Validates moves, generates Morse sequences, manages queue.
android receiver: receives only PRESS and RELEASE. Never the full Morse pattern.
opponent: opponent moves are shown on the board but produce no vibration to Android.

## 8. commands
npm ci: install production deps.
npm install --omit=dev: same, without devDependencies.
npm start: node server.js.
npm test: all tests (engine, morse, pulse-queue, package, e2e).
npm run test:engine: chess engine only.
npm run test:morse: Morse encoding only.
npm run bench: benchmark.
npm run build:exe: compile to dist/MorseVibe.exe (pkg, Node 22, no Node.js on target).
PORT=9000 npm start: change port without editing config.
MORSEVIBE_CONFIG=/path/config.json: alternate config path.
## 9. firewalls
linux ufw: allow = sudo ufw allow 8765/tcp; remove = sudo ufw delete allow 8765/tcp.
windows: inbound TCP 8765 rule in firewall. Check with Test-NetConnection localhost -Port 8765.

## 10. troubleshooting
port 8765 busy → change port in config.json or PORT=xxxx npm start.
android not connecting → check: same network, pairing_code, IP/port, firewall, Wi-Fi client isolation.
page not loading → curl http://127.0.0.1:8765/ must return 200.
invalid pulse sequence → morse.checkTimings(): exceeded max elements or max time.

## 11. northflank
nature: PaaS for containers/microservices. No server or Kubernetes management. Full docs: northflank.com/docs (append .md to any URL → AI-readable markdown).
deploy:
1. create project in dashboard (app.northflank.com).
2. link Git account (GitHub/GitLab).
3. create service type=combined (build + deploy in one step, self-contained CI/CD): name, repo, branch. Build type: Dockerfile (if repo has one; specify path if not at root) or buildpacks (auto language detection). Optional: env vars, secret files, ports, health checks, volumes.
4. on creation, CI/CD is on by default: every commit to the branch → auto build + deploy. Header controls: CI, CD, restart, scale, pause. Complex flows (separate build/deploy, canary, migrations, previews) → use a pipeline.
ports/networking/websockets:
service: Configure → Networking → Add port (protocol, visibility, name).
public ingress: HTTP/HTTP/2 only. WebSockets and gRPC ride on HTTP/HTTP/2.
traffic: enters via load balancer on 80/443 (auto TLS Let's Encrypt) → routed to the port the app listens on inside the container. App must expose that port (Dockerfile EXPOSE 8765; process listens on 0.0.0.0:8765).
private ports (project-internal): also allow TCP/UDP.
domains: added to the account, bound to a public port. TLS automatic.
per-port security: IP allow/deny, Basic Auth, SSO, path rules.
morsevibe: Android receiver uses WebSocket (/ws) over HTTP → declare public HTTP port 8765; Android connects to wss://<host>:8765/ws (or https://…/ws if the public port is 443).
env vars:
runtime: key/value pairs or JSON ({"PORT": "8765"}); .env upload also possible. Node reads process.env.PORT.
secret groups: secrets shared across services/jobs of a project.
secret files: files mounted into the container FS (certs, config, etc.). Not in the repo.
morsevibe: PORT injected as runtime env var (server already honors it). MORSEVIBE_CONFIG can point to a path inside a volume.
persistent storage:
managed addons: PostgreSQL, MongoDB, Redis, MinIO, RabbitMQ. One-click deploy, TLS connection, backups, scaling, import from dump or a live DB.
persistent volumes: for what no addon covers. Attached to a service. Data survives restarts and redeploys.
single read/write (ReadWriteOnce, class nvme): 1 pod at a time → service limited to 1 instance; on each deploy the old container stops before the new one starts (micro-interruption).
multi read/write (ReadWriteMany, class nf-multi-rw, min 5 GB): multiple pods mount it at the same time (replicas, HA, parallel jobs).
mount: to a container path. Several paths can mount the same volume (each to a volume directory).
permissions: volume owner group = USER from Dockerfile. If the app writes as another user → chown -R in the entrypoint or mount only the exact path.
size: never shrinkable, only grow. A volume can detach from one service and attach to another.
morsevibe: config.json (+ pairing_code) is written next to the code, which is ephemeral in a container → mount the volume on the project directory (/app or /app/config) so config and pairing code survive redeploys.
morsevibe checklist:
serve app | Dockerfile: FROM node:22-alpine → npm ci → EXPOSE 8765 → CMD node server.js (or buildpack Node).
port 8765 | public HTTP port. Android uses wss://<host>:8765/ws.
config.json persistent | Single Read/Write volume mounted on the code directory.
pairing_code stable | lives in config.json → persists with the volume. Android receiver unchanged.
open_browser | false (no browser in a container).
PORT | runtime env var (code already compatible).
no local browser/interface | transmitter runs on the PC; Android receiver connects to the public URL.
queue full | queue_full: wait or cancel the queue.

## 12. deep-dive: server.js
purpose: single entry point that wires everything. HTTP server (UI), WebSocket protocol, chess session, pulse queue. All other modules are used only by this file.
imports: http, fs, path, child_process.exec (only open_browser), ws.WebSocketServer, config.load(), protocol, morse, session.ChessSession, devices {localIPs, isLoopback, safeEqual, AttemptLimiter, PulseQueue, DeviceManager}.
PORT: Number(process.env.PORT || cfg.port). env var wins over config.json.
top level:
dm: DeviceManager. 1 receiver slot {ws, id, lastSeen, ip} + Set of transmitters. pressed, manualPressed, pressStart, lastTxSeen, seq, lastPulseSequence {timings, total_ms} (last move sent, used by REPEAT_LAST).
limiter: AttemptLimiter(5, 60000). 5 failed pairing codes per IP per 60 s. fail() counts, ok() clears, blocked() true when 5+ in window.
dm.pulses: PulseQueue. onEvent = PRESS→press() / RELEASE→release(). onChange = broadcastStatus(). Converts morse timings into timed PRESS/RELEASE events for Android.
timing: morse.resolveTiming(cfg.morse_timing). On MorseError: warn + fall back to morse.resolveTiming({}) defaults. Used by every encodeMove.
session: ChessSession({mode, unit_ms, queue_policy, group_pulses}). auto_reply and allow_without_receiver are NOT in config.json: they start at session defaults (off/false) and only change at runtime via SETTINGS.
STATIC: closed map, 4 URL paths: '/'→index.html, '/index.html', '/chess.html', '/chess.js' (section 3 lists 3 files; '/' also maps to index.html).
CHESS_CSP: "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://localhost:* ws://127.0.0.1:*; img-src 'self' data:; base-uri 'none'; form-action 'none'". Applied only to chess.html.
MAX_PEER_BYTES: 1024. Re-applied per message to every client except an authenticated local transmitter.
wss: WebSocketServer({noServer: true, maxPayload: 16384}). Library default is 1024; 16384 lets the local transmitter send a PGN (EMULATE_ENEMY load, up to 12000 chars).

http server (UI, this PC only):
  non-loopback remoteAddress → 403 'Forbidden'.
  only GET is served; any other method → 404.
  query string stripped before lookup (req.url.split('?')).
  read public/<file>: file missing → 500 '<file> no encontrado'.

ws handshake (httpServer 'upgrade'):
  only '/ws'; any other path → socket.destroy().
  setNoDelay(true) (low latency).
  wss.handleUpgrade then emit 'connection'.
  ws.meta = {ip, origin (or null), role: null, id: null, authed: false}.
send(ws, type, fields): JSON via proto.build only when ws.readyState === 1 (OPEN). Returns true/false.
statusPayload(): {server: 'running', ips: localIPs(), port: PORT, code, receiver_connected, receiver_id, pressed, pulse_playing: pulses.playing(now), pulse_queue: pulses.length, settings: session.settings}.
broadcastStatus(): STATUS to every transmitter.
broadcastGame(): GAME_STATE (session.state()) to every transmitter.
sendToReceiver(type): PRESS/RELEASE only. Payload {device_id: receiver.id, timestamp: Date.now(), seq: dm.nextSeq()}. false when no receiver.
press(): no-op if already pressed. pressed=true, pressStart=now, PRESS to receiver, broadcastStatus().
release(reason): no-op if not pressed. pressed=false; reason → manualPressed=false + console log '[release automático]'. RELEASE to receiver, broadcastStatus().
cancelPulseQueue(reason): pulses.clear() (clears events + reschedules), manualPressed=false, release() if still pressed, log if something was queued, broadcastStatus(). Returns had (bool).
dropReceiver(ws, why): only if ws is the current receiver. Logs '[receptor] desconectado'. receiver=null, pulses.clear(), pressed=false, manualPressed=false, broadcastStatus(). Pulses are dropped, not re-sent after reconnection.
chess helpers:
encodeMove(mv): morse.encode(mv.from, mv.to, {mode, T: unit_ms, promotion, groupPulses, timing}) with session.settings. Throws MorseError.
receiverReady(): no receiver or receiver.ws.readyState !== 1 → {ok:false, error:'no_receiver', message:'El Android no está conectado.'}. Else {ok:true}.
enqueuePulses(timings, totalMs):
  1. morse.checkTimings → not null → {ok:false, error:'pattern_invalid', message:'Secuencia de pulsos no válida: <bad>.'}.
  2. policy 'queue' and pulses.length >= cfg.max_queue → {ok:false, error:'queue_full', message:'Hay N jugadas en cola (máximo M). Espera o cancela la cola.'}.
  3. policy 'replace' → cancelPulseQueue() first (new move cancels the rest).
  4. id = pulses.newId(); t = pulses.add(id, timings) → {ok:true, id, start_in_ms: t.startInMs, mode: policy}.
  5. dm.lastPulseSequence = {timings, total_ms: totalMs} (feeds REPEAT_LAST).
  newId/add are not called on failure.

transmitter commands (all answer with ACK {ref, req, ...}):
handleSelect(ws, m): move PREVIEW, nothing is applied or queued.
  session.validate(from, to, promotion, playerColor) → not ok → ACK(v).
  encodeMove(v.move) → catch → ACK(encodeError(e)).
  ACK: {ok:true, from, to, promotion ('q' normalized to null), pattern, mode, unit_ms, total_ms, pulses, receiver_ready, receiver_message}.
autoReply(): auto_reply 'off' → null. Game over or turn() !== rivalColor → null. 'random' → randomRivalMove(); 'sequence' → nextSequenceMove(). Not ok → {ok:false, error, message}. Ok → apply(move,'rival') + advanceSequence() (only 'sequence') → {ok:true, move: rec}.
handleSendMove(ws, m): the move flow (section 6).
  validate(from, to, promotion, playerColor) → not ok → ACK(v).
  dm.manualPressed → {ok:false, error:'busy_pressed', message:'Suelta el botón Vibrar antes de enviar una jugada.'}.
  encodeMove(v.move) → catch → ACK(encodeError(e)).
  receiverReady() ok → enqueuePulses; not ok → ACK(sent), the move is NOT applied.
  no receiver + allow_without_receiver → continue with warning = rdy.message.
  no receiver + !allow_without_receiver → ACK(rdy), not sent, not applied.
  else session.apply(v.move, 'me'), then autoReply().
  ACK: {ok:true, sent: !!sent, warning, id, start_in_ms (0 if not sent), queue_mode, move {from, to, promotion 'q'→null}, pattern, timings, total_ms, auto_reply}.
  broadcastGame() + broadcastStatus().
handleRepeat(ws, m): re-sends dm.lastPulseSequence (no new move applied, no auto_reply).
  no lastPulseSequence → {ok:false, error:'no_last', message:'Todavía no se ha enviado ninguna jugada.'}.
  dm.manualPressed → busy_pressed ('...antes de repetir.').
  no receiver → ACK(rdy).
  enqueuePulses(last timings) → not ok → ACK(sent).
  broadcastStatus() then ACK {ok:true, sent: true, id, start_in_ms, timings, total_ms}.
handleEnemy(ws, m): EMULATE_ENEMY, ACK ref 'EMULATE_ENEMY' + action.
  'move': validate(from, to, promotion, rivalColor).
  'random': randomRivalMove().
  'next': nextSequenceMove() (flag seq=true).
  'skip': no peekSequence() → {ok:false, error:'sequence_end', message:'No quedan jugadas en la secuencia.'}; advanceSequence() + broadcastGame(); ACK {ok, sequence}.
  'clear': clearSequence() + broadcastGame(); ACK {ok, sequence}.
  'load': loadSequence({moves, pgn}); error → ACK(r); ok → broadcastGame(); ACK {ok, total, sequence}.
  other → {ok:false, error:'bad_request', message:'Acción desconocida.'}.
  move/random/next: apply(move,'rival'), advanceSequence() if 'next'. ACK {ok, move, sequence} + broadcastGame(). Rival moves are shown on the board but NEVER encoded or sent to Android.
handleNewGame(ws, m): cancelPulseQueue('nueva partida'), session.newGame(m.color) (protocol already normalized to 'white'|'black'), autoReply() (if the player chose black and auto_reply is on, white moves first). ACK {ref:'NEW_GAME', ok:true, color, auto_reply} + broadcastGame().
handleSettings(ws, m): patch of the keys actually present {mode, unit_ms, queue_policy, group_pulses, auto_reply, allow_without_receiver} → session.updateSettings(patch). ACK {ref:'SETTINGS', ok:true, settings} + broadcastStatus().

ws 'message' dispatch:
  size: raw.length > 1024 and not (authed transmitter) → close(1009,'too_big').
  proto.parseDetailed(raw) not ok: authed transmitter with a known command → ACK {ref, req, ok:false, error:'bad_request', message:'Mensaje <type> no válido (<error>).'}. Everything else ignored silently.
  not authed: type !== 'CONNECT' → close(4003,'connect_required').
  receiver: lastSeen = now. HEARTBEAT → send HEARTBEAT {device_id:'server', timestamp}. DISCONNECT → close(1000,'bye'). Any other type ignored.
  transmitter: type must be in proto.ALLOWED.transmitter {HEARTBEAT, DISCONNECT, PRESS, RELEASE, NEW_GAME, SELECT, SEND_MOVE, REPEAT_LAST, EMULATE_ENEMY, SETTINGS, CANCEL}, else ignored. lastTxSeen = now.
  PRESS: pulses pending → cancelPulseQueue('pulsación manual'). manualPressed = true. press().
  RELEASE: manualPressed = false. release().
  HEARTBEAT: send back {device_id:'server', timestamp}.
  DISCONNECT: close(1000,'bye').
  NEW_GAME/SELECT/SEND_MOVE/REPEAT_LAST/EMULATE_ENEMY/SETTINGS: their handlers above.

ws 'close' / 'error':
  'close': clearTimeout(authTimer). Receiver → dropReceiver(ws,'cierre'). Transmitter → remove from dm.transmitters; if it was the last one → release('transmisor desconectado') + cancelPulseQueue('transmisor desconectado').
  'error': swallowed (close follows).

handleConnect(ws, m):
  transmitter (PC browser):
    originOk = no origin, or http://localhost:PORT, or http://127.0.0.1:PORT.
    not (isLoopback(ip) && originOk) → CONNECT {ok:false, error:'forbidden'} + close(4003,'forbidden').
    meta: role 'transmitter', authed, id = m.device_id || 'pc_ui'. Join dm.transmitters. lastTxSeen = now.
    Sends: CONNECT {ok:true, role:'transmitter'}, then STATUS (statusPayload), then GAME_STATE (session.state()).
  receiver (Android, any IP):
    limiter.blocked(ip) → CONNECT {ok:false, error:'too_many_attempts'} + close(4029,'too_many_attempts').
    !m.code or !safeEqual(m.code, cfg.pairing_code) → limiter.fail(ip), log, CONNECT {ok:false, error:'bad_code'} + close(4001,'bad_code').
    limiter.ok(ip).
    single-receiver slot: a new receiver replaces the old one (e.g. zombie after Wi-Fi change). If pressed, the old socket first gets RELEASE with the old device_id. Then receiver=null, pulses.clear(), pressed=false, manualPressed=false, old.close(4002,'replaced').
    meta: role 'receiver', authed, id = m.device_id || 'android_01'. dm.receiver = {ws, id, lastSeen: now, ip}.
    pulses.clear(), pressed=false, manualPressed=false. Log '[receptor] conectado: <id> (<ip>)'.
    Sends: CONNECT {ok:true, role:'receiver', device_id} + broadcastStatus().
  auth timer: 5000 ms. Not authed by then → close(4000,'auth_timeout').

watchdog timers (setInterval):
  250 ms:
    pressed and now - pressStart > cfg.max_press_ms (30000) → release('máximo de pulsación').
    else pressed and now - lastTxSeen > cfg.transmitter_timeout_ms (3000) → release('transmisor sin señal').
    pulses pending and now - lastTxSeen > 3000 → cancelPulseQueue('transmisor sin señal').
  1000 ms (receiver side):
    no receiver: nothing.
    receiver and now - lastSeen > cfg.receiver_timeout_ms (5000) → dropReceiver(ws,'timeout') + ws.terminate().
    else send HEARTBEAT {device_id:'server', timestamp} to the receiver (lets Android detect a dead link).

startup:
  httpServer 'error': EADDRINUSE → 'El puerto <PORT> ya está en uso. ¿Ya hay un MorseVibe abierto?'; other → log + process.exit(1).
  listen(PORT, '0.0.0.0'): prints 'MorseVibe Server iniciado', 'Interfaz: http://localhost:<PORT> (ajedrez: .../chess.html)', one line per localIPs() 'Android -> IP <ip> puerto <PORT>', 'Código de vinculación: <pairing_code>'.
  open_browser: win32 → start "" "<url>"; darwin → open "<url>"; else xdg-open "<url>" (exec, fire-and-forget).

shutdown (SIGINT / SIGTERM):
  release('apagado') + cancelPulseQueue('apagado'), then setTimeout 100 ms → process.exit(0).

execution flow:
  1. require: config.load() (saves config.json), resolveTiming (fallback to defaults on error), ChessSession (fresh white game).
  2. DeviceManager + AttemptLimiter(5, 60000) + PulseQueue wired to press/release + broadcastStatus.
  3. httpServer listen 0.0.0.0:PORT, print URLs/IPs/code, open browser. Two watchdogs run.
  4. UI (loopback) opens /chess.html (CSP), its WebSocket connects as transmitter.
  5. Android connects from LAN as receiver with pairing_code (safeEqual, 5 fails/60 s, replaces an old receiver).
  6. chess: SEND_MOVE → validate → encodeMove → receiverReady → enqueuePulses → apply → autoReply → ACK → broadcastGame + broadcastStatus (section 6).
  7. PulseQueue fires timed PRESS/RELEASE → sendToReceiver with device_id/timestamp/seq. Android only ever receives PRESS/RELEASE/HEARTBEAT.
  8. manual: PRESS cancels a pending queue; max press 30000 ms; no transmitter signal for 3000 ms → forced RELEASE and queue cancel.
  9. no receiver: no HEARTBEAT answer for 5000 ms → dropReceiver + terminate.
  unknown path → 404 (empty body).

def cerrado

