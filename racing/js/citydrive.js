// Drivers for the open city.
// CityDriver: AI on the real car physics that follows a street route (police, race rivals, the thief, test autopilot).
// Traffic: kinematic cars that drive in lanes, stop at red lights and keep their distance (cheap, many cars).
// Police: wanted level, units that hunt the player, "busted" and "escaped" rules.
import { clamp } from './util.js';
import { Car, SPEC, steerLimit } from './car.js';
import { GRID, L, RHW, headingOf } from './city.js';

const WB = SPEC.a + SPEC.b;

export class CityDriver {
  // mode: 'route' (follow a path, optionally stop at the end), 'chase' (hunt a car), 'flee' (run away from a car)
  constructor(car, city, { skill = 0.8, vmax = 38, side = 3.2, mode = 'route', target = null, rng = Math.random, racer = false } = {}) {
    Object.assign(this, { car, city, skill, vmax, side, mode, target, rng, racer });
    this.path = []; this.cum = [0]; this.seg = 0; this.stuckT = 0; this.revT = 0; this.repathT = 0; this.stopAtEnd = false; this.bias = 0; this.brakeA = 6.5;
  }
  setPath(pts, stopAtEnd = false) {
    this.path = pts; this.seg = 0; this.cum = [0]; this.stopAtEnd = stopAtEnd;
    for (let k = 1; k < pts.length; k++) this.cum.push(this.cum[k - 1] + Math.hypot(pts[k].x - pts[k - 1].x, pts[k].z - pts[k - 1].z));
  }
  routeTo(x, z, stop = false) { const c = this.car; this.setPath(this.city.route(c.pos.x, c.pos.y, c.fwdX, c.fwdZ, x, z, this.side).pts, stop); }
  get length() { return this.cum[this.cum.length - 1] || 0; }
  // arc length of the closest point on the path (searched near the current segment)
  progress() {
    const p = this.path, c = this.car; if (p.length < 2) return 0;
    let best = Infinity, bs = 0, bk = this.seg;
    for (let k = Math.max(0, this.seg - 1); k < Math.min(p.length - 1, this.seg + 4); k++) {
      const a = p[k], b = p[k + 1], dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz || 1;
      const t = clamp(((c.pos.x - a.x) * dx + (c.pos.y - a.z) * dz) / l2, 0, 1), ex = a.x + dx * t - c.pos.x, ez = a.z + dz * t - c.pos.y, d = ex * ex + ez * ez;
      if (d < best) { best = d; bk = k; bs = this.cum[k] + Math.sqrt(l2) * t; }
    }
    this.seg = bk; this.off = Math.sqrt(best);
    return bs;
  }
  pointAt(s) {
    const p = this.path, n = p.length;
    if (s >= this.length) return p[n - 1];
    let k = this.seg; while (k < n - 2 && this.cum[k + 1] < s) k++;
    const a = p[k], b = p[k + 1], l = this.cum[k + 1] - this.cum[k] || 1, t = (s - this.cum[k]) / l;
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
  }
  // hopelessly stuck (out of the player's view): put the car back on the nearest street lane
  unstick() {
    const c = this.car, i = clamp(Math.round((c.pos.x - L(0)) / (L(1) - L(0))), 0, GRID - 1), j = clamp(Math.round((c.pos.y - L(0)) / (L(1) - L(0))), 0, GRID - 1);
    const dx = c.pos.x - L(i), dz = c.pos.y - L(j);
    let x, z, dirX = 0, dirZ = 0;
    if (Math.abs(dx) < Math.abs(dz)) { dirZ = c.fwdZ >= 0 ? 1 : -1; x = L(i) - dirZ * 3.5; z = clamp(c.pos.y, L(0), L(GRID - 1)); }
    else { dirX = c.fwdX >= 0 ? 1 : -1; z = L(j) + dirX * 3.5; x = clamp(c.pos.x, L(0), L(GRID - 1)); }
    c.pos.set(x, z); c.heading = headingOf(dirX, dirZ); c.vel.set(0, 0); c.omega = 0; c.steer = 0; c.savePrev();
    this.repathT = 0; this.seg = 0; if (this.mode !== 'route' || !this.fixedPath) this.path = [];
  }
  steerTo(tx, tz) {
    const c = this.car, dx = tx - c.pos.x, dz = tz - c.pos.y, fx = c.fwdX, fz = c.fwdZ;
    const Ld = Math.max(3, Math.hypot(dx, dz)), alpha = Math.atan2(fz * dx - fx * dz, fx * dx + fz * dz);
    const delta = Math.atan(2 * WB * Math.sin(alpha) / Ld);
    c.input.steer = clamp(-delta / steerLimit(Math.abs(c.vF), true, 1), -1, 1);
    return alpha;
  }
  // corner speed limit from the turn angles on the path ahead
  planSpeed(s, v) {
    const p = this.path; let vT = this.vmax;
    const reach = v * v / (2 * this.brakeA) + 25;
    for (let k = this.seg + 1; k < p.length - 1; k++) {
      const d = this.cum[k] - s; if (d > reach) break; if (d < -2) continue;
      const a = p[k - 1], b = p[k], c = p[k + 1];
      const a1 = Math.atan2(b.z - a.z, b.x - a.x), a2 = Math.atan2(c.z - b.z, c.x - b.x);
      let ang = Math.abs(a2 - a1); if (ang > Math.PI) ang = 2 * Math.PI - ang;
      if (ang < 0.25) continue;
      const R = 11 / Math.max(0.3, ang / 1.5708), vc = Math.sqrt(1.05 * 9.81 * R) * (this.cornerK ?? 0.82 + 0.2 * this.skill);
      vT = Math.min(vT, Math.sqrt(vc * vc + 2 * this.brakeA * Math.max(0, d - 3)));
    }
    if (this.stopAtEnd) vT = Math.min(vT, Math.sqrt(2 * 4.5 * Math.max(0, this.length - s - 1.5)));
    return vT;
  }
  update(dt, cars) {
    const c = this.car, inp = c.input, v = c.speed;
    inp.nitro = false; inp.drift = false;
    // stuck against a wall or a car: back up for a moment
    if (this.revT > 0) { this.revT -= dt; inp.throttle = 0; inp.brake = 1; inp.steer = -this.revSteer; return; }
    this.stuckClock = (this.stuckClock || 0) + dt;
    if (this.stuckClock > 10) { this.stuckClock = 0; this.stuckN = 0; }
    if (inp.throttle > 0.4 && v < 1.0 && !this.holding) {
      this.stuckT += dt;
      if (this.stuckT > 1.3) {
        this.stuckT = 0; this.revT = 1.2; this.revSteer = inp.steer || 1; this.stuckN = (this.stuckN || 0) + 1;
        if (this.stuckN >= 3 && this.canTeleport && this.canTeleport()) { this.stuckN = 0; this.revT = 0; this.unstick(); return; }
      }
    } else this.stuckT = 0;
    this.repathT -= dt;
    let tx, tz, vT;
    const T = this.target;
    if (this.mode === 'chase' && T) {
      const dx = T.pos.x - c.pos.x, dz = T.pos.y - c.pos.y, dist = Math.hypot(dx, dz);
      const direct = dist < 48 && this.city.sight(c.pos.x, c.pos.y, T.pos.x, T.pos.y);
      if (direct) {
        const lead = Math.min(1.1, dist / 22);
        tx = T.pos.x + T.vel.x * lead; tz = T.pos.y + T.vel.y * lead;
        vT = dist < 9 && T.speed < 3 ? 0 : this.vmax;          // box the target in when it stops
        this.direct = true;
      } else {
        if (this.repathT <= 0 || this.direct) { this.routeTo(T.pos.x, T.pos.y); this.repathT = 0.9; }
        this.direct = false;
      }
    } else if (this.mode === 'flee' && T) {
      const dGoal = this.goal ? Math.hypot(this.goal.x - c.pos.x, this.goal.z - c.pos.y) : 0;
      if (!this.goal || dGoal < 25 || this.repathT <= 0) {
        // pick a street crossing far from the chaser
        let best = null, bd = -1;
        for (let k = 0; k < 8; k++) {
          const id = (this.rng() * GRID * GRID) | 0, [nx, nz] = this.city.nodePos(id);
          const d = Math.hypot(nx - T.pos.x, nz - T.pos.y) + Math.hypot(nx - c.pos.x, nz - c.pos.y) * 0.3;
          if (d > bd && Math.hypot(nx - c.pos.x, nz - c.pos.y) > 120) { bd = d; best = { x: nx, z: nz }; }
        }
        if (best) { this.goal = best; this.routeTo(best.x, best.z); }
        this.repathT = 6;
      }
    }
    if (tx === undefined) {
      if (this.path.length < 2) { inp.throttle = 0; inp.brake = c.vF > 0.3 ? 1 : 0; inp.steer = 0; return; }   // brake while stopped would reverse
      const s = this.progress(), look = 5.5 + v * 0.42;
      const p = this.pointAt(s + look);
      tx = p.x; tz = p.z; vT = this.planSpeed(s, v);
      if (this.bias) { const a = this.pointAt(s + look + 2), dx = a.x - p.x, dz = a.z - p.z, l = Math.hypot(dx, dz) || 1; tx += -dz / l * this.bias; tz += dx / l * this.bias; }
    }
    // traffic ahead: slow down, or pass it (rivals / thief)
    const fx = c.fwdX, fz = c.fwdZ;
    let block = Infinity, passSide = 0;
    for (const o of cars) {
      if (o === c || !o.visible || (this.mode === 'chase' && o === T)) continue;
      const rx = o.pos.x - c.pos.x, rz = o.pos.y - c.pos.y, ahead = rx * fx + rz * fz;
      if (ahead < 1 || ahead > 26) continue;
      const lat = rx * -fz + rz * fx;
      if (Math.abs(lat) > 2.4) continue;
      const closing = v - Math.max(0, o.vel.x * fx + o.vel.y * fz);
      if (closing > 1 || o.speed < 2) { block = Math.min(block, ahead); passSide = lat > 0 ? -1 : 1; }
    }
    if (block < Infinity) {
      if (this.mode === 'route' || this.mode === 'flee') this.bias = passSide * (this.racer ? 3.2 : 2.6);
      if (this.racer) { if (block < 9) vT = Math.min(vT, Math.max(5, (block - 3) * 1.6)); }   // racers pass, they only lift when very close
      else vT = Math.min(vT, Math.max(this.mode === 'chase' ? 4 : 0, (block - 6) * 0.9));
    } else this.bias *= Math.exp(-dt * 0.7);
    // a wall straight ahead: brake and turn harder towards the route
    const probe = 4 + v * 0.35;
    if (this.city.blocked(c.pos.x + fx * probe, c.pos.y + fz * probe, 0.5)) vT = Math.min(vT, 5);
    this.steerTo(tx, tz);
    const err = vT - v;
    inp.throttle = err > -0.4 ? clamp(0.45 + err * 0.3, 0, 1) : 0;
    inp.brake = err < -1.2 ? clamp(-err * 0.18, 0, 1) : 0;
    if (c.vF < 2 && err > 0 && vT > 2) { inp.throttle = 1; inp.brake = 0; }
    this.holding = vT < 0.5;
  }
}

// ---------------------------------------------------------------- traffic
const TRAFFIC_COLORS = [0xf2f2f2, 0x1a1a1a, 0x9aa0a8, 0x2a3a5a, 0x6a1a1a, 0x3a4a3a, 0xc8b89a, 0x1e5bff, 0xffcf3f, 0xd8231b];
const LANES = [1.8, 5.2];
const node = id => [L(id % GRID), L(Math.floor(id / GRID))];
const dirOf = (a, b) => { const [ax, az] = node(a), [bx, bz] = node(b); return [Math.sign(bx - ax), Math.sign(bz - az)]; };
const STOP = RHW + 3.3;   // distance from a crossing centre to its stop line
function straightPiece(a, b, lane) {
  const [ax, az] = node(a), [bx, bz] = node(b), [dx, dz] = dirOf(a, b), rx = -dz, rz = dx, o = LANES[lane];
  const p0 = [ax + dx * STOP + rx * o, az + dz * STOP + rz * o], p1 = [bx - dx * STOP + rx * o, bz - dz * STOP + rz * o];
  return { turn: false, a, b, d: [dx, dz], p0, p1, len: Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) };
}
function turnPiece(from, a, b, c, lane) {
  const p0 = from.p1, nxt = straightPiece(b, c, lane), p2 = nxt.p0, [dx, dz] = from.d;
  const straight = nxt.d[0] === dx && nxt.d[1] === dz;
  const k = straight ? [(p0[0] + p2[0]) / 2, (p0[1] + p2[1]) / 2] : [p0[0] + dx * ((p2[0] - p0[0]) * dx + (p2[1] - p0[1]) * dz), p0[1] + dz * ((p2[0] - p0[0]) * dx + (p2[1] - p0[1]) * dz)];
  let len = 0, px = p0[0], pz = p0[1];
  for (let i = 1; i <= 10; i++) { const t = i / 10, u = 1 - t, x = u * u * p0[0] + 2 * u * t * k[0] + t * t * p2[0], z = u * u * p0[1] + 2 * u * t * k[1] + t * t * p2[1]; len += Math.hypot(x - px, z - pz); px = x; pz = z; }
  return { turn: true, straight, a, b, c, p0, k, p2, len, next: nxt };
}
function poseAt(p, s, out) {
  if (!p.turn) {
    const t = clamp(s / p.len, 0, 1);
    out.x = p.p0[0] + (p.p1[0] - p.p0[0]) * t; out.z = p.p0[1] + (p.p1[1] - p.p0[1]) * t; out.dx = p.d[0]; out.dz = p.d[1];
  } else {
    const t = clamp(s / p.len, 0, 1), u = 1 - t;
    out.x = u * u * p.p0[0] + 2 * u * t * p.k[0] + t * t * p.p2[0]; out.z = u * u * p.p0[1] + 2 * u * t * p.k[1] + t * t * p.p2[1];
    const tx = 2 * u * (p.k[0] - p.p0[0]) + 2 * t * (p.p2[0] - p.k[0]), tz = 2 * u * (p.k[1] - p.p0[1]) + 2 * t * (p.p2[1] - p.k[1]), l = Math.hypot(tx, tz) || 1;
    out.dx = tx / l; out.dz = tz / l;
  }
  return out;
}
const _pose = { x: 0, z: 0, dx: 0, dz: 0 };

export class Traffic {
  constructor(city, max, rng) { this.city = city; this.max = max; this.rng = rng; this.cars = []; this.spawnT = 0; }
  make() {
    const c = new Car({ name: 'traffic', color: TRAFFIC_COLORS[(this.rng() * TRAFFIC_COLORS.length) | 0] });
    c.kinematic = true; c.traffic = true; c.y = 0; c.gear = 2; c.rpm = 2200;
    return c;
  }
  // place a car on a random lane far enough from the player and from other cars
  trySpawn(px, pz, minD, maxD, others) {
    const r = this.rng, id = (r() * GRID * GRID) | 0, nb = this.city.neighbors(id), b = nb[(r() * nb.length) | 0], lane = r() < 0.6 ? 0 : 1;
    const piece = straightPiece(id, b, lane), s = 6 + r() * (piece.len - 12);
    poseAt(piece, s, _pose);
    const d = Math.hypot(_pose.x - px, _pose.z - pz); if (d < minD || d > maxD) return null;
    if (this.hidden && d < 150 && this.city.sight(px, pz, _pose.x, _pose.z)) return null;   // do not pop up in plain view
    for (const o of others) if (Math.hypot(o.pos.x - _pose.x, o.pos.y - _pose.z) < 14) return null;
    const c = this.make();
    c.tr = { piece, s, speed: 6 + r() * 6, cruise: 11 + r() * 4.5, lane, honkT: 0, waitT: 0 };
    this.placeAt(c);
    c.savePrev();
    this.cars.push(c);
    return c;
  }
  placeAt(c) {
    poseAt(c.tr.piece, c.tr.s, _pose);
    c.pos.set(_pose.x, _pose.z); c.heading = headingOf(_pose.dx, _pose.dz); c.vel.set(_pose.dx * c.tr.speed, _pose.dz * c.tr.speed);
  }
  nextPiece(c) {
    const t = c.tr, p = t.piece;
    if (p.turn) { t.piece = p.next; return; }
    const lit = this.city.lit.has(p.b);
    let opts = this.city.neighbors(p.b).filter(n => n !== p.a);
    // at traffic lights only straight on or right turns (no crossing of the oncoming lanes)
    if (lit) opts = opts.filter(n => { const [dx, dz] = dirOf(p.b, n); const cross = p.d[0] * dz - p.d[1] * dx; return cross >= 0 || (dx === p.d[0] && dz === p.d[1]); });
    if (!opts.length) opts = this.city.neighbors(p.b).filter(n => n !== p.a);
    const straightOn = opts.find(n => { const [dx, dz] = dirOf(p.b, n); return dx === p.d[0] && dz === p.d[1]; });
    const c2 = straightOn !== undefined && this.rng() < 0.55 ? straightOn : opts[(this.rng() * opts.length) | 0];
    t.piece = turnPiece(p, p.a, p.b, c2, t.lane);
  }
  // kinematic step: lights, car following, then move along the lane
  step(dt, all, player, t) {
    for (const c of this.cars) {
      if (!c.kinematic) continue;
      c.savePrev();
      const tr = c.tr, p = tr.piece;
      let vT = p.turn ? (p.straight ? tr.cruise : 6.5) : tr.cruise;
      if (!p.turn && this.city.lit.has(p.b)) {
        const sig = this.city.signalAt(p.b, p.d[0] ? 'x' : 'z', t), dist = p.len - tr.s;
        if (sig === 'R' || (sig === 'Y' && dist > tr.speed * tr.speed / 7 + 1.5)) vT = Math.min(vT, Math.sqrt(Math.max(0, 2 * 3.2 * (dist - 0.6))));
      }
      const fx = c.fwdX, fz = c.fwdZ;
      let leader = null, gap = Infinity;
      for (const o of all) {
        if (o === c || !o.visible) continue;
        const rx = o.pos.x - c.pos.x, rz = o.pos.y - c.pos.y; if (rx * rx + rz * rz > 900) continue;
        const ahead = rx * fx + rz * fz; if (ahead <= 0.5) continue;
        const lat = rx * -fz + rz * fx; if (Math.abs(lat) > 2.2) continue;
        if (ahead < gap) { gap = ahead; leader = o; }
      }
      if (leader) vT = Math.min(vT, Math.max(0, (gap - 7) * 0.85));
      // blocked by the player: wait, then honk
      tr.waitT = leader === player && tr.speed < 0.5 && gap < 14 ? tr.waitT + dt : 0;
      tr.honkT -= dt;
      if (tr.waitT > 1.6 && tr.honkT <= 0) { tr.honkT = 3 + this.rng() * 3; c.honk = true; }
      tr.speed += clamp(vT - tr.speed, -7.5 * dt, 2.4 * dt);
      tr.s += tr.speed * dt;
      while (tr.s > tr.piece.len) { tr.s -= tr.piece.len; this.nextPiece(c); }
      this.placeAt(c);
      c.spin += tr.speed / SPEC.wheelR * dt; c.input.brake = vT < tr.speed - 0.5 ? 1 : 0; c.input.throttle = tr.speed > 0.5 ? 0.3 : 0;
      c.steer = tr.piece.turn && !tr.piece.straight ? 0.25 * Math.sign(tr.piece.p2[0] - tr.piece.p0[0]) : 0;
    }
  }
  // keep the number of cars up and remove the ones far away
  manage(dt, px, pz, others) {
    this.spawnT -= dt;
    this.cars = this.cars.filter(c => { const d = Math.hypot(c.pos.x - px, c.pos.y - pz); const keep = d < (c.kinematic ? 210 : 140); if (!keep) c.gone = true; return keep; });
    if (this.spawnT > 0) return;
    this.spawnT = 0.4;
    this.hidden = true;
    for (let k = 0; k < 8 && this.cars.length < this.max; k++) this.trySpawn(px, pz, 55, 180, [...others, ...this.cars]);
    this.hidden = false;
  }
  fill(px, pz, others) { for (let k = 0; k < 300 && this.cars.length < this.max; k++) this.trySpawn(px, pz, 22, 170, [...others, ...this.cars]); }
}

// ---------------------------------------------------------------- police
// Patrol cars drive around the city. When the wanted level is above zero all units hunt the player
// (more units for more stars). They only know where the player is while they can see him: out of sight
// they drive to the last seen spot and search the streets around it. Out of sight long enough = escaped;
// stopped next to a unit = busted.
export class Police {
  constructor(city, rng, maxUnits, patrols = 1) {
    Object.assign(this, { city, rng, maxUnits, patrols });
    this.units = []; this.wanted = 0; this.lostT = 0; this.bustT = 0; this.seen = false; this.spawnT = 0; this.cool = 0; this.nearest = Infinity;
  }
  setWanted(n) { this.wanted = clamp(Math.round(n), 0, 5); if (this.wanted) { this.lostT = 0; this.seen = true; this.cool = 2.5; } }
  raise(n = 1) { if (this.cool > 0) return false; this.setWanted(this.wanted + n); return true; }
  // a patrol unit has the player in view (for crimes)
  sees(player, range = 95) { return this.units.some(u => !u.leaving && Math.hypot(u.pos.x - player.pos.x, u.pos.y - player.pos.y) < range && this.city.sight(u.pos.x, u.pos.y, player.pos.x, player.pos.y)); }
  clear() {
    this.wanted = 0; this.lostT = 0; this.bustT = 0;
    this.units.forEach((u, k) => { if (k < this.patrols) this.toPatrol(u); else { u.leaving = true; this.toPatrol(u); } });
  }
  toPatrol(u) { u.ai.mode = 'route'; u.ai.vmax = 14; u.beacon = false; u.ai.path = []; u.searching = false; }
  wander(u) { const [x, z] = this.city.nodePos((this.rng() * 49) | 0); u.ai.routeTo(x, z); }
  spawnUnit(player, chase) {
    for (let k = 0; k < 40; k++) {
      const id = (this.rng() * 49) | 0, [x, z] = this.city.nodePos(id), d = Math.hypot(x - player.pos.x, z - player.pos.y);
      if (d < (chase ? 110 : 140) || d > 230) continue;
      const nb = this.city.neighbors(id), b = nb[(this.rng() * nb.length) | 0], [bx, bz] = this.city.nodePos(b), dx = Math.sign(bx - x), dz = Math.sign(bz - z);
      const c = new Car({ name: 'POLICE', color: 0xf4f4f4, rim: 0x222222 });
      c.police = true; c.power = 1.02;
      c.pos.set(x + dx * 12 - dz * 3, z + dz * 12 + dx * 3); c.heading = headingOf(dx, dz); c.savePrev();
      c.ai = new CityDriver(c, this.city, { mode: 'chase', target: player, vmax: 36, skill: 0.75, rng: this.rng });
      c.ai.canTeleport = () => Math.hypot(c.pos.x - player.pos.x, c.pos.y - player.pos.y) > 45;
      if (!chase) this.toPatrol(c);
      this.units.push(c);
      return c;
    }
    return null;
  }
  // returns 'busted' | 'escaped' | null
  update(dt, player, cars) {
    this.cool = Math.max(0, this.cool - dt);
    const active = this.units.filter(u => !u.leaving);
    this.spawnT -= dt;
    if (this.wanted > 0) {
      for (const u of active) { u.ai.vmax = 30 + this.wanted * 3; u.beacon = true; }
      if (active.length < Math.min(this.maxUnits, this.wanted + 1) && this.spawnT <= 0) { this.spawnT = 3.5; this.spawnUnit(player, true); }
    } else if (active.length < this.patrols && this.spawnT <= 0) { this.spawnT = 4; this.spawnUnit(player, false); }
    let seen = false, near = Infinity;
    if (this.wanted > 0) for (const u of this.units) {
      if (u.leaving) continue;
      const d = Math.hypot(u.pos.x - player.pos.x, u.pos.y - player.pos.y);
      near = Math.min(near, d);
      if (d < 75 && this.city.sight(u.pos.x, u.pos.y, player.pos.x, player.pos.y)) seen = true;
    }
    const ghost = this.ghost || (this.ghost = { pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 }, speed: 0 });
    if (seen || this.lostT < 1.5) { ghost.pos.x = player.pos.x; ghost.pos.y = player.pos.y; }
    for (const u of this.units) {
      if (this.wanted > 0 && !u.leaving) {
        const tracking = seen || this.lostT < 1.5;
        if (tracking) { u.ai.mode = 'chase'; u.ai.target = player; u.searching = false; }
        else if (!u.searching) { u.ai.target = ghost; if (Math.hypot(u.pos.x - ghost.pos.x, u.pos.y - ghost.pos.y) < 25) { u.searching = true; u.ai.mode = 'route'; u.ai.path = []; } }
        if (u.searching && (u.ai.path.length < 2 || u.ai.length - u.ai.progress() < 12)) {   // search the streets near the last seen spot
          const id = this.city.nearestNode(ghost.pos.x + (this.rng() - 0.5) * 300, ghost.pos.y + (this.rng() - 0.5) * 300), [x, z] = this.city.nodePos(id);
          u.ai.routeTo(x, z);
        }
      } else if (u.ai.mode === 'route' && (u.ai.path.length < 2 || u.ai.length - u.ai.progress() < 12)) this.wander(u);
      u.ai.update(dt, cars);
    }
    this.units = this.units.filter(u => { const d = Math.hypot(u.pos.x - player.pos.x, u.pos.y - player.pos.y); const keep = !(u.leaving && d > 110) && d < 330; if (!keep) u.gone = true; return keep; });
    this.seen = seen; this.nearest = near;
    if (this.wanted <= 0) return null;
    if (seen) this.lostT = 0; else this.lostT += dt;
    if (this.lostT > 5 + this.wanted * 2) { this.clear(); return 'escaped'; }
    this.bustT = near < 8.5 && player.speed < 2.5 ? this.bustT + dt : Math.max(0, this.bustT - dt * 2);
    if (this.bustT > 3) { this.bustT = 0; return 'busted'; }
    return null;
  }
  removeAll() { for (const u of this.units) u.gone = true; this.units = []; this.wanted = 0; this.lostT = 0; this.bustT = 0; }
  // scripted chase: units appear close by, on the streets around the player
  ambush(player, n) {
    const P = player.pos;
    for (let k = 0, made = 0; k < 200 && made < n; k++) {
      const id = (this.rng() * 49) | 0, nb = this.city.neighbors(id), b = nb[(this.rng() * nb.length) | 0];
      const [ax, az] = this.city.nodePos(id), [bx, bz] = this.city.nodePos(b), t = 0.15 + this.rng() * 0.7;
      const x = ax + (bx - ax) * t, z = az + (bz - az) * t, d = Math.hypot(x - P.x, z - P.y);
      if (d < 45 || d > 95 || this.units.some(u => Math.hypot(u.pos.x - x, u.pos.y - z) < 15)) continue;
      const dx = Math.sign(P.x - x) * (ax !== bx ? 1 : 0), dz = Math.sign(P.y - z) * (az !== bz ? 1 : 0);
      const c = this.spawnUnit(player, true); if (!c) continue;
      c.pos.set(x - dz * 3 + dx * 0, z + dx * 3); c.heading = headingOf(dx || Math.sign(bx - ax), dz || Math.sign(bz - az)); c.savePrev();
      made++;
    }
    this.lostT = 0; this.spawnT = 3;
  }
}
