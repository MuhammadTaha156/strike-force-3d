// Voice chat for online rooms.
// Microphone -> 8 kHz mono -> IMA ADPCM frames of 160 ms (4 bits per sample, 32 kbit/s) -> sent through the
// room: the direct WebRTC data channel when it is open, otherwise the encrypted relay. The receiver keeps a
// short jitter buffer and plays the frames back to back. Every frame carries its decoder state, so a lost
// frame only leaves a short gap.

const RATE = 8000, FRAME = 1280;
const STEP = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157,
  173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066,
  2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818,
  18500, 20350, 22385, 24623, 27086, 29794, 32767];
const IDX = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
const c16 = v => (v > 32767 ? 32767 : v < -32768 ? -32768 : v), c88 = v => (v < 0 ? 0 : v > 88 ? 88 : v);

// st = { pred, index } is carried from frame to frame; the 3-byte header stores it so each frame decodes alone
export function encodeFrame(pcm, st) {
  const n = pcm.length, out = new Uint8Array(3 + (n >> 1));
  let pred = st.pred, index = st.index;
  out[0] = pred & 255; out[1] = (pred >> 8) & 255; out[2] = index;
  for (let i = 0; i < n; i++) {
    const s = c16(Math.round(pcm[i] * 32767));
    let step = STEP[index], diff = s - pred, code = 0;
    if (diff < 0) { code = 8; diff = -diff; }
    let delta = step >> 3;
    if (diff >= step) { code |= 4; diff -= step; delta += step; }
    step >>= 1; if (diff >= step) { code |= 2; diff -= step; delta += step; }
    step >>= 1; if (diff >= step) { code |= 1; delta += step; }
    pred = c16(pred + (code & 8 ? -delta : delta)); index = c88(index + IDX[code]);
    if (i & 1) out[3 + (i >> 1)] |= code << 4; else out[3 + (i >> 1)] = code;
  }
  st.pred = pred; st.index = index;
  return out;
}
export function decodeFrame(b) {
  let pred = b[0] | (b[1] << 8); if (pred > 32767) pred -= 65536;
  let index = c88(b[2]);
  const n = (b.length - 3) * 2, out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const byte = b[3 + (i >> 1)], code = i & 1 ? byte >> 4 : byte & 15, step = STEP[index];
    let delta = step >> 3;
    if (code & 4) delta += step; if (code & 2) delta += step >> 1; if (code & 1) delta += step >> 2;
    pred = c16(pred + (code & 8 ? -delta : delta)); index = c88(index + IDX[code]);
    out[i] = pred / 32768;
  }
  return out;
}
const b64e = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const b64d = s => { const t = atob(s), u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); return u; };

export class Voice {
  // getCtx(): the game's AudioContext (created on a tap); send(k, d): unreliable fast send through the room
  constructor(getCtx, send) {
    this.getCtx = getCtx; this.send = send;
    this.on = false; this.talking = false; this.peerTalking = false;
    this.st = { pred: 0, index: 0 }; this.seq = 0; this.lastSeq = -1; this.playT = 0; this.lastRx = 0; this.hang = 0;
    this.floor = 0.004; this.acc = new Float32Array(FRAME); this.accN = 0; this.phase = 0; this.sum = 0; this.cnt = 0;
    this.stats = { tx: 0, rx: 0, rxRms: 0 };
  }
  get supported() { return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && typeof window.isSecureContext !== 'undefined' && window.isSecureContext; }
  // turn the microphone on (asks for permission the first time). Resolves to an error code or ''.
  async start() {
    if (this.on) return '';
    if (!this.supported) return 'UNSUPPORTED';
    const ctx = this.getCtx(); if (!ctx) return 'UNSUPPORTED';
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (e) { return e && e.name === 'NotAllowedError' ? 'DENIED' : 'NO_MIC'; }
    if (ctx.state !== 'running') try { await ctx.resume(); } catch (_) { /* resumed on the next tap */ }
    this.src = ctx.createMediaStreamSource(this.stream);
    this.proc = ctx.createScriptProcessor(2048, 1, 1);
    this.sink = ctx.createGain(); this.sink.gain.value = 0;              // the processor only runs when connected
    this.src.connect(this.proc); this.proc.connect(this.sink); this.sink.connect(ctx.destination);
    const ratio = ctx.sampleRate / RATE;
    this.proc.onaudioprocess = e => this.capture(e.inputBuffer.getChannelData(0), ratio);
    this.on = true;
    return '';
  }
  stop() {
    this.on = false; this.talking = false;
    if (this.proc) { this.proc.onaudioprocess = null; try { this.src.disconnect(); this.proc.disconnect(); this.sink.disconnect(); } catch (_) {} }
    if (this.stream) this.stream.getTracks().forEach(t => t.stop());
    this.stream = this.src = this.proc = this.sink = null;
  }
  async toggle() { if (this.on) { this.stop(); return ''; } return this.start(); }
  dispose() { this.stop(); if (this.out) try { this.out.disconnect(); } catch (_) {} this.out = null; }

  // box-filter down-sampling to 8 kHz, collected into 160 ms frames
  capture(input, ratio) {
    for (let i = 0; i < input.length; i++) {
      this.sum += input[i]; this.cnt++; this.phase += 1;
      if (this.phase >= ratio) {
        this.phase -= ratio;
        this.acc[this.accN++] = this.sum / this.cnt; this.sum = 0; this.cnt = 0;
        if (this.accN === FRAME) { this.accN = 0; this.frame(this.acc); }
      }
    }
  }
  frame(pcm) {
    let e = 0; for (let i = 0; i < pcm.length; i++) e += pcm[i] * pcm[i];
    const rms = Math.sqrt(e / pcm.length);
    this.floor = rms < this.floor ? this.floor * 0.7 + rms * 0.3 : Math.min(0.05, this.floor * 1.01 + 1e-5);   // background noise level
    let thr = Math.max(0.01, this.floor * 2.6);
    if (performance.now() - this.lastRx < 350) thr *= 2.5;   // the friend is talking: ignore their voice coming back from our speaker
    if (rms > thr) this.hang = 3; else if (this.hang > 0) this.hang--;
    const was = this.talking; this.talking = this.hang > 0;
    if (!this.talking) { if (was) this.st = { pred: 0, index: 0 }; return; }
    this.send('vo', { s: this.seq++, a: b64e(encodeFrame(pcm, this.st)) });
    this.stats.tx++;
  }
  // a frame from the friend
  onFrame(d) {
    if (!d || typeof d.a !== 'string' || d.a.length > 1400 || typeof d.s !== 'number') return;
    if (d.s <= this.lastSeq && this.lastSeq - d.s < 1000) return;        // late or duplicate
    this.lastSeq = d.s;
    const ctx = this.getCtx(); if (!ctx || ctx.state !== 'running') return;
    let bytes; try { bytes = b64d(d.a); } catch (_) { return; }
    if (bytes.length < 4) return;
    const pcm = decodeFrame(bytes), sr = ctx.sampleRate, n = Math.round(pcm.length * sr / RATE), buf = ctx.createBuffer(1, n, sr), out = buf.getChannelData(0);
    let e = 0;
    for (let i = 0; i < n; i++) {   // linear up-sampling to the output rate
      const x = i * RATE / sr, j = Math.floor(x), f = x - j, a = pcm[j], b = j + 1 < pcm.length ? pcm[j + 1] : a;
      out[i] = a + (b - a) * f; e += out[i] * out[i];
    }
    this.stats.rx++; this.stats.rxRms = Math.sqrt(e / n);
    if (!this.out) { this.out = ctx.createGain(); this.out.gain.value = 1.4; this.out.connect(ctx.destination); }
    const src = ctx.createBufferSource(); src.buffer = buf; src.connect(this.out);
    const now = ctx.currentTime;
    if (this.playT < now + 0.03 || this.playT > now + 0.9) this.playT = now + 0.2;   // (re)fill the jitter buffer
    src.start(this.playT); this.playT += buf.duration;
    this.lastRx = performance.now();
  }
  update() { this.peerTalking = performance.now() - this.lastRx < 400; }
}
