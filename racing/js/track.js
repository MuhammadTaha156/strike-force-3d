// Procedural closed-circuit track: centre line samples, frames, racing line, speed profile, fast lookups.
import * as THREE from 'three';
import { mulberry32, makeNoise, clamp } from './util.js';

export const HW = 7;            // half road width (14 m road)
export const KERB = 1.4;
export const RUNOFF = 6.5;
export const WALL = HW + KERB + RUNOFF;   // lateral distance of the barriers
export const SEG = 2;           // sample spacing in metres
const UP = new THREE.Vector3(0, 1, 0);
const CELL = 24;

function generate(def, rng, noise) {
  const n = def.points, ctrl = [];
  const rad = Array.from({ length: n }, () => def.radius * (1 - def.wobble / 2 + rng() * def.wobble));
  for (let i = 0; i < n; i++) {
    const r = (rad[(i - 1 + n) % n] + rad[i] * 2 + rad[(i + 1) % n]) / 4 * 0.5 + rad[i] * 0.5;
    const a = i / n * Math.PI * 2 + (rng() - 0.5) * 0.14;
    const x = Math.cos(a) * r * (def.stretch || 1.2), z = Math.sin(a) * r;
    ctrl.push(new THREE.Vector3(x, (noise.fbm(x * 0.005 + 3.1, z * 0.005 + 7.7) - 0.5) * 2 * def.hills, z));
  }
  const curve = new THREE.CatmullRomCurve3(ctrl, true, 'centripetal');
  const N = Math.round(curve.getLength() / SEG);
  const P = curve.getSpacedPoints(N); P.pop();
  return { P, N: P.length };
}

function frames(t) {
  const { P, N } = t, T = [], R = [], cum = new Float32Array(N), kappa = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const d = P[(i + 1) % N].clone().sub(P[(i - 1 + N) % N]).normalize(); T.push(d);
    const r = new THREE.Vector3().crossVectors(d, UP); r.y = 0; r.normalize(); R.push(r);
    if (i > 0) cum[i] = cum[i - 1] + P[i].distanceTo(P[i - 1]);
  }
  t.length = cum[N - 1] + P[N - 1].distanceTo(P[0]);
  for (let i = 0; i < N; i++) kappa[i] = turn(T, i, N, 3) / (6 * SEG);
  Object.assign(t, { T, R, cum, kappa });
}
// signed heading change (left positive) between samples i-k and i+k
function turn(T, i, N, k) {
  const a = T[(i - k + N) % N], b = T[(i + k) % N];
  return Math.atan2(a.x * b.z - a.z * b.x, a.x * b.x + a.z * b.z) * -1;
}

function valid(t) {
  const { P, N, kappa, T } = t;
  for (let i = 0; i < N; i++) if (Math.abs(kappa[i]) > 1 / 24 || Math.abs(T[i].y) > 0.12) return false;
  const minD = 2 * WALL + 14;
  for (let i = 0; i < N; i += 2) for (let j = i + 40; j < N; j += 2) {
    if (N - (j - i) < 40) continue;
    const dx = P[i].x - P[j].x, dz = P[i].z - P[j].z;
    if (dx * dx + dz * dz < minD * minD) return false;
  }
  return true;
}

export function buildTrack(def) {
  let t = null;
  for (let attempt = 0; attempt < 40; attempt++) {
    const rng = mulberry32(def.seed * 1013 + attempt * 7919);
    t = generate(def, rng, makeNoise(def.seed + attempt));
    frames(t);
    if (valid(t)) break;
  }
  buildGrid(t);
  t.line = racingLine(t);
  t.lineK = lineCurvature(t);
  t.nearest = (x, z, hint, win) => nearest(t, x, z, hint, win);
  t.nearestGlobal = (x, z, maxR) => nearestGlobal(t, x, z, maxR);
  t.frameAt = (i, off) => {   // world position at sample i, lateral offset off
    const p = t.P[i], r = t.R[i]; return new THREE.Vector3(p.x + r.x * off, p.y, p.z + r.z * off);
  };
  return t;
}

// ---------------------------------------------------------------- lookups
function buildGrid(t) {
  const g = new Map();
  t.P.forEach((p, i) => {
    const k = Math.floor(p.x / CELL) * 65536 + Math.floor(p.z / CELL);
    if (!g.has(k)) g.set(k, []); g.get(k).push(i);
  });
  t.grid = g;
}
// Nearest sample anywhere on the track within maxR metres (approximate beyond that).
function nearestGlobal(t, x, z, maxR = 140) {
  const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL), rings = Math.ceil(maxR / CELL);
  let best = Infinity, bi = -1;
  for (let ring = 0; ring <= rings; ring++) {
    for (let dx = -ring; dx <= ring; dx++) for (let dz = -ring; dz <= ring; dz++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
      const arr = t.grid.get((cx + dx) * 65536 + (cz + dz)); if (!arr) continue;
      for (const i of arr) { const ex = t.P[i].x - x, ez = t.P[i].z - z, d = ex * ex + ez * ez; if (d < best) { best = d; bi = i; } }
    }
    if (bi >= 0 && Math.sqrt(best) < (ring - 0.5) * CELL) break;
  }
  if (bi < 0) return { i: 0, dist: 1e6, off: 1e6, y: t.P[0].y };
  return nearest(t, x, z, bi, 3);
}
function nearest(t, x, z, hint = -1, win = 25) {
  if (hint < 0) return nearestGlobal(t, x, z);
  const { P, N } = t;
  let best = Infinity, bi = hint;
  for (let k = -win; k <= win; k++) {
    const i = (hint + k + N) % N, dx = P[i].x - x, dz = P[i].z - z, d = dx * dx + dz * dz;
    if (d < best) { best = d; bi = i; }
  }
  const p = P[bi], tt = t.T[bi], r = t.R[bi], dx = x - p.x, dz = z - p.z;
  const along = dx * tt.x + dz * tt.z, off = dx * r.x + dz * r.z;
  return { i: bi, off, along, y: p.y + tt.y * along, dist: Math.sqrt(best) };
}

// ---------------------------------------------------------------- racing line & speed planning
// Racing line: inside of every corner (apex), back to the middle / other side between corners.
// Built from the smoothed signed curvature, so it's stable and smooth on any generated track.
function racingLine(t) {
  const { N, T } = t, lim = HW - 1.5;
  const sm = (src, w) => { const o = new Float32Array(N); for (let i = 0; i < N; i++) { let s = 0; for (let k = -w; k <= w; k++) s += src[(i + k + N) % N]; o[i] = s / (2 * w + 1); } return o; };
  const k = new Float32Array(N);
  for (let i = 0; i < N; i++) k[i] = turn(T, i, N, 4) / (8 * SEG);   // signed curvature (left > 0)
  const ks = sm(sm(k, 12), 12);
  let o = new Float32Array(N);
  for (let i = 0; i < N; i++) o[i] = -lim * Math.tanh(ks[i] * 160);  // left turn -> inside is negative offset
  o = sm(sm(o, 8), 8);
  for (let i = 0; i < N; i++) o[i] = clamp(o[i], -lim, lim);
  return o;
}
function lineCurvature(t) {
  const { P, R, N, line } = t, k = new Float32Array(N), pts = [];
  for (let i = 0; i < N; i++) pts.push([P[i].x + R[i].x * line[i], P[i].z + R[i].z * line[i]]);
  for (let i = 0; i < N; i++) {
    const a = pts[(i - 3 + N) % N], b = pts[i], c = pts[(i + 3) % N];
    const ab = Math.hypot(b[0] - a[0], b[1] - a[1]), bc = Math.hypot(c[0] - b[0], c[1] - b[1]), ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
    const area2 = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    k[i] = ab * bc * ca > 1e-6 ? 2 * area2 / (ab * bc * ca) : 0;   // circumcircle curvature
  }
  // light smoothing
  const s = new Float32Array(N);
  for (let i = 0; i < N; i++) s[i] = (k[(i - 1 + N) % N] + 2 * k[i] + k[(i + 1) % N]) / 4;
  return s;
}
// perf: { mu, kd, vTop, brake, accel(v) } -> target speed (m/s) at every sample along the racing line
export function speedProfile(t, perf) {
  const { N, lineK } = t, v = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const den = lineK[i] - perf.mu * perf.kd;
    v[i] = den <= 0 ? perf.vTop : Math.min(perf.vTop, Math.sqrt(perf.mu * 9.81 / den));
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let i = N - 1; i >= 0; i--) { const j = (i + 1) % N; v[i] = Math.min(v[i], Math.sqrt(v[j] * v[j] + 2 * perf.brake * SEG)); }
    for (let i = 0; i < N; i++) { const j = (i - 1 + N) % N; v[i] = Math.min(v[i], Math.sqrt(v[j] * v[j] + 2 * Math.max(0.3, perf.accel(v[j])) * SEG)); }
  }
  return v;
}
export function lapTimeFromProfile(t, v) { let s = 0; for (let i = 0; i < t.N; i++) s += SEG / Math.max(v[i], 1); return s; }
