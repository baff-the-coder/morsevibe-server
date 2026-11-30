'use strict';
// MorseChess — cliente de la interfaz. Sin dependencias ni CDN: se sirve desde el propio servidor (y desde el .exe).
// El servidor es la única fuente de verdad: aquí solo se muestra el estado y se piden acciones.
(() => {
  const $ = (id) => document.getElementById(id);
  const FILES = 'abcdefgh';
  const GLYPH = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
  const TEXT_VS = '︎'; // fuerza glifo de texto (no emoji) en el peón negro

  // ---------- estado ----------
  const KEY_STORAGE = 'morsevibe_tx_key';
  let ws = null, ready = false, hbTimer = null, retry = 500, authBlocked = false;
  let txKey = sessionStorage.getItem(KEY_STORAGE) || '';
  let game = null; // último GAME_STATE
  let board = new Array(64).fill(null); // índice = rango*8 + columna (rango 0 = fila 1)
  let status = null; // último STATUS
  let sel = null; // casilla de origen seleccionada
  let pending = null; // { from, to, promotion } ya previsualizado por el servidor
  let selToken = 0, busy = false, lastFen = null, reqSeq = 0;
  let editMode = false;
  const reqs = new Map();
  let plays = []; // patrones en reproducción (para el destello): { t0, cum, total }
  let lastDuration = null;
  let held = false;
  let drag = null;

  // ---------- utilidades ----------
  const sqIdx = (s) => (s.charCodeAt(1) - 49) * 8 + (s.charCodeAt(0) - 97);
  const sqName = (i) => FILES[i & 7] + ((i >> 3) + 1);
  const isWhite = (p) => p === p.toUpperCase();
  const fmtS = (ms) => (ms / 1000).toFixed(2) + ' s';
  const myColor = () => (game ? game.player_color : 'w');

  let msgTimer = null;
  function toast(text, kind) {
    const el = $('msg');
    el.textContent = text;
    el.className = 'show ' + (kind || '');
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => (el.className = ''), kind === 'err' ? 5200 : 3200);
  }

  function request(type, fields, cb) {
    if (!ws || !ready) { toast('Sin conexión con el servidor.', 'err'); return false; }
    const req = ++reqSeq;
    if (cb) {
      reqs.set(req, cb);
      if (reqs.size > 50) reqs.delete(reqs.keys().next().value);
    }
    ws.send(JSON.stringify({ type, device_id: 'pc_ui', req, timestamp: Date.now(), ...fields }));
    return true;
  }
  function tx(type) {
    if (ws && ready) ws.send(JSON.stringify({ type, device_id: 'pc_ui', timestamp: Date.now() }));
  }

  // ---------- FEN ----------
  function parseFen(fen) {
    const b = new Array(64).fill(null);
    const rows = fen.split(' ')[0].split('/');
    for (let r = 0; r < 8; r++) {
      let f = 0;
      for (const ch of rows[7 - r]) {
        if (/\d/.test(ch)) f += Number(ch);
        else b[r * 8 + f++] = ch;
      }
    }
    return b;
  }

  // ---------- tablero ----------
  function squareOrder() {
    // lista de 64 casillas (índices) en orden de pantalla: de arriba-izquierda a abajo-derecha
    const white = myColor() === 'w';
    const out = [];
    for (let row = 0; row < 8; row++) for (let col = 0; col < 8; col++) {
      const rank = white ? 7 - row : row;
      const file = white ? col : 7 - col;
      out.push(rank * 8 + file);
    }
    return out;
  }
  function center(i) {
    const white = myColor() === 'w';
    const col = white ? (i & 7) : 7 - (i & 7);
    const row = white ? 7 - (i >> 3) : i >> 3;
    return [(col + 0.5) * 100, (row + 0.5) * 100];
  }

  function isMyTurn() { return game && game.turn === game.player_color && !game.status.over; }
  function rivalBoardMode() { return $('rivalBoard').checked && game && game.turn !== game.player_color && !game.status.over; }
  function actorColor() { return game ? game.turn : 'w'; }

  function targetsOf(from) {
    return game && game.legal && game.legal[from] ? game.legal[from] : [];
  }

  function render() {
    const el = $('board');
    el.textContent = '';
    if (!game) return;
    const white = myColor() === 'w';
    const check = game.status.check ? board.indexOf(game.turn === 'w' ? 'K' : 'k') : -1;
    const lm = game.last_move;
    const targets = sel ? targetsOf(sel) : [];
    for (const i of squareOrder()) {
      const f = i & 7, r = i >> 3;
      const name = sqName(i);
      const d = document.createElement('div');
      d.className = 'sq ' + ((f + r) % 2 === 0 ? 'd' : 'l');
      d.dataset.sq = name;
      if (lm && (lm.from === name || lm.to === name)) d.classList.add('last');
      if (sel === name) d.classList.add('sel');
      if (pending && (pending.from === name || pending.to === name)) d.classList.add('pend');
      if (i === check) d.classList.add('chk');
      if (targets.includes(name)) {
        d.classList.add('tgt');
        const mover = board[sqIdx(sel)];
        const ep = mover && mover.toLowerCase() === 'p' && (sel[0] !== name[0]) && !board[i];
        if (board[i] || ep) d.classList.add('cap');
      }
      const pc = board[i];
      const actorTurn = game.turn;
      const mineToMove = pc && !game.status.over && ((isWhite(pc) ? 'w' : 'b') === actorTurn) &&
        ((actorTurn === game.player_color) || $('rivalBoard').checked || editMode) && Object.prototype.hasOwnProperty.call(game.legal || {}, name);
      if (mineToMove) d.classList.add('mine');
      // coordenadas en el borde
      const bottomRow = white ? r === 0 : r === 7;
      const leftCol = white ? f === 0 : f === 7;
      if (bottomRow) { const c = document.createElement('span'); c.className = 'coord f'; c.textContent = FILES[f]; d.appendChild(c); }
      if (leftCol) { const c = document.createElement('span'); c.className = 'coord r'; c.textContent = String(r + 1); d.appendChild(c); }
      if (pc) {
        const s = document.createElement('span');
        s.className = 'pc ' + (isWhite(pc) ? 'w' : 'b');
        s.textContent = GLYPH[pc.toLowerCase()] + TEXT_VS;
        if (drag && drag.dragging && drag.from === name) s.style.opacity = '.3';
        d.appendChild(s);
      }
      el.appendChild(d);
    }
    drawArrow();
  }

  function drawArrow() {
    const svg = $('arrow');
    svg.textContent = '';
    if (!pending) return;
    const NS = 'http://www.w3.org/2000/svg';
    const [x1, y1] = center(sqIdx(pending.from));
    const [x2, y2] = center(sqIdx(pending.to));
    const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
    if (len < 1) return;
    const ux = dx / len, uy = dy / len;
    const head = 38, sx = x1 + ux * 22, sy = y1 + uy * 22;
    const bx = x2 - ux * (head - 4), by = y2 - uy * (head - 4); // base de la punta
    const ex = x2 - ux * 8, ey = y2 - uy * 8;
    const col = 'rgba(251,191,36,.92)';
    const line = document.createElementNS(NS, 'line');
    for (const [k, v] of Object.entries({ x1: sx, y1: sy, x2: bx, y2: by, stroke: col, 'stroke-width': 15, 'stroke-linecap': 'round' })) line.setAttribute(k, v);
    const px = -uy, py = ux;
    const poly = document.createElementNS(NS, 'polygon');
    poly.setAttribute('points', `${ex},${ey} ${bx + px * 26},${by + py * 26} ${bx - px * 26},${by - py * 26}`);
    poly.setAttribute('fill', col);
    svg.append(line, poly);
  }

  // ---------- selección y previsualización ----------
  function isPromotion(from, to) {
    const p = board[sqIdx(from)];
    return !!p && p.toLowerCase() === 'p' && (to[1] === '8' || to[1] === '1');
  }

  function clearSelection(keepPattern) {
    sel = null; pending = null; selToken++;
    if (!editMode) $('promoWrap').classList.remove('show');
    if (!keepPattern) { $('pattern').value = ''; $('pattern').classList.remove('sent'); showDuration(null); }
    updateSend();
    render();
  }

  function preview(from, to) {
    const token = ++selToken;
    const promo = isPromotion(from, to) ? $('promo').value : undefined;
    $('promoWrap').classList.toggle('show', !!promo);
    request('SELECT', { from, to, promotion: promo }, (a) => {
      if (token !== selToken) return; // respuesta vieja
      if (!a.ok) {
        pending = null;
        $('pattern').value = '';
        showDuration(null);
        toast(a.message || 'Movimiento no válido.', 'err');
        sel = null;
        updateSend(); render();
        return;
      }
      pending = { from: a.from, to: a.to, promotion: promo };
      sel = null;
      const pf = $('pattern');
      pf.value = a.pattern;
      pf.classList.remove('sent');
      showDuration(a.total_ms);
      lastDuration = a.total_ms;
      updateSend(); render();
      if ($('autoSend').checked && a.receiver_ready) sendPending();
      else if ($('autoSend').checked && !a.receiver_ready && !$('noRx').checked) toast(a.receiver_message || 'El Android no está listo.', 'err');
      else if ($('autoSend').checked && $('noRx').checked) sendPending();
    });
  }

  function showDuration(ms) {
    $('dur').textContent = ms == null ? '—' : `Duración: ${fmtS(ms)}`;
  }

  function onSquare(name) {
    if (!game) return;
    if (game.status.over) return toast(game.status.text, 'err');
    const rivalTurn = game.turn !== game.player_color;
    if (rivalTurn && !$('rivalBoard').checked && !editMode) return toast('Es el turno del rival. Usa Conf > Emular rival o ✎ Edición de jugada.', 'err');
    if (busy) return;
    const piece = board[sqIdx(name)];
    const mover = piece ? (isWhite(piece) ? 'w' : 'b') : null;
    if (sel && targetsOf(sel).includes(name)) return tryMove(sel, name);
    if (piece && mover === game.turn && targetsOf(name).length) {
      pending = null; $('pattern').value = ''; showDuration(null); if (!editMode) $('promoWrap').classList.remove('show');
      sel = sel === name ? null : name;
      updateSend(); return render();
    }
    if (piece && mover !== game.turn) return toast(rivalTurn ? 'Esa pieza es tuya; ahora mueve el rival.' : 'Esa pieza es del rival.', 'err');
    if (piece && mover === game.turn && !targetsOf(name).length) toast('Esa pieza no tiene movimientos legales.', 'err');
    clearSelection();
  }

  function tryMove(from, to) {
    if (editMode) return silentMove(from, to);
    if (game.turn !== game.player_color) return rivalMove(from, to);
    preview(from, to);
  }

  function silentMove(from, to, promotion) {
    if (busy) return;
    const promo = promotion !== undefined ? promotion : (isPromotion(from, to) ? $('promo').value : undefined);
    busy = true; updateSend();
    request('SILENT_MOVE', { from, to, promotion: promo }, (a) => {
      busy = false;
      if (!a.ok) { toast(a.message || 'Movimiento no válido.', 'err'); updateSend(); return; }
      pending = null; sel = null;
      const pf = $('pattern');
      pf.value = a.pattern || '';
      pf.classList.remove('sent');
      showDuration(a.total_ms);
      if (a.total_ms != null) lastDuration = a.total_ms;
      if (!editMode) $('promoWrap').classList.remove('show');
      updateSend(); render();
    });
  }

  function undoMove() {
    if (busy) return;
    busy = true; updateSend();
    request('UNDO_MOVE', {}, (a) => {
      busy = false;
      if (!a.ok) { toast(a.message || 'No se pudo retroceder.', 'err'); updateSend(); return; }
      clearSelection();
      toast('Jugada retrocedida.', 'ok');
    });
  }

  function pulseLastMove() {
    if (busy || !game || !game.last_move) return;
    const lm = game.last_move;
    busy = true; updateSend();
    request('PULSE_MOVE', { from: lm.from, to: lm.to, promotion: lm.promotion || undefined }, (a) => {
      busy = false;
      if (!a.ok) { toast(a.message || 'No se pudo enviar la vibración.', 'err'); updateSend(); return; }
      everSent = true;
      $('pattern').value = a.pattern || $('pattern').value;
      $('pattern').classList.add('sent');
      if (a.sent) { startPlay(a.timings, a.start_in_ms, a.queue_mode); lastDuration = a.total_ms; }
      toast(`Vibrando ${lm.from}-${lm.to}.`, 'ok');
      updateSend();
    });
  }

  function setEditMode(on) {
    editMode = !!on;
    $('btnEdit').classList.toggle('active', editMode);
    $('editBanner').classList.toggle('show', editMode);
    $('promoWrap').classList.toggle('show', editMode || (pending && isPromotion(pending.from, pending.to)));
    sel = null; pending = null;
    render();
    updateSend();
  }

  function rivalMove(from, to) {
    sel = null; render();
    request('EMULATE_ENEMY', { action: 'move', from, to }, (a) => {
      if (!a.ok) toast(a.message || 'Movimiento del rival no válido.', 'err');
    });
  }

  // ---------- envío ----------
  function updateSend() {
    const rdy = status && status.receiver_connected;
    const canSend = !!pending && !busy && (rdy || $('noRx').checked) && isMyTurn();
    $('btnSend').disabled = !canSend;
    $('btnSilent').disabled = !pending || busy;
    $('btnUndo').disabled = !ready || busy || !game || !game.moves.length;
    const lm = game && game.last_move;
    $('btnPulseMove').disabled = !ready || busy || !rdy || !lm;
    $('btnPulseMove').textContent = lm ? `▷ Vibrar ${lm.from}-${lm.to}` : '▷ Vibrar jugada';
    $('btnRepeat').disabled = !(status && status.receiver_connected) || lastDuration == null || !everSent;
  }
  let everSent = false;

  function sendPending() {
    if (!pending || busy) return;
    busy = true; updateSend();
    const p = pending;
    request('SEND_MOVE', { from: p.from, to: p.to, promotion: p.promotion }, (a) => {
      busy = false;
      if (!a.ok) { toast(a.message || 'No se pudo enviar.', 'err'); updateSend(); return; }
      everSent = everSent || a.sent;
      $('pattern').classList.add('sent');
      if (a.sent) { startPlay(a.timings, a.start_in_ms, a.queue_mode); lastDuration = a.total_ms; }
      if (a.warning) toast(a.warning, 'err');
      else if (a.auto_reply && a.auto_reply.ok) toast(`El rival respondió ${a.auto_reply.move.from}-${a.auto_reply.move.to}.`, 'ok');
      else if (a.auto_reply && !a.auto_reply.ok) toast(`Respuesta automática: ${a.auto_reply.message}`, 'err');
      pending = null; sel = null;
      $('promoWrap').classList.remove('show');
      updateSend(); render();
    });
  }

  // ---------- destello sincronizado con la vibración ----------
  function startPlay(timings, startInMs, mode) {
    const cum = [0];
    for (const t of timings) cum.push(cum[cum.length - 1] + t);
    const p = { t0: performance.now() + (startInMs || 0), cum, total: cum[cum.length - 1] };
    if (mode === 'replace') plays = [];
    plays.push(p);
    tick();
  }
  function stopPlays() { plays = []; tick(); }

  function isOn(p, now) {
    const e = now - p.t0;
    if (e < 0 || e >= p.total) return false;
    let i = 0;
    while (i + 1 < p.cum.length && p.cum[i + 1] <= e) i++;
    return i % 2 === 1;
  }

  function tick() {
    const now = performance.now();
    plays = plays.filter((p) => now < p.t0 + p.total + 150);
    const on = plays.some((p) => isOn(p, now));
    $('lamp').classList.toggle('on', on);
    $('boardwrap').classList.toggle('flash', on);
    if (plays.length) {
      const end = Math.max(...plays.map((p) => p.t0 + p.total));
      const cur = plays.find((p) => now >= p.t0 && now < p.t0 + p.total);
      $('dur').textContent = now < plays[0].t0 ? `En cola… empieza en ${fmtS(plays[0].t0 - now)}` : `Vibrando… quedan ${fmtS(Math.max(0, end - now))}`;
      $('progbar').style.width = cur ? `${Math.min(100, ((now - cur.t0) / cur.total) * 100)}%` : '0%';
    } else if ($('progbar').style.width !== '0%') {
      $('progbar').style.width = '0%';
      showDuration(lastDuration);
    }
  }
  setInterval(tick, 20);

  // ---------- GAME_STATE / STATUS ----------
  function onGameState(g) {
    const changed = g.fen !== lastFen;
    game = g;
    board = parseFen(g.fen);
    if (changed) { sel = null; pending = null; selToken++; if (!editMode) $('promoWrap').classList.remove('show'); }
    if (g.moves.length === 0 && changed) { $('pattern').value = ''; $('pattern').classList.remove('sent'); showDuration(null); everSent = false; lastDuration = null; }
    lastFen = g.fen;
    $('cWhite').checked = g.player_color === 'w';
    $('cBlack').checked = g.player_color === 'b';
    renderStatus();
    renderMoves();
    renderSequence();
    updateSend();
    render();
  }

  function renderStatus() {
    const s = game.status;
    const box = $('status');
    box.textContent = s.text + ' ';
    const chip = (t, cls) => { const c = document.createElement('span'); c.className = 'chip ' + (cls || ''); c.textContent = t; box.appendChild(c); };
    if (s.checkmate) chip('MATE', 'bad');
    else if (s.draw) chip('TABLAS', 'mute');
    else if (s.check) chip('JAQUE', 'bad');
    if (!s.over) chip(game.turn === game.player_color ? 'Tu turno' : 'Turno del rival');
  }

  function renderMoves() {
    const ol = $('moves');
    ol.textContent = '';
    for (const m of game.moves) {
      const li = document.createElement('li');
      li.className = m.by === 'me' ? 'me' : 'rv';
      const n = document.createElement('span');
      n.className = 'n';
      n.textContent = `${Math.ceil(m.n / 2)}${m.color === 'w' ? '.' : '…'}`;
      li.append(n, `${m.from}-${m.to}${m.promotion && m.promotion !== 'q' ? '=' + m.promotion.toUpperCase() : ''}`);
      ol.appendChild(li);
    }
    ol.scrollTop = ol.scrollHeight;
  }

  function renderSequence() {
    const q = game.sequence;
    const left = q.loaded && q.index < q.total;
    $('btnNext').disabled = !left;
    $('btnSkip').disabled = !left;
    $('btnClear').disabled = !q.loaded;
    $('seqinfo').textContent = q.loaded ? `Jugada ${Math.min(q.index + 1, q.total)} de ${q.total}${left ? '' : ' (fin)'}` : 'Sin secuencia';
  }

  function onStatus(m) {
    const was = status;
    status = m;
    if (m.public_ws) {
      $('lblIps').textContent = 'Endpoint Android';
      $('ips').textContent = m.public_ws;
      $('port').textContent = '443 (WSS)';
    } else {
      $('lblIps').textContent = 'IP local';
      $('ips').textContent = m.ips && m.ips.length ? m.ips.join('\n') : '(sin red)';
      $('ips').style.whiteSpace = 'pre-line';
      $('port').textContent = m.port;
    }
    $('code').textContent = m.code;
    $('dAnd').classList.toggle('on', m.receiver_connected);
    $('tAnd').textContent = m.receiver_connected ? `Conectado (${m.receiver_id})` : 'Desconectado';
    setActive(m.pressed);
    if (!m.pressed) held = false;
    const w = $('warn');
    if (!m.receiver_connected) {
      w.textContent = 'Android desconectado: ▷ no enviará nada (activa "Jugar sin Android" para mover igualmente).';
      w.classList.add('show');
    } else w.classList.remove('show');
    if (was && was.receiver_connected && !m.receiver_connected) stopPlays(); // sin receptor la vibración se corta
    const s = m.settings;
    if (s) {
      $('mode').value = s.mode;
      $('unit').value = s.unit_ms; $('unitv').textContent = s.unit_ms;
      $('policy').value = s.queue_policy;
      $('group').checked = !!s.group_pulses;
      $('group').disabled = s.mode !== 'hybrid';
      $('noRx').checked = !!s.allow_without_receiver;
      $('autoReply').value = s.auto_reply;
    }
    updateSend();
  }

  function onAck(m) {
    const cb = m.req !== undefined ? reqs.get(m.req) : null;
    if (cb) { reqs.delete(m.req); cb(m); return; }
    if (!m.ok && m.message) toast(m.message, 'err');
  }

  // ---------- botón Vibrar (manual, igual que el original) ----------
  const btn = $('tx');
  function setActive(a) { btn.classList.toggle('active', a); $('indicator').classList.toggle('show', a); }
  function down() { if (held || !ready) return; held = true; stopPlays(); setActive(true); tx('PRESS'); }
  function up() { if (!held) return; held = false; setActive(false); tx('RELEASE'); }
  btn.addEventListener('pointerdown', (e) => { e.preventDefault(); btn.setPointerCapture(e.pointerId); down(); });
  btn.addEventListener('pointerup', up);
  btn.addEventListener('pointercancel', up);
  btn.addEventListener('lostpointercapture', up);
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
  const typing = (t) => t && (t.tagName === 'INPUT' && t.type === 'text' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !typing(e.target)) { e.preventDefault(); if (!e.repeat) down(); }
    else if (e.key === 'Escape') clearSelection();
  });
  window.addEventListener('keyup', (e) => { if (e.code === 'Space' && !typing(e.target)) { e.preventDefault(); up(); } });
  window.addEventListener('blur', up);
  document.addEventListener('visibilitychange', () => { if (document.hidden) up(); });
  window.addEventListener('beforeunload', up);

  // ---------- interacción con el tablero: clic y arrastrar ----------
  const boardEl = $('board');
  function squareAt(x, y) {
    const el = document.elementFromPoint(x, y);
    const sq = el && el.closest ? el.closest('.sq') : null;
    return sq ? sq.dataset.sq : null;
  }
  boardEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const sqEl = e.target.closest('.sq');
    if (!sqEl) return;
    drag = { from: sqEl.dataset.sq, x: e.clientX, y: e.clientY, dragging: false, ghost: null, id: e.pointerId };
    boardEl.setPointerCapture(e.pointerId);
  });
  boardEl.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.dragging) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 7) return;
      const p = board[sqIdx(drag.from)];
      const mover = p ? (isWhite(p) ? 'w' : 'b') : null;
      const allowed = game && !busy && !game.status.over && p && mover === game.turn && targetsOf(drag.from).length &&
        (game.turn === game.player_color || $('rivalBoard').checked || editMode);
      if (!allowed) return;
      drag.dragging = true;
      const g = document.createElement('div');
      g.className = 'ghost pc ' + (isWhite(p) ? 'w' : 'b');
      g.textContent = GLYPH[p.toLowerCase()] + TEXT_VS;
      document.body.appendChild(g);
      drag.ghost = g;
      pending = null; $('pattern').value = ''; showDuration(null);
      sel = drag.from;
      render();
    }
    drag.ghost.style.left = e.clientX + 'px';
    drag.ghost.style.top = e.clientY + 'px';
  });
  function endDrag(e, cancelled) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (d.ghost) d.ghost.remove();
    if (d.dragging) {
      const to = cancelled ? null : squareAt(e.clientX, e.clientY);
      if (to && to !== d.from) {
        sel = null;
        tryMove(d.from, to);
      } else { render(); }
    } else if (!cancelled) {
      onSquare(d.from);
    }
  }
  boardEl.addEventListener('pointerup', (e) => endDrag(e, false));
  boardEl.addEventListener('pointercancel', (e) => endDrag(e, true));

  // ---------- controles ----------
  $('btnSend').addEventListener('click', sendPending);
  $('btnEdit').addEventListener('click', () => setEditMode(!editMode));
  $('btnUndo').addEventListener('click', undoMove);
  $('btnSilent').addEventListener('click', () => { if (pending) silentMove(pending.from, pending.to, pending.promotion); });
  $('btnPulseMove').addEventListener('click', pulseLastMove);
  $('btnCancel').addEventListener('click', () => { stopPlays(); request('CANCEL', {}, () => toast('Vibración cancelada y cola vaciada.', 'ok')); });
  $('btnRepeat').addEventListener('click', () => {
    request('REPEAT_LAST', {}, (a) => {
      if (!a.ok) return toast(a.message || 'No se pudo repetir.', 'err');
      startPlay(a.timings, a.start_in_ms, status && status.settings ? status.settings.queue_policy : 'queue');
    });
  });
  function newGame(color) {
    clearSelection();
    request('NEW_GAME', { color }, (a) => { if (!a.ok) toast(a.message || 'No se pudo iniciar la partida.', 'err'); });
  }
  $('btnNew').addEventListener('click', () => {
    if (game && game.moves.length && !game.status.over && !confirm('¿Empezar una nueva partida? Se perderá la actual.')) return;
    newGame($('cBlack').checked ? 'black' : 'white');
  });
  for (const id of ['cWhite', 'cBlack']) {
    $(id).addEventListener('change', () => {
      const color = $('cBlack').checked ? 'black' : 'white';
      if (game && game.moves.length && !game.status.over && !confirm('Cambiar de color empieza una nueva partida. ¿Continuar?')) {
        $('cWhite').checked = game.player_color === 'w';
        $('cBlack').checked = game.player_color === 'b';
        return;
      }
      newGame(color);
    });
  }
  function setSetting(patch) {
    request('SETTINGS', patch, (a) => {
      if (!a.ok) return toast(a.message || 'Ajuste no válido.', 'err');
      if (pending) preview(pending.from, pending.to); // refresca el patrón con el nuevo modo/velocidad
    });
  }
  $('mode').addEventListener('change', () => setSetting({ mode: $('mode').value }));
  $('unit').addEventListener('input', () => ($('unitv').textContent = $('unit').value));
  $('unit').addEventListener('change', () => setSetting({ unit_ms: Number($('unit').value) }));
  $('policy').addEventListener('change', () => setSetting({ queue_policy: $('policy').value }));
  $('group').addEventListener('change', () => setSetting({ group_pulses: $('group').checked }));
  $('noRx').addEventListener('change', () => setSetting({ allow_without_receiver: $('noRx').checked }));
  $('autoReply').addEventListener('change', () => setSetting({ auto_reply: $('autoReply').value }));
  $('promo').addEventListener('change', () => { if (pending) preview(pending.from, pending.to); });
  $('autoSend').addEventListener('change', () => updateSend());
  $('rivalBoard').addEventListener('change', () => { sel = null; render(); });

  // ---------- emular rival ----------
  function parseMoveText(t) {
    const m = /^\s*([a-h][1-8])\s*[-:]?\s*([a-h][1-8])\s*([qrbnQRBN])?\s*$/.exec(t);
    return m ? { from: m[1], to: m[2], promotion: m[3] ? m[3].toLowerCase() : undefined } : null;
  }
  function sendRivalText() {
    const mv = parseMoveText($('rivalMove').value);
    if (!mv) return toast('Formato no válido. Escribe origen y destino, por ejemplo: e7 e5', 'err');
    request('EMULATE_ENEMY', { action: 'move', ...mv }, (a) => {
      if (!a.ok) return toast(a.message || 'Movimiento del rival no válido.', 'err');
      $('rivalMove').value = '';
    });
  }
  $('btnRivalMove').addEventListener('click', sendRivalText);
  $('rivalMove').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendRivalText(); });
  $('btnRandom').addEventListener('click', () => request('EMULATE_ENEMY', { action: 'random' }, (a) => { if (!a.ok) toast(a.message, 'err'); }));
  $('btnNext').addEventListener('click', () => request('EMULATE_ENEMY', { action: 'next' }, (a) => { if (!a.ok) toast(a.message, 'err'); }));
  $('btnSkip').addEventListener('click', () => request('EMULATE_ENEMY', { action: 'skip' }, (a) => { if (!a.ok) toast(a.message, 'err'); }));
  $('btnClear').addEventListener('click', () => request('EMULATE_ENEMY', { action: 'clear' }, () => toast('Secuencia vaciada.', 'ok')));
  $('btnLoad').addEventListener('click', () => {
    const text = $('seqText').value.trim();
    if (!text) return toast('Escribe o pega las jugadas del rival.', 'err');
    let fields;
    if ($('seqKind').value === 'pgn') fields = { action: 'load', pgn: text };
    else {
      let tokens = text.split(/[\s,;]+/).filter(Boolean);
      if (tokens.length % 2 === 0 && tokens.every((t) => /^[a-h][1-8]$/.test(t))) {
        const paired = [];
        for (let i = 0; i < tokens.length; i += 2) paired.push(tokens[i] + tokens[i + 1]);
        tokens = paired;
      }
      fields = { action: 'load', moves: tokens };
    }
    request('EMULATE_ENEMY', fields, (a) => (a.ok ? toast(`Secuencia cargada: ${a.total} jugadas del rival.`, 'ok') : toast(a.message || 'Secuencia no válida.', 'err')));
  });
  $('seqKind').addEventListener('change', () => {
    $('seqText').placeholder = $('seqKind').value === 'pgn' ? '1. e4 e5 2. Nf3 Nc6 …' : 'e7e5 b8c6 g8f6';
  });

  // ---------- conexión ----------
  function setConnected(on) {
    $('offline').classList.toggle('show', !on && !authBlocked);
    btn.disabled = !on;
    if (!on) { setActive(false); $('dAnd').classList.remove('on'); $('tAnd').textContent = 'Desconectado'; stopPlays(); updateSend(); }
  }

  function showAuth(msg) {
    authBlocked = true;
    $('offline').classList.remove('show');
    $('authBox').classList.add('show');
    $('authErr').textContent = msg || '';
    $('txKeyInput').focus();
  }

  function connect() {
    authBlocked = false;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => {
      const payload = { type: 'CONNECT', role: 'transmitter', device_id: 'pc_ui' };
      if (txKey) payload.tx_key = txKey;
      ws.send(JSON.stringify(payload));
    };
    ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === 'CONNECT' && m.ok) {
        ready = true; retry = 500; setConnected(true);
        $('authBox').classList.remove('show');
        $('authErr').textContent = '';
        if (txKey) sessionStorage.setItem(KEY_STORAGE, txKey);
        hbTimer = setInterval(() => tx('HEARTBEAT'), 1000);
      } else if (m.type === 'CONNECT' && !m.ok) {
        if (m.error === 'auth_required' || m.error === 'too_many_attempts') {
          if (m.error === 'auth_required') sessionStorage.removeItem(KEY_STORAGE);
          showAuth(m.error === 'too_many_attempts' ? 'Demasiados intentos. Espera 60 s.' : 'Introduce la clave de transmisor.');
        }
      } else if (m.type === 'STATUS') onStatus(m);
      else if (m.type === 'GAME_STATE') onGameState(m);
      else if (m.type === 'ACK') onAck(m);
    };
    ws.onclose = () => {
      ready = false; clearInterval(hbTimer); setConnected(false); held = false; busy = false; reqs.clear();
      if (authBlocked) return;
      setTimeout(connect, retry); retry = Math.min(retry * 2, 4000);
    };
    ws.onerror = () => {};
  }

  function submitAuth() {
    txKey = $('txKeyInput').value.trim();
    if (!txKey) return showAuth('Escribe la clave de transmisor.');
    connect();
  }
  $('btnAuth').addEventListener('click', submitAuth);
  $('txKeyInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitAuth(); });

  setConnected(false);
  render();
  connect();
})();
