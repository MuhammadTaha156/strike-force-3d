// Builds the level environment around a track. Everything static is merged or instanced
// so a whole level renders in a few dozen draw calls (important for low-end phones).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { HW, KERB, WALL } from './track.js';
import { getSet, pbr, foliageTexture, TX, loadGltf, loadTexture } from './assets.js';
import { mulberry32, makeNoise, smooth, clamp, lerp } from './util.js';

const UP = new THREE.Vector3(0, 1, 0);
const TILE = { grass: 4.5, sand: 6, snow: 7, concrete: 5 };

// ---------------------------------------------------------------- strip geometry along the track
// profile: [{o, h}] ordered left -> right (lateral offset, height above the road)
function strip(track, profile, { uv = 'track', uTile = 14, vTile = 14, worldTile = 6, color = null, mask = null, yAt = null } = {}) {
  const { P, R, cum, N, length } = track, M = profile.length;
  const pos = new Float32Array((N + 1) * M * 3), uvs = new Float32Array((N + 1) * M * 2);
  const col = color ? new Float32Array((N + 1) * M * 3) : null, idx = [];
  const ul = [0]; for (let j = 1; j < M; j++) ul.push(ul[j - 1] + Math.hypot(profile[j].o - profile[j - 1].o, profile[j].h - profile[j - 1].h));
  for (let k = 0; k <= N; k++) {
    const i = k % N, p = P[i], r = R[i], v = (k === N ? length : cum[i]) / vTile;
    for (let j = 0; j < M; j++) {
      const { o, h } = profile[j], x = p.x + r.x * o, z = p.z + r.z * o, y = (yAt ? yAt(i, o, x, z) : p.y) + h, q = (k * M + j);
      pos[q * 3] = x; pos[q * 3 + 1] = y; pos[q * 3 + 2] = z;
      if (uv === 'world') { uvs[q * 2] = x / worldTile; uvs[q * 2 + 1] = z / worldTile; }
      else if (uv === 'unit') { uvs[q * 2] = j / (M - 1); uvs[q * 2 + 1] = v; }
      else { uvs[q * 2] = ul[j] / uTile; uvs[q * 2 + 1] = v; }
      if (col) { const c = color(i, o); if (Array.isArray(c)) col.set(c, q * 3); else { col[q * 3] = c; col[q * 3 + 1] = c; col[q * 3 + 2] = c; } }
    }
    if (k < N && (!mask || (mask(i) && mask((i + 1) % N)))) {
      for (let j = 0; j < M - 1; j++) { const a = k * M + j, b = a + M; idx.push(a, a + 1, b, a + 1, b + 1, b); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  if (col) g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}
const mirror = prof => prof.map(p => ({ o: -p.o, h: p.h })).reverse();
const both = (track, prof, opts) => mergeGeometries([strip(track, prof, opts), strip(track, mirror(prof), opts)]);

// ---------------------------------------------------------------- ground material (anti-tiling, rock on slopes, beach)
function groundMaterial({ set, rock, sand, rockTile = 11, rockStart = 0.32, rockTint = [1, 1, 1], beach = -1e9, lambert, antiTile, color = 0xffffff, envInt = 0.6 }) {
  const opts = { map: set?.map || null, normalMap: antiTile ? set?.normalMap || null : null, vertexColors: true, color };
  const mat = new THREE.MeshStandardMaterial({ ...opts, roughness: 1, metalness: 0, envMapIntensity: envInt });
  if (!set) return mat;
  const defs = []; if (antiTile) defs.push('ANTI_TILE'); if (rock) defs.push('USE_ROCK'); if (sand && beach > -1e8) defs.push('USE_BEACH');
  mat.defines = Object.fromEntries(defs.map(d => [d, '']));
  mat.customProgramCacheKey = () => 'ground:' + defs.join(',');
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, {
      uNoise: { value: TX.noise() }, uRock: { value: rock?.map || null }, uRockTile: { value: rockTile }, uRockStart: { value: rockStart },
      uRockTint: { value: new THREE.Vector3(...rockTint) }, uSand: { value: sand?.map || null }, uBeach: { value: beach },
    });
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos; varying vec3 vWN;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz; vWN = normalize(mat3(modelMatrix) * objectNormal);');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
varying vec3 vWPos; varying vec3 vWN; uniform sampler2D uNoise; uniform sampler2D uRock; uniform sampler2D uSand;
uniform float uRockTile; uniform float uRockStart; uniform vec3 uRockTint; uniform float uBeach;`)
      .replace('#include <map_fragment>', `
#ifdef USE_MAP
  float nzA = texture2D(uNoise, vWPos.xz * 0.0021).r;
  vec4 tex = texture2D(map, vMapUv);
  #ifdef ANTI_TILE
    vec4 tex2 = texture2D(map, vMapUv * 0.37 + vec2(0.23, 0.61));
    tex = mix(tex, tex2, smoothstep(0.35, 0.65, texture2D(uNoise, vWPos.xz * 0.0137).r));
  #endif
  tex.rgb *= mix(0.74, 1.2, nzA);
  #ifdef USE_ROCK
    float slope = 1.0 - clamp(vWN.y, 0.0, 1.0);
    vec2 ruv = (abs(vWN.x) > abs(vWN.z) ? vWPos.zy : vWPos.xy) / uRockTile;
    vec4 rk = mix(texture2D(uRock, vWPos.xz / uRockTile), texture2D(uRock, ruv), smoothstep(0.3, 0.6, slope));
    tex = mix(tex, rk * vec4(uRockTint, 1.0), smoothstep(uRockStart, uRockStart + 0.12, slope + (nzA - 0.5) * 0.25));
  #endif
  #ifdef USE_BEACH
    vec4 sd = texture2D(uSand, vWPos.xz / 7.0);
    tex = mix(tex, sd, 1.0 - smoothstep(uBeach - 1.0, uBeach + 2.0, vWPos.y + (nzA - 0.5) * 3.0));
  #endif
  diffuseColor *= tex;
#endif`);
  };
  return mat;
}

// ---------------------------------------------------------------- vegetation geometry
function randomInSphere(rng) { let x, y, z; do { x = rng() * 2 - 1; y = rng() * 2 - 1; z = rng() * 2 - 1; } while (x * x + y * y + z * z > 1); return new THREE.Vector3(x, y, z); }
function setNormals(g, fn) { const p = g.attributes.position, n = g.attributes.normal, v = new THREE.Vector3(); for (let i = 0; i < p.count; i++) { fn(v.set(p.getX(i), p.getY(i), p.getZ(i))); n.setXYZ(i, v.x, v.y, v.z); } }
export function broadleaf(rng, cards = 30) {
  const C = new THREE.Vector3(0, 6.2, 0), parts = [];
  for (let i = 0; i < cards; i++) {
    const p = randomInSphere(rng).multiply(new THREE.Vector3(2.5, 2.0, 2.5)).add(C);
    const s = 2.3 + rng() * 1.3, g = new THREE.PlaneGeometry(s, s);
    const dir = p.clone().sub(C).normalize().multiplyScalar(0.6).add(new THREE.Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5)).normalize();
    g.applyQuaternion(new THREE.Quaternion().setFromAxisAngle(dir, rng() * 6.28).multiply(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir)));
    g.translate(p.x, p.y, p.z);
    setNormals(g, v => v.sub(C).add(new THREE.Vector3(0, 1.0, 0)).normalize());
    parts.push(g);
  }
  const crown = mergeGeometries(parts);
  const tp = [new THREE.CylinderGeometry(0.14, 0.32, 6.4, 7, 1, true).translate(0, 3.2, 0)];
  for (let i = 0; i < 4; i++) {
    const b = new THREE.CylinderGeometry(0.05, 0.11, 2.6, 5, 1, true).translate(0, 1.3, 0);
    b.rotateZ(0.7 + rng() * 0.4); b.rotateY(i * 1.57 + rng()); b.translate(0, 3.8 + rng() * 1.4, 0); tp.push(b);
  }
  return { crown, trunk: mergeGeometries(tp) };
}
function conifer(rng) {
  const parts = [];
  for (let t = 0; t < 10; t++) {
    const h = 1.5 + t * 1.0, len = 3.4 * (1 - t / 11) + 0.5, cnt = 9 - (t > 6 ? 2 : 0), w = len * 0.75;
    for (let k = 0; k < cnt; k++) {
      const g = new THREE.PlaneGeometry(len, w); g.rotateX(-Math.PI / 2); g.translate(len / 2, 0, 0);
      g.rotateZ(-(0.22 + rng() * 0.22)); const ang = k / cnt * 6.28 + t * 0.7 + rng() * 0.4; g.rotateY(ang); g.translate(0, h, 0);
      const ox = Math.cos(ang), oz = -Math.sin(ang);
      setNormals(g, v => v.set(ox * 0.7, 1, oz * 0.7).normalize());
      parts.push(g);
    }
  }
  for (const a of [0, Math.PI / 2]) { const g = new THREE.PlaneGeometry(1.3, 2.4); g.rotateY(a); g.translate(0, 11.4, 0); setNormals(g, v => v.set(0, 1, 0)); parts.push(g); }
  return { crown: mergeGeometries(parts), trunk: new THREE.CylinderGeometry(0.1, 0.3, 11.5, 6, 1, true).translate(0, 5.75, 0) };
}
function tuft() {
  const parts = [];
  for (let i = 0; i < 3; i++) { const g = new THREE.PlaneGeometry(1.0, 0.75); g.translate(0, 0.37, 0); g.rotateY(i * Math.PI / 3); setNormals(g, v => v.set(0, 1, 0)); parts.push(g); }
  return mergeGeometries(parts);
}
function rockGeo(seed) {
  const g = new THREE.IcosahedronGeometry(1, 2), p = g.attributes.position, nz = makeNoise(seed);
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i), k = 0.72 + nz.fbm(x * 1.7 + 9, z * 1.7 + y * 2.3, 3) * 0.55; p.setXYZ(i, x * k, y * k * 0.72, z * k); }
  g.computeVertexNormals(); return g;
}
function instancedMesh(geo, mat, list, colors, cast, receive) {
  const im = new THREE.InstancedMesh(geo, mat, Math.max(1, list.length));
  im.count = list.length;
  list.forEach((m, i) => { im.setMatrixAt(i, m); if (colors) im.setColorAt(i, colors[i]); });
  im.castShadow = cast; im.receiveShadow = receive; im.computeBoundingSphere();
  return im;
}
// Large sets (trees, grass, lamps...) are split into spatial chunks, so the renderer can skip the chunks
// that are off screen (and outside the shadow camera) instead of drawing the whole track every frame.
const CHUNK = 320;
export function instanced(geo, mat, list, { cast = false, receive = true, colors = null } = {}) {
  const tris = (geo.index ? geo.index.count : geo.attributes.position.count) / 3;
  if (tris * list.length < 24000) return instancedMesh(geo, mat, list, colors, cast, receive);   // cheap set: one draw call
  const cells = new Map(), p = new THREE.Vector3();
  list.forEach((m, i) => {
    p.setFromMatrixPosition(m);
    const key = Math.floor(p.x / CHUNK) + ',' + Math.floor(p.z / CHUNK);
    if (!cells.has(key)) cells.set(key, { list: [], colors: colors ? [] : null });
    const c = cells.get(key); c.list.push(m); if (colors) c.colors.push(colors[i]);
  });
  const g = new THREE.Group();
  for (const c of cells.values()) g.add(instancedMesh(geo, mat, c.list, c.colors, cast, receive));
  return g;
}

// ---------------------------------------------------------------- main builder
export async function buildWorld({ level, track, Q }) {
  const env = level.env, rng = mulberry32(level.track.seed * 31 + 5), nz = makeNoise(level.track.seed * 3 + 1);
  const low = Q.label === 'LOW', group = new THREE.Group(), animated = [];
  const { P, R, T, N, kappa } = track;
  const night = !!env.night, wet = !!env.wet;
  const waterLevel = env.water ? Math.min(...P.map(p => p.y)) - 2.5 : -1e9;
  const foliage = env.foliage || {};
  // ---- textures for this level (lazy, cached across levels)
  const want = new Set([env.ground, env.shoulder, env.road === 'road' ? 'road' : 'asphalt', 'rock']);
  if (env.barrier === 'jersey' || env.city) want.add('concrete');
  if (env.beach) want.add('sand');
  if (foliage.broad || foliage.pine) want.add('bark');
  if (env.city && !env.city.neon) ['facade001', 'facade005', 'facade006'].forEach(k => want.add(k));
  const sets = {}; await Promise.all([...want].map(async k => { sets[k] = await getSet(k); }));
  const roadSet = sets[env.road === 'road' ? 'road' : 'asphalt'];

  // ---- kerbs only where corners are tight
  const kerbMask = new Uint8Array(N);
  for (let i = 0; i < N; i++) if (Math.abs(kappa[i]) > 1 / 230) for (let k = -7; k <= 7; k++) kerbMask[(i + k + N) % N] = 1;
  const shoulderSurf = env.shoulder === 'concrete' ? 'concrete' : env.shoulder;
  const surface = (off, i) => { const a = Math.abs(off); return a <= HW ? 'road' : a <= HW + KERB && kerbMask[i] ? 'kerb' : shoulderSurf; };

  // ---- road surface with a darker rubbered racing line and dusty edges
  const roadProf = []; for (let j = 0; j <= 12; j++) roadProf.push({ o: -HW + j * (2 * HW / 12), h: 0 });
  const roadGeo = strip(track, roadProf, { uv: 'unit', vTile: 14, color: (i, o) => {
    const dl = (o - track.line[i]) / 1.7; return 1 - 0.13 * Math.exp(-dl * dl) + 0.06 * smooth(HW - 1.4, HW, Math.abs(o)) + (nz.vnoise(i * 0.05, o * 0.3) - 0.5) * 0.07;
  } });
  const roadMat = pbr(roadSet, { vertexColors: true, color: wet ? 0x8c8c8c : 0xe2e2e2, envMapIntensity: wet ? 0.9 : 0.8 });
  if (wet) roadMat.roughness = 0.55;
  const road = new THREE.Mesh(roadGeo, roadMat); road.receiveShadow = true; group.add(road);
  if (env.road !== 'road') {
    const mk = new THREE.Mesh(strip(track, [{ o: -HW, h: 0.005 }, { o: HW, h: 0.005 }], { uv: 'unit', vTile: 24 }),
      new THREE.MeshStandardMaterial({ map: TX.markings(), transparent: true, roughness: 0.6, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
    mk.receiveShadow = true; group.add(mk);
  }
  if (wet) {   // reflective puddles
    const pm = new THREE.MeshStandardMaterial({ color: 0x050608, roughness: 0.06, metalness: 0.0, transparent: true, opacity: 0.85, alphaMap: TX.puddles(), depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, envMapIntensity: night ? 1.0 : 0.6 });
    const pg = strip(track, [{ o: -HW + 0.4, h: 0.006 }, { o: HW - 0.4, h: 0.006 }], { uv: 'unit', vTile: 30 });
    const pu = new THREE.Mesh(pg, pm); pu.receiveShadow = true; group.add(pu);
  }
  // ---- kerbs
  const kerbMat = new THREE.MeshStandardMaterial({ map: TX.kerb(), roughness: wet ? 0.3 : 0.55, polygonOffset: true, polygonOffsetFactor: -1 });
  const kerb = new THREE.Mesh(both(track, [{ o: HW - 0.02, h: 0.012 }, { o: HW + KERB * 0.5, h: 0.05 }, { o: HW + KERB, h: 0.06 }], { uv: 'unit', vTile: 4, mask: i => kerbMask[i] }), kerbMat);
  kerb.receiveShadow = true; group.add(kerb);

  // ---- ground / shoulder material
  const groundSet = sets[env.ground];
  const lambert = low;
  const rockTint = env.ground === 'sand' ? [1.25, 0.95, 0.72] : env.ground === 'snow' ? [0.85, 0.88, 0.92] : [1, 1, 1];
  const gMat = groundMaterial({ set: groundSet, rock: sets.rock, sand: sets.sand, beach: env.beach ? waterLevel + 2.0 : -1e9, rockTint,
    rockStart: env.canyon ? 0.22 : env.ground === 'snow' ? 0.3 : 0.36, lambert, antiTile: Q.antiTile, color: env.ground === 'concrete' ? 0x9a978f : env.ground === 'grass' ? (foliage.dark ? 0xb0b8a0 : 0xf4f0d0) : 0xe0dad0 });
  const sMat = env.shoulder === env.ground ? gMat : groundMaterial({ set: sets[env.shoulder], lambert, antiTile: Q.antiTile, color: 0xe6e0d4 });
  const shTile = TILE[env.shoulder] || 6;
  const shoulderProf = [{ o: HW, h: -0.005 }, { o: HW + 2, h: -0.01 }, { o: WALL - 1, h: -0.02 }, { o: WALL + 0.7, h: -0.03 }];
  const shoulder = new THREE.Mesh(both(track, shoulderProf, { uv: 'world', worldTile: shTile, color: (i, o) => {
    const a = Math.abs(o); return 0.95 - 0.3 * (1 - smooth(WALL - 2.2, WALL, a)) * smooth(WALL - 4, WALL - 2.2, a) - 0.12 * (1 - smooth(HW, HW + 1.2, a)); } }), sMat);
  shoulder.receiveShadow = true; group.add(shoulder);
  group.add(new THREE.Mesh(both(track, [{ o: WALL + 0.7, h: -3 }, { o: WALL + 0.7, h: -0.03 }], { uv: 'track' }), new THREE.MeshBasicMaterial({ color: 0x2a2620, side: THREE.DoubleSide })));

  // ---- barriers
  if (env.barrier === 'jersey') {
    const jm = pbr(sets.concrete, { color: 0xb8b4ac });
    const prof = [{ o: WALL - 0.32, h: 0 }, { o: WALL - 0.2, h: 0.08 }, { o: WALL - 0.08, h: 0.32 }, { o: WALL, h: 1.05 }, { o: WALL + 0.3, h: 1.05 }];
    const j = new THREE.Mesh(both(track, prof, { uv: 'track', uTile: 3, vTile: 3 }), jm);
    jm.side = THREE.DoubleSide; j.castShadow = j.receiveShadow = true; group.add(j);
  } else {
    const steel = new THREE.MeshStandardMaterial({ color: 0xc4c8cc, metalness: 0.85, roughness: 0.32, side: THREE.DoubleSide, envMapIntensity: 1.1 });
    const prof = [{ o: WALL + 0.1, h: 0.44 }, { o: WALL - 0.02, h: 0.52 }, { o: WALL + 0.06, h: 0.6 }, { o: WALL - 0.02, h: 0.68 }, { o: WALL + 0.1, h: 0.76 }];
    const rail = new THREE.Mesh(both(track, prof, { uv: 'track' }), steel); rail.castShadow = true; rail.receiveShadow = true; group.add(rail);
    const postGeo = new THREE.BoxGeometry(0.1, 0.78, 0.12).translate(0, 0.39, 0), posts = [];
    for (let i = 0; i < N; i += 2) for (const s of [1, -1]) {
      const p = P[i], r = R[i]; posts.push(new THREE.Matrix4().compose(new THREE.Vector3(p.x + r.x * (WALL + 0.22) * s, p.y - 0.05, p.z + r.z * (WALL + 0.22) * s),
        new THREE.Quaternion().setFromAxisAngle(UP, Math.atan2(-T[i].x, -T[i].z)), new THREE.Vector3(1, 1, 1)));
    }
    group.add(instanced(postGeo, new THREE.MeshStandardMaterial({ color: 0x6a6e72, metalness: 0.7, roughness: 0.5 }), posts, { cast: !low }));
  }

  // ---- track lights and guidance: an LED strip on both barriers, road studs on the edge lines and
  // chevron boards in tight corners. The outer side turns orange ~30 m before a corner, so the shape
  // of the road can be read from far away, also at night, in rain and in fog.
  const warn = new Float32Array(N), chevSide = new Int8Array(N);
  for (let i = 0; i < N; i++) {
    let best = 0;
    for (let k = -4; k <= 14; k++) { const q = kappa[(i + k + N) % N]; if (Math.abs(q) > Math.abs(best)) best = q; }
    warn[i] = Math.sign(best) * smooth(1 / 330, 1 / 140, Math.abs(best));
  }
  {
    const base = new THREE.Color(env.led ?? 0xcfefff), hot = new THREE.Color(0xff6a1a), tmp = new THREE.Color();
    const colorAt = (i, o) => { const w = Math.sign(o) === Math.sign(warn[i]) ? Math.abs(warn[i]) : 0; tmp.copy(base).lerp(hot, w); return [tmp.r, tmp.g, tmp.b]; };
    const ledProf = env.barrier === 'jersey' ? [{ o: WALL - 0.05, h: 0.76 }, { o: WALL - 0.05, h: 0.93 }] : [{ o: WALL - 0.05, h: 0.58 }, { o: WALL - 0.05, h: 0.73 }];
    const ledTex = TX.ledPulse();
    const led = new THREE.Mesh(both(track, ledProf, { uv: 'unit', vTile: 12, color: colorAt }),
      new THREE.MeshBasicMaterial({ map: ledTex, vertexColors: true, toneMapped: false, side: THREE.DoubleSide }));
    group.add(led);
    animated.push(dt => { ledTex.offset.y -= dt * 1.4; });   // pulses run in the race direction
    // road studs ("cat's eyes") on both edge lines, glowing at night
    const studGeo = new THREE.BoxGeometry(0.2, 0.045, 0.12).translate(0, 0.022, 0), studs = [], studCols = [], glow = [], glowCol = [];
    for (let i = 0; i < N; i += 4) for (const s of [-1, 1]) {
      const o = s * (HW - 0.45), p = P[i], r = R[i], x = p.x + r.x * o, z = p.z + r.z * o;
      studs.push(new THREE.Matrix4().compose(new THREE.Vector3(x, p.y + 0.004, z), new THREE.Quaternion().setFromAxisAngle(UP, Math.atan2(-T[i].x, -T[i].z)), new THREE.Vector3(1, 1, 1)));
      const c = new THREE.Color().fromArray(colorAt(i, o)); studCols.push(c);
      if (night) { glow.push(x, p.y + 0.08, z); glowCol.push(c.r, c.g, c.b); }
    }
    group.add(instanced(studGeo, new THREE.MeshBasicMaterial({ toneMapped: false }), studs, { receive: false, colors: studCols }));
    if (glow.length) {
      const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.Float32BufferAttribute(glow, 3)); gg.setAttribute('color', new THREE.Float32BufferAttribute(glowCol, 3));
      group.add(new THREE.Points(gg, new THREE.PointsMaterial({ map: TX.lamp(), size: 0.9, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false })));
    }
    // chevron boards on the outer side of tight corners, turned towards the approaching cars
    const boards = [], legs = [], top = env.barrier === 'jersey' ? 1.1 : 0.82;
    for (let i = 0; i < N; i += 5) {
      const q = kappa[i]; if (Math.abs(q) < 1 / 115) continue;
      const s = Math.sign(q);                                  // left turn (q > 0): the outside is on the right
      if (env.stands && s > 0 && i > N - 80) continue;
      const p = P[i], r = R[i], t = T[i], off = s * (WALL + 0.32);
      const nx = -t.x * 0.6 - s * r.x * 0.8, nzv = -t.z * 0.6 - s * r.z * 0.8;
      const g = new THREE.PlaneGeometry(1.4, 0.95);
      if (s > 0) { const uv = g.attributes.uv; for (let k = 0; k < uv.count; k++) uv.setX(k, 1 - uv.getX(k)); }   // arrows point into the turn
      g.rotateY(Math.atan2(nx, nzv)); g.translate(p.x + r.x * off, p.y + top + 0.55, p.z + r.z * off); boards.push(g);
      legs.push(new THREE.BoxGeometry(0.07, top + 0.1, 0.07).translate(p.x + r.x * (off + 0.05 * s), p.y + (top + 0.1) / 2 - 0.05, p.z + r.z * (off + 0.05 * s)));
      for (let k = -5; k <= 5; k++) chevSide[(i + k + N) % N] = s;
    }
    if (boards.length) {
      group.add(new THREE.Mesh(mergeGeometries(boards), new THREE.MeshBasicMaterial({ map: TX.chevron(), side: THREE.DoubleSide })));
      const lg = new THREE.Mesh(mergeGeometries(legs), new THREE.MeshStandardMaterial({ color: 0x55585c, roughness: 0.6, metalness: 0.5 })); lg.castShadow = !low; group.add(lg);
    }
  }

  // ---- sponsor boards behind the barriers (one texture atlas, one draw call)
  {
    const boards = [], adH = env.barrier === 'jersey' ? 0.7 : 1.0;
    for (let i = 6; i < N; i += 17) for (const s of [1, -1]) {
      if (rng() < 0.4 || chevSide[i] === s) continue;
      const p = P[i], r = R[i], t = T[i], ad = (rng() * 8) | 0;
      const g = new THREE.PlaneGeometry(6.5, adH);
      const uv = g.attributes.uv; for (let k = 0; k < uv.count; k++) uv.setY(k, (7 - ad + uv.getY(k)) / 8);
      const base = env.barrier === 'jersey' ? 1.15 : 0.92, off = env.barrier === 'jersey' ? WALL + 0.32 : WALL + 0.45;
      g.rotateY(Math.atan2(-r.x * s, -r.z * s)); g.translate(p.x + r.x * off * s, p.y + base + adH / 2, p.z + r.z * off * s);
      boards.push(g);
      if (env.barrier !== 'jersey') {  // two legs
        for (const d of [-2.6, 2.6]) { const leg = new THREE.BoxGeometry(0.08, base + 0.1, 0.08); leg.translate(p.x + r.x * (off + 0.05) * s + t.x * d, p.y + (base + 0.1) / 2 - 0.05, p.z + r.z * (off + 0.05) * s + t.z * d); boards.push(leg); }
      }
    }
    if (boards.length) {
      const adMat = new THREE.MeshStandardMaterial({ map: TX.ads(), roughness: 0.55, side: THREE.DoubleSide, emissive: night ? 0xffffff : 0x000000, emissiveMap: night ? TX.ads() : null, emissiveIntensity: 0.35 });
      const m = new THREE.Mesh(mergeGeometries(boards.map(g => g.index ? g.toNonIndexed() : g)), adMat); m.receiveShadow = true; m.castShadow = !low; group.add(m);
    }
  }

  // ---- start / finish line + gantry with start lights
  const startLights = [];
  {
    const p0 = P[0], t0 = T[0], yaw0 = Math.atan2(-t0.x, -t0.z);
    const line = new THREE.Mesh(new THREE.PlaneGeometry(HW * 2, 1.6), new THREE.MeshStandardMaterial({ map: TX.checker(), roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -4 }));
    line.rotation.order = 'YXZ'; line.rotation.set(-Math.PI / 2, yaw0, 0); line.position.set(p0.x, p0.y + 0.01, p0.z); line.receiveShadow = true; group.add(line);
    const gm = new THREE.MeshStandardMaterial({ color: 0x24262a, metalness: 0.8, roughness: 0.35 });
    const gantry = new THREE.Group(); gantry.position.copy(p0); gantry.rotation.y = yaw0; group.add(gantry);
    for (const s of [-1, 1]) { const pl = new THREE.Mesh(new THREE.BoxGeometry(0.6, 8, 0.6), gm); pl.position.set(s * (WALL + 0.9), 4, 0); pl.castShadow = true; gantry.add(pl); }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(WALL * 2 + 2.4, 1.8, 0.8), gm); beam.position.y = 7.6; beam.castShadow = true; gantry.add(beam);
    const banTex = TX.banner();
    const ban = new THREE.Mesh(new THREE.PlaneGeometry(WALL * 1.6, 1.5), new THREE.MeshStandardMaterial({ map: banTex, emissive: 0xffffff, emissiveMap: banTex, emissiveIntensity: night ? 1.0 : 0.15 }));
    ban.position.set(0, 7.6, -0.41); ban.rotation.y = Math.PI; gantry.add(ban);
    const ban2 = ban.clone(); ban2.position.z = 0.41; ban2.rotation.y = 0; gantry.add(ban2);
    for (let k = 0; k < 5; k++) {   // facing the grid (cars come from +z side of the gantry)
      const m = new THREE.MeshBasicMaterial({ color: 0x220000 });
      const l = new THREE.Mesh(new THREE.CircleGeometry(0.32, 16), m); l.position.set(-2.4 + k * 1.2, 6.2, 0.42); gantry.add(l);
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.9, 0.3), gm); box.position.set(-2.4 + k * 1.2, 6.2, 0.25); gantry.add(box);
      startLights.push(m);
    }
  }

  // ---- terrain
  const size = 3200, seg = Q.terrainSeg, half = size / 2;
  const tg = new THREE.PlaneGeometry(size, size, seg, seg); tg.rotateX(-Math.PI / 2);
  const tp = tg.attributes.position, tuv = tg.attributes.uv, tcol = new Float32Array(tp.count * 3);
  const gTile = TILE[env.ground] || 6, hills = level.track.hills;
  let coast = null;
  if (env.water) { const dir = new THREE.Vector2(1, 0.35).normalize(); let mx = -1e9; for (const p of P) mx = Math.max(mx, p.x * dir.x + p.z * dir.y); coast = { dir, d0: mx + 70 }; }
  const blendFar = env.canyon ? 34 : 90;
  for (let v = 0; v < tp.count; v++) {
    const x = tp.getX(v), z = tp.getZ(v), n = track.nearestGlobal(x, z, 130), far = Math.hypot(x, z);
    let h = (nz.fbm(x * 0.004 + 11, z * 0.004 - 5) - 0.45) * hills * 3.2;
    h += smooth(650, 1500, far) * nz.fbm(x * 0.0025, z * 0.0025, 5) * (env.city ? 60 : env.ground === 'snow' ? 420 : 260);
    if (env.canyon) h += smooth(WALL + 10, WALL + 30, n.dist) * (22 + nz.fbm(x * 0.012, z * 0.012, 4) * 46);
    if (env.dunes) h += (Math.sin(x * 0.018 + nz.fbm(x * 0.01, z * 0.01) * 7) * 0.5 + 0.5) * 7 * smooth(WALL + 10, WALL + 120, n.dist);
    if (env.ground === 'snow') h += smooth(WALL + 30, WALL + 260, n.dist) * nz.fbm(x * 0.006 + 3, z * 0.006, 5) * 90;
    if (coast) h = lerp(h, waterLevel - 14, smooth(coast.d0, coast.d0 + 140, x * coast.dir.x + z * coast.dir.y));
    const base = n.y - 0.45;
    const y = n.dist > 1e5 ? h : lerp(base, Math.max(h, base - 30), smooth(WALL + 6, WALL + blendFar, n.dist));
    tp.setY(v, y); tuv.setXY(v, x / gTile, z / gTile);
    const c = 0.8 + nz.fbm(x * 0.02 + 40, z * 0.02) * 0.34;
    tcol[v * 3] = c; tcol[v * 3 + 1] = c * (0.97 + nz.vnoise(x * 0.05, z * 0.05) * 0.06); tcol[v * 3 + 2] = c * 0.96;
  }
  tg.setAttribute('color', new THREE.BufferAttribute(tcol, 3)); tg.computeVertexNormals();
  const terrain = new THREE.Mesh(tg, gMat); terrain.receiveShadow = true; group.add(terrain);
  const terrainH = (x, z) => {
    const fx = (x + half) / size * seg, fz = (z + half) / size * seg;
    const ix = clamp(Math.floor(fx), 0, seg - 1), iz = clamp(Math.floor(fz), 0, seg - 1), u = fx - ix, w = fz - iz, g = (a, b) => tp.getY(b * (seg + 1) + a);
    return (g(ix, iz) * (1 - u) + g(ix + 1, iz) * u) * (1 - w) + (g(ix, iz + 1) * (1 - u) + g(ix + 1, iz + 1) * u) * w;
  };

  // ---- sea
  if (env.water) {
    const wn = await loadTextureCached('tex/waternormals.jpg');
    const wm = new THREE.MeshStandardMaterial({ color: 0x0e3440, roughness: 0.06, metalness: 0.1, normalMap: wn, normalScale: new THREE.Vector2(0.35, 0.35), envMapIntensity: 1.3 });
    if (wn) wn.repeat.set(90, 90);
    const water = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000).rotateX(-Math.PI / 2), wm); water.position.y = waterLevel; water.receiveShadow = true; group.add(water);
    animated.push(dt => { if (wn) { wn.offset.x += dt * 0.004; wn.offset.y += dt * 0.0025; } });
  }

  // ---- placement helper (random spots near the track, not on it)
  const spot = (minD, maxD, tries = 20) => {
    for (let k = 0; k < tries; k++) {
      const i = (rng() * N) | 0, s = rng() < 0.5 ? -1 : 1, d = minD + Math.pow(rng(), 1.6) * (maxD - minD);
      const x = P[i].x + R[i].x * d * s + (rng() - 0.5) * 8, z = P[i].z + R[i].z * d * s + (rng() - 0.5) * 8;
      if (track.nearestGlobal(x, z, 60).dist < minD) continue;
      if (coast && x * coast.dir.x + z * coast.dir.y > coast.d0 - 20) continue;
      return { x, z, y: terrainH(x, z) };
    }
    return null;
  };
  const M4 = (x, y, z, rotY, s, sy = s) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(UP, rotY), new THREE.Vector3(s, sy, s));

  // ---- trees (real leaf textures on cross cards; 2-3 draw calls for the whole forest)
  const blobs = [];
  const leafMat = (map, test) => new THREE.MeshStandardMaterial({ map, alphaTest: test, side: THREE.DoubleSide, alphaToCoverage: true, roughness: 0.9, metalness: 0, envMapIntensity: 0.9 });
  const barkMat = new THREE.MeshStandardMaterial({ map: sets.bark?.map || null, normalMap: low ? null : sets.bark?.normalMap || null, color: env.snowy ? 0x8a8078 : 0x9a8a78, roughness: 1 });
  if (barkMat.map) { barkMat.map = barkMat.map.clone(); barkMat.map.repeat.set(1, 3); barkMat.map.needsUpdate = true; }
  const treeCast = Q.treeShadows;
  if (foliage.broad) {
    const kind = foliage.leaf === 'autumn' ? 'leaf_autumn' : 'leaf_green';
    const tex = await foliageTexture(kind, low);
    const fm = leafMat(tex, 0.42);
    for (let variant = 0; variant < 2; variant++) {
      const geo = broadleaf(mulberry32(variant * 77 + 1), low ? 22 : 30), list = [], cols = [];
      const n = Math.round(foliage.broad * Q.trees / 2);
      for (let k = 0; k < n; k++) {
        const s = spot(WALL + 6, 420); if (!s) continue;
        if (nz.fbm(s.x * 0.008, s.z * 0.008) < 0.4 && rng() < 0.7) continue;
        const sc = 0.75 + rng() * 0.65; list.push(M4(s.x, s.y - 0.2, s.z, rng() * 6.28, sc, sc * (0.85 + rng() * 0.35)));
        const c = new THREE.Color();
        if (foliage.leaf === 'autumn') c.setHSL(0.02 + rng() * 0.11, 0.5 + rng() * 0.3, 0.55 + rng() * 0.3); else c.setHSL(0.22 + rng() * 0.08, 0.25 + rng() * 0.2, (foliage.dark ? 0.42 : 0.62) + rng() * 0.25);
        cols.push(foliage.leaf === 'autumn' ? c.lerp(new THREE.Color(1, 1, 1), 0.5) : c.lerp(new THREE.Color(1, 1, 1), 0.35));
        if (!treeCast) blobs.push([s.x, s.y, s.z, 7 * sc]);
      }
      group.add(instanced(geo.crown, fm, list, { cast: treeCast, colors: cols }), instanced(geo.trunk, barkMat, list, { cast: treeCast }));
    }
  }
  if (foliage.pine) {
    const tex = await foliageTexture(foliage.snowy ? 'pine_snow' : 'pine', low);
    const fm = leafMat(tex, 0.4);
    const geo = conifer(mulberry32(5)), list = [], cols = [];
    const n = Math.round(foliage.pine * Q.trees);
    for (let k = 0; k < n; k++) {
      const s = spot(WALL + 5, env.ground === 'snow' ? 520 : 420); if (!s) continue;
      if (nz.fbm(s.x * 0.007 + 50, s.z * 0.007) < 0.38 && rng() < 0.7) continue;
      const sc = 0.7 + rng() * 0.75; list.push(M4(s.x, s.y - 0.3, s.z, rng() * 6.28, sc, sc * (0.85 + rng() * 0.4)));
      cols.push(new THREE.Color().setHSL(0.28 + rng() * 0.06, 0.2 + rng() * 0.15, (foliage.dark ? 0.5 : 0.72) + rng() * 0.22));
      if (!treeCast) blobs.push([s.x, s.y, s.z, 5 * sc]);
    }
    group.add(instanced(geo.crown, fm, list, { cast: treeCast, colors: cols }), instanced(geo.trunk, barkMat, list, { cast: treeCast }));
  }
  if (blobs.length) {   // cheap soft shadows under trees when real shadows are off
    const bm = new THREE.MeshBasicMaterial({ map: TX.blob(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
    group.add(instanced(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), bm, blobs.map(([x, y, z, s]) => M4(x, y + 0.08, z, 0, s)), { receive: false }));
  }

  // ---- grass tufts along the verges and in the fields
  if (foliage.grass) {
    const tex = await foliageTexture(foliage.dry ? 'grass_dry' : 'grass', low);
    const gm2 = leafMat(tex, 0.4);
    const list = [], cols = [], n = Math.round(9000 * Q.grass * foliage.grass), geo = tuft();
    for (let k = 0; k < n; k++) {
      const i = (rng() * N) | 0, s = rng() < 0.5 ? -1 : 1;
      const inside = (env.shoulder === 'grass' || foliage.dry) && rng() < 0.45, d = inside ? HW + KERB + 0.6 + rng() * (RUNOFF_IN - 0.6) : WALL + 1 + Math.pow(rng(), 1.5) * 45;
      const along = (rng() - 0.5) * 2;
      const x = P[i].x + R[i].x * d * s + T[i].x * along, z = P[i].z + R[i].z * d * s + T[i].z * along;
      if (!inside && track.nearestGlobal(x, z, 30).dist < WALL + 1) continue;
      const y = inside ? P[i].y - 0.02 : terrainH(x, z);
      const sc = 0.6 + rng() * 0.8; list.push(M4(x, y, z, rng() * 6.28, sc, sc * (0.7 + rng() * 0.6)));
      cols.push(new THREE.Color().setHSL(foliage.dry ? 0.1 : 0.2, 0.25, 0.8 + rng() * 0.2).lerp(new THREE.Color(1, 1, 1), 0.55));
    }
    group.add(instanced(geo, gm2, list, { cast: false, receive: !low, colors: cols }));
  }

  // ---- rocks
  if (env.rocks) {
    const rm = new THREE.MeshStandardMaterial({ map: sets.rock?.map || null, normalMap: low ? null : sets.rock?.normalMap || null, color: env.ground === 'sand' ? 0xd8a888 : env.ground === 'snow' ? 0xcfd4da : 0xbdbdb5, roughness: 0.95 });
    const list = [];
    for (let k = 0; k < env.rocks; k++) {
      const s = spot(WALL + 4, 450); if (!s) continue;
      const sc = 0.6 + Math.pow(rng(), 3) * (env.canyon ? 9 : 6);
      list.push(new THREE.Matrix4().compose(new THREE.Vector3(s.x, s.y - sc * 0.25, s.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rng(), rng() * 6, rng())), new THREE.Vector3(sc, sc, sc)));
    }
    group.add(instanced(rockGeo(level.track.seed), rm, list, { cast: !low }));
  }

  // ---- city blocks (merged per facade type)
  if (env.city) await buildCity(group, track, env, rng, terrainH, sets, low);

  // ---- grandstand on the start straight
  if (env.stands) {
    const from = N - 70, mask = i => (i >= from && i < N - 6);
    const crowd = TX.crowd();
    const sm = new THREE.MeshStandardMaterial({ map: crowd, roughness: 0.9, emissive: night ? 0xffffff : 0, emissiveMap: night ? crowd : null, emissiveIntensity: 0.25 });
    const standProf = [{ o: WALL + 3, h: 0.9 }, { o: WALL + 14, h: 7.5 }];
    const st = new THREE.Mesh(strip(track, standProf, { uv: 'track', uTile: 6, vTile: 12, mask }), sm); st.castShadow = st.receiveShadow = true; group.add(st);
    const cm = new THREE.MeshStandardMaterial({ color: 0x5a5c60, roughness: 0.8, side: THREE.DoubleSide });
    const shell = mergeGeometries([
      strip(track, [{ o: WALL + 3, h: 0 }, { o: WALL + 3, h: 0.9 }], { mask }), strip(track, [{ o: WALL + 14, h: 0 }, { o: WALL + 14, h: 11 }], { mask }),
      strip(track, [{ o: WALL + 1.5, h: 11 }, { o: WALL + 14.5, h: 11.6 }], { mask }),
    ]);
    const sh = new THREE.Mesh(shell, cm); sh.castShadow = sh.receiveShadow = true; group.add(sh);
  }

  // ---- street lamps / floodlights (instanced) + glow and light pools at night
  const glowPts = [], pools = [];
  if (env.lamps) {
    const lamp = await loadGltf('models/street_lamp.glb');
    const list = [], step = env.flood ? 32 : night ? 22 : 28;
    for (let k = 0, i = 9; i < N - 2; i += step, k++) {
      const s = k % 2 ? 1 : -1, p = P[i], r = R[i];
      if (env.stands && i > N - 75) continue;
      const x = p.x + r.x * (WALL + 1.3) * s, z = p.z + r.z * (WALL + 1.3) * s;
      list.push(M4(x, p.y - 0.2, z, Math.atan2(r.x * s, r.z * s) + Math.PI / 2, env.flood ? 2.6 : 1.9));
      glowPts.push(x - r.x * s * (env.flood ? 1.0 : 0.1), p.y + (env.flood ? 9.6 : 7.0), z - r.z * s * (env.flood ? 1.0 : 0.1));
      // the pool follows the slope of the road (a flat quad on a hill cuts into the road and shows a hard edge)
      const po = (env.flood ? HW - 2 : HW - 1) * s, ps = env.flood ? 28 : 21, t = T[i];
      const ax = new THREE.Vector3(r.x, 0, r.z), az = new THREE.Vector3(-t.x, -t.y, -t.z), ay = new THREE.Vector3().crossVectors(az, ax).normalize();
      pools.push(new THREE.Matrix4().makeBasis(ax, ay, az).scale(new THREE.Vector3(ps, 1, ps * 1.45)).setPosition(p.x + r.x * po, p.y + 0.04, p.z + r.z * po));
    }
    if (lamp) {
      lamp.scene.updateMatrixWorld(true);
      lamp.scene.traverse(o => {
        if (!o.isMesh) return;
        const g = o.geometry.clone().applyMatrix4(o.matrixWorld), m = o.material.clone();
        if (night) { m.emissive = new THREE.Color(0x111111); }
        group.add(instanced(g, m, list, { cast: !low }));
      });
    }
  }
  if (night && glowPts.length) {
    const gp = new THREE.BufferGeometry(); gp.setAttribute('position', new THREE.Float32BufferAttribute(glowPts, 3));
    group.add(new THREE.Points(gp, new THREE.PointsMaterial({ map: TX.glow(), size: env.flood ? 7 : 4, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, color: 0xffe2b8, fog: false })));
    const pm = new THREE.MeshBasicMaterial({ map: TX.pool(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -6, color: env.flood ? 0xffffff : 0xffe0b0 });
    group.add(instanced(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), pm, pools, { receive: false }));
  }

  return {
    group, surface, terrainH, startLights, kerbMask,
    update(dt) { for (const f of animated) f(dt); },
  };
}
const RUNOFF_IN = WALL - HW - KERB - 0.4;

const texCache = new Map();
function loadTextureCached(url) { if (!texCache.has(url)) texCache.set(url, loadTexture(url, false)); return texCache.get(url); }

// ---------------------------------------------------------------- city
async function buildCity(group, track, env, rng, terrainH, sets, low) {
  const { P, R, T, N } = track, neon = !!env.city.neon, boxes = [];
  const kinds = neon ? [0, 1, 2] : ['facade001', 'facade005', 'facade006'];
  const walls = kinds.map(() => []), roofs = [], signs = [];
  const TILE_F = 9;
  for (let tries = 0, made = 0; made < env.city.count && tries < 3000; tries++) {
    const i = (rng() * N) | 0, side = rng() < 0.5 ? -1 : 1;
    const w = 14 + rng() * 22, d = 14 + rng() * 22, h = 18 + Math.pow(rng(), 1.5) * 95;
    const dist = WALL + 7 + Math.max(w, d) / 2 + rng() * 45;
    const x = P[i].x + R[i].x * dist * side, z = P[i].z + R[i].z * dist * side, rad = Math.hypot(w, d) / 2;
    if (track.nearestGlobal(x, z, 120).dist < WALL + 5 + rad) continue;
    if (boxes.some(b => Math.hypot(b.x - x, b.z - z) < b.r + rad + 3)) continue;
    boxes.push({ x, z, r: rad });
    const yaw = Math.atan2(-T[i].x, -T[i].z), gy = terrainH(x, z) - 1, k = (rng() * kinds.length) | 0;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const corner = (lx, lz) => [x + lx * cy + lz * sy, z - lx * sy + lz * cy];
    const c = [corner(-w / 2, -d / 2), corner(w / 2, -d / 2), corner(w / 2, d / 2), corner(-w / 2, d / 2)];
    const pos = [], uv = [], vOff = Math.floor(rng() * 4);
    for (let f = 0; f < 4; f++) {
      const a = c[f], b = c[(f + 1) % 4], len = Math.hypot(b[0] - a[0], b[1] - a[1]), u1 = Math.max(1, Math.round(len / TILE_F)), v1 = Math.max(1, Math.round(h / TILE_F));
      pos.push(a[0], gy, a[1], b[0], gy + h, b[1], b[0], gy, b[1], a[0], gy, a[1], a[0], gy + h, a[1], b[0], gy + h, b[1]);
      uv.push(0, vOff, u1, vOff + v1, u1, vOff, 0, vOff, 0, vOff + v1, u1, vOff + v1);
      if (neon && rng() < 0.35 && h > 25) {   // neon sign facing outwards
        const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2, nx = (b[1] - a[1]) / len, nzv = -(b[0] - a[0]) / len;
        signs.push({ x: mx + nx * 0.3, z: mz + nzv * 0.3, y: gy + 8 + rng() * (h - 14), yaw: Math.atan2(nx, nzv), id: (rng() * 8) | 0 });
      }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.computeVertexNormals(); walls[k].push(g);
    const rf = new THREE.BufferGeometry();
    rf.setAttribute('position', new THREE.Float32BufferAttribute([c[0][0], gy + h, c[0][1], c[2][0], gy + h, c[2][1], c[1][0], gy + h, c[1][1], c[0][0], gy + h, c[0][1], c[3][0], gy + h, c[3][1], c[2][0], gy + h, c[2][1]], 3));
    rf.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1], 2)); rf.computeVertexNormals(); roofs.push(rf);
  }
  kinds.forEach((k, idx) => {
    if (!walls[idx].length) return;
    let mat;
    if (neon) { const f = TX.nightFacade(idx); mat = new THREE.MeshStandardMaterial({ map: f.map, emissive: 0xffffff, emissiveMap: f.emissive, emissiveIntensity: 1.4, roughness: 0.6, metalness: 0.2 }); }
    else mat = pbr(sets[k]);
    const m = new THREE.Mesh(mergeGeometries(walls[idx]), mat); m.castShadow = true; m.receiveShadow = true; group.add(m);
  });
  if (roofs.length) { const m = new THREE.Mesh(mergeGeometries(roofs), new THREE.MeshStandardMaterial({ color: neon ? 0x1a1b20 : 0x55534f, roughness: 0.9 })); m.receiveShadow = true; group.add(m); }
  if (signs.length) {
    const parts = signs.map(s => {
      const g = new THREE.PlaneGeometry(9, 2.25), uv = g.attributes.uv;
      const cx = s.id % 2, cy = 3 - Math.floor(s.id / 2);
      for (let k = 0; k < uv.count; k++) uv.setXY(k, (cx + uv.getX(k)) / 2, (cy + uv.getY(k)) / 4);
      g.rotateY(s.yaw); g.translate(s.x, s.y, s.z); return g;
    });
    group.add(new THREE.Mesh(mergeGeometries(parts), new THREE.MeshBasicMaterial({ map: TX.neon(), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false })));
  }
}
