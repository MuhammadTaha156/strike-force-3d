// Online 2-player rooms with invite codes.
// Signalling + relay: a tiny MQTT 3.1.1 client over secure WebSockets to free public brokers (no account needed).
// When possible the game upgrades to a direct WebRTC data channel (lower lag); the relay stays as fallback.
// Public brokers let anyone subscribe to every topic, so after the handshake all relay messages (race data and
// voice) are encrypted with AES-GCM. The key comes from an ECDH exchange, so a listener cannot compute it.

const BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://mqtt.eclipseprojects.io/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];
const PREFIX = 'velocityrush/v3/';
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }, { urls: 'stun:stun.cloudflare.com:3478' }];
const te = new TextEncoder(), td = new TextDecoder();
const subtle = globalThis.crypto && globalThis.crypto.subtle;
const PLAIN = new Set(['hello', 'welcome', 'full']);          // handshake messages, the only ones sent unencrypted
const b64e = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const b64d = s => { const t = atob(s), u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); return u; };

function brokerList() {
  const q = new URLSearchParams(location.search).get('mqtt');   // local test broker only
  if (q && /^wss?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(q)) return [q];
  return BROKERS;
}
export const cleanName = n => (String(n ?? '').replace(/[^\p{L}\p{N} _.\-]/gu, '').trim().slice(0, 14) || 'Player');
const cleanColor = c => (Number.isInteger(c) && c >= 0 && c <= 0xffffff ? c : 0x1e5bff);
export const makeCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => ALPHA[b % ALPHA.length]).join('');
export const normCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
const randId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => (b % 36).toString(36)).join('');

// ---------------------------------------------------------------- MQTT over WebSocket (QoS 0)
function vlen(n) { const out = []; do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 128; out.push(b); } while (n > 0); return out; }
function str(s) { const b = te.encode(s); const o = new Uint8Array(b.length + 2); o[0] = b.length >> 8; o[1] = b.length & 255; o.set(b, 2); return o; }
function cat(...parts) { const n = parts.reduce((s, p) => s + p.length, 0), o = new Uint8Array(n); let i = 0; for (const p of parts) { o.set(p, i); i += p.length; } return o; }

class Mqtt {
  constructor(url) { this.url = url; this.buf = new Uint8Array(0); this.pid = 1; this.open = false; this.onmessage = null; this.onclose = null; }
  connect(timeout = 7000) {
    return new Promise((resolve, reject) => {
      let ws;
      try { ws = new WebSocket(this.url, ['mqtt']); } catch (e) { reject(e); return; }
      ws.binaryType = 'arraybuffer'; this.ws = ws;
      const timer = setTimeout(() => { reject(new Error('timeout')); try { ws.close(); } catch (_) {} }, timeout);
      this.connack = rc => {
        clearTimeout(timer);
        if (rc === 0) { this.open = true; this.pingT = setInterval(() => this.raw(0xC0, new Uint8Array(0)), 20000); resolve(this); }
        else { reject(new Error('refused ' + rc)); try { ws.close(); } catch (_) {} }
      };
      ws.onopen = () => this.raw(0x10, cat(str('MQTT'), new Uint8Array([4, 2, 0, 50]), str('vr' + randId())));
      ws.onmessage = e => this.data(new Uint8Array(e.data));
      ws.onerror = () => {};
      ws.onclose = () => { clearTimeout(timer); clearInterval(this.pingT); const was = this.open; this.open = false; if (!was) reject(new Error('closed')); else this.onclose && this.onclose(); };
    });
  }
  raw(type, body) { if (this.ws && this.ws.readyState === 1) this.ws.send(cat(new Uint8Array([type, ...vlen(body.length)]), body)); }
  subscribe(topic) { const id = (this.pid++ % 65535) + 1; this.raw(0x82, cat(new Uint8Array([id >> 8, id & 255]), str(topic), new Uint8Array([0]))); }
  publish(topic, text) { this.raw(0x30, cat(str(topic), te.encode(text))); }
  data(chunk) {
    const b = new Uint8Array(this.buf.length + chunk.length); b.set(this.buf); b.set(chunk, this.buf.length); this.buf = b;
    while (this.buf.length >= 2) {
      let mult = 1, len = 0, i = 1, byte;
      do { if (i >= this.buf.length) return; byte = this.buf[i++]; len += (byte & 127) * mult; mult *= 128; } while ((byte & 128) && i < 5);
      if (this.buf.length < i + len) return;
      const h = this.buf[0], body = this.buf.subarray(i, i + len);
      this.buf = this.buf.slice(i + len);
      this.handle(h, body);
    }
  }
  handle(h, body) {
    const t = h >> 4;
    if (t === 2) this.connack && this.connack(body[1]);
    else if (t === 3) {
      const qos = (h >> 1) & 3, tl = (body[0] << 8) | body[1], topic = td.decode(body.subarray(2, 2 + tl));
      let o = 2 + tl;
      if (qos > 0) { const pid = (body[o] << 8) | body[o + 1]; o += 2; if (qos === 1) this.raw(0x40, new Uint8Array([pid >> 8, pid & 255])); }
      if (this.onmessage) this.onmessage(topic, td.decode(body.subarray(o)));
    }
  }
  close() { this.onclose = null; try { this.raw(0xE0, new Uint8Array(0)); this.ws.close(); } catch (_) {} clearInterval(this.pingT); }
}

// ---------------------------------------------------------------- room
export class Room {
  constructor(role, code, name, color) {
    Object.assign(this, { role, code, name: cleanName(name), color: cleanColor(color) });
    this.id = randId(); this.clients = []; this.slots = []; this.link = null; this.peer = null; this.peerId = null;
    this.handlers = {}; this.offset = 0; this.rtt = 0; this.bestRtt = Infinity; this.lastSeen = performance.now(); this.closed = false;
    this.pc = null; this.dc = null; this.dcOpen = false; this.iceQ = []; this.fastN = 0; this.patience = 25000;
  }
  on(ev, fn) { this.handlers[ev] = fn; return this; }
  emit(ev, ...a) { const f = this.handlers[ev]; if (f) try { f(...a); } catch (e) { console.error(e); } }
  get mode() { return this.dcOpen ? 'P2P' : 'RELAY'; }
  now() { return performance.now() + this.offset; }      // shared clock (host time)
  topicOut() { return PREFIX + this.code + (this.role === 'host' ? '/h' : '/g'); }
  topicIn() { return PREFIX + this.code + (this.role === 'host' ? '/g' : '/h'); }
  // ---- keys: an ECDH key pair per session; the shared AES key is derived when the peer's public key arrives
  async makeKeys() {
    if (!subtle) return;
    try {
      this.kp = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveKey']);
      this.pk = b64e(new Uint8Array(await subtle.exportKey('raw', this.kp.publicKey)));
    } catch (e) { this.kp = null; this.pk = null; }
  }
  setPeerKey(pk) {
    this.enc = !!(this.kp && typeof pk === 'string' && pk.length < 200);
    if (!this.enc) { this.keyP = null; return; }
    if (pk === this.peerPk && this.keyP) return;
    this.peerPk = pk;
    this.keyP = subtle.importKey('raw', b64d(pk), { name: 'ECDH', namedCurve: 'P-256' }, false, [])
      .then(pub => subtle.deriveKey({ name: 'ECDH', public: pub }, this.kp.privateKey, { name: 'AES-GCM', length: 128 }, false, ['encrypt', 'decrypt']))
      .catch(() => null);
  }
  async pub(client, k, d) {
    if (!client || !client.open) return;
    if (PLAIN.has(k) || !this.enc) { client.publish(this.topicOut(), JSON.stringify({ k, f: this.id, d })); return; }
    const key = await this.keyP; if (!key) return;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify({ k, d }))));
    if (client.open) client.publish(this.topicOut(), JSON.stringify({ k: 'x', f: this.id, i: b64e(iv), c: b64e(ct) }));
  }
  send(k, d) { this.pub(this.link, k, d); }
  // frequent data: direct channel when available (plus an occasional relay copy as a safety net)
  sendFast(k, d, copy = true) {
    if (this.dcOpen) {
      try { this.dc.send(JSON.stringify({ k, f: this.id, d })); } catch (_) {}
      if (copy && ++this.fastN % 8 === 0) this.pub(this.link, k, d);
    } else this.pub(this.link, k, d);
  }

  // One MQTT connection per broker. Connections that drop later (e.g. the phone was in the background while
  // the code was shared on WhatsApp) are re-dialled automatically. Resolves when the first broker is up.
  connectAll() {
    const urls = brokerList();
    return new Promise((resolve, reject) => {
      let first = false, failed = 0;
      for (const url of urls) {
        const slot = { url, client: null, tries: 0, dead: false, t: 0 };
        this.slots.push(slot);
        this.dial(slot, ok => {
          if (ok) { if (!first) { first = true; resolve(); } return; }
          slot.dead = true;
          if (++failed === urls.length && !first) reject(new Error('NO_SERVER'));
        });
      }
    });
  }
  dial(slot, firstResult) {
    if (this.closed || slot.dead) return;
    new Mqtt(slot.url).connect(8000).then(c => {
      if (this.closed || slot.dead) { c.close(); return; }
      slot.client = c; slot.tries = 0; this.clients.push(c);
      c.subscribe(this.topicIn());
      c.onmessage = (t, text) => this.onClient(c, text);
      c.onclose = () => {
        this.clients = this.clients.filter(x => x !== c); slot.client = null;
        if (this.link === c) this.link = null;
        this.redial(slot);
      };
      if (firstResult) firstResult(true);
      if (this.role === 'guest' && (!this.peerId || slot === this.linkSlot)) {
        if (this.peerId) this.link = c;            // back on the broker the host knows: announce again
        this.pub(c, 'hello', { name: this.name, color: this.color, v: 3, pk: this.pk });
      }
    }).catch(() => { if (firstResult) firstResult(false); else this.redial(slot); });
  }
  redial(slot) {
    if (this.closed || slot.dead) return;
    clearTimeout(slot.t);
    slot.t = setTimeout(() => this.dial(slot), Math.min(15000, 1000 * 2 ** Math.min(4, slot.tries++)));
  }
  // page visible again: reconnect right away instead of waiting for the back-off timer
  wake() { for (const sl of this.slots) if (!sl.dead && !sl.client) { clearTimeout(sl.t); sl.tries = 0; this.dial(sl); } }

  static async create(name, color) {
    const r = new Room('host', makeCode(), name, color);
    await r.makeKeys();
    await r.connectAll();
    if (r.closed) throw new Error('closed');
    r.timers();
    return r;
  }
  static join(code, name, color) {
    code = normCode(code);
    if (code.length !== 6) return Promise.reject(new Error('BAD_CODE'));
    const r = new Room('guest', code, name, color);
    return r.makeKeys().then(() => new Promise((resolve, reject) => {
      let done = false;
      const hello = () => { if (!r.peerId) for (const c of r.clients) r.pub(c, 'hello', { name: r.name, color: r.color, v: 3, pk: r.pk }); };
      const helloT = setInterval(hello, 1500);
      const finish = err => {
        if (done) return; done = true; clearTimeout(timer); clearInterval(helloT); r.onWelcome = null;
        if (err) { r.close(); reject(err); } else resolve(r);
      };
      const timer = setTimeout(() => finish(new Error('NOT_FOUND')), 15000);
      r.onWelcome = finish;
      r.connectAll().catch(finish);
    }));
  }
  onClient(c, text) {
    if (this.role === 'guest' && !this.peerId) {   // still waiting for the host's welcome
      if (typeof text !== 'string' || text.length > 60000) return;
      let m; try { m = JSON.parse(text); } catch (_) { return; }
      if (!m || !m.d || m.d.to !== this.id || typeof m.f !== 'string' || m.f.length > 24) return;
      if (m.k === 'full') { if (this.onWelcome) this.onWelcome(new Error('FULL')); return; }
      if (m.k !== 'welcome' || !this.onWelcome) return;
      this.link = c; this.linkSlot = this.slots.find(sl => sl.client === c);
      this.peerId = m.f; this.peer = { name: cleanName(m.d.name), color: cleanColor(m.d.color) };
      this.setPeerKey(m.d.pk);
      for (const sl of this.slots) if (sl !== this.linkSlot) { sl.dead = true; clearTimeout(sl.t); if (sl.client) sl.client.close(); sl.client = null; }
      this.clients = [c];
      this.lastSeen = performance.now(); this.timers(); this.pingBurst();
      if (m.d.room) setTimeout(() => this.emit('msg', 'room', m.d.room), 0);
      this.onWelcome(null);
      return;
    }
    if (this.role === 'guest' && c !== this.link) return;
    this.onRaw(c, text);
  }

  // client: the MQTT connection the text came from, or null for the (DTLS-encrypted) WebRTC data channel
  onRaw(client, text) {
    if (typeof text !== 'string' || text.length > 60000) return;
    let m; try { m = JSON.parse(text); } catch (_) { return; }
    if (!m || typeof m.k !== 'string' || typeof m.f !== 'string' || m.f.length > 24 || m.f === this.id) return;
    if (this.role === 'host' && m.k === 'hello') {
      if (this.peerId && this.peerId !== m.f) { this.pub(client, 'full', { to: m.f }); return; }
      if (this.peerId && this.peerPk && m.d?.pk !== this.peerPk) return;       // same id with another key: not our guest
      const fresh = !this.peerId;
      if (fresh) { this.peerId = m.f; this.peer = { name: cleanName(m.d?.name), color: cleanColor(m.d?.color) }; this.setPeerKey(m.d?.pk); }
      this.link = client; this.lastSeen = performance.now();
      this.pub(client, 'welcome', { to: m.f, name: this.name, color: this.color, room: this.roomState || null, pk: this.pk });
      if (fresh) { this.emit('peer', this.peer); setTimeout(() => this.startRTC(), 600); }
      return;
    }
    if (!this.peerId || m.f !== this.peerId) return;
    if (m.k === 'x') {                    // encrypted relay message
      if (!this.keyP || typeof m.i !== 'string' || typeof m.c !== 'string') return;
      this.keyP.then(key => key && subtle.decrypt({ name: 'AES-GCM', iv: b64d(m.i) }, key, b64d(m.c))).then(buf => {
        if (!buf) return;
        const inner = JSON.parse(td.decode(buf));
        if (inner && typeof inner.k === 'string' && !PLAIN.has(inner.k)) this.onMsg(client, inner.k, inner.d);
      }).catch(() => {});
      return;
    }
    if (client && this.enc) return;       // over the relay only encrypted messages are accepted
    this.onMsg(client, m.k, m.d);
  }
  onMsg(client, k, d) {
    if (client && this.role === 'host') this.link = client;    // follow the broker the guest actually uses
    this.lastSeen = performance.now();
    switch (k) {
      case 'ping': this.sendFast('pong', { t: +d?.t || 0, h: this.now() }); break;
      case 'pong': {
        const now = performance.now(), rtt = now - (+d?.t || now);
        if (rtt >= 0 && rtt < 5000) {
          this.rtt = this.rtt ? this.rtt * 0.7 + rtt * 0.3 : rtt;
          if (this.role === 'guest' && (rtt <= this.bestRtt * 1.15 || !isFinite(this.bestRtt))) { this.bestRtt = Math.min(this.bestRtt, rtt); this.offset = (+d.h || 0) + rtt / 2 - now; }
        }
        break;
      }
      case 'rtc': this.onRTC(d); break;
      case 'ice': this.onIce(d); break;
      case 'bye': this.peerGone(); break;
      case 'hb': break;
      default: this.emit('msg', k, d);
    }
  }
  timers() {
    if (this.hbT) return;
    this.lastTick = performance.now();
    this.hbT = setInterval(() => {
      if (this.closed) return;
      const now = performance.now(), stall = now - this.lastTick - 2000; this.lastTick = now;
      if (stall > 1000) this.lastSeen += stall;    // this tab was frozen (loading a track, in the background): not the peer's fault
      this.send('hb', 0);
      if (this.peerId) this.sendFast('ping', { t: now });
      if (this.peerId && now - this.lastSeen > this.patience) this.peerGone();
    }, 2000);
  }
  pingBurst() { for (let i = 0; i < 6; i++) setTimeout(() => this.sendFast('ping', { t: performance.now() }), i * 250); }
  peerGone() {
    if (!this.peerId) return;
    this.stopRTC();
    if (this.role === 'host') { this.peerId = null; this.peer = null; }
    this.emit('leave');
  }
  // ---- WebRTC upgrade (host offers)
  startRTC() {
    if (typeof RTCPeerConnection === 'undefined') return;
    this.stopRTC();
    try {
      const pc = this.pc = new RTCPeerConnection({ iceServers: ICE });
      this.setupDC(pc.createDataChannel('s', { ordered: false, maxRetransmits: 0 }));
      pc.onicecandidate = e => { if (e.candidate) this.send('ice', e.candidate.toJSON()); };
      pc.createOffer().then(o => pc.setLocalDescription(o)).then(() => this.send('rtc', { type: 'offer', sdp: pc.localDescription.sdp })).catch(() => this.stopRTC());
      this.rtcT = setTimeout(() => { if (!this.dcOpen) this.stopRTC(); }, 20000);
    } catch (e) { this.stopRTC(); }
  }
  async onRTC(d) {
    if (!d || typeof d.sdp !== 'string' || d.sdp.length > 20000 || typeof RTCPeerConnection === 'undefined') return;
    try {
      if (this.role === 'guest' && d.type === 'offer') {
        this.stopRTC();
        const pc = this.pc = new RTCPeerConnection({ iceServers: ICE });
        pc.ondatachannel = e => this.setupDC(e.channel);
        pc.onicecandidate = e => { if (e.candidate) this.send('ice', e.candidate.toJSON()); };
        await pc.setRemoteDescription({ type: 'offer', sdp: d.sdp }); this.flushIce();
        const a = await pc.createAnswer(); await pc.setLocalDescription(a);
        this.send('rtc', { type: 'answer', sdp: a.sdp });
      } else if (this.role === 'host' && d.type === 'answer' && this.pc && !this.pc.remoteDescription) {
        await this.pc.setRemoteDescription({ type: 'answer', sdp: d.sdp }); this.flushIce();
      }
    } catch (e) { this.stopRTC(); }
  }
  onIce(c) {
    if (!c || typeof c.candidate !== 'string' || c.candidate.length > 1000) return;
    if (this.pc && this.pc.remoteDescription) this.pc.addIceCandidate(c).catch(() => {}); else if (this.iceQ.length < 50) this.iceQ.push(c);
  }
  flushIce() { const q = this.iceQ; this.iceQ = []; q.forEach(c => this.pc.addIceCandidate(c).catch(() => {})); }
  setupDC(dc) {
    this.dc = dc;
    dc.onopen = () => { this.dcOpen = true; this.emit('link', 'P2P'); this.pingBurst(); };
    dc.onclose = () => { if (this.dcOpen) { this.dcOpen = false; this.emit('link', 'RELAY'); } };
    dc.onmessage = e => this.onRaw(null, e.data);
  }
  stopRTC() {
    clearTimeout(this.rtcT);
    if (this.dc) { try { this.dc.close(); } catch (_) {} this.dc = null; }
    if (this.pc) { try { this.pc.close(); } catch (_) {} this.pc = null; }
    if (this.dcOpen) { this.dcOpen = false; this.emit('link', 'RELAY'); }
    this.iceQ = [];
  }
  close() {
    if (this.closed) return;
    try { this.send('bye', 0); } catch (_) {}
    this.closed = true; clearInterval(this.hbT); this.stopRTC();
    for (const sl of this.slots) { sl.dead = true; clearTimeout(sl.t); }
    setTimeout(() => this.clients.forEach(c => c.close()), 150);
  }
}
