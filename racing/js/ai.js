// AI driver: follows the racing line with pure-pursuit steering and a planned speed profile,
// overtakes slower cars and recovers when stuck or facing the wrong way.
import { clamp, wrapAngle } from './util.js';
import { SEG, HW } from './track.js';
import { SPEC, steerLimit } from './car.js';

const L = SPEC.a + SPEC.b;

export class AIDriver {
  constructor(car, track, profile, skill, rng = Math.random) {
    Object.assign(this, { car, track, profile, skill, rng });
    this.bias = 0; this.biasT = 0; this.stuckT = 0; this.reverseT = 0; this.wobble = 0; this.wobbleT = 0;
    this.speedScale = 0.72 + 0.26 * skill;
    this.nitroT = 0;
  }
  update(dt, cars, raceTime) {
    const c = this.car, t = this.track, N = t.N, inp = c.input, v = c.speed, vF = c.vF;
    if (c.eliminated || c.finishedCoast) { // pull over and stop
      inp.throttle = c.finishedCoast ? 0.35 : 0; inp.brake = !c.finishedCoast && vF > 0.5 ? 0.6 : 0; inp.nitro = false; inp.drift = false;   // stop, never reverse
      this.steerTo(c.idx + 8, c.finishedCoast ? t.line[c.idx] : HW - 1.5 * (c.idx % 2 ? 1 : -1));
      return;
    }
    // ---- recovery
    if (this.reverseT > 0) {
      this.reverseT -= dt; inp.throttle = 0; inp.brake = 1; inp.nitro = false;
      const n = t.nearest(c.pos.x, c.pos.y, c.idx); inp.steer = clamp(n.off * 0.3, -1, 1);
      return;
    }
    if (raceTime > 4 && v < 1.5) { this.stuckT += dt; if (this.stuckT > 1.6) { this.stuckT = 0; this.reverseT = 1.1; } } else this.stuckT = 0;
    if (c.wrongT > 2.5) { const n = t.nearest(c.pos.x, c.pos.y, c.idx); c.place(t, n.i, clamp(n.off, -HW + 2, HW - 2)); c.wrongT = 0; return; }

    // ---- traffic: pass slower cars ahead, keep away from cars alongside
    this.biasT -= dt;
    let blocked = 1;
    const myOff = t.nearest(c.pos.x, c.pos.y, c.idx).off;
    for (const o of cars) {
      if (o === c || !o.visible || o.eliminated) continue;
      let di = o.idx - c.idx; if (di < -N / 2) di += N; if (di > N / 2) di -= N;
      if (di < -2 || di > 10) continue;
      const oOff = t.nearest(o.pos.x, o.pos.y, o.idx).off, lat = oOff - (myOff + this.bias * 0);
      if (Math.abs(lat) < 2.6) {
        if (di > 0 && o.speed < v + 2) {
          if (this.biasT <= 0) { this.bias = (oOff > 0 ? -1 : 1) * (3.0 + this.rng() * 1.2); this.biasT = 2.2; }
          if (di < 4 && Math.abs(lat) < 2.0) blocked = Math.min(blocked, o.speed / Math.max(v, 1) + 0.05);
        } else if (di <= 0 && di > -2 && this.biasT <= 0) { this.bias = (oOff > myOff ? -1 : 1) * 1.8; this.biasT = 1.0; }
      }
    }
    if (this.biasT <= 0) this.bias *= Math.exp(-dt * 0.8);

    // ---- steering: pure pursuit on the racing line (+ overtaking bias)
    const look = Math.round((7 + v * 0.42) / SEG);
    this.wobbleT -= dt;
    if (this.wobbleT <= 0) { this.wobbleT = 0.8 + this.rng() * 1.5; this.wobble = (this.rng() - 0.5) * (1 - this.skill) * 3; }
    const ti = (c.idx + look) % N;
    const lane = clamp(t.line[ti] + this.bias + this.wobble, -HW + 1.3, HW - 1.3);
    this.steerTo(ti, lane);

    // ---- speed: planned profile, slightly scaled by skill
    let vT = Infinity;
    for (let k = 1; k <= 4; k++) vT = Math.min(vT, this.profile[(c.idx + k) % N]);
    // gentle rubber-banding keeps races close: far ahead of the player -> ease off, far behind -> push
    let band = 1;
    const pl = this.player;
    if (pl && pl !== c && raceTime > 6 && !pl.finished) { const d = (c.progress(N) - pl.progress(N)) * SEG; band = d > 15 ? Math.max(0.86, 1 - (d - 15) / 700) : d < -90 ? Math.min(1.05, 1 + (-d - 90) / 2500) : 1; }
    vT *= this.speedScale * band;
    if (blocked < 1) vT = Math.min(vT, v * blocked + 1);
    const err = vT - v;
    inp.throttle = err > -0.5 ? clamp(0.55 + err * 0.4, 0, 1) : 0;
    inp.brake = err < -1.2 ? clamp(-err * 0.22, 0, 1) : 0;
    if (vF < 3 && raceTime > 0) { inp.throttle = 1; inp.brake = 0; }
    // nitro on long straights
    this.nitroT -= dt;
    let straight = true;
    for (let k = 0; k < 60; k += 3) if (t.lineK[(c.idx + k) % N] > 0.0035) { straight = false; break; }
    if (straight && c.nitro > 0.35 && this.nitroT <= 0 && this.rng() < 0.02 + 0.03 * this.skill) this.nitroT = 2.5;
    inp.nitro = this.nitroT > 0 && straight;
    inp.drift = false;
  }
  steerTo(i, lane) {
    const c = this.car, t = this.track, N = t.N, j = ((i % N) + N) % N;
    const tx = t.P[j].x + t.R[j].x * lane, tz = t.P[j].z + t.R[j].z * lane;
    const dx = tx - c.pos.x, dz = tz - c.pos.y, fx = c.fwdX, fz = c.fwdZ;
    const Ld = Math.max(4, Math.hypot(dx, dz));
    const alpha = Math.atan2(fz * dx - fx * dz, fx * dx + fz * dz);
    const delta = Math.atan(2 * L * Math.sin(alpha) / Ld);
    const maxSteer = steerLimit(Math.abs(c.vF), true, this.grip || 1);
    c.input.steer = clamp(-delta / maxSteer, -1, 1);
  }
}
export { wrapAngle };
