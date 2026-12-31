// Keyboard, touch buttons, tilt steering (accelerometer) and gamepads, merged into one input state.
import { clamp } from './util.js';

export class Input {
  constructor() {
    this.keys = {}; this.touch = { left: 0, right: 0, gas: 0, brake: 0, nitro: 0, drift: 0 };
    this.mode = 'buttons'; this.autoGas = false; this.onAction = () => {};
    this.tilt = { on: false, g0: null, gx: 0, gy: 0, ok: false };
    this.pads = { prev: {} };
    addEventListener('keydown', e => {
      if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName)) return;
      this.keys[e.code] = true;
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
      const map = { KeyC: 'cam', KeyR: 'reset', Escape: 'pause', KeyP: 'pause', KeyV: 'mic' };
      if (map[e.code] && !e.repeat) this.onAction(map[e.code]);
    });
    addEventListener('keyup', e => { this.keys[e.code] = false; });
    addEventListener('blur', () => { this.keys = {}; for (const k in this.touch) this.touch[k] = 0; });
    addEventListener('devicemotion', e => {
      const a = e.accelerationIncludingGravity; if (!a || a.x == null) return;
      this.tilt.gx = a.x; this.tilt.gy = a.y; this.tilt.ok = true;
      if (!this.tilt.g0) this.tilt.g0 = [a.x, a.y];
    });
  }
  bindTouch(root) {
    const owners = new Map();
    root.querySelectorAll('[data-k],[data-a]').forEach(el => {
      el.addEventListener('pointerdown', e => {
        e.preventDefault();
        if (el.dataset.a) { this.onAction(el.dataset.a); return; }
        owners.set(e.pointerId, el); this.touch[el.dataset.k] = 1; el.classList.add('on');
        if (navigator.vibrate) try { navigator.vibrate(6); } catch (_) {}
      });
    });
    const up = e => {
      const el = owners.get(e.pointerId); if (!el) return; owners.delete(e.pointerId);
      if (![...owners.values()].includes(el)) { this.touch[el.dataset.k] = 0; el.classList.remove('on'); }
    };
    addEventListener('pointerup', up); addEventListener('pointercancel', up);
  }
  async enableTilt() {   // iOS needs an explicit permission from a tap
    try {
      if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
        const r = await DeviceMotionEvent.requestPermission(); if (r !== 'granted') return false;
      }
    } catch (e) { return false; }
    this.tilt.on = true; this.calibrate(); return true;
  }
  calibrate() { if (this.tilt.ok) this.tilt.g0 = [this.tilt.gx, this.tilt.gy]; }
  tiltSteer() {
    const t = this.tilt; if (!t.on || !t.ok || !t.g0) return 0;
    const [ax, ay] = t.g0, bx = t.gx, by = t.gy;
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by); if (la < 2 || lb < 2) return 0;
    // signed rotation of gravity in the screen plane; same sign on Android and iOS and in both landscapes
    const ang = Math.asin(clamp((ax * by - ay * bx) / (la * lb), -1, 1));
    const dz = 0.035, x = Math.sign(ang) * Math.max(0, Math.abs(ang) - dz) / 0.36;
    return clamp(Math.sign(x) * Math.pow(Math.abs(x), 1.2), -1, 1);
  }
  pad() {
    const gps = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const g of gps) {
      if (!g || !g.connected) continue;
      const b = i => (g.buttons[i] ? g.buttons[i].value || (g.buttons[i].pressed ? 1 : 0) : 0);
      const ax = Math.abs(g.axes[0] || 0) > 0.12 ? g.axes[0] : 0;
      const edge = (i, act) => { const p = b(i) > 0.5; if (p && !this.pads.prev[i]) this.onAction(act); this.pads.prev[i] = p; };
      edge(9, 'pause'); edge(3, 'cam'); edge(8, 'reset');
      return { steer: ax, gas: Math.max(b(7), b(0) * 0 ), brake: b(6), nitro: b(0) > 0.5 || b(5) > 0.5, drift: b(2) > 0.5 || b(1) > 0.5 || b(4) > 0.5 };
    }
    return null;
  }
  read(out) {
    const k = this.keys, t = this.touch, p = this.pad();
    let steer = ((k.ArrowRight || k.KeyD || t.right) ? 1 : 0) - ((k.ArrowLeft || k.KeyA || t.left) ? 1 : 0);
    if (this.mode === 'tilt' && this.tilt.on && !t.left && !t.right) steer = this.tiltSteer() || steer;
    let gas = (k.ArrowUp || k.KeyW || t.gas) ? 1 : 0, brake = (k.ArrowDown || k.KeyS || t.brake) ? 1 : 0;
    if (this.autoGas && !brake) gas = 1;
    if (p) { if (p.steer) steer = p.steer; gas = Math.max(gas, p.gas); brake = Math.max(brake, p.brake); }
    out.throttle = gas; out.brake = brake; out.steer = clamp(steer, -1, 1);
    out.drift = !!(k.Space || t.drift || (p && p.drift));
    out.nitro = !!(k.ShiftLeft || k.ShiftRight || k.KeyN || t.nitro || (p && p.nitro));
    return out;
  }
}
