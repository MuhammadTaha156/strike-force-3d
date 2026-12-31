// Synthesized sound: V8 engine (player + nearest rival), tyres, wind, kerbs, impacts, weather, UI.
const clamp01 = x => Math.max(0, Math.min(1, x));

export class Audio {
  constructor() { this.ctx = null; this.volume = 0.8; this.enabled = true; this.lastGear = 0; this.popT = 0; }
  init() {
    if (this.ctx) { if (this.ctx.state !== 'running') this.ctx.resume(); return; }
    try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return; }
    const c = this.ctx;
    this.master = c.createGain(); this.master.gain.value = this.enabled ? this.volume : 0;
    const comp = c.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 6;
    this.master.connect(comp); comp.connect(c.destination);
    this.noise = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    const d = this.noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    this.shaper = this.curve(2.2);
    this.eng = this.makeEngine(); this.eng2 = this.makeEngine();
    this.screech = this.loop('bandpass', 1800, 6); this.wind = this.loop('lowpass', 700, 0.7);
    this.rumble = this.loop('lowpass', 140, 1); this.scrape = this.loop('bandpass', 2600, 3); this.rainL = this.loop('bandpass', 2600, 0.4);
  }
  setEnabled(on) { this.enabled = on; this.applyGain(); }
  // quieter game sound while the friend is talking
  duck(on) { this.ducked = !!on; this.applyGain(); }
  applyGain() { if (this.master) this.master.gain.setTargetAtTime(this.enabled ? this.volume * (this.ducked ? 0.4 : 1) : 0, this.ctx.currentTime, 0.08); }
  curve(k) { const n = 1024, a = new Float32Array(n); for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; a[i] = Math.tanh(k * x) / Math.tanh(k); } return a; }
  loop(type, freq, q) {
    const c = this.ctx, s = c.createBufferSource(); s.buffer = this.noise; s.loop = true;
    const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = c.createGain(); g.gain.value = 0; s.connect(f); f.connect(g); g.connect(this.master); s.start(0, Math.random());
    return { f, g };
  }
  makeEngine() {
    const c = this.ctx;
    const o1 = c.createOscillator(), o2 = c.createOscillator(), o3 = c.createOscillator();
    o1.type = 'sawtooth'; o2.type = 'sawtooth'; o3.type = 'sine';
    const g1 = c.createGain(), g2 = c.createGain(), g3 = c.createGain(); g1.gain.value = 0.55; g2.gain.value = 0.22; g3.gain.value = 0.6;
    const ws = c.createWaveShaper(); ws.curve = this.shaper;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 2.5;
    const out = c.createGain(); out.gain.value = 0;
    const pan = c.createStereoPanner ? c.createStereoPanner() : null;
    o1.connect(g1); o2.connect(g2); o3.connect(g3); [g1, g2, g3].forEach(g => g.connect(ws)); ws.connect(lp); lp.connect(out);
    if (pan) { out.connect(pan); pan.connect(this.master); } else out.connect(this.master);
    // intake / exhaust noise
    const ns = c.createBufferSource(); ns.buffer = this.noise; ns.loop = true;
    const nf = c.createBiquadFilter(); nf.type = 'bandpass'; nf.Q.value = 1.4; const ng = c.createGain(); ng.gain.value = 0;
    ns.connect(nf); nf.connect(ng); ng.connect(pan || this.master);
    o1.start(); o2.start(); o3.start(); ns.start(0, Math.random());
    return { o1, o2, o3, lp, out, pan, nf, ng };
  }
  setEngine(e, rpm, throttle, vol, pan = 0) {
    const t = this.ctx.currentTime, f = rpm / 60 * 4 * 0.5;   // flat-plane V8: firing order fundamental
    e.o1.frequency.setTargetAtTime(f, t, 0.02); e.o2.frequency.setTargetAtTime(f * 2.01, t, 0.02); e.o3.frequency.setTargetAtTime(f * 0.5, t, 0.02);
    e.lp.frequency.setTargetAtTime(500 + 2400 * throttle + rpm * 0.28, t, 0.04);
    e.out.gain.setTargetAtTime(vol * (0.6 + 0.4 * throttle), t, 0.05);
    e.nf.frequency.setTargetAtTime(f * 3, t, 0.04); e.ng.gain.setTargetAtTime(vol * throttle * 0.5 * (rpm / 9000), t, 0.05);
    if (e.pan) e.pan.pan.setTargetAtTime(pan, t, 0.05);
  }
  burst(dur, vol, freq, type = 'lowpass', q = 0.8, delay = 0) {
    if (!this.ctx || vol < 0.003) return;
    const c = this.ctx, t = c.currentTime + delay, s = c.createBufferSource(); s.buffer = this.noise;
    const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = c.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(this.master); s.start(t, Math.random()); s.stop(t + dur + 0.05);
  }
  tone(freq, dur, vol, type = 'sine', end = freq) {
    if (!this.ctx) return;
    const c = this.ctx, t = c.currentTime, o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t); o.frequency.exponentialRampToValueAtTime(Math.max(end, 1), t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); o.connect(g); g.connect(this.master); o.start(t); o.stop(t + dur + 0.05);
  }
  beep(go) { this.tone(go ? 1040 : 520, go ? 0.6 : 0.3, 0.25, 'square'); }
  click() { this.tone(900, 0.05, 0.12, 'square', 700); }
  impact(k) { if (!this.ctx) return; this.burst(0.35, 0.25 + k * 0.6, 260 + k * 500); this.tone(90, 0.25, 0.3 * k, 'sine', 40); }
  thunder() { this.burst(3.2, 0.9, 160, 'lowpass', 0.7, 0.4 + Math.random() * 1.5); }
  // city: police siren (wailing tone, level 0..1), car horn, mission jingles
  siren(level) {
    if (!this.ctx) return;
    if (!this.sir) {
      if (level <= 0) return;
      const c = this.ctx, o = c.createOscillator(), lfo = c.createOscillator(), lg = c.createGain(), f = c.createBiquadFilter(), g = c.createGain();
      o.type = 'sawtooth'; o.frequency.value = 950; lfo.frequency.value = 0.33; lg.gain.value = 380; lfo.connect(lg); lg.connect(o.frequency);
      f.type = 'bandpass'; f.frequency.value = 1150; f.Q.value = 0.9; g.gain.value = 0;
      o.connect(f); f.connect(g); g.connect(this.master); o.start(); lfo.start();
      this.sir = { g };
    }
    this.sir.g.gain.setTargetAtTime(Math.max(0, level) * 0.06, this.ctx.currentTime, 0.15);
  }
  horn(vol = 1) {
    if (!this.ctx || vol < 0.05) return;
    const c = this.ctx, t = c.currentTime;
    for (const f of [415, 523]) {
      const o = c.createOscillator(), g = c.createGain(); o.type = 'square'; o.frequency.value = f;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.045 * vol, t + 0.02); g.gain.setValueAtTime(0.045 * vol, t + 0.34); g.gain.linearRampToValueAtTime(0, t + 0.4);
      o.connect(g); g.connect(this.master); o.start(t); o.stop(t + 0.45);
    }
  }
  jingle(win) { (win ? [523, 659, 784, 1047] : [392, 330, 262]).forEach((f, i) => setTimeout(() => this.tone(f, 0.3, 0.16, 'triangle'), i * 130)); }
  silence() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (const e of [this.eng, this.eng2]) { e.out.gain.setTargetAtTime(0, t, 0.08); e.ng.gain.setTargetAtTime(0, t, 0.08); }
    for (const l of [this.screech, this.wind, this.rumble, this.scrape, this.rainL]) l.g.gain.setTargetAtTime(0, t, 0.08);
    if (this.sir) this.sir.g.gain.setTargetAtTime(0, t, 0.08);
  }
  // s: { car, rival, rivalDist, rivalPan, rain, active }
  update(dt, s) {
    if (!this.ctx || !this.eng) return;
    if (!s.active || !s.car) { this.silence(); return; }
    const c = s.car, t = this.ctx.currentTime, v = c.speed, thr = c.input.throttle;
    this.setEngine(this.eng, c.rpm, thr, 0.16);
    if (c.gear !== this.lastGear) { if (c.gear > this.lastGear && c.gear > 1) { this.burst(0.08, 0.18, 900, 'bandpass', 2); } this.lastGear = c.gear; }
    // lift-off crackle at high revs
    this.popT -= dt;
    if (thr === 0 && c.rpm > 5500 && this.popT <= 0 && Math.random() < 0.15) { this.popT = 0.07; this.burst(0.05, 0.22, 700 + Math.random() * 500, 'bandpass', 1.5); }
    if (s.rival) this.setEngine(this.eng2, s.rival.rpm, s.rival.input.throttle, 0.13 / (1 + s.rivalDist / 9), s.rivalPan);
    else this.setEngine(this.eng2, 1000, 0, 0);
    const slip = Math.max(Math.abs(c.slipR) - 0.1, Math.abs(c.slipF) - 0.14, 0);
    this.screech.g.gain.setTargetAtTime(!c.dust && v > 6 ? clamp01(slip * 2.5) * 0.22 : 0, t, 0.05);
    this.screech.f.frequency.setTargetAtTime(1500 + slip * 900 + Math.sin(t * 13) * 120, t, 0.05);
    this.wind.g.gain.setTargetAtTime(clamp01(v / 85) ** 2 * 0.16, t, 0.1); this.wind.f.frequency.setTargetAtTime(400 + v * 14, t, 0.1);
    this.rumble.g.gain.setTargetAtTime((c.onKerb ? 0.25 : 0) + (c.dust ? clamp01(v / 30) * 0.3 : 0), t, 0.04);
    this.scrape.g.gain.setTargetAtTime(clamp01(c.scrape / 15) * 0.25, t, 0.03);
    this.rainL.g.gain.setTargetAtTime(s.rain ? 0.09 : 0, t, 0.5);
  }
}
