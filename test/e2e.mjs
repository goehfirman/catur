// Tes alur 2 pemain lewat Socket.IO. Jalankan server dulu: npm start
import { io } from 'socket.io-client';
const URL = process.env.URL || 'http://localhost:8787';
const mk = () => io(URL, { transports: ['websocket'] });
const emit = (s, ev, d) => new Promise((r) => s.emit(ev, d, r));
const assert = (c, m) => { if (!c) { console.error('GAGAL:', m); process.exit(1); } console.log('ok  -', m); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const a = mk(), b = mk(), c = mk();
let sa, sb;
a.on('room:state', (s) => (sa = s)); b.on('room:state', (s) => (sb = s));

const cr = await emit(a, 'room:create', { name: 'Ani', time: 5, inc: 2, color: 'w' });
assert(cr.ok && cr.code.length === 6 && cr.color === 'w', 'room dibuat dengan kode 6 karakter');
const bad = await emit(b, 'room:join', { code: 'ZZZZZZ' });
assert(!bad.ok, 'kode salah ditolak');
const jb = await emit(b, 'room:join', { code: cr.code, name: 'Budi' });
assert(jb.ok && jb.color === 'b', 'pemain 2 gabung sebagai hitam');
await wait(100);
assert(sa.status === 'playing' && sb.status === 'playing', 'game mulai otomatis');
assert(Object.keys(sa.legal).length === 10 && Object.keys(sb.legal).length === 0, 'langkah legal hanya untuk yang giliran');

const bl = await emit(b, 'game:move', { from: 'e7', to: 'e5' });
assert(!bl.ok, 'hitam tidak bisa melangkah saat giliran putih');
const il = await emit(a, 'game:move', { from: 'e2', to: 'e5' });
assert(!il.ok, 'langkah ilegal ditolak');

// Fool's mate
for (const [s, f, t] of [[a, 'f2', 'f3'], [b, 'e7', 'e5'], [a, 'g2', 'g4'], [b, 'd8', 'h4']]) {
  const r = await emit(s, 'game:move', { from: f, to: t }); assert(r.ok, `langkah ${f}-${t}`);
}
await wait(100);
assert(sa.status === 'over' && sa.result.winner === 'b' && sa.result.reason === 'checkmate', 'skakmat terdeteksi, hitam menang');

// penonton + reconnect
const jc = await emit(c, 'room:join', { code: cr.code }); assert(jc.color === 's', 'pemain ke-3 jadi penonton');
// rematch
await emit(a, 'game:rematch'); await emit(b, 'game:rematch'); await wait(150);
assert(sa.status === 'playing' && sa.you === 'b' && sa.history.length === 0, 'rematch: warna tertukar, papan baru');

// reconnect dengan token
a.disconnect(); await wait(150);
assert(sb.players.b?.online === false || sb.players.w?.online === false, 'lawan terdeteksi offline');
const a2 = mk(); let sa2; a2.on('room:state', (s) => (sa2 = s));
const rj = await emit(a2, 'room:join', { code: cr.code, token: cr.token }); await wait(100);
assert(rj.ok && rj.color === 'b' && sa2.players.b.online, 'reconnect dengan token memulihkan kursi');

// menyerah
await emit(a2, 'game:resign'); await wait(100);
assert(sb.status === 'over' && sb.result.reason === 'resign' && sb.result.winner === 'w', 'menyerah -> lawan menang');
console.log('\nSEMUA TES LULUS'); process.exit(0);

