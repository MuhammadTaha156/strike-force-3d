// Port Velocity: the open city of the STORY missions and FREE ROAM.
// 6 x 6 blocks of 90 m, 14 m streets with two lanes each way (right-hand traffic), 4 m sidewalks,
// traffic lights at the 4-way crossings, street lamps, a park, a harbour and mission landmarks.
// Static geometry is merged per material, and the car physics uses simple box / circle colliders.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { getSet, pbr, TX, foliageTexture, loadTexture } from './assets.js';
import { mulberry32, clamp } from './util.js';
import { instanced, broadleaf } from './world.js';
import { SPEC } from './car.js';

export const GRID = 7, BLOCK = 90, RHW = 7, WALK = 4, ORG = -270, CURB = 0.15;
export const L = i => ORG + i * BLOCK;                        // x (or z) of street line i
export const SEA_X = 300;                                     // harbour quay edge in the east
const EDGE = L(GRID - 1) + RHW;                               // 277: outer edge of the outer streets
export const headingOf = (dx, dz) => Math.atan2(-dx, -dz);   // car heading for a travel direction
const UP = new THREE.Vector3(0, 1, 0);
const SPECIAL = { '0,5': 'garage', '1,1': 'gas', '5,0': 'police', '1,4': 'parking', '4,1': 'park', '4,4': 'stadium', '0,2': 'market', '2,5': 'station', '3,2': 'hotel' };
const district = (bx, bz) => (bx >= 2 && bx <= 3 && bz >= 2 && bz <= 3 ? 'downtown' : bx >= 1 && bx <= 4 && bz >= 1 && bz <= 4 ? 'mid' : 'outer');

// Named places used by missions and jobs. x, z: where the car has to be; h: heading when parked there.
export const LOC = {
  GARAGE: { name: "Max's Garage", x: -225, z: 210, h: 0, r: 6, color: '#ffcf3f' },
  GAS: { name: 'Gas Station', x: -150, z: -154, h: Math.PI / 2, r: 5, color: '#ff8a2a' },
  POLICE: { name: 'Police Station', x: 225, z: -200, h: Math.PI, r: 7, color: '#3a7bff' },
  PARKING: { name: 'City Parking', x: -135, z: 104, h: Math.PI, r: 6, color: '#35ff6a' },
  HOTEL: { name: 'Grand Hotel', x: 4.6, z: -45, h: 0, r: 5, color: '#c890ff' },
  VIP_BAY: { name: 'VIP Bay', x: 16, z: -45, h: -Math.PI / 2, r: 1.4, color: '#35ff6a' },
  STADIUM: { name: 'Stadium', x: 135, z: 94.6, h: -Math.PI / 2, r: 6, color: '#ff3b6b' },
  MARKET: { name: 'Market', x: -184.6, z: -45, h: Math.PI, r: 6, color: '#35a8ff' },
  STATION: { name: 'Central Station', x: -45, z: 184.6, h: -Math.PI / 2, r: 6, color: '#35a8ff' },
  HARBOR: { name: 'Harbor Office', x: 281.5, z: 51, h: Math.PI, r: 6, color: '#35a8ff' },
  DOCKS: { name: 'The Docks', x: 281.5, z: -140, h: 0, r: 7, color: '#ff3b30' },
  PARK: { name: 'City Park', x: 135, z: -94.6, h: Math.PI / 2, r: 6, color: '#35ff6a' },
};

// ---------------------------------------------------------------- colliders (spatial hash of boxes and circles)
const CELL = 40, EMPTY = [];
class Colliders {
  constructor() { this.cells = new Map(); this.boxes = []; }
  key(i, j) { return (i + 500) * 1000 + j + 500; }
  add(o, x0, z0, x1, z1) {   // registered with a 3 m margin, so one cell lookup per car is enough
    for (let i = Math.floor((x0 - 3) / CELL); i <= Math.floor((x1 + 3) / CELL); i++) for (let j = Math.floor((z0 - 3) / CELL); j <= Math.floor((z1 + 3) / CELL); j++) {
      const k = this.key(i, j); if (!this.cells.has(k)) this.cells.set(k, []); this.cells.get(k).push(o);
    }
    return o;
  }
  box(x0, z0, x1, z1, solid = true) { const b = { x0, z0, x1, z1, solid }; this.boxes.push(b); return this.add(b, x0, z0, x1, z1); }
  circle(x, z, r) { return this.add({ x, z, r, circle: true }, x - r, z - r, x + r, z + r); }
  near(x, z) { return this.cells.get(this.key(Math.floor(x / CELL), Math.floor(z / CELL))) || EMPTY; }
  collide(c) {
    c.contact = 0; c.scrape = 0;
    for (const o of this.near(c.pos.x, c.pos.y)) (o.circle ? hitCircle : hitBox)(c, o);
  }
  // inside a building (used for the camera and for line of sight)
  blocked(x, z, pad = 0) {
    for (const o of this.near(x, z)) {
      if (o.circle) { if ((x - o.x) ** 2 + (z - o.z) ** 2 < (o.r + pad) ** 2) return true; }
      else if (o.solid && x > o.x0 - pad && x < o.x1 + pad && z > o.z0 - pad && z < o.z1 + pad) return true;
    }
    return false;
  }
}
// push the car out along n by depth and apply a bounce + friction impulse at the contact point (as Car.walls)
function respond(c, nx, nz, px, pz, depth) {
  const S = SPEC;
  c.pos.x += nx * depth; c.pos.y += nz * depth;
  const qx = px - c.pos.x, qz = pz - c.pos.y;
  const vcx = c.vel.x + c.omega * qz, vcz = c.vel.y - c.omega * qx, vn = vcx * nx + vcz * nz;
  if (vn >= 0) return;
  const rn = qz * nx - qx * nz, j = -(1 + 0.15) * vn / (1 / S.mass + rn * rn / S.inertia);
  c.vel.x += nx * j / S.mass; c.vel.y += nz * j / S.mass; c.omega += rn * j / S.inertia;
  const tx = -nz, tz = nx, vt = vcx * tx + vcz * tz, rt = qz * tx - qx * tz;
  const jt = clamp(-vt / (1 / S.mass + rt * rt / S.inertia), -0.32 * j, 0.32 * j);
  c.vel.x += tx * jt / S.mass; c.vel.y += tz * jt / S.mass; c.omega += rt * jt / S.inertia;
  c.contact = Math.max(c.contact, -vn); c.scrape = Math.max(c.scrape, Math.abs(vt)); c.impact = Math.max(c.impact, -vn);
}
const _P = [[0, 0], [0, 0], [0, 0], [0, 0]], _B = [[0, 0], [0, 0], [0, 0], [0, 0]];
function hitBox(c, b) {
  const x = c.pos.x, z = c.pos.y;
  if (x < b.x0 - 2.6 || x > b.x1 + 2.6 || z < b.z0 - 2.6 || z > b.z1 + 2.6) return;
  const fx = c.fwdX, fz = c.fwdZ, rx = -fz, rz = fx, W = SPEC.halfW, H = SPEC.halfL;
  [[1, 1], [-1, 1], [1, -1], [-1, -1]].forEach(([a, q], k) => { _P[k][0] = x + rx * W * a + fx * H * q; _P[k][1] = z + rz * W * a + fz * H * q; });
  _B[0][0] = b.x0; _B[0][1] = b.z0; _B[1][0] = b.x1; _B[1][1] = b.z0; _B[2][0] = b.x1; _B[2][1] = b.z1; _B[3][0] = b.x0; _B[3][1] = b.z1;
  let minO = Infinity, nx = 0, nz = 0;
  for (const [ax, az] of [[1, 0], [0, 1], [rx, rz], [fx, fz]]) {   // separating axis test
    let a0 = Infinity, a1 = -Infinity, c0 = Infinity, c1 = -Infinity;
    for (const p of _P) { const d = p[0] * ax + p[1] * az; if (d < a0) a0 = d; if (d > a1) a1 = d; }
    for (const p of _B) { const d = p[0] * ax + p[1] * az; if (d < c0) c0 = d; if (d > c1) c1 = d; }
    const o = Math.min(a1, c1) - Math.max(a0, c0);
    if (o <= 0) return;
    if (o < minO) { minO = o; nx = ax; nz = az; }
  }
  if (nx * (x - (b.x0 + b.x1) / 2) + nz * (z - (b.z0 + b.z1) / 2) < 0) { nx = -nx; nz = -nz; }
  let px = x - nx * W, pz = z - nz * W, deep = -Infinity;
  for (const p of _P) { const d = Math.min(p[0] - b.x0, b.x1 - p[0], p[1] - b.z0, b.z1 - p[1]); if (d > deep) { deep = d; px = p[0]; pz = p[1]; } }
  for (const p of _B) {
    const dx = p[0] - x, dz = p[1] - z, d = Math.min(W - Math.abs(dx * rx + dz * rz), H - Math.abs(dx * fx + dz * fz));
    if (d > deep) { deep = d; px = p[0]; pz = p[1]; }
  }
  respond(c, nx, nz, px, pz, minO);
}
function hitCircle(c, o) {
  const dx = o.x - c.pos.x, dz = o.z - c.pos.y;
  if (dx * dx + dz * dz > (o.r + 2.6) ** 2) return;
  const fx = c.fwdX, fz = c.fwdZ, rx = -fz, rz = fx, W = SPEC.halfW, H = SPEC.halfL;
  const lx = dx * rx + dz * rz, lz = dx * fx + dz * fz, qx = clamp(lx, -W, W), qz = clamp(lz, -H, H);
  const ex = lx - qx, ez = lz - qz, d = Math.hypot(ex, ez);
  let nlx, nlz, depth;
  if (d > 1e-6) { if (d >= o.r) return; nlx = -ex / d; nlz = -ez / d; depth = o.r - d; }
  else { const px = W - Math.abs(lx), pz = H - Math.abs(lz); if (px < pz) { nlx = -(Math.sign(lx) || 1); nlz = 0; depth = px + o.r; } else { nlx = 0; nlz = -(Math.sign(lz) || 1); depth = pz + o.r; } }
  respond(c, nlx * rx + nlz * fx, nlx * rz + nlz * fz, c.pos.x + qx * rx + qz * fx, c.pos.y + qx * rz + qz * fz, depth);
}

// ---------------------------------------------------------------- geometry helpers
// box walls with UVs in texture tiles (tile metres per repeat) + optional roof
function walls(x0, z0, x1, z1, y0, h, tile, vOff = 0) {
  const c = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]], pos = [], uv = [];
  for (let f = 0; f < 4; f++) {
    const a = c[f], b = c[(f + 1) % 4], len = Math.hypot(b[0] - a[0], b[1] - a[1]), u1 = Math.max(1, Math.round(len / tile)), v1 = Math.max(1, Math.round(h / tile));
    pos.push(a[0], y0, a[1], b[0], y0 + h, b[1], b[0], y0, b[1], a[0], y0, a[1], a[0], y0 + h, a[1], b[0], y0 + h, b[1]);
    uv.push(0, vOff, u1, vOff + v1, u1, vOff, 0, vOff, 0, vOff + v1, u1, vOff + v1);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals(); return g;
}
function flat(x0, z0, x1, z1, y, tile = 4) {   // horizontal quad facing up, world UVs
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([x0, y, z0, x0, y, z1, x1, y, z1, x0, y, z0, x1, y, z1, x1, y, z0], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([x0 / tile, -z0 / tile, x0 / tile, -z1 / tile, x1 / tile, -z1 / tile, x0 / tile, -z0 / tile, x1 / tile, -z1 / tile, x1 / tile, -z0 / tile], 2));
  g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
  return g;
}
// slab (sidewalk / lot): top + curb sides
function slab(x0, z0, x1, z1, h = CURB, tile = 4) { return [flat(x0, z0, x1, z1, h, tile), walls(x0, z0, x1, z1, 0, h, tile)]; }
const signTexture = (() => {
  let tex = null;
  return names => {
    if (tex) return tex;
    const c = document.createElement('canvas'); c.width = 1024; c.height = 512; const g = c.getContext('2d');
    const cols = [['#1c1c1c', '#ffcf3f'], ['#d8231b', '#fff'], ['#123a8c', '#fff'], ['#2a1840', '#e8c8ff'], ['#111', '#ff3b6b'], ['#0a6a3a', '#fff'], ['#20303a', '#9fd8ff'], ['#0b3a5a', '#fff']];
    names.forEach((t, i) => {
      const x = (i % 2) * 512, y = Math.floor(i / 2) * 128, [bg, fg] = cols[i % cols.length];
      g.fillStyle = bg; g.fillRect(x, y, 512, 128); g.strokeStyle = fg; g.lineWidth = 6; g.strokeRect(x + 8, y + 8, 496, 112);
      g.fillStyle = fg; g.font = `900 ${t.length > 12 ? 52 : 70}px Arial, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t, x + 256, y + 68);
    });
    tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4; return tex;
  };
})();
const SIGNS = ["MAX'S GARAGE", 'GAS', 'POLICE', 'GRAND HOTEL', 'STADIUM', 'MARKET', 'CENTRAL STATION', 'HARBOR'];

// ---------------------------------------------------------------- builder
export async function buildCity({ Q, night }) {
  const low = Q.label === 'LOW', rng = mulberry32(4242), group = new THREE.Group(), animated = [], col = new Colliders();
  const names = ['asphalt', 'concrete', 'grass', 'bark', 'facade001', 'facade005', 'facade006'];
  const sets = {}; await Promise.all(names.map(async n => { sets[n] = await getSet(n); }));
  const M4 = (x, y, z, rot, sx = 1, sy = 1, sz = 1) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(UP, rot), new THREE.Vector3(sx, sy, sz));

  // ---- streets: one asphalt plane under everything
  {
    const g = flat(-340, -340, 360, 340, 0, 7);
    const m = pbr(sets.asphalt, { color: night ? 0x9a9a9a : 0xd8d8d8, envMapIntensity: 0.6 });
    const road = new THREE.Mesh(g, m); road.receiveShadow = true; group.add(road);
  }

  // ---- blocks
  const kinds = [[], [], []], roofs = [], conc = [], lot = [], grassTop = [], special = { brick: [], glass: [], dark: [] }, signs = [];
  const sign = (id, x, y, z, rot, w = 9, h = 2.25) => {
    const g = new THREE.PlaneGeometry(w, h), uv = g.attributes.uv, cx = id % 2, cy = 3 - Math.floor(id / 2);
    for (let k = 0; k < uv.count; k++) uv.setXY(k, (cx + uv.getX(k)) / 2, (cy + uv.getY(k)) / 4);
    g.rotateY(rot); g.translate(x, y, z); signs.push(g);
  };
  const building = (x0, z0, x1, z1, h, kind = (rng() * 3) | 0, list = null) => {
    (list || kinds[kind]).push(walls(x0, z0, x1, z1, CURB, h, 9, Math.floor(rng() * 4)));
    roofs.push(flat(x0, z0, x1, z1, CURB + h, 6));
    col.box(x0, z0, x1, z1);
  };
  const blockType = {};
  for (let bx = 0; bx < GRID - 1; bx++) for (let bz = 0; bz < GRID - 1; bz++) {
    const type = SPECIAL[`${bx},${bz}`] || 'normal', dist = district(bx, bz);
    blockType[bx + ',' + bz] = type;
    const x0 = L(bx) + RHW, x1 = L(bx + 1) - RHW, z0 = L(bz) + RHW, z1 = L(bz + 1) - RHW;
    const ix0 = x0 + WALK, ix1 = x1 - WALK, iz0 = z0 + WALK, iz1 = z1 - WALK;
    if (type === 'parking') { conc.push(...slab(x0, z0, x1, z1)); lot.push(flat(ix0, iz0, ix1, iz1, CURB + 0.004, 7)); }
    else if (type === 'park') { conc.push(...slab(x0, z0, x1, z1)); grassTop.push(flat(ix0, iz0, ix1, iz1, CURB + 0.006, 5)); }
    else conc.push(...slab(x0, z0, x1, z1));
    if (type === 'normal') {
      const nx = rng() < 0.35 ? 3 : 2, nz = rng() < 0.3 ? 1 : 2, w = (ix1 - ix0) / nx, d = (iz1 - iz0) / nz;
      for (let a = 0; a < nx; a++) for (let b = 0; b < nz; b++) {
        const h = dist === 'downtown' ? 45 + Math.pow(rng(), 1.3) * 80 : dist === 'mid' ? 16 + rng() * 32 : 8 + rng() * 16;
        building(ix0 + a * w + 0.5, iz0 + b * d + 0.5, ix0 + (a + 1) * w - 0.5, iz0 + (b + 1) * d - 0.5, h);
      }
    } else if (type === 'garage') {
      building(-251, 225, -195, 259, 9, 0, special.brick);
      sign(0, -225, CURB + 7.4, 224.9, Math.PI, 14, 3.4);
      special.dark.push(new THREE.PlaneGeometry(12, 5.5).rotateY(Math.PI).translate(-225, CURB + 2.75, 224.8));   // garage door
      building(-259, 191, -253, 259, 6, 2);                                                          // side shed
    } else if (type === 'gas') {
      building(-138, -129, -102, -102, 5.5, 2);
      sign(1, -120, CURB + 4.6, -129.1, Math.PI, 8, 1.8);
      // canopy on 4 pillars, two pump islands
      roofs.push(flat(-167, -167, -133, -141, CURB + 5.6, 6));
      special.dark.push(walls(-167, -167, -133, -141, CURB + 5.2, 0.4, 6));
      for (const [px, pz] of [[-165, -165], [-135, -165], [-165, -143], [-135, -143]]) { special.dark.push(walls(px - 0.25, pz - 0.25, px + 0.25, pz + 0.25, CURB, 5.2, 4)); col.circle(px, pz, 0.4); }
      for (const px of [-158.5, -141.5]) { special.brick.push(walls(px - 0.6, -159, px + 0.6, -149, CURB, 1.5, 2)); roofs.push(flat(px - 0.6, -159, px + 0.6, -149, CURB + 1.5, 2)); col.box(px - 0.6, -159, px + 0.6, -149); }
      special.dark.push(walls(-171.3, -171.3, -170.7, -170.7, CURB, 7, 4)); sign(1, -171, CURB + 8, -171, Math.PI / 4, 4.5, 1.6);
    } else if (type === 'police') {
      building(195, -255, 255, -219, 14, 0);
      sign(2, 225, CURB + 11, -218.9, 0, 12, 2.6);
    } else if (type === 'hotel') {
      building(26, -79, 79, -11, 96, 2);
      sign(3, 25.9, CURB + 12, -45, -Math.PI / 2, 14, 3.2);
    } else if (type === 'stadium') {
      const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, R = 27, H = 22;
      const wall = new THREE.CylinderGeometry(R, R, H, 40, 1, true).translate(cx, CURB + H / 2, cz);
      const uv = wall.attributes.uv; for (let k = 0; k < uv.count; k++) uv.setXY(k, uv.getX(k) * 18, uv.getY(k) * 3);
      special.glass.push(wall); roofs.push(new THREE.RingGeometry(R * 0.55, R, 40).rotateX(-Math.PI / 2).translate(cx, CURB + H, cz));
      col.circle(cx, cz, R + 0.3);
      sign(4, cx, CURB + H + 2.4, cz - R - 0.4, Math.PI, 16, 4);
    } else if (type === 'market') {
      for (let k = 0; k < 3; k++) building(ix0 + 0.5, iz0 + k * 22.6 + 0.5, ix1 - 0.5, iz0 + (k + 1) * 22.6 - 0.5, 6 + rng() * 3, 1);
      sign(5, x1 - WALK - 0.1, CURB + 8.2, -45, Math.PI / 2, 11, 2.6);
    } else if (type === 'station') {
      building(-79, 205, -11, 258, 12, 1, special.glass);
      sign(6, -45, CURB + 9.5, 204.9, Math.PI, 18, 3);
    } else if (type === 'park') {
      const pond = new THREE.Mesh(new THREE.CircleGeometry(9, 32).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x1d4652, roughness: 0.08, metalness: 0.1, envMapIntensity: 1.2 }));
      pond.position.set(150, CURB + 0.03, -150); group.add(pond);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(9.2, 0.35, 6, 32).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x8a8a84, roughness: 0.9 }));
      rim.position.set(150, CURB + 0.1, -150); group.add(rim);
      col.circle(150, -150, 9.6);
    }
  }
  // ---- outer ring: sidewalk, a row of buildings behind the boundary, the harbour quay in the east
  conc.push(...slab(-300, -300, 300, -EDGE), ...slab(-300, EDGE, 300, 300), ...slab(-300, -EDGE, -EDGE, EDGE), ...slab(EDGE, -EDGE, SEA_X, EDGE));
  for (let x = -300; x < 300; x += 30) {
    if (rng() < 0.12) continue;
    const h = 10 + rng() * 22; kinds[(rng() * 3) | 0].push(walls(x + 0.5, -312, x + 29.5, -282, CURB, h, 9)); roofs.push(flat(x + 0.5, -312, x + 29.5, -282, CURB + h));
    const h2 = 10 + rng() * 22; kinds[(rng() * 3) | 0].push(walls(x + 0.5, 282, x + 29.5, 312, CURB, h2, 9)); roofs.push(flat(x + 0.5, 282, x + 29.5, 312, CURB + h2));
  }
  for (let z = -282; z < 282; z += 30) { const h = 10 + rng() * 22; kinds[(rng() * 3) | 0].push(walls(-312, z + 0.5, -282, z + 29.5, CURB, h, 9)); roofs.push(flat(-312, z + 0.5, -282, z + 29.5, CURB + h)); }
  col.box(-320, -330, -EDGE - WALK, 330); col.box(-330, -320, 330, -EDGE - WALK); col.box(-330, EDGE + WALK, 330, 320); col.box(SEA_X, -330, 320, 330, false);
  // harbour: containers at the docks, the harbour office, quay railing and the sea
  {
    const cols = [0xb8412c, 0x2c6cb8, 0x2f8a4a, 0xc89a2a, 0x7a3a8a], boxes = [], cc = [];
    for (let k = 0; k < 10; k++) {
      const z = -200 + k * 7.2, x = 286 + (k % 2) * 6.2;
      if (z > -150 && z < -128) continue;   // keep the dock spot free
      for (let lv = 0; lv < 1 + (k % 3 === 0 ? 1 : 0); lv++) { boxes.push(M4(x + 2.9, CURB + 1.3 + lv * 2.6, z, 0, 5.8, 2.6, 2.5)); cc.push(new THREE.Color(cols[(k + lv) % cols.length])); }
      col.box(x, z - 1.25, x + 5.8, z + 1.25);
    }
    group.add(instanced(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0.4 }), boxes, { cast: !low, colors: cc }));
    building(286, 40, 298, 62, 7, 0);
    sign(7, 285.9, CURB + 5.2, 51, -Math.PI / 2, 9, 2.2);
    const posts = [];
    for (let z = -278; z <= 278; z += 2.5) posts.push(M4(SEA_X - 0.3, CURB + 0.5, z, 0));
    group.add(instanced(new THREE.BoxGeometry(0.08, 1, 0.08), new THREE.MeshStandardMaterial({ color: 0xd8dde2, metalness: 0.7, roughness: 0.4 }), posts, {}));
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.08, 556).translate(SEA_X - 0.3, CURB + 1.02, 0), new THREE.MeshStandardMaterial({ color: 0xd8dde2, metalness: 0.7, roughness: 0.4 }));
    group.add(rail);
    const wn = await loadTexture('tex/waternormals.jpg', false);
    if (wn) { wn.wrapS = wn.wrapT = THREE.RepeatWrapping; wn.repeat.set(40, 60); }
    const sea = new THREE.Mesh(new THREE.PlaneGeometry(500, 900).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x0e3440, roughness: 0.06, metalness: 0.1, normalMap: wn, normalScale: new THREE.Vector2(0.35, 0.35), envMapIntensity: 1.3 }));
    sea.position.set(SEA_X + 250, -1.4, 0); sea.receiveShadow = true; group.add(sea);
    conc.push(walls(SEA_X, -300, SEA_X + 0.01, 300, -1.5, 1.65, 4));
    if (wn) animated.push(dt => { wn.offset.x += dt * 0.004; wn.offset.y += dt * 0.0025; });
  }

  // ---- merge static geometry per material
  const add = (geos, mat, cast = true) => { if (!geos.length) return; const m = new THREE.Mesh(mergeGeometries(geos.map(g => (g.index ? g.toNonIndexed() : g))), mat); m.castShadow = cast; m.receiveShadow = true; group.add(m); };
  const concMat = pbr(sets.concrete, { color: 0xb8b4ac }); concMat.side = THREE.DoubleSide;
  add(conc, concMat, false);
  add(lot, pbr(sets.asphalt, { color: 0xc8c8c8 }), false);
  add(grassTop, pbr(sets.grass, { color: 0xe8f0d0 }), false);
  [sets.facade001, sets.facade005, sets.facade006].forEach((set, k) => {
    let mat;
    if (night) { const f = TX.nightFacade(k); mat = new THREE.MeshStandardMaterial({ map: f.map, emissive: 0xffffff, emissiveMap: f.emissive, emissiveIntensity: 1.3, roughness: 0.6, metalness: 0.2 }); }
    else mat = pbr(set);
    add(kinds[k], mat);
  });
  add(roofs, new THREE.MeshStandardMaterial({ color: night ? 0x1c1d22 : 0x5a5853, roughness: 0.9, side: THREE.DoubleSide }));
  add(special.brick, pbr(sets.concrete, { color: 0xa0664a }));
  add(special.glass, night ? new THREE.MeshStandardMaterial({ map: TX.nightFacade(1).map, emissive: 0xffffff, emissiveMap: TX.nightFacade(1).emissive, emissiveIntensity: 1.2, roughness: 0.4 }) : pbr(sets.facade005, { color: 0xd8e4ee }));
  add(special.dark, new THREE.MeshStandardMaterial({ color: 0x2a2c30, roughness: 0.6, metalness: 0.4, side: THREE.DoubleSide }));
  if (signs.length) {
    const st = signTexture(SIGNS);
    const m = new THREE.Mesh(mergeGeometries(signs), new THREE.MeshStandardMaterial({ map: st, emissive: 0xffffff, emissiveMap: st, emissiveIntensity: night ? 0.9 : 0.12, roughness: 0.5, side: THREE.DoubleSide }));
    group.add(m);
  }

  // ---- road markings (instanced quads): centre lines, lane dashes, stop lines, zebra crossings, parking bays
  const white = [], yellow = [];
  const quad = (list, x, z, sx, sz, y = 0.012) => list.push(M4(x, y, z, 0, sx, 1, sz));
  for (let i = 0; i < GRID; i++) for (let j = 0; j < GRID - 1; j++) {
    const a = L(j) + RHW + 3.2, b = L(j + 1) - RHW - 3.2, mid = (a + b) / 2, len = b - a, c = L(i);
    for (const s of [-0.17, 0.17]) { quad(yellow, mid, c + s, len, 0.12); quad(yellow, c + s, mid, 0.12, len); }
    for (const s of [-3.5, 3.5]) for (let t = a + 2; t < b - 2; t += 9) { quad(white, t + 1.5, c + s, 3, 0.13); quad(white, c + s, t + 1.5, 0.13, 3); }
    // stop lines on the approach side (right half of the road for the arriving direction)
    quad(white, b + 0.2, c + RHW / 2, 0.45, RHW); quad(white, a - 0.2, c - RHW / 2, 0.45, RHW);       // roads along x
    quad(white, c - RHW / 2, b + 0.2, RHW, 0.45); quad(white, c + RHW / 2, a - 0.2, RHW, 0.45);       // roads along z
  }
  for (let i = 1; i < GRID - 1; i++) for (let j = 1; j < GRID - 1; j++) {
    const nx = L(i), nz = L(j);
    for (let k = 0; k < 12; k++) {
      const o = -6.05 + k * 1.1;
      quad(white, nx - RHW - 1.6, nz + o, 2.4, 0.5); quad(white, nx + RHW + 1.6, nz + o, 2.4, 0.5);
      quad(white, nx + o, nz - RHW - 1.6, 0.5, 2.4); quad(white, nx + o, nz + RHW + 1.6, 0.5, 2.4);
    }
  }
  { // parking bays: two rows facing each other across an aisle
    const x0 = L(1) + RHW + WALK, y = CURB + 0.014;
    for (let k = 0; k <= 12; k++) { const x = x0 + 3 + k * 2.9; quad(white, x, 120.75, 0.12, 5.5, y); quad(white, x, 150.25, 0.12, 5.5, y); }
    quad(white, x0 + 3 + 6 * 2.9, 118, 34.8, 0.12, y); quad(white, x0 + 3 + 6 * 2.9, 153, 34.8, 0.12, y);
  }
  const markMat = c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.65, polygonOffset: true, polygonOffsetFactor: -2 });
  const plane = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  for (const [list, c] of [[white, 0xf0f0ea], [yellow, 0xf2c21a]]) { const im = instanced(plane, markMat(c), list, { receive: true }); group.add(im); }

  // ---- street lamps (simple modern poles) along all streets, alternating sides
  const lampSpots = [], lampHeads = [];
  for (let i = 0; i < GRID; i++) for (let j = 0; j < GRID - 1; j++) {
    for (let k = 0; k < 3; k++) {
      const t = L(j) + 22 + k * 23, s = (i + j + k) % 2 ? 1 : -1, c = L(i), off = s * (RHW + 1.1);
      lampSpots.push({ x: t, z: c + off, rot: s > 0 ? 0 : Math.PI });            // street along x: pole on the z side
      lampSpots.push({ x: c + off, z: t, rot: s > 0 ? Math.PI / 2 : -Math.PI / 2 }); // street along z
    }
  }
  {
    const pole = new THREE.CylinderGeometry(0.08, 0.12, 8, 6, 1, true).translate(0, 4, 0), arm = new THREE.BoxGeometry(0.1, 0.1, 2.4).translate(0, 7.9, -1.1);
    const head = new THREE.BoxGeometry(0.4, 0.16, 0.9).translate(0, 7.8, -2.3);
    const geo = mergeGeometries([pole.toNonIndexed(), arm.toNonIndexed()]);
    const list = lampSpots.map(p => M4(p.x, CURB, p.z, p.rot));
    group.add(instanced(geo, new THREE.MeshStandardMaterial({ color: 0x3a3d42, metalness: 0.6, roughness: 0.5 }), list, { cast: !low }));
    group.add(instanced(head, new THREE.MeshStandardMaterial({ color: 0x2a2c30, emissive: night ? 0xffe6c0 : 0x000000, emissiveIntensity: 1.5 }), list, {}));
    for (const p of lampSpots) { const dx = -Math.sin(p.rot) * 2.3, dz = -Math.cos(p.rot) * 2.3; lampHeads.push(p.x + dx, CURB + 7.6, p.z + dz); }
  }
  if (night) {
    const gp = new THREE.BufferGeometry(); gp.setAttribute('position', new THREE.Float32BufferAttribute(lampHeads, 3));
    group.add(new THREE.Points(gp, new THREE.PointsMaterial({ map: TX.glow(), size: 3.2, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, color: 0xffe2b8 })));
    const pools = [];
    for (let k = 0; k < lampHeads.length; k += 3) pools.push(M4(lampHeads[k], 0.03, lampHeads[k + 2], 0, 17, 1, 17));
    group.add(instanced(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: TX.pool(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -6, color: 0xffe0b0 }), pools, { receive: false }));
  }

  // ---- traffic lights at the 4-way crossings: one signal per approach on the far right corner
  const lit = new Set(), off = new Float32Array(GRID * GRID), heads = [], lampM = [], lampInfo = [];
  for (let i = 1; i < GRID - 1; i++) for (let j = 1; j < GRID - 1; j++) {
    const id = i + j * GRID; lit.add(id); off[id] = rng() * 24;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {     // direction of the arriving traffic
      const rx = -dz, rz = dx, px = L(i) + dx * (RHW + 1.6) + rx * (RHW + 1.6), pz = L(j) + dz * (RHW + 1.6) + rz * (RHW + 1.6);
      const rot = headingOf(-dx, -dz) + Math.PI;                          // face the arriving drivers
      heads.push(M4(px, CURB, pz, rot));
      for (let k = 0; k < 3; k++) {
        const fx = -dx * 0.2, fz = -dz * 0.2;
        lampM.push(new THREE.Matrix4().compose(new THREE.Vector3(px + fx, CURB + 4.35 - k * 0.33, pz + fz), new THREE.Quaternion().setFromAxisAngle(UP, Math.atan2(-dx, -dz)), new THREE.Vector3(1, 1, 1)));
        lampInfo.push({ id, axis: dx ? 'x' : 'z', k, x: px + fx, y: CURB + 4.35 - k * 0.33, z: pz + fz });
      }
    }
  }
  const tlGeo = mergeGeometries([new THREE.CylinderGeometry(0.1, 0.12, 4.9, 6, 1, true).translate(0, 2.45, 0).toNonIndexed(), new THREE.BoxGeometry(0.42, 1.15, 0.34).translate(0, 4.02, 0).toNonIndexed()]);
  group.add(instanced(tlGeo, new THREE.MeshStandardMaterial({ color: 0x222428, metalness: 0.5, roughness: 0.5 }), heads, { cast: !low }));
  const lamps = new THREE.InstancedMesh(new THREE.CircleGeometry(0.13, 10), new THREE.MeshBasicMaterial({ toneMapped: false }), lampM.length);
  lampM.forEach((m, k) => { lamps.setMatrixAt(k, m); lamps.setColorAt(k, new THREE.Color(0.05, 0.05, 0.05)); });
  lamps.computeBoundingSphere(); group.add(lamps);
  let tlGlow = null;
  if (night) {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(lampInfo.length * 3), 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(lampInfo.length * 3), 3));
    tlGlow = new THREE.Points(g, new THREE.PointsMaterial({ map: TX.lamp(), size: 1.6, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
    tlGlow.frustumCulled = false; group.add(tlGlow);
  }
  const CYC = 24;
  // 0-9 s: north/south green, 9-11 yellow, 11-12 all red, 12-21 east/west green, 21-23 yellow, 23-24 all red
  const signalAt = (id, axis, t) => {
    if (!lit.has(id)) return 'G';
    const p = ((t + off[id]) % CYC + CYC) % CYC;
    if (axis === 'z') return p < 9 ? 'G' : p < 11 ? 'Y' : 'R';
    return p >= 12 && p < 21 ? 'G' : p >= 21 && p < 23 ? 'Y' : 'R';
  };
  const COL = { R: [new THREE.Color(1.6, 0.08, 0.05), 0], Y: [new THREE.Color(1.6, 0.9, 0.05), 1], G: [new THREE.Color(0.1, 1.5, 0.45), 2] }, OFF = new THREE.Color(0.06, 0.06, 0.06);
  let lastKey = '', ct = 0;

  // ---- park trees
  {
    const tex = await foliageTexture('leaf_green', low);
    const fm = new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.42, side: THREE.DoubleSide, alphaToCoverage: true, roughness: 0.9 });
    const bm = new THREE.MeshStandardMaterial({ map: sets.bark?.map || null, color: 0x9a8a78, roughness: 1 });
    const geo = broadleaf(mulberry32(9), low ? 22 : 30), list = [], cols = [];
    for (let k = 0, tries = 0; k < (low ? 16 : 26) && tries < 400; tries++) {
      const x = 104 + rng() * 62, z = -166 + rng() * 62;
      if (Math.hypot(x - 150, z + 150) < 13 || list.some(m => Math.hypot(m.elements[12] - x, m.elements[14] - z) < 7)) continue;
      const s = 0.8 + rng() * 0.5; list.push(M4(x, CURB, z, rng() * 6.28, s, s, s)); cols.push(new THREE.Color().setHSL(0.24 + rng() * 0.06, 0.3, 0.6 + rng() * 0.2).lerp(new THREE.Color(1, 1, 1), 0.35));
      col.circle(x, z, 0.45); k++;
    }
    group.add(instanced(geo.crown, fm, list, { cast: Q.treeShadows, colors: cols }), instanced(geo.trunk, bm, list, { cast: Q.treeShadows }));
  }

  // ---- minimap picture (north up, 600 m across)
  const map = document.createElement('canvas'); map.width = map.height = 512;
  {
    const g = map.getContext('2d'), k = 512 / 600, X = x => (x + 300) * k;
    g.fillStyle = '#141619'; g.fillRect(0, 0, 512, 512);
    g.fillStyle = '#6d737b'; g.fillRect(X(-EDGE), X(-EDGE), (2 * EDGE) * k, (2 * EDGE) * k);
    g.fillStyle = '#1f4f73'; g.fillRect(X(SEA_X), 0, 512, 512);
    g.fillStyle = '#3c4046'; g.fillRect(X(EDGE), X(-EDGE), (SEA_X - EDGE) * k, 2 * EDGE * k);
    const tint = { garage: '#6a5a2a', gas: '#6a452a', police: '#2a3a6a', parking: '#3a4a3a', park: '#2f6b3a', stadium: '#6a2a3a', market: '#2a4a6a', station: '#2a4a6a', hotel: '#4a2a6a' };
    for (let bx = 0; bx < GRID - 1; bx++) for (let bz = 0; bz < GRID - 1; bz++) {
      const t = blockType[bx + ',' + bz];
      g.fillStyle = tint[t] || '#30343a'; g.fillRect(X(L(bx) + RHW), X(L(bz) + RHW), (BLOCK - 2 * RHW) * k, (BLOCK - 2 * RHW) * k);
    }
  }

  // ---- navigation on the street grid
  const nodePos = id => [L(id % GRID), L(Math.floor(id / GRID))];
  const nearestNode = (x, z) => clamp(Math.round((x - ORG) / BLOCK), 0, GRID - 1) + clamp(Math.round((z - ORG) / BLOCK), 0, GRID - 1) * GRID;
  const neighbors = id => { const i = id % GRID, j = Math.floor(id / GRID), n = []; if (i > 0) n.push(id - 1); if (i < GRID - 1) n.push(id + 1); if (j > 0) n.push(id - GRID); if (j < GRID - 1) n.push(id + GRID); return n; };
  const bfs = (a, b) => {
    if (a === b) return [a];
    const prev = new Int16Array(GRID * GRID).fill(-1), q = [a]; prev[a] = a;
    while (q.length) { const n = q.shift(); if (n === b) break; for (const m of neighbors(n)) if (prev[m] < 0) { prev[m] = n; q.push(m); } }
    const path = [b]; let n = b; while (n !== a && prev[n] >= 0) { n = prev[n]; path.push(n); }
    return path.reverse();
  };
  // the street node ahead of a car (so routes do not start with a U-turn when possible)
  const nodeAhead = (x, z, fx, fz) => {
    const gi = (x - ORG) / BLOCK, gj = (z - ORG) / BLOCK, i = clamp(Math.round(gi), 0, GRID - 1), j = clamp(Math.round(gj), 0, GRID - 1);
    const onX = Math.abs(z - L(j)) < RHW + 3, onZ = Math.abs(x - L(i)) < RHW + 3;
    if (onX && !onZ && Math.abs(fx) > 0.3) return clamp(fx > 0 ? Math.ceil(gi) : Math.floor(gi), 0, GRID - 1) + j * GRID;
    if (onZ && !onX && Math.abs(fz) > 0.3) return i + clamp(fz > 0 ? Math.ceil(gj) : Math.floor(gj), 0, GRID - 1) * GRID;
    return i + j * GRID;
  };
  // driving route: street nodes from the car to the target, offset to the right-hand side of the road
  const route = (x, z, fx, fz, tx, tz, side = 3.2) => {
    const ids = bfs(nodeAhead(x, z, fx, fz), nearestNode(tx, tz)), pts = [];
    for (let k = 0; k < ids.length; k++) {
      const [px, pz] = nodePos(ids[k]);
      let ox = 0, oz = 0;
      const dirs = [];
      if (k > 0) { const [ax, az] = nodePos(ids[k - 1]); dirs.push([Math.sign(px - ax), Math.sign(pz - az)]); }
      if (k < ids.length - 1) { const [bx2, bz2] = nodePos(ids[k + 1]); dirs.push([Math.sign(bx2 - px), Math.sign(bz2 - pz)]); }
      for (const [dx, dz] of dirs) { ox += -dz * side; oz += dx * side; }
      if (dirs.length === 2 && (dirs[0][0] !== dirs[1][0] || dirs[0][1] !== dirs[1][1])) { ox *= 0.6; oz *= 0.6; } else if (dirs.length === 2) { ox /= 2; oz /= 2; }
      pts.push({ x: px + ox, z: pz + oz });
    }
    pts.push({ x: tx, z: tz });
    return { ids, pts };
  };
  const inBlock = (x, z) => {
    const bx = Math.floor((x - ORG) / BLOCK), bz = Math.floor((z - ORG) / BLOCK);
    if (bx < 0 || bz < 0 || bx > GRID - 2 || bz > GRID - 2) return null;
    const x0 = L(bx) + RHW, x1 = L(bx + 1) - RHW, z0 = L(bz) + RHW, z1 = L(bz + 1) - RHW;
    if (x <= x0 || x >= x1 || z <= z0 || z >= z1) return null;
    return { type: blockType[bx + ',' + bz], edge: Math.min(x - x0, x1 - x, z - z0, z1 - z), inner: x > x0 + WALK && x < x1 - WALK && z > z0 + WALK && z < z1 - WALK };
  };
  const outer = (x, z) => x < -EDGE || z < -EDGE || z > EDGE || x > EDGE;
  const surfaceAt = (x, z) => {
    if (outer(x, z)) { const e = Math.min(Math.abs(x + EDGE), Math.abs(x - EDGE), Math.abs(z + EDGE), Math.abs(z - EDGE)); return e < 0.45 ? 'kerb' : 'concrete'; }
    const b = inBlock(x, z); if (!b) return 'road';
    if (b.edge < 0.45) return 'kerb';
    if (b.inner && b.type === 'park') return 'grass';
    return 'concrete';
  };
  const groundY = (x, z) => (outer(x, z) || inBlock(x, z) ? CURB : 0);
  // curb-side stops for taxi / delivery jobs: outer lane, middle of a street segment
  const spots = [];
  for (let i = 0; i < GRID; i++) for (let j = 0; j < GRID - 1; j++) for (const s of [-1, 1]) {
    const c = L(i), t = (L(j) + L(j + 1)) / 2 + (rng() - 0.5) * 30;
    spots.push({ x: t, z: c + s * 5.4, h: headingOf(s > 0 ? 1 : -1, 0) }, { x: c - s * 5.4, z: t, h: headingOf(0, s > 0 ? 1 : -1) });
  }
  // line of sight between two points (buildings block it)
  const sight = (ax, az, bx, bz) => { const d = Math.hypot(bx - ax, bz - az), n = Math.ceil(d / 8); for (let k = 1; k < n; k++) { const t = k / n; if (col.blocked(ax + (bx - ax) * t, az + (bz - az) * t)) return false; } return true; };

  return {
    group, map, night, LOC, spots, lit, colliders: col, extent: 300,
    collide: c => col.collide(c), blocked: (x, z, p) => col.blocked(x, z, p), sight, surfaceAt, groundY, inBlock,
    nodePos, nearestNode, neighbors, bfs, route, nodeAhead,
    signal: (id, axis) => signalAt(id, axis, ct),
    signalAt,
    update(dt, t) {
      ct = t;
      for (const f of animated) f(dt);
      // traffic light colours (only when a phase changes)
      let key = ''; for (const id of lit) key += signalAt(id, 'x', t) + signalAt(id, 'z', t);
      if (key === lastKey) return; lastKey = key;
      const gp = tlGlow?.geometry.attributes.position, gc = tlGlow?.geometry.attributes.color;
      lampInfo.forEach((l, n) => {
        const s = signalAt(l.id, l.axis, t), on = COL[s][1] === l.k;
        lamps.setColorAt(n, on ? COL[s][0] : OFF);
        if (gp) { gp.setXYZ(n, l.x, on ? l.y : -50, l.z); const c = COL[s][0]; gc.setXYZ(n, c.r * 0.6, c.g * 0.6, c.b * 0.6); }
      });
      lamps.instanceColor.needsUpdate = true;
      if (gp) { gp.needsUpdate = true; gc.needsUpdate = true; }
    },
  };
}
