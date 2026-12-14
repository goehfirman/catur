(() => {
const $ = (id) => document.getElementById(id);
const socket = io();
const GLYPH = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const TEXT = '︎'; // paksa tampil sebagai teks, bukan emoji
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const REASON = {
  checkmate: 'Skakmat', resign: 'Menyerah', timeout: 'Waktu habis', abandoned: 'Lawan meninggalkan game',
  stalemate: 'Stalemate', insufficient: 'Materi tidak cukup', repetition: 'Pengulangan 3x', fifty: 'Aturan 50 langkah', agreement: 'Disepakati',
};

let S = null;          // state terakhir dari server
let recvAt = 0;        // waktu state diterima (untuk jam lokal)
let sel = null;        // kotak terpilih
let boardArr = null;   // 8x8 dari FEN (bisa dimodifikasi optimistik)
let dragging = null;
let prevHist = 0, prevStatus = null;
let lowBeep = -1;

// ---------- util ----------
const toast = (t) => { const e = $('toast'); e.textContent = t; e.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.add('hidden'), 2500); };
const sqName = (r, c) => 'abcdefgh'[c] + (8 - r);
const parseFen = (fen) => fen.split(' ')[0].split('/').map((row) => { const out = []; for (const ch of row) { if (/\d/.test(ch)) for (let i = 0; i < +ch; i++) out.push(null); else out.push({ t: ch.toLowerCase(), c: ch === ch.toLowerCase() ? 'b' : 'w' }); } return out; });
const fmt = (ms) => { ms = Math.max(0, ms); if (ms < 10000) return (ms / 1000).toFixed(1); const s = Math.ceil(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const saved = (code) => localStorage.getItem('chess:token:' + code);
const getName = () => $('name').value.trim() || 'Pemain';

$('name').value = localStorage.getItem('chess:name') || '';
$('name').addEventListener('change', () => localStorage.setItem('chess:name', $('name').value.trim()));
$('codeIn').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });

// ---------- lobby ----------
$('createBtn').onclick = () => {
  Sound.play('notify');
  localStorage.setItem('chess:name', $('name').value.trim());
  const col = $('color').value;
  socket.emit('room:create', { name: getName(), time: +$('time').value, inc: +$('inc').value, color: col === 'r' ? null : col }, (r) => {
    if (!r.ok) return ($('lobbyErr').textContent = r.error || 'Gagal.');
    localStorage.setItem('chess:token:' + r.code, r.token);
    history.pushState({}, '', '/r/' + r.code);
  });
};
function join(code) {
  socket.emit('room:join', { code, name: getName(), token: saved(code) }, (r) => {
    if (!r.ok) { $('lobbyErr').textContent = r.error || 'Gagal.'; show('lobby'); if (location.pathname.startsWith('/r/')) history.replaceState({}, '', '/'); return; }
    if (r.token) localStorage.setItem('chess:token:' + r.code, r.token);
    history.replaceState({}, '', '/r/' + r.code);
  });
}
$('joinBtn').onclick = () => { const c = $('codeIn').value.trim(); if (c.length < 4) return ($('lobbyErr').textContent = 'Masukkan kode room.'); localStorage.setItem('chess:name', $('name').value.trim()); join(c); };
$('codeIn').addEventListener('keydown', (e) => e.key === 'Enter' && $('joinBtn').click());

function show(which) { $('lobby').classList.toggle('hidden', which !== 'lobby'); $('game').classList.toggle('hidden', which !== 'game'); }
const urlCode = () => (location.pathname.match(/^\/r\/([A-Za-z0-9]+)/) || [])[1]?.toUpperCase();
socket.on('connect', () => { const c = S?.code || urlCode(); if (c) join(c); });
socket.on('disconnect', () => toast('Koneksi terputus, mencoba menyambung lagi…'));

// ---------- state ----------
socket.on('room:state', (st) => {
  const first = !S || S.code !== st.code;
  const old = S;
  S = st; recvAt = performance.now();
  show('game');
  boardArr = parseFen(S.fen);
  if (first || (old && old.status !== 'playing' && S.status === 'playing')) { sel = null; prevHist = first ? S.history.length : 0; }
  // suara
  if (!first) soundFor(old);
  prevStatus = S.status; prevHist = S.history.length;
  if (S.status === 'over') showOver(); else $('over').classList.add('hidden');
  if (!S.legal[sel]) sel = null;
  render();
});
socket.on('game:start', () => Sound.play('start'));
socket.on('chat:msg', (m) => {
  const d = document.createElement('div'); d.className = 'm ' + m.from;
  const b = document.createElement('b'); b.textContent = m.name + ': ';
  d.append(b, document.createTextNode(m.text));
  $('chatLog').append(d); $('chatLog').scrollTop = 1e6;
  if (m.from !== S?.you) Sound.play('notify');
});

function soundFor(old) {
  if (S.history.length > prevHist) {
    const m = S.history.at(-1);
    if (S.status === 'over' && S.result?.reason === 'checkmate') {
      // suara akhir dimainkan oleh showOver
    } else if (m.promotion) Sound.play('promote');
    else if (S.check) Sound.play('check');
    else if (m.flags.includes('k') || m.flags.includes('q')) Sound.play('castle');
    else if (m.captured) Sound.play('capture');
    else Sound.play('move');
  } else if (old && old.status !== 'over' && S.status === 'over') { /* showOver */ }
  if (old && S.drawOffer && S.drawOffer !== old.drawOffer && S.drawOffer !== S.you) Sound.play('notify');
  if (old && !old.players.b?.online !== !S.players.b?.online) { /* presence */ }
}

let overShown = false;
function showOver() {
  const r = S.result; const me = S.you;
  const key = S.code + S.history.length + r.reason;
  const win = r.winner && r.winner === me;
  $('overTitle').textContent = !r.winner ? 'Remis' : me === 's' ? (r.winner === 'w' ? 'Putih menang' : 'Hitam menang') : win ? 'Anda menang! 🎉' : 'Anda kalah';
  $('overSub').textContent = REASON[r.reason] || r.reason;
  const player = me === 'w' || me === 'b';
  $('rematchBtn').classList.toggle('hidden', !player);
  const mine = S.rematch.includes(me), opp = S.rematch.length - (mine ? 1 : 0) > 0;
  $('rematchNote').textContent = mine ? 'Menunggu lawan menyetujui rematch…' : opp ? 'Lawan ingin rematch!' : '';
  if (showOver.k !== key) {
    showOver.k = key; $('over').classList.remove('hidden');
    Sound.play(!r.winner ? 'draw' : me === 's' || win ? 'win' : 'lose');
  } else if (S.rematch.length && !mine) $('over').classList.remove('hidden');
}
$('overClose').onclick = () => $('over').classList.add('hidden');
$('overLeave').onclick = $('leaveBtn').onclick = leave;
$('rematchBtn').onclick = () => socket.emit('game:rematch', {}, () => {});
function leave() { if (S) localStorage.removeItem('chess:token:' + S.code); S = null; showOver.k = null; location.href = '/'; }

// ---------- render ----------
function render() {
  const flip = S.you === 'b';
  const board = $('board');
  const last = S.history.at(-1);
  const kingSq = S.check ? findKing(S.turn) : null;
  const dests = sel && S.legal[sel] ? S.legal[sel] : [];
  board.innerHTML = '';
  for (let vr = 0; vr < 8; vr++) for (let vc = 0; vc < 8; vc++) {
    const r = flip ? 7 - vr : vr, c = flip ? 7 - vc : vc;
    const name = sqName(r, c); const p = boardArr[r][c];
    const el = document.createElement('div');
    el.className = 'sq ' + ((r + c) % 2 ? 'd' : 'l');
    el.dataset.sq = name;
    if (last && (last.from === name || last.to === name)) el.classList.add('last');
    if (sel === name) el.classList.add('sel');
    if (kingSq === name) el.classList.add('check');
    if (vc === 0) el.insertAdjacentHTML('beforeend', `<span class="coord r">${8 - r}</span>`);
    if (vr === 7) el.insertAdjacentHTML('beforeend', `<span class="coord f">${'abcdefgh'[c]}</span>`);
    if (dests.includes(name)) el.insertAdjacentHTML('beforeend', p ? '<span class="ring"></span>' : '<span class="hint"></span>');
    if (p) { const pe = document.createElement('span'); pe.className = 'piece ' + p.c; pe.textContent = GLYPH[p.t] + TEXT; el.append(pe); }
    board.append(el);
  }
  renderPlayers(); renderMoves(); renderStatus(); updateClocks();
}
function findKing(color) { for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) { const p = boardArr[r][c]; if (p && p.t === 'k' && p.c === color) return sqName(r, c); } }

function captured() {
  const got = { w: [], b: [] }; // bidak milik X yang dimakan lawan
  for (const m of S.history) if (m.captured) got[m.color === 'w' ? 'b' : 'w'].push(m.captured);
  const score = (a) => a.reduce((s, t) => s + VAL[t], 0);
  const diff = score(got.b) - score(got.w); // >0: putih unggul
  return { got, diff };
}
function renderPlayers() {
  const me = S.you === 'b' ? 'b' : 'w'; const opp = me === 'w' ? 'b' : 'w';
  const { got, diff } = captured();
  for (const [id, col] of [['botPlayer', me], ['topPlayer', opp]]) {
    const el = $(id), p = S.players[col];
    el.querySelector('.pname').textContent = (p?.name ?? 'Menunggu lawan…') + (col === S.you ? ' (Anda)' : '');
    el.classList.toggle('online', !!p?.online);
    const taken = got[col === 'w' ? 'b' : 'w'].slice().sort((a, b) => VAL[b] - VAL[a]).map((t) => GLYPH[t] + TEXT).join('');
    const adv = (col === 'w' ? diff : -diff);
    el.querySelector('.cap').textContent = taken + (adv > 0 ? ' +' + adv : '');
    el.dataset.col = col;
  }
}
function renderMoves() {
  const ml = $('moveList'); ml.innerHTML = '';
  for (let i = 0; i < S.history.length; i += 2) {
    ml.insertAdjacentHTML('beforeend', `<span class="n">${i / 2 + 1}.</span>`);
    for (const j of [i, i + 1]) { const m = S.history[j]; const s = document.createElement('span'); s.textContent = m ? m.san : ''; if (j === S.history.length - 1) s.className = 'cur'; ml.append(s); }
  }
  ml.parentElement.scrollTop = 1e6;
}
function renderStatus() {
  $('roomCode').textContent = S.code;
  const el = $('statusLine'); const spect = S.spectators ? ` · 👁 ${S.spectators}` : '';
  const timeTxt = S.settings.time ? `${S.settings.time}+${S.settings.inc}` : '∞';
  let t;
  if (S.status === 'waiting') t = 'Menunggu lawan… bagikan kode room.';
  else if (S.status === 'over') t = (REASON[S.result.reason] || '') + (S.result.winner ? ` — ${S.result.winner === 'w' ? 'Putih' : 'Hitam'} menang` : ' — Remis');
  else if (S.you === 's') t = (S.turn === 'w' ? 'Giliran Putih' : 'Giliran Hitam');
  else t = S.turn === S.you ? 'Giliran Anda' : 'Giliran lawan';
  const off = ['w', 'b'].find((c) => S.players[c] && !S.players[c].online && S.status === 'playing');
  if (off && off !== S.you) t += ' · lawan terputus (menunggu 60 dtk)';
  el.textContent = `${t} · ${timeTxt}${spect}`;
  const playing = S.status === 'playing' && (S.you === 'w' || S.you === 'b');
  $('resignBtn').classList.toggle('hidden', !playing);
  $('drawBtn').classList.toggle('hidden', !playing || S.history.length < 2);
  $('drawBtn').disabled = S.drawOffer === S.you; $('drawBtn').textContent = S.drawOffer === S.you ? 'Remis ditawarkan' : '½ Remis';
  $('drawBar').classList.toggle('hidden', !(playing && S.drawOffer && S.drawOffer !== S.you));
}

// ---------- jam ----------
function clockNow(col) {
  if (S.status === 'waiting') return S.settings.time * 60000;
  let ms = S.clock[col];
  if (S.status === 'playing' && S.clock.running && S.turn === col) ms -= performance.now() - recvAt;
  return ms;
}
function updateClocks() {
  if (!S) return;
  const me = S.you === 'b' ? 'b' : 'w';
  for (const [id, col] of [['botPlayer', me], ['topPlayer', me === 'w' ? 'b' : 'w']]) {
    const el = $(id), ce = el.querySelector('.clock');
    if (!S.settings.time) { ce.textContent = '∞'; continue; }
    const ms = clockNow(col);
    ce.textContent = fmt(ms);
    ce.classList.toggle('low', ms < 20000);
    el.classList.toggle('turn', S.status === 'playing' && S.turn === col);
    if (S.status === 'playing' && S.you === col && S.turn === col && S.clock.running && ms < 10000) {
      const s = Math.ceil(ms / 1000); if (s !== lowBeep && s > 0) { lowBeep = s; Sound.play('low'); }
    }
  }
}
setInterval(updateClocks, 100);

// ---------- interaksi papan ----------
const isMine = (p) => p && S && S.status === 'playing' && p.c === S.you && S.turn === S.you;
function sqFromPoint(x, y) { const e = document.elementFromPoint(x, y)?.closest?.('.sq'); return e?.dataset.sq; }
function pieceAt(name) { return boardArr['abcdefgh'.indexOf(name[0])] && boardArr[8 - +name[1]][ 'abcdefgh'.indexOf(name[0])]; }

$('board').addEventListener('pointerdown', (e) => {
  if (!S) return;
  const name = sqFromPoint(e.clientX, e.clientY); if (!name) return;
  const p = pieceAt(name);
  if (sel && S.legal[sel]?.includes(name)) return tryMove(sel, name);
  if (isMine(p) && S.legal[name]) {
    sel = name; render();
    const pe = $('board').querySelector(`[data-sq="${name}"] .piece`);
    if (pe && e.pointerType !== undefined) startDrag(e, pe, name);
  } else { sel = null; render(); }
});
function startDrag(e, pe, from) {
  const ghost = pe.cloneNode(true); ghost.classList.add('drag');
  ghost.style.fontSize = getComputedStyle(pe).fontSize;
  pe.classList.add('ghost'); document.body.append(ghost);
  const move = (ev) => { ghost.style.left = ev.clientX + 'px'; ghost.style.top = ev.clientY + 'px'; };
  move(e); dragging = { from, moved: false, sx: e.clientX, sy: e.clientY };
  const up = (ev) => {
    window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); ghost.remove();
    const to = sqFromPoint(ev.clientX, ev.clientY);
    const dist = Math.hypot(ev.clientX - dragging.sx, ev.clientY - dragging.sy);
    dragging = null;
    if (dist > 8 && to && to !== from) { if (S.legal[from]?.includes(to)) tryMove(from, to); else { Sound.play('illegal'); render(); } }
    else render();
  };
  const mv = (ev) => { move(ev); };
  window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
}
function tryMove(from, to) {
  const p = pieceAt(from);
  const promo = p.t === 'p' && (to[1] === '8' || to[1] === '1');
  const send = (promotion) => {
    // gerakan optimistik; server akan menimpa dengan state resmi
    const [fr, fc] = [8 - +from[1], 'abcdefgh'.indexOf(from[0])], [tr, tc] = [8 - +to[1], 'abcdefgh'.indexOf(to[0])];
    boardArr[tr][tc] = promotion ? { t: promotion, c: p.c } : p; boardArr[fr][fc] = null; sel = null;
    S.legal = {}; render();
    socket.emit('game:move', { from, to, promotion }, (r) => { if (!r?.ok) { toast(r?.error || 'Langkah ditolak'); Sound.play('illegal'); join(S.code); } });
  };
  if (!promo) return send();
  const box = $('promoPieces'); box.innerHTML = '';
  for (const t of ['q', 'r', 'b', 'n']) {
    const b = document.createElement('button'); b.textContent = GLYPH[t] + TEXT;
    b.className = 'piece ' + p.c; b.style.cssText = 'font-size:2.6rem;cursor:pointer';
    b.onclick = () => { $('promo').classList.add('hidden'); send(t); };
    box.append(b);
  }
  $('promo').classList.remove('hidden');
}
$('promo').addEventListener('pointerdown', (e) => { if (e.target === $('promo')) { $('promo').classList.add('hidden'); sel = null; render(); } });

// ---------- tombol ----------
$('resignBtn').onclick = () => confirm('Yakin menyerah?') && socket.emit('game:resign', {}, () => {});
$('drawBtn').onclick = () => socket.emit('game:draw', { action: 'offer' }, () => toast('Tawaran remis dikirim'));
$('drawYes').onclick = () => socket.emit('game:draw', { action: 'accept' }, () => {});
$('drawNo').onclick = () => socket.emit('game:draw', { action: 'decline' }, () => {});
$('copyCode').onclick = () => copy(S.code, 'Kode disalin');
$('copyLink').onclick = () => copy(location.origin + '/r/' + S.code, 'Link disalin');
function copy(t, msg) { (navigator.clipboard?.writeText(t) ?? Promise.reject()).then(() => toast(msg)).catch(() => { prompt('Salin:', t); }); }
$('chatForm').addEventListener('submit', (e) => { e.preventDefault(); const v = $('chatIn').value.trim(); if (v) socket.emit('chat:send', { text: v }, () => {}); $('chatIn').value = ''; });

// ---------- suara ----------
const mb = $('muteBtn'); $('vol').value = Sound.volume; mb.textContent = Sound.muted ? '🔇' : '🔊';
mb.onclick = () => { Sound.setMuted(!Sound.muted); mb.textContent = Sound.muted ? '🔇' : '🔊'; Sound.play('move'); };
$('vol').oninput = (e) => { Sound.setVolume(+e.target.value); };
$('vol').onchange = () => Sound.play('move');
})();
