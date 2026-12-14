import express from 'express';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { Chess } from 'chess.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 8787;
const GRACE_MS = 60_000; // waktu tunggu reconnect sebelum dianggap kalah
const ROOM_IDLE_MS = 30 * 60_000; // room kosong dihapus setelah 30 menit
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // tanpa 0/O/1/I/L

const app = express();
app.disable('x-powered-by');
app.use(express.static(path.join(__dirname, '..', 'public')));
// Link langsung ke room: /r/KODE -> index.html (client membaca kode dari URL)
app.get('/r/:code', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));
app.get('/health', (_req, res) => res.json({ ok: true, rooms: rooms.size }));

const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 2e4, pingInterval: 10_000, pingTimeout: 10_000 });

/** @type {Map<string, any>} */
const rooms = new Map();

const other = (c) => (c === 'w' ? 'b' : 'w');
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
const token = () => crypto.randomBytes(16).toString('hex');

function newCode() {
  for (let t = 0; t < 100; t++) {
    let c = '';
    for (let i = 0; i < 6; i++) c += ALPHABET[crypto.randomInt(ALPHABET.length)];
    if (!rooms.has(c)) return c;
  }
  throw new Error('no code');
}

function freshGame(room) {
  room.chess = new Chess();
  room.history = [];
  room.status = 'playing';
  room.result = null;
  room.drawOffer = null;
  room.rematch = new Set();
  const base = room.settings.time * 60_000;
  room.clock = { w: base, b: base, last: Date.now(), running: false };
  clearTimeout(room.flagTimer);
  io.to(room.code).emit('game:start');
  schedule(room);
}

// ---- jam ----
function tick(room) {
  const c = room.clock;
  const now = Date.now();
  if (c.running && room.settings.time > 0) {
    const t = room.chess.turn();
    c[t] = Math.max(0, c[t] - (now - c.last));
  }
  c.last = now;
}

function schedule(room) {
  clearTimeout(room.flagTimer);
  if (room.status !== 'playing' || !room.clock.running || room.settings.time === 0) return;
  const t = room.chess.turn();
  room.flagTimer = setTimeout(() => {
    tick(room);
    if (room.status === 'playing' && room.clock[t] <= 0) {
      finish(room, other(t), 'timeout');
    }
  }, room.clock[t] + 30);
}

function finish(room, winner, reason) {
  if (room.status !== 'playing') return;
  tick(room);
  room.clock.running = false;
  clearTimeout(room.flagTimer);
  room.status = 'over';
  room.result = { winner, reason }; // winner: 'w' | 'b' | null
  room.drawOffer = null;
  broadcast(room);
}

// ---- state ----
function legalMap(chess) {
  const map = {};
  for (const m of chess.moves({ verbose: true })) (map[m.from] ??= []).push(m.to);
  return map;
}

function stateFor(room, you) {
  tick(room);
  const ch = room.chess;
  const p = (c) => room.players[c] && { name: room.players[c].name, online: room.players[c].online };
  return {
    code: room.code,
    you, // 'w' | 'b' | 's'
    status: room.status,
    settings: room.settings,
    fen: ch.fen(),
    turn: ch.turn(),
    check: ch.inCheck(),
    history: room.history,
    legal: room.status === 'playing' && you === ch.turn() ? legalMap(ch) : {},
    clock: { w: room.clock.w, b: room.clock.b, running: room.clock.running },
    players: { w: p('w') ?? null, b: p('b') ?? null },
    spectators: room.spectators.size,
    result: room.result,
    drawOffer: room.drawOffer,
    rematch: [...room.rematch],
  };
}

function broadcast(room, extra) {
  for (const sock of io.sockets.adapter.rooms.get(room.code) ?? []) {
    const s = io.sockets.sockets.get(sock);
    if (!s) continue;
    s.emit('room:state', { ...stateFor(room, s.data.color ?? 's'), ...(extra ? { event: extra } : {}) });
  }
  room.touched = Date.now();
}

// ---- helper ----
function attach(socket, room, color) {
  socket.join(room.code);
  socket.data.room = room.code;
  socket.data.color = color;
  if (color === 's') room.spectators.add(socket.id);
}

function startIfReady(room) {
  if (room.status === 'waiting' && room.players.w && room.players.b) freshGame(room);
}

const limiter = new Map();
function allowed(socket) {
  const now = Date.now();
  const e = limiter.get(socket.id) ?? { n: 0, t: now };
  if (now - e.t > 1000) { e.n = 0; e.t = now; }
  e.n++;
  limiter.set(socket.id, e);
  return e.n <= 20;
}

io.on('connection', (socket) => {
  const guard = (fn) => (...args) => {
    const ack = typeof args.at(-1) === 'function' ? args.pop() : () => {};
    if (!allowed(socket)) return ack({ ok: false, error: 'Terlalu cepat, pelan-pelan.' });
    try { fn(args[0] ?? {}, ack); } catch (e) { console.error(e); ack({ ok: false, error: 'Kesalahan server.' }); }
  };
  const myRoom = () => rooms.get(socket.data.room);

  socket.on('room:create', guard((d, ack) => {
    const time = [0, 1, 3, 5, 10, 15, 30].includes(+d.time) ? +d.time : 10;
    const inc = [0, 1, 2, 5, 10].includes(+d.inc) ? +d.inc : 0;
    let color = ['w', 'b'].includes(d.color) ? d.color : Math.random() < 0.5 ? 'w' : 'b';
    const code = newCode();
    const room = {
      code, settings: { time, inc, allowSpectators: true },
      players: { w: null, b: null }, spectators: new Set(),
      status: 'waiting', result: null, drawOffer: null, rematch: new Set(),
      chess: new Chess(), history: [], clock: { w: 0, b: 0, last: Date.now(), running: false },
      touched: Date.now(),
    };
    rooms.set(code, room);
    const tk = token();
    room.players[color] = { token: tk, name: clean(d.name, 20) || 'Pemain', sid: socket.id, online: true };
    attach(socket, room, color);
    ack({ ok: true, code, token: tk, color });
    broadcast(room);
  }));

  socket.on('room:join', guard((d, ack) => {
    const code = clean(d.code, 8).toUpperCase();
    const room = rooms.get(code);
    if (!room) return ack({ ok: false, error: 'Room tidak ditemukan.' });
    // reconnect dengan token
    for (const c of ['w', 'b']) {
      const p = room.players[c];
      if (p && d.token && p.token === d.token) {
        clearTimeout(p.graceTimer);
        p.sid = socket.id; p.online = true;
        if (d.name) p.name = clean(d.name, 20) || p.name;
        attach(socket, room, c);
        ack({ ok: true, code, token: p.token, color: c });
        return broadcast(room);
      }
    }
    const free = ['w', 'b'].filter((c) => !room.players[c]);
    if (free.length && room.status === 'waiting') {
      const color = free[0];
      const tk = token();
      room.players[color] = { token: tk, name: clean(d.name, 20) || 'Pemain', sid: socket.id, online: true };
      attach(socket, room, color);
      ack({ ok: true, code, token: tk, color });
      startIfReady(room);
      return broadcast(room, 'joined');
    }
    attach(socket, room, 's');
    ack({ ok: true, code, color: 's' });
    broadcast(room);
  }));

  socket.on('game:move', guard((d, ack) => {
    const room = myRoom();
    if (!room || room.status !== 'playing') return ack({ ok: false });
    const color = socket.data.color;
    if (color !== room.chess.turn()) return ack({ ok: false, error: 'Bukan giliran Anda.' });
    tick(room);
    let mv;
    try {
      mv = room.chess.move({ from: String(d.from), to: String(d.to), promotion: d.promotion ? String(d.promotion) : undefined });
    } catch { return ack({ ok: false, error: 'Langkah ilegal.' }); }
    const c = room.clock;
    if (c.running) c[color] += room.settings.inc * 1000;
    room.history.push({ san: mv.san, from: mv.from, to: mv.to, color: mv.color, captured: mv.captured ?? null, flags: mv.flags, promotion: mv.promotion ?? null });
    room.drawOffer = null;
    if (room.history.length >= 2) c.running = true; // jam mulai setelah kedua pihak melangkah sekali
    const ch = room.chess;
    const ev = 'move';
    if (ch.isCheckmate()) { finish(room, color, 'checkmate'); return ack({ ok: true }); }
    if (ch.isStalemate()) { finish(room, null, 'stalemate'); return ack({ ok: true }); }
    if (ch.isInsufficientMaterial()) { finish(room, null, 'insufficient'); return ack({ ok: true }); }
    if (ch.isThreefoldRepetition()) { finish(room, null, 'repetition'); return ack({ ok: true }); }
    if (ch.isDrawByFiftyMoves?.() ?? ch.isDraw()) { finish(room, null, 'fifty'); return ack({ ok: true }); }
    c.last = Date.now();
    schedule(room);
    broadcast(room, ev);
    ack({ ok: true });
  }));

  socket.on('game:resign', guard((_d, ack) => {
    const room = myRoom(); const c = socket.data.color;
    if (room?.status === 'playing' && (c === 'w' || c === 'b')) finish(room, other(c), 'resign');
    ack({ ok: true });
  }));

  socket.on('game:draw', guard((d, ack) => {
    const room = myRoom(); const c = socket.data.color;
    if (!room || room.status !== 'playing' || !['w', 'b'].includes(c)) return ack({ ok: false });
    if (d.action === 'offer') { room.drawOffer = c; broadcast(room, 'draw-offer'); }
    else if (d.action === 'accept' && room.drawOffer === other(c)) finish(room, null, 'agreement');
    else if (d.action === 'decline' && room.drawOffer === other(c)) { room.drawOffer = null; broadcast(room); }
    ack({ ok: true });
  }));

  socket.on('game:rematch', guard((_d, ack) => {
    const room = myRoom(); const c = socket.data.color;
    if (!room || room.status !== 'over' || !['w', 'b'].includes(c)) return ack({ ok: false });
    room.rematch.add(c);
    if (room.rematch.size === 2) {
      // tukar warna
      [room.players.w, room.players.b] = [room.players.b, room.players.w];
      for (const col of ['w', 'b']) {
        const s = io.sockets.sockets.get(room.players[col].sid);
        if (s) s.data.color = col;
        io.to(room.players[col].sid).emit('you:color', col);
      }
      freshGame(room);
      broadcast(room, 'joined');
    } else broadcast(room);
    ack({ ok: true });
  }));

  socket.on('chat:send', guard((d, ack) => {
    const room = myRoom(); if (!room) return ack({ ok: false });
    const text = clean(d.text, 200); if (!text) return ack({ ok: false });
    const c = socket.data.color;
    const name = c === 's' ? 'Penonton' : room.players[c]?.name ?? '?';
    io.to(room.code).emit('chat:msg', { from: c, name, text, t: Date.now() });
    ack({ ok: true });
  }));

  socket.on('disconnect', () => {
    limiter.delete(socket.id);
    const room = myRoom(); if (!room) return;
    const c = socket.data.color;
    if (c === 's') { room.spectators.delete(socket.id); return broadcast(room); }
    const p = room.players[c];
    if (!p || p.sid !== socket.id) return; // sudah dipindah ke socket baru
    p.online = false;
    if (room.status === 'playing') {
      p.graceTimer = setTimeout(() => finish(room, other(c), 'abandoned'), GRACE_MS);
    }
    broadcast(room, 'presence');
  });
});

// bersihkan room tak terpakai
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const anyOnline = ['w', 'b'].some((c) => room.players[c]?.online) || room.spectators.size > 0;
    if (!anyOnline && now - room.touched > ROOM_IDLE_MS) {
      clearTimeout(room.flagTimer);
      rooms.delete(code);
    }
  }
}, 60_000).unref();

server.listen(PORT, () => console.log(`Catur online berjalan di http://localhost:${PORT}`));

