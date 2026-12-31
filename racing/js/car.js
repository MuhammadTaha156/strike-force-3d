// Vehicle physics (2D rigid body + tyre model) and instanced car rendering with two levels of detail.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, lerp, smooth } from './util.js';
import { HW, KERB, WALL } from './track.js';

// ---------------------------------------------------------------- specification (Ferrari 458-like)
export const SPEC = {
  mass: 1450, inertia: 2300, a: 1.45, b: 1.20, cgH: 0.46, wheelR: 0.34, halfW: 0.98, halfL: 2.25, wheelX: 0.84, wheelZf: 1.16, wheelZr: 1.5,
  Cf: 115000, Cr: 125000, mu: 1.12, CdA: 0.74, ClA: 1.15, rr: 0.014,
  gears: [3.08, 2.19, 1.63, 1.29, 1.03, 0.84, 0.69], final: 4.44, eff: 0.88,
  idle: 1000, redline: 9000, upshift: 8650, downshift: 4400,
  brake: 21000, nitro: 6200, reverseF: 5200, reverseMax: 12,
};
const L = SPEC.a + SPEC.b, G = 9.81, RHO = 1.2;
const TQ = [[0, 260], [1000, 300], [2500, 390], [4500, 480], [6000, 540], [7500, 530], [8500, 492], [9000, 460], [9300, 0]];
export function torque(rpm) {
  for (let i = 1; i < TQ.length; i++) if (rpm <= TQ[i][0]) { const [r0, t0] = TQ[i - 1], [r1, t1] = TQ[i]; return t0 + (t1 - t0) * (rpm - r0) / (r1 - r0); }
  return 0;
}
const rpmFromSpeed = (v, g) => Math.abs(v) / SPEC.wheelR * SPEC.gears[g] * SPEC.final * 60 / (2 * Math.PI);
// Best-gear wheel force at speed v (used for AI planning / time targets)
export function maxDriveForce(v, power = 1) {
  let best = 0;
  for (let g = 0; g < 7; g++) {
    const rpm = Math.max(rpmFromSpeed(v, g), g === 0 ? 4500 : 0);
    if (rpm > SPEC.redline) continue;
    best = Math.max(best, torque(rpm) * SPEC.gears[g] * SPEC.final * SPEC.eff / SPEC.wheelR);
  }
  return best * power;
}
export function performance(grip = 1, power = 1) {
  const mu = SPEC.mu * grip, kd = 0.5 * RHO * SPEC.ClA / SPEC.mass;
  const accel = v => {
    const trac = mu * (SPEC.mass * G * SPEC.a / L + 0.55 * 0.5 * RHO * SPEC.ClA * v * v) * 0.95;
    return (Math.min(maxDriveForce(v, power), trac) - 0.5 * RHO * SPEC.CdA * v * v - SPEC.rr * SPEC.mass * G) / SPEC.mass;
  };
  let vTop = 40; while (vTop < 110 && accel(vTop) > 0.05) vTop += 0.5;
  return { mu, kd, vTop, brake: mu * G * 0.74, accel };
}
// Maximum steering angle. With assists it is limited to what the tyres can use at this speed,
// so full lock on a phone button never just scrubs the front tyres.
export function steerLimit(v, assist, grip = 1) {
  const free = 0.56 / (1 + (v / 24) * (v / 24));
  if (!assist) return free;
  const aMax = SPEC.mu * grip * (G + 0.5 * RHO * SPEC.ClA * v * v / SPEC.mass);
  return Math.min(free, (SPEC.a + SPEC.b) * aMax / Math.max(v * v, 1) + 0.08);
}
// Smooth saturating tyre curve with a small grip drop once fully sliding
function tyre(alpha, C, Fmax) {
  if (Fmax <= 1) return 0;
  const x = C * alpha / Fmax;
  return Fmax * Math.tanh(x) * (1 - 0.07 * smooth(1.6, 4, Math.abs(x)));
}

// surface table: grip & rolling resistance
const SURF = {
  road: { mu: 1, rr: 0.014 }, kerb: { mu: 0.95, rr: 0.025, bump: 1 },
  grass: { mu: 0.6, rr: 0.14, dust: 1 }, sand: { mu: 0.55, rr: 0.2, dust: 1 }, snow: { mu: 0.45, rr: 0.15, dust: 1 }, concrete: { mu: 0.9, rr: 0.02 },
};

export class Car {
  constructor({ name = '', isPlayer = false, power = 1, grip = 1, nitroCap = 1, color = 0xd8231b, rim = 0xd9d9d9 } = {}) {
    Object.assign(this, { name, isPlayer, power, grip, nitroCap, color, rim });
    this.pos = new THREE.Vector2(); this.vel = new THREE.Vector2(); this.y = 0;
    this.heading = 0; this.omega = 0; this.steer = 0; this.gear = 0; this.rpm = SPEC.idle; this.shiftT = 0;
    this.axF = 0; this.ay = 0; this.pitch = 0; this.roll = 0; this.spin = 0; this.slopePitch = 0;
    this.nitro = 1; this.nitroOn = false; this.idx = 0; this.lap = 0; this.passedHalf = true; this.lastIdx = 0;
    this.finished = false; this.finishTime = 0; this.lapStart = 0; this.bestLap = Infinity; this.lastLap = 0;
    this.slipF = 0; this.slipR = 0; this.surface = 'road'; this.onKerb = 0; this.dust = 0; this.wrongT = 0;
    this.contact = 0; this.scrape = 0; this.impact = 0; this.eliminated = false; this.remote = false; this.visible = true;
    this.input = { throttle: 0, brake: 0, steer: 0, drift: false, nitro: false };
    this.prev = { x: 0, z: 0, h: 0, y: 0 };
  }
  get speed() { return this.vel.length(); }
  get fwdX() { return -Math.sin(this.heading); }
  get fwdZ() { return -Math.cos(this.heading); }
  get vF() { return this.vel.x * this.fwdX + this.vel.y * this.fwdZ; }
  progress(N) { return this.lap * N + this.idx; }

  place(track, i, lane) {
    const p = track.P[i], t = track.T[i], r = track.R[i];
    this.pos.set(p.x + r.x * lane, p.z + r.z * lane); this.vel.set(0, 0);
    this.heading = Math.atan2(-t.x, -t.z); this.omega = 0; this.steer = 0; this.idx = i; this.lastIdx = i; this.gear = 0; this.rpm = SPEC.idle;
    this.y = track.nearest(this.pos.x, this.pos.y, i).y; this.savePrev();
  }
  savePrev() { this.prev.x = this.pos.x; this.prev.z = this.pos.y; this.prev.h = this.heading; this.prev.y = this.y; }

  // One fixed physics step. env: { track, grip, assist, surface(off) }
  step(dt, env) {
    const S = SPEC, inp = this.input, tr = env.track;
    const fx = this.fwdX, fz = this.fwdZ, rx = -fz, rz = fx;   // right = forward rotated clockwise
    let vF = this.vel.x * fx + this.vel.y * fz, vR = this.vel.x * rx + this.vel.y * rz;
    const v = Math.hypot(vF, vR);

    // --- surface under each axle side (left / right wheels)
    let sL, sR;
    if (env.city) {          // open city: look the surface up under the left and right wheels
      sL = env.city.surfaceAt(this.pos.x - rx * S.wheelX, this.pos.y - rz * S.wheelX);
      sR = env.city.surfaceAt(this.pos.x + rx * S.wheelX, this.pos.y + rz * S.wheelX);
    } else {
      const n = tr.nearest(this.pos.x, this.pos.y, this.idx, 12);
      this.near = n;
      const Rt = tr.R[n.i], cr = rx * Rt.x + rz * Rt.z;
      const offL = n.off - S.wheelX * cr, offR = n.off + S.wheelX * cr;
      sL = env.surface(offL, n.i); sR = env.surface(offR, n.i);
    }
    const sLeft = SURF[sL], sRight = SURF[sR];
    const muSide = (sLeft.mu + sRight.mu) / 2 * env.grip * this.grip * S.mu;
    this.onKerb = (sLeft.bump ? 1 : 0) + (sRight.bump ? 1 : 0);
    this.dust = (sLeft.dust ? 1 : 0) + (sRight.dust ? 1 : 0);
    this.surface = sL === sR ? sL : 'mixed';

    // --- loads with weight transfer and downforce
    const down = 0.5 * RHO * S.ClA * v * v;
    const Wf = Math.max(300, S.mass * G * S.b / L + 0.45 * down - S.mass * this.axF * S.cgH / L);
    const Wr = Math.max(300, S.mass * G * S.a / L + 0.55 * down + S.mass * this.axF * S.cgH / L);

    // --- steering (speed sensitive, rate limited)
    const sp = Math.abs(vF);
    const maxSteer = steerLimit(sp, env.assist, env.grip * this.grip);
    const target = -inp.steer * maxSteer;
    const digital = inp.steer === 1 || inp.steer === -1;   // buttons / keys: ramp in gently so taps make small corrections
    const rate = maxSteer * (inp.steer === 0 || Math.sign(target) !== Math.sign(this.steer) ? 7 : digital ? 2.6 : 5);
    this.steer += clamp(target - this.steer, -rate * dt, rate * dt);
    const d = this.steer, cd = Math.cos(d), sd = Math.sin(d);

    // --- engine / gearbox / nitro
    let drive = 0, brakeF = 0, engBrake = 0;
    const throttle = inp.throttle;
    this.shiftT = Math.max(0, this.shiftT - dt);
    const reversing = vF < 0.8 && inp.brake > 0 && throttle === 0;
    if (reversing || (vF < -0.5 && throttle === 0)) {
      this.gear = -1;
      if (inp.brake > 0 && vF > -S.reverseMax) drive = -S.reverseF * inp.brake;
      this.rpm = lerp(this.rpm, S.idle + Math.abs(vF) * 260, dt * 6);
    } else {
      if (this.gear < 0) this.gear = 0;
      const wheelRpm = rpmFromSpeed(vF, this.gear);
      if (wheelRpm > S.upshift && this.gear < 6 && this.shiftT === 0) { this.gear++; this.shiftT = 0.13; }
      else if (wheelRpm < S.downshift && this.gear > 0 && this.shiftT === 0) { this.gear--; this.shiftT = 0.07; }
      let rpm = rpmFromSpeed(vF, this.gear);
      if (this.gear === 0) rpm = Math.max(rpm, S.idle + 3400 * throttle);   // clutch slip at launch
      rpm = Math.max(rpm, S.idle);
      this.rpm = lerp(this.rpm, Math.min(rpm, S.redline + 150), Math.min(1, dt * 18));
      if (vF < -0.5 && throttle > 0) brakeF = S.brake * throttle;            // throttle while rolling back = brake
      else if (this.shiftT === 0 && rpm < S.redline) drive = torque(rpm) * S.gears[this.gear] * S.final * S.eff / S.wheelR * throttle * this.power;
      if (throttle === 0 && vF > 1) engBrake = (400 + 1000 * (this.rpm / S.redline)) * (env.assist ? 0.5 : 1);
    }
    this.nitroOn = inp.nitro && this.nitro > 0.01 && throttle > 0 && vF > 4;
    if (this.nitroOn) { drive += S.nitro * this.power; this.nitro = Math.max(0, this.nitro - dt * 0.24 / this.nitroCap); }
    else this.nitro = Math.min(1, this.nitro + dt * (0.018 + (Math.abs(this.slipR) > 0.12 && sp > 12 ? 0.11 : 0)) * this.nitroCap);
    if (inp.brake > 0 && vF > 0.8) brakeF = S.brake * inp.brake;

    // --- slip angles
    const vRf = vR - this.omega * S.a, vRr = vR + this.omega * S.b;
    const vxw = vF * cd - vRf * sd, vyw = vF * sd + vRf * cd;
    const aF = Math.atan2(vyw, Math.max(Math.abs(vxw), 1.5)), aR = Math.atan2(vRr, Math.max(Math.abs(vF), 1.5));
    this.slipF = aF; this.slipR = aR;

    // --- longitudinal tyre forces with ABS / traction control (friction circles)
    const maxFz = muSide * Wf, maxRz = muSide * Wr;
    let Fxf = -brakeF * 0.67 * Math.sign(vF || 1);
    let Fxr = drive - (brakeF * 0.33 + engBrake) * Math.sign(vF || 1);
    const handbrake = inp.drift && sp > 3;
    if (handbrake) Fxr -= 0.07 * S.mass * G * Math.sign(vF);
    Fxf = clamp(Fxf, -maxFz * 0.98, maxFz * 0.98);
    let cap = maxRz;
    if (env.assist && !handbrake) {
      // traction control keeps enough rear grip for cornering, stability control cuts power while sliding
      const lat = Math.min(maxRz, S.Cr * Math.abs(aR));
      cap = Math.sqrt(Math.max(0, maxRz * maxRz - lat * lat)) * 0.9;
      // like real ESC: less engine power while the rear slides or the front tyres plough wide,
      // so a corner taken at full throttle (phone auto-accelerate) does not just push the car off the road
      if (Math.abs(aR) > 0.05) cap *= Math.max(0.1, 1 - (Math.abs(aR) - 0.05) * 12);
      if (Math.abs(aF) > 0.085 && sp > 15) cap *= Math.max(0.25, 1 - (Math.abs(aF) - 0.085) * 10);
    }
    if (Fxr > 0) Fxr = Math.min(Fxr, cap);
    Fxr = clamp(Fxr, -maxRz * 0.98, maxRz);
    this.tcCut = drive > 0 ? 1 - Fxr / drive : 0;
    const FyfMax = Math.sqrt(Math.max(0, maxFz * maxFz - Fxf * Fxf));
    const FyrMax = Math.sqrt(Math.max(0, maxRz * maxRz - Fxr * Fxr)) * (handbrake && sp > 8 ? 0.55 : 1);

    // --- lateral tyre forces
    const Fyf = -tyre(aF, S.Cf, FyfMax), Fyr = -tyre(aR, S.Cr, FyrMax);

    // --- resistances
    const drag = 0.5 * RHO * S.CdA * vF * Math.abs(vF);
    const rrc = ((sLeft.rr + sRight.rr) / 2) * S.mass * G * vF / Math.max(Math.abs(vF), 0.6);
    const FxB = Fxr + Fxf * cd + Fyf * sd - drag - rrc;
    const FyB = Fyr - Fxf * sd + Fyf * cd - 0.5 * RHO * 2.2 * vR * Math.abs(vR);
    let tau = -S.a * (-Fxf * sd + Fyf * cd) + S.b * Fyr;
    // wheels on grass on one side pull the car toward that side (asymmetric drag)
    tau += (sLeft.rr - sRight.rr) * S.mass * G * 0.5 * S.wheelX * Math.sign(vF);

    const ax = FxB / S.mass, ay = FyB / S.mass;
    this.vel.x += (fx * ax + rx * ay) * dt; this.vel.y += (fz * ax + rz * ay) * dt;
    this.omega += tau / S.inertia * dt;

    // --- low speed: blend to kinematic steering, kill lateral creep
    vF = this.vel.x * fx + this.vel.y * fz; vR = this.vel.x * rx + this.vel.y * rz;
    const k = smooth(1.0, 4.5, Math.abs(vF));
    const wKin = vF * Math.tan(d) / L;
    this.omega = lerp(wKin, this.omega, k);
    if (k < 1) { vR *= lerp(Math.exp(-dt * 8), 1, k); this.vel.set(fx * vF + rx * vR, fz * vF + rz * vR); }
    // --- stability assist (yaw-rate tracking)
    const lim = (muSide * (G + down / S.mass)) * 1.05 / Math.max(Math.abs(vF), 2);
    let wRef = clamp(wKin, -lim, lim);
    let kEsc = env.assist ? 3.4 : 0.7;
    const beta = Math.atan2(vR, Math.max(Math.abs(vF), 2));
    if (env.assist && !inp.drift && Math.abs(beta) > 0.04) {   // sideslip control: stop slides before they become spins
      wRef -= clamp(beta - Math.sign(beta) * 0.04, -0.4, 0.4) * 5;
      kEsc = 3.4 + Math.min(4, (Math.abs(beta) - 0.04) * 30);
    }
    if (inp.drift && sp > 10) { wRef *= 1.55; kEsc *= 0.35; }
    this.omega += (wRef - this.omega) * Math.min(1, kEsc * dt) * k;
    if (Math.abs(vF) < 0.05 && throttle === 0 && inp.brake === 0) { this.vel.multiplyScalar(0.9); }

    this.heading += this.omega * dt;
    this.pos.x += this.vel.x * dt; this.pos.y += this.vel.y * dt;
    this.axF = lerp(this.axF, ax, Math.min(1, dt * 10)); this.ay = lerp(this.ay, ay, Math.min(1, dt * 8));
    this.spin += vF / S.wheelR * dt;

    if (env.city) { this.cityGround(env.city, dt); return; }
    // --- barriers
    this.walls(tr, dt);
    // --- vertical: follow road / ground
    const n2 = tr.nearest(this.pos.x, this.pos.y, this.idx, 12);
    this.lastIdx = this.idx; this.idx = n2.i;
    const groundY = n2.y + (Math.abs(n2.off) > HW + KERB ? 0.02 : 0) + (Math.abs(n2.off) > HW && Math.abs(n2.off) < HW + KERB ? 0.04 : 0);
    this.y += (groundY - this.y) * Math.min(1, dt * 22);
    const t = tr.T[n2.i], dirSign = Math.sign(fx * t.x + fz * t.z) || 1;
    this.slopePitch = lerp(this.slopePitch, Math.asin(clamp(t.y * dirSign, -0.3, 0.3)), Math.min(1, dt * 8));
    this.pitch = this.slopePitch + clamp(this.axF * 0.0042, -0.045, 0.035);
    this.roll = lerp(this.roll, clamp(this.ay * 0.0055, -0.07, 0.07), Math.min(1, dt * 6)) + (this.onKerb ? (Math.random() - 0.5) * 0.012 : 0);
    this.wrongT = (dirSign < 0 && v > 4) ? this.wrongT + dt : 0;
  }

  // open city: buildings and other obstacles, curbs (sidewalks are 15 cm higher), flat ground
  cityGround(city, dt) {
    city.collide(this);
    this.y += (city.groundY(this.pos.x, this.pos.y) - this.y) * Math.min(1, dt * 22);
    this.slopePitch = lerp(this.slopePitch, 0, Math.min(1, dt * 8));
    this.pitch = this.slopePitch + clamp(this.axF * 0.0042, -0.045, 0.035);
    this.roll = lerp(this.roll, clamp(this.ay * 0.0055, -0.07, 0.07), Math.min(1, dt * 6)) + (this.onKerb ? (Math.random() - 0.5) * 0.012 : 0);
    this.wrongT = 0;
  }

  walls(tr, dt) {
    const S = SPEC, n = tr.nearest(this.pos.x, this.pos.y, this.idx, 12), R = tr.R[n.i], P = tr.P[n.i];
    const fx = this.fwdX, fz = this.fwdZ, rx = -fz, rz = fx, lim = WALL - 0.1;
    this.contact = 0; this.scrape = 0;
    for (const [lx, lz] of [[S.halfW, S.halfL], [-S.halfW, S.halfL], [S.halfW, -S.halfL], [-S.halfW, -S.halfL]]) {
      const cx = this.pos.x + rx * lx + fx * lz, cz = this.pos.y + rz * lx + fz * lz;
      const off = (cx - P.x) * R.x + (cz - P.z) * R.z;
      if (Math.abs(off) <= lim) continue;
      const side = Math.sign(off), pen = Math.abs(off) - lim, nx = -side * R.x, nz = -side * R.z;
      this.pos.x += nx * pen; this.pos.y += nz * pen;
      const qx = cx - this.pos.x, qz = cz - this.pos.y;
      const vcx = this.vel.x + this.omega * qz, vcz = this.vel.y - this.omega * qx;
      const vn = vcx * nx + vcz * nz;
      if (vn >= 0) continue;
      const rn = qz * nx - qx * nz, j = -(1 + 0.15) * vn / (1 / S.mass + rn * rn / S.inertia);
      this.vel.x += nx * j / S.mass; this.vel.y += nz * j / S.mass; this.omega += rn * j / S.inertia;
      const tx = -nz, tz = nx, vt = vcx * tx + vcz * tz, rt = qz * tx - qx * tz;
      const jt = clamp(-vt / (1 / S.mass + rt * rt / S.inertia), -0.32 * j, 0.32 * j);
      this.vel.x += tx * jt / S.mass; this.vel.y += tz * jt / S.mass; this.omega += rt * jt / S.inertia;
      this.contact = Math.max(this.contact, -vn); this.scrape = Math.max(this.scrape, Math.abs(vt));
      this.impact = Math.max(this.impact, -vn);
    }
  }
}

// ---------------------------------------------------------------- car <-> car collisions (oriented boxes, impulses)
const _ax = [0, 0, 0, 0];
function corners(c) {
  const fx = c.fwdX, fz = c.fwdZ, rx = -fz, rz = fx, W = SPEC.halfW, H = SPEC.halfL;
  return [[1, 1], [-1, 1], [1, -1], [-1, -1]].map(([a, b]) => [c.pos.x + rx * W * a + fx * H * b, c.pos.y + rz * W * a + fz * H * b]);
}
function project(pts, ax, az) { let mn = Infinity, mx = -Infinity; for (const p of pts) { const d = p[0] * ax + p[1] * az; if (d < mn) mn = d; if (d > mx) mx = d; } return [mn, mx]; }
function inside(c, x, z) {
  const dx = x - c.pos.x, dz = z - c.pos.y, fx = c.fwdX, fz = c.fwdZ;
  const lz = dx * fx + dz * fz, lx = dx * -fz + dz * fx;
  return Math.min(SPEC.halfW - Math.abs(lx), SPEC.halfL - Math.abs(lz));
}
// Returns impulse magnitude (0 = no contact). If b.kinematic, only a is moved.
export function collideCars(a, b) {
  const dx = b.pos.x - a.pos.x, dz = b.pos.y - a.pos.y;
  if (dx * dx + dz * dz > 25) return 0;
  const pa = corners(a), pb = corners(b);
  const axes = [[-a.fwdZ, a.fwdX], [a.fwdX, a.fwdZ], [-b.fwdZ, b.fwdX], [b.fwdX, b.fwdZ]];
  let minO = Infinity, nx = 0, nz = 0;
  for (const [x, z] of axes) {
    const [a0, a1] = project(pa, x, z), [b0, b1] = project(pb, x, z), o = Math.min(a1, b1) - Math.max(a0, b0);
    if (o <= 0) return 0;
    if (o < minO) { minO = o; nx = x; nz = z; }
  }
  if (nx * dx + nz * dz < 0) { nx = -nx; nz = -nz; }   // normal from a to b
  let cx = (a.pos.x + b.pos.x) / 2, cz = (a.pos.y + b.pos.y) / 2, deep = -Infinity;
  for (const p of pb) { const d = inside(a, p[0], p[1]); if (d > deep) { deep = d; cx = p[0]; cz = p[1]; } }
  for (const p of pa) { const d = inside(b, p[0], p[1]); if (d > deep) { deep = d; cx = p[0]; cz = p[1]; } }
  const m = SPEC.mass, I = SPEC.inertia, kin = !!b.kinematic;
  const share = kin ? 1 : 0.5;
  a.pos.x -= nx * minO * share; a.pos.y -= nz * minO * share;
  if (!kin) { b.pos.x += nx * minO * 0.5; b.pos.y += nz * minO * 0.5; }
  const ra = [cx - a.pos.x, cz - a.pos.y], rb = [cx - b.pos.x, cz - b.pos.y];
  const va = [a.vel.x + a.omega * ra[1], a.vel.y - a.omega * ra[0]], vb = [b.vel.x + b.omega * rb[1], b.vel.y - b.omega * rb[0]];
  const vn = (vb[0] - va[0]) * nx + (vb[1] - va[1]) * nz;
  if (vn >= 0) return 0.01;
  const rna = ra[1] * nx - ra[0] * nz, rnb = rb[1] * nx - rb[0] * nz;
  const j = -(1 + 0.25) * vn / (2 / m + rna * rna / I + rnb * rnb / I);
  a.vel.x -= nx * j / m; a.vel.y -= nz * j / m; a.omega -= rna * j / I;
  if (!kin) { b.vel.x += nx * j / m; b.vel.y += nz * j / m; b.omega += rnb * j / I; }
  return j / m;
}

// ---------------------------------------------------------------- rendering
function floatGeometry(src, matrix) {
  const g = new THREE.BufferGeometry(), gs = ['getX', 'getY', 'getZ', 'getW'];
  for (const name of ['position', 'normal', 'uv']) {
    const a = src.attributes[name];
    if (!a) { if (name === 'uv') g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(src.attributes.position.count * 2), 2)); continue; }
    const arr = new Float32Array(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) arr[i * a.itemSize + k] = a[gs[k]](i);
    g.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize));
  }
  g.setIndex(src.index ? Array.from(src.index.array) : null);
  g.applyMatrix4(matrix);
  if (!g.attributes.normal) g.computeVertexNormals();
  return g;
}
const WHEELS = ['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr'];

function buildLOD(gltf, n, mats) {
  const root = gltf.scene; root.updateMatrixWorld(true);
  const rootInv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const statics = new Map(), wheels = WHEELS.map(w => ({ name: w, node: root.getObjectByName(w), groups: new Map() }));
  const pick = (mesh) => {
    // gltfpack renames meshes to mesh_N and keeps the original name on the parent node
    const nm = /^mesh_\d+$/.test(mesh.name) && mesh.parent ? mesh.parent.name : mesh.name, mn = mesh.material?.name || '';
    if (nm === 'body' || mn === 'Body_Color') return ['paint', mats.paint];
    if (nm === 'glass' || mn === 'Glass_Gray') return ['glass', mats.glass];
    if (mn === 'Taillight_Glass' && !/steering/.test(nm)) return ['tail', mats.tail];
    if (nm === 'lights' || mn === 'Projector_Glass') return ['head', mats.head];
    if (/^rim_/.test(nm)) return ['rim', mats.rim];
    if (mn === 'metal_chrome') return ['chrome', mats.chrome];
    const key = 'm:' + mn;
    if (!mats[key]) { const m = mesh.material.clone(); m.envMapIntensity = 0.8; mats[key] = m; }
    return [key, mats[key]];
  };
  root.traverse(o => {
    if (!o.isMesh) return;
    let p = o.parent, wheel = null; while (p && p !== root) { const w = wheels.find(x => x.node === p); if (w) { wheel = w; break; } p = p.parent; }
    const [key, mat] = pick(o);
    let m;
    if (wheel) m = new THREE.Matrix4().copy(wheel.node.matrixWorld).invert().multiply(o.matrixWorld);
    else m = rootInv.clone().multiply(o.matrixWorld);
    const target = wheel ? wheel.groups : statics;
    if (!target.has(key)) target.set(key, { mat, geos: [] });
    target.get(key).geos.push(floatGeometry(o.geometry, m));
  });
  const make = (geos, mat, colored) => {
    const geo = mergeGeometries(geos, false); geos.forEach(g => g.dispose());
    const im = new THREE.InstancedMesh(geo, mat, n);
    im.frustumCulled = false; im.castShadow = false; im.receiveShadow = true; im.count = 0;
    if (colored) im.setColorAt(0, new THREE.Color(1, 1, 1));
    return im;
  };
  const lod = { group: new THREE.Group(), staticMeshes: [], wheelMeshes: [], count: 0 };
  for (const [key, g] of statics) { const im = make(g.geos, g.mat, key === 'paint' || key === 'tail'); im.userData.key = key; lod.staticMeshes.push(im); lod.group.add(im); }
  for (const w of wheels) {
    if (!w.node) continue;
    const m0 = new THREE.Matrix4().copy(rootInv).multiply(w.node.matrixWorld);
    const p0 = new THREE.Vector3(), q0 = new THREE.Quaternion(), s0 = new THREE.Vector3(); m0.decompose(p0, q0, s0);
    const wm = { front: w.name.includes('_f'), p0, q0, s0, meshes: [] };
    for (const [key, g] of w.groups) { const im = make(g.geos, g.mat, key === 'rim'); im.userData.key = key; wm.meshes.push(im); lod.group.add(im); }
    lod.wheelMeshes.push(wm);
  }
  return lod;
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _qs = new THREE.Quaternion(), _qx = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _p = new THREE.Vector3(), _one = new THREE.Vector3(1, 1, 1), _c = new THREE.Color(), _wm = new THREE.Matrix4(), _wp = new THREE.Vector3();
const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0);
const TAIL_ON = new THREE.Color(3.2, 0.12, 0.08), TAIL_OFF = new THREE.Color(0.5, 0.03, 0.03);

export class CarFleet {
  constructor({ hi, lo, far, ao, max, physical, hiDist = 34, loDist = 55 }) {
    this.max = max; this.hiDist = hiDist; this.loDist = loDist; this.shadowDist = 120;
    const paint = physical
      ? new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0.75, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.04 })
      : new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.7, roughness: 0.24 });
    const tail = new THREE.MeshStandardMaterial({ color: 0x2a0000, roughness: 0.15, metalness: 0.1 });
    tail.onBeforeCompile = sh => { sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n#ifdef USE_INSTANCING_COLOR\n totalEmissiveRadiance += vColor.rgb;\n#endif'); };
    this.mats = {
      paint, tail,
      glass: new THREE.MeshPhysicalMaterial({ color: 0x0c0f13, metalness: 0.2, roughness: 0.04, transparent: true, opacity: 0.55, depthWrite: false }),
      head: new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.6, roughness: 0.15, emissive: 0xfff2d8, emissiveIntensity: 0 }),
      rim: new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.28 }),
      chrome: new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.12 }),
    };
    this.hi = buildLOD(hi, max, this.mats);
    this.lo = buildLOD(lo || hi, max, this.mats);
    this.far = far ? buildLOD(far, max, this.mats) : this.lo;
    this.lods = [...new Set([this.hi, this.lo, this.far])];
    this.group = new THREE.Group(); this.lods.forEach(l => this.group.add(l.group));
    // soft contact shadow under each car (baked AO from the model's author)
    this.ao = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.655 * 4, 1.3 * 4).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: ao, blending: THREE.MultiplyBlending, toneMapped: false, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 }), max);
    this.ao.frustumCulled = false; this.ao.renderOrder = 2; this.ao.count = 0; this.group.add(this.ao);
    // Shadows come from one merged low-poly copy of the car (1 draw call, ~9k triangles per car) instead of
    // every material of the detailed model. It is drawn only into the shadow map.
    const src = (far || lo || hi).scene; src.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(src.matrixWorld).invert(), parts = [];
    src.traverse(o => {
      if (!o.isMesh || /glass/i.test(o.material?.name || '')) return;
      const f = floatGeometry(o.geometry, inv.clone().multiply(o.matrixWorld)), g = new THREE.BufferGeometry();
      g.setAttribute('position', f.attributes.position); if (f.index) g.setIndex(f.index);
      parts.push(g); f.dispose();
    });
    const indexed = parts.every(g => g.index);
    const sg = mergeGeometries(indexed ? parts : parts.map(g => (g.index ? g.toNonIndexed() : g)), false);
    this.shadow = new THREE.InstancedMesh(sg, new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }), max);
    this.shadow.castShadow = true; this.shadow.receiveShadow = false; this.shadow.frustumCulled = false; this.shadow.count = 0;
    sg.setDrawRange(0, 0);
    this.shadow.onBeforeShadow = () => sg.setDrawRange(0, Infinity);
    this.shadow.onAfterShadow = () => sg.setDrawRange(0, 0);
    this.group.add(this.shadow);
    this.frustum = new THREE.Frustum(); this.sphere = new THREE.Sphere(new THREE.Vector3(), 2.8);
  }
  setNight(on) { this.mats.head.emissiveIntensity = on ? 3 : 0; }
  // render pose of every car, interpolated between physics steps (alpha 0..1).
  // Must run before the camera follows the player, or the camera trails one frame behind.
  interpolate(cars, alpha) {
    for (const c of cars) {
      if (!c.visible) continue;
      c.rx = lerp(c.prev.x, c.pos.x, alpha); c.rz = lerp(c.prev.z, c.pos.y, alpha); c.ry = lerp(c.prev.y, c.y, alpha);
      const h = c.heading - c.prev.h; c.rh = c.prev.h + Math.atan2(Math.sin(h), Math.cos(h)) * alpha;
    }
  }
  // instancing, culling and level of detail; uses the pose from interpolate()
  update(cars, camera) {
    this.frustum.setFromProjectionMatrix(_m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const l of this.lods) l.count = 0; let aoN = 0, shN = 0;
    for (const c of cars) {
      if (!c.visible || aoN >= this.max) continue;
      const x = c.rx, z = c.rz, y = c.ry, h = c.rh;
      _p.set(x, y, z); _e.set(c.pitch, h, c.roll); _q.setFromEuler(_e); _m.compose(_p, _q, _one);
      this.ao.setMatrixAt(aoN, _m);
      if (camera.position.distanceToSquared(_p) < this.shadowDist * this.shadowDist) this.shadow.setMatrixAt(shN++, _m);
      aoN++;
      this.sphere.center.set(x, y + 0.6, z);
      if (!this.frustum.intersectsSphere(this.sphere)) continue;
      const dist = camera.position.distanceTo(this.sphere.center);
      const lod = dist < this.hiDist ? this.hi : dist < this.loDist ? this.lo : this.far, slot = lod.count++;
      for (const im of lod.staticMeshes) {
        im.setMatrixAt(slot, _m);
        if (im.userData.key === 'paint') im.setColorAt(slot, _c.set(c.color));
        else if (im.userData.key === 'tail') im.setColorAt(slot, (c.input.brake > 0 && c.vF > 1) ? TAIL_ON : TAIL_OFF);
      }
      for (const w of lod.wheelMeshes) {
        _qs.setFromAxisAngle(Y, w.front ? c.steer : 0); _qx.setFromAxisAngle(X, -c.spin);
        const q = _qs.clone().multiply(w.q0).multiply(_qx);
        _wm.compose(w.p0, q, w.s0).premultiply(_m);
        for (const im of w.meshes) { im.setMatrixAt(slot, _wm); if (im.userData.key === 'rim') im.setColorAt(slot, _c.set(c.rim)); }
      }
    }
    for (const lod of this.lods) {
      for (const im of [...lod.staticMeshes, ...lod.wheelMeshes.flatMap(w => w.meshes)]) {
        im.count = lod.count; im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true;
      }
    }
    this.ao.count = aoN; this.ao.instanceMatrix.needsUpdate = true;
    this.shadow.count = shN; this.shadow.instanceMatrix.needsUpdate = true;
  }
  // world position of a point given in car-local coordinates (x right, y up, z back)
  localToWorld(c, lx, ly, lz, out = _wp) {
    const h = c.rh ?? c.heading, s = Math.sin(h), co = Math.cos(h);
    return out.set((c.rx ?? c.pos.x) + lx * co + lz * s, (c.ry ?? c.y) + ly, (c.rz ?? c.pos.y) - lx * s + lz * co);
  }
}
