// Efek suara disintesis dengan Web Audio API (tanpa file aset, bebas hak cipta).
const Sound = (() => {
  let ctx = null, master = null;
  let muted = localStorage.getItem('chess:muted') === '1';
  let volume = parseFloat(localStorage.getItem('chess:vol') ?? '0.7');

  function init() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : volume;
    master.connect(ctx.destination);
  }
  ['pointerdown', 'keydown', 'touchstart'].forEach((e) => window.addEventListener(e, init, { passive: true }));

  function noise(dur, { freq = 800, q = 1, gain = 0.6, type = 'bandpass', t0 = 0 } = {}) {
    const n = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain(); g.gain.value = gain;
    src.connect(f).connect(g).connect(master);
    src.start(ctx.currentTime + t0);
  }
  function tone(freq, dur, { type = 'sine', gain = 0.3, t0 = 0, to = null } = {}) {
    const t = ctx.currentTime + t0;
    const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(master); o.start(t); o.stop(t + dur + 0.05);
  }
  // "tok" kayu: ketukan pendek + nada rendah meluruh
  const knock = (hard = 1, t0 = 0) => {
    noise(0.07, { freq: 1800, q: 0.8, gain: 0.7 * hard, t0 });
    tone(170 * (hard > 1 ? 0.85 : 1), 0.09, { type: 'triangle', gain: 0.35 * hard, t0, to: 90 });
  };

  const sounds = {
    start() { tone(523, 0.14, { type: 'triangle' }); tone(784, 0.25, { type: 'triangle', t0: 0.12 }); },
    move() { knock(1); },
    capture() { knock(1.5); noise(0.12, { freq: 600, gain: 0.5, t0: 0.02 }); },
    castle() { knock(1); knock(1, 0.14); },
    check() { knock(1.2); tone(880, 0.18, { type: 'square', gain: 0.12, t0: 0.06 }); tone(660, 0.2, { type: 'square', gain: 0.1, t0: 0.16 }); },
    promote() { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.16, { type: 'triangle', t0: i * 0.07, gain: 0.25 })); },
    win() { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.28, { type: 'triangle', t0: i * 0.12 })); tone(1047, 0.6, { type: 'sine', t0: 0.5, gain: 0.25 }); },
    lose() { [440, 392, 330, 262].forEach((f, i) => tone(f, 0.3, { type: 'sawtooth', t0: i * 0.16, gain: 0.12 })); },
    draw() { tone(440, 0.25, { type: 'triangle' }); tone(440, 0.4, { type: 'triangle', t0: 0.25 }); },
    low() { tone(1000, 0.05, { type: 'square', gain: 0.08 }); },
    notify() { tone(880, 0.1, { gain: 0.2 }); tone(1175, 0.16, { gain: 0.2, t0: 0.09 }); },
    illegal() { tone(140, 0.15, { type: 'square', gain: 0.1 }); },
  };

  return {
    play(name) { if (muted) return; init(); if (ctx && sounds[name]) try { sounds[name](); } catch {} },
    setMuted(m) { muted = m; localStorage.setItem('chess:muted', m ? '1' : '0'); if (master) master.gain.value = m ? 0 : volume; },
    setVolume(v) { volume = v; localStorage.setItem('chess:vol', String(v)); if (master && !muted) master.gain.value = v; },
    get muted() { return muted; }, get volume() { return volume; },
  };
})();
