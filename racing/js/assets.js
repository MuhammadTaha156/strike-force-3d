// Asset loading (lazy, cached) + all procedurally generated textures.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mulberry32 } from './util.js';

export const A = '../assets/';
export const manager = new THREE.LoadingManager();
let maxAniso = 4, texMax = 1024;
export function configureAssets(renderer, q) { maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy()); texMax = q.texMax; }

const imgCache = new Map();
export function loadImage(url) {
  if (!imgCache.has(url)) imgCache.set(url, new Promise(res => new THREE.ImageLoader(manager).load(url, res, undefined, () => res(null))));
  return imgCache.get(url);
}
function canvas(w, h = w) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function toTexture(src, { srgb = true, repeat = true, aniso = true } = {}) {
  const t = new THREE.Texture(src);
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (aniso) t.anisotropy = maxAniso;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}
function fromImage(img, srgb, max = texMax) {
  let src = img;
  if (img.width > max) {   // downscale on low-end devices: 4x less GPU memory
    src = canvas(max, Math.round(img.height * max / img.width));
    src.getContext('2d').drawImage(img, 0, 0, src.width, src.height);
  }
  return toTexture(src, { srgb });
}

// ---------------------------------------------------------------- PBR texture sets
const SETS = {
  asphalt: ['asphalt_Color', 'asphalt_NormalGL', 'asphalt_Roughness'],
  road: ['road_Color', 'road_NormalGL', 'road_Roughness'],
  grass: ['grass_Color', 'grass_NormalGL', 'grass_Roughness'],
  sand: ['ground_Color', 'ground_NormalGL', 'ground_Roughness'],
  snow: ['snow_Color', 'snow_NormalGL', 'snow_Roughness'],
  rock: ['rock_Color', 'rock_NormalGL'],
  concrete: ['concrete_diff', 'concrete_nor_gl', 'concrete_rough'],
  bark: ['bark_Color', 'bark_NormalGL'],
  facade001: ['facade001_Color', 'facade001_NormalGL', 'facade001_Roughness', 'facade001_Metalness'],
  facade005: ['facade005_Color', 'facade005_NormalGL', 'facade005_Roughness', 'facade005_Metalness'],
  facade006: ['facade006_Color', 'facade006_NormalGL', 'facade006_Roughness', 'facade006_Metalness'],
};
const setCache = new Map();
export function getSet(name) {
  const key = name + '@' + texMax;
  if (!setCache.has(key)) {
    setCache.set(key, Promise.all(SETS[name].map((f, i) => loadImage(`${A}tex/${f}.jpg`).then(img => img && fromImage(img, i === 0))))
      .then(([map, normalMap, roughnessMap, metalnessMap]) => (map ? { map, normalMap, roughnessMap, metalnessMap } : null)));
  }
  return setCache.get(key);
}
// Standard material from a set. Geometry UVs are in "texture tiles", so no per-mesh repeat/clone is needed.
export function pbr(set, extra = {}) {
  if (!set) return new THREE.MeshStandardMaterial({ color: extra.color ?? 0x808080, roughness: 0.9 });
  return new THREE.MeshStandardMaterial({
    map: set.map, normalMap: set.normalMap, roughnessMap: set.roughnessMap || null, metalnessMap: set.metalnessMap || null,
    roughness: 1, metalness: set.metalnessMap ? 1 : 0, ...extra,
  });
}

// ---------------------------------------------------------------- models & environment maps
const gltfLoader = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder);
const gltfCache = new Map();
export function loadGltf(url) {
  if (!gltfCache.has(url)) gltfCache.set(url, new Promise(res => gltfLoader.load(A + url, res, undefined, () => res(null))));
  return gltfCache.get(url);
}
const envCache = new Map();
export function loadEnv(renderer, name) {
  if (texMax <= 512) name += '_lo';   // LOW: half-resolution sky light (4x smaller download, blurrier reflections)
  if (!envCache.has(name)) {
    envCache.set(name, new Promise(res => new RGBELoader(manager).load(`${A}hdr/${name}.hdr`, t => {
      const pm = new THREE.PMREMGenerator(renderer);
      const env = pm.fromEquirectangular(t).texture; t.dispose(); pm.dispose(); res(env);
    }, undefined, () => res(null))));
  }
  return envCache.get(name);
}
export async function loadTexture(url, srgb = true) { const img = await loadImage(A + url); return img ? fromImage(img, srgb) : null; }

// ---------------------------------------------------------------- foliage (built from real leaf / grass photo atlases)
async function atlasRGBA(name) {
  const [c, o] = await Promise.all([loadImage(`${A}tex/${name}_Color.jpg`), loadImage(`${A}tex/${name}_Opacity.jpg`)]);
  if (!c || !o) return null;
  const W = Math.min(c.width, 1024), H = Math.round(c.height * W / c.width);
  const cv = canvas(W, H), g = cv.getContext('2d', { willReadFrequently: true });
  g.drawImage(o, 0, 0, W, H); const od = g.getImageData(0, 0, W, H).data;
  g.clearRect(0, 0, W, H); g.drawImage(c, 0, 0, W, H);
  const id = g.getImageData(0, 0, W, H), d = id.data;
  // average colour of the solid parts, used to remove the dark halo around leaves/blades
  let r = 0, gg = 0, b = 0, n = 0;
  for (let i = 0; i < od.length; i += 16) if (od[i] > 220) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; n++; }
  if (n) { r /= n; gg /= n; b /= n; }
  for (let i = 0; i < od.length; i += 4) {
    const a = od[i]; d[i + 3] = a;
    if (a < 230 && n) { const k = 1 - a / 230; d[i] += (r - d[i]) * k; d[i + 1] += (gg - d[i + 1]) * k; d[i + 2] += (b - d[i + 2]) * k; }
  }
  g.putImageData(id, 0, 0);
  return cv;
}
function recolor(cv, fn) {
  const g = cv.getContext('2d', { willReadFrequently: true }), id = g.getImageData(0, 0, cv.width, cv.height), d = id.data, W = cv.width;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const p = (i >> 2), o = fn(d[i], d[i + 1], d[i + 2], p % W, (p / W) | 0);
    d[i] = o[0]; d[i + 1] = o[1]; d[i + 2] = o[2];
  }
  g.putImageData(id, 0, 0);
}
function darkenLayer(g, S, a) {
  g.globalCompositeOperation = 'source-atop'; g.fillStyle = `rgba(0,0,0,${a})`; g.fillRect(0, 0, S, S); g.globalCompositeOperation = 'source-over';
}
function leafCluster(atlas, cols, rows, tipAngle, rng, S, count, scale) {
  const cv = canvas(S), g = cv.getContext('2d');
  const cw = atlas.width / cols, ch = atlas.height / rows;
  g.strokeStyle = '#3e2f22'; g.lineCap = 'round';
  for (let i = 0; i < 8; i++) {
    const a = -Math.PI / 2 + (rng() - 0.5) * 2.6, len = S * (0.22 + rng() * 0.2);
    g.lineWidth = S * 0.01 * (1 + rng());
    g.beginPath(); g.moveTo(S / 2, S * 0.66);
    g.quadraticCurveTo(S / 2 + Math.cos(a) * len * 0.5 + (rng() - 0.5) * S * 0.1, S * 0.66 + Math.sin(a) * len * 0.5, S / 2 + Math.cos(a) * len, S * 0.66 + Math.sin(a) * len);
    g.stroke();
  }
  for (let layer = 0; layer < 3; layer++) {
    for (let k = 0; k < count / 3; k++) {
      const cell = (rng() * cols * rows) | 0, sx = (cell % cols) * cw, sy = Math.floor(cell / cols) * ch;
      const a = rng() * Math.PI * 2, r = Math.pow(rng(), 0.6) * S * 0.37;
      const x = S / 2 + Math.cos(a) * r, y = S / 2 + Math.sin(a) * r * 0.92;
      const sc = S * scale * (0.65 + rng() * 0.6) / Math.max(cw, ch);
      g.save(); g.translate(x, y); g.rotate(a - tipAngle + (rng() - 0.5) * 1.1); g.scale(sc, sc);
      g.drawImage(atlas, sx, sy, cw, ch, -cw / 2, -ch / 2, cw, ch); g.restore();
    }
    if (layer < 2) darkenLayer(g, S, 0.3 - layer * 0.1);   // inner leaves are in shade
  }
  return cv;
}
function pineBranch(atlas, rng, S, snowy) {
  const W = S, H = S / 2, cv = canvas(W, H), g = cv.getContext('2d');
  const cw = atlas.width / 2, ch = atlas.height / 5;
  for (let pass = 0; pass < 2; pass++) {
    for (let k = 0; k < 70; k++) {
      const t = rng(), x = t * W * 0.9, side = rng() < 0.5 ? -1 : 1;
      const len = H * (0.62 - t * 0.3) * (0.7 + rng() * 0.5);
      const cell = (rng() * 10) | 0, sx = (cell % 2) * cw, sy = Math.floor(cell / 2) * ch;
      const sc = len / cw;
      g.save(); g.translate(x, H / 2 + (rng() - 0.5) * H * 0.06); g.rotate(side * (0.35 + rng() * 0.55)); g.scale(sc, sc * (0.8 + rng() * 0.5));
      g.drawImage(atlas, sx, sy, cw, ch, 0, -ch / 2, cw, ch); g.restore();
    }
    if (pass === 0) darkenLayer(g, W, 0.25);
  }
  g.strokeStyle = '#3a2a1c'; g.lineWidth = H * 0.03; g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W * 0.92, H / 2); g.stroke();
  recolor(cv, (r, gg, b, x, y) => {
    const l = (r + gg + b) / 765;
    let o = [18 + l * 60, 38 + l * 85, 20 + l * 40];
    if (snowy && (y < H * 0.5 || ((x * 7 + y * 13) % 11) < 3)) { const s = 0.55 + l * 0.4; o = [o[0] + (235 - o[0]) * s, o[1] + (240 - o[1]) * s, o[2] + (248 - o[2]) * s]; }
    return o;
  });
  return cv;
}
function grassClump(atlas, rng, S, dry) {
  const cv = canvas(S), g = cv.getContext('2d');
  const cw = atlas.width / 9, ch = atlas.height;
  for (let k = 0; k < 38; k++) {
    const cell = (rng() * 9) | 0, h = S * (0.45 + rng() * 0.55), w = h * (cw / ch) * (1.1 + rng() * 0.7);
    g.save(); g.translate(S * (0.12 + rng() * 0.76), S); g.rotate((rng() - 0.5) * 0.55);
    g.drawImage(atlas, cell * cw, 0, cw, ch, -w / 2, -h, w, h); g.restore();
  }
  g.globalCompositeOperation = 'source-atop';
  const gr = g.createLinearGradient(0, 0, 0, S); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(0.6, 'rgba(0,0,0,0.05)'); gr.addColorStop(1, 'rgba(0,0,0,0.3)');
  g.fillStyle = gr; g.fillRect(0, 0, S, S); g.globalCompositeOperation = 'source-over';
  if (dry) recolor(cv, (r, gg, b) => { const l = (r + gg + b) / 765; return [70 + l * 190, 58 + l * 150, 30 + l * 70]; });
  return cv;
}
const foliageCache = new Map();
// kind: leaf_green | leaf_autumn | pine | pine_snow | grass | grass_dry
export function foliageTexture(kind, low) {
  const key = kind + (low ? '@lo' : '');
  if (!foliageCache.has(key)) foliageCache.set(key, (async () => {
    const S = low ? 256 : 512, rng = mulberry32(kind.length * 977 + 13);
    let cv = null;
    if (kind.startsWith('leaf')) {
      const autumn = kind === 'leaf_autumn';
      const at = await atlasRGBA(autumn ? 'leaves_autumn' : 'leaves_green');
      if (at) cv = autumn ? leafCluster(at, 4, 4, Math.PI, rng, S, 260, 0.16) : leafCluster(at, 3, 2, -Math.PI / 2, rng, S, 230, 0.2);
    } else if (kind.startsWith('pine')) {
      const at = await atlasRGBA('pine'); if (at) cv = pineBranch(at, rng, S, kind === 'pine_snow');
    } else {
      const at = await atlasRGBA('grassblades'); if (at) cv = grassClump(at, rng, low ? 128 : 256, kind === 'grass_dry');
    }
    if (!cv) { cv = canvas(64); const g = cv.getContext('2d'); g.fillStyle = '#3d6b2e'; g.beginPath(); g.arc(32, 32, 28, 0, 7); g.fill(); }
    const t = toTexture(cv, { repeat: false }); t.generateMipmaps = true; return t;
  })());
  return foliageCache.get(key);
}

// ---------------------------------------------------------------- simple procedural textures
const memo = new Map();
const once = (k, f) => { if (!memo.has(k)) memo.set(k, f()); return memo.get(k); };
const radial = (stops, size = 128) => {
  const c = canvas(size), g = c.getContext('2d'), gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  stops.forEach(([o, col]) => gr.addColorStop(o, col)); g.fillStyle = gr; g.fillRect(0, 0, size, size);
  return toTexture(c, { repeat: false });
};
export const TX = {
  smoke: () => once('smoke', () => radial([[0, 'rgba(235,235,235,.8)'], [0.5, 'rgba(220,220,220,.35)'], [1, 'rgba(200,200,200,0)']])),
  flame: () => once('flame', () => radial([[0, 'rgba(230,245,255,1)'], [0.35, 'rgba(90,170,255,.9)'], [1, 'rgba(30,80,255,0)']])),
  glow: () => once('glow', () => radial([[0, 'rgba(255,240,210,1)'], [0.25, 'rgba(255,210,150,.55)'], [1, 'rgba(255,180,110,0)']])),
  // car head / tail lamp glare: bright core with a short falloff, so it stays a small point of light
  // LED strip on the barriers: a bright pulse every texture repeat (scrolled along the track)
  ledPulse: () => once('ledPulse', () => {
    const c = canvas(4, 128), g = c.getContext('2d'), id = g.createImageData(4, 128);
    for (let y = 0; y < 128; y++) { const t = (y - 64) / 10, v = Math.round(255 * (0.72 + 0.28 * Math.exp(-t * t))); for (let x = 0; x < 4; x++) { const i = (y * 4 + x) * 4; id.data[i] = id.data[i + 1] = id.data[i + 2] = v; id.data[i + 3] = 255; } }
    g.putImageData(id, 0, 0); return toTexture(c, { aniso: false }); }),
  // corner warning board: white chevrons on red (pointing right; mirrored in left turns)
  chevron: () => once('chevron', () => {
    const c = canvas(256, 160), g = c.getContext('2d');
    g.fillStyle = '#f4f4f0'; g.fillRect(0, 0, 256, 160); g.fillStyle = '#d4161a'; g.fillRect(8, 8, 240, 144);
    g.strokeStyle = '#f4f4f0'; g.lineWidth = 22; g.lineJoin = 'miter'; g.lineCap = 'butt';
    for (const x of [62, 140]) { g.beginPath(); g.moveTo(x, 30); g.lineTo(x + 46, 80); g.lineTo(x, 130); g.stroke(); }
    return toTexture(c, { repeat: false }); }),
  lamp: () => once('lamp', () => radial([[0, 'rgba(255,255,255,1)'], [0.1, 'rgba(255,255,255,.85)'], [0.22, 'rgba(255,255,255,.32)'], [0.45, 'rgba(255,255,255,.08)'], [1, 'rgba(255,255,255,0)']])),
  pool: () => once('pool', () => radial([[0, 'rgba(255,220,170,.62)'], [0.5, 'rgba(255,206,150,.3)'], [1, 'rgba(255,190,120,0)']])),
  spark: () => once('spark', () => radial([[0, 'rgba(255,252,230,1)'], [0.14, 'rgba(255,214,120,.95)'], [0.38, 'rgba(255,150,40,.22)'], [1, 'rgba(255,110,0,0)']], 32)),
  flake: () => once('flake', () => radial([[0, 'rgba(255,255,255,1)'], [0.5, 'rgba(255,255,255,.6)'], [1, 'rgba(255,255,255,0)']], 32)),
  blob: () => once('blob', () => radial([[0, 'rgba(0,0,0,.55)'], [0.55, 'rgba(0,0,0,.3)'], [1, 'rgba(0,0,0,0)']], 64)),
  headPool: () => once('headPool', () => {   // soft cone of light, fully transparent at every edge
    const c = canvas(64, 128), g = c.getContext('2d'), id = g.createImageData(64, 128);
    for (let y = 0; y < 128; y++) for (let x = 0; x < 64; x++) {
      const v = 1 - y / 127, u = (x - 31.5) / 31.5, w = 0.25 + v * 0.75;           // v: 0 near car .. 1 far
      let a = Math.max(0, 1 - Math.abs(u) / w) * Math.sin(Math.PI * Math.min(1, v * 1.15)) * (1 - v * 0.55);
      a = a * a; const i = (y * 64 + x) * 4; id.data[i] = 255; id.data[i + 1] = 242; id.data[i + 2] = 220; id.data[i + 3] = Math.round(a * 150);
    }
    g.putImageData(id, 0, 0); return toTexture(c, { repeat: false }); }),
  rain: () => once('rain', () => { const c = canvas(8, 64), g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 0, 64);
    gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(1, 'rgba(220,230,255,.8)'); g.fillStyle = gr; g.fillRect(3, 0, 2, 64); return toTexture(c, { repeat: false }); }),
  markings: () => once('markings', () => {
    const c = canvas(256, 1024), g = c.getContext('2d'), r = mulberry32(5);
    g.fillStyle = 'rgba(246,246,240,.97)'; g.fillRect(5, 0, 8, 1024); g.fillRect(243, 0, 8, 1024);
    g.globalCompositeOperation = 'destination-out';            // worn paint
    for (let i = 0; i < 450; i++) { g.fillStyle = `rgba(0,0,0,${0.2 + r() * 0.6})`; g.fillRect(r() * 256, r() * 1024, 1 + r() * 3, 1 + r() * 5); }
    return toTexture(c, { srgb: true });
  }),
  kerb: () => once('kerb', () => {
    const c = canvas(64, 256), g = c.getContext('2d'), r = mulberry32(9);
    g.fillStyle = '#c81e16'; g.fillRect(0, 0, 64, 128); g.fillStyle = '#ececec'; g.fillRect(0, 128, 64, 128);
    for (let i = 0; i < 700; i++) { g.fillStyle = `rgba(0,0,0,${r() * 0.18})`; g.fillRect(r() * 64, r() * 256, 2, 2); }
    g.fillStyle = 'rgba(0,0,0,.25)'; g.fillRect(0, 0, 4, 256);
    return toTexture(c);
  }),
  checker: () => once('checker', () => { const c = canvas(256, 64), g = c.getContext('2d');
    for (let x = 0; x < 16; x++) for (let y = 0; y < 4; y++) { g.fillStyle = (x + y) % 2 ? '#111' : '#f4f4f4'; g.fillRect(x * 16, y * 16, 16, 16); }
    return toTexture(c); }),
  ads: () => once('ads', () => {
    const list = [['VELOCITY', '#ffcf3f', '#111'], ['NITRO X', '#1e7bff', '#fff'], ['TURBO OIL', '#d8231b', '#fff'], ['RUSH ENERGY', '#111', '#35ff6a'],
      ['APEX TYRES', '#f4f4f4', '#d8231b'], ['PAK MOTORS', '#0a7a3a', '#fff'], ['SPEED FM 99', '#5b1fa6', '#ffd24a'], ['DRIFT KING', '#ff6a00', '#111']];
    const c = canvas(1024, 1024), g = c.getContext('2d');
    list.forEach(([t, bg, fg], i) => {
      const y = i * 128; g.fillStyle = bg; g.fillRect(0, y, 1024, 128);
      g.fillStyle = 'rgba(255,255,255,.12)'; g.fillRect(0, y + 8, 1024, 10);
      g.fillStyle = fg; g.font = 'italic 900 84px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t, 512, y + 68);
      g.fillStyle = 'rgba(0,0,0,.3)'; g.fillRect(0, y + 118, 1024, 10);
    });
    return toTexture(c, { repeat: false });
  }),
  banner: () => once('banner', () => { const c = canvas(1024, 160), g = c.getContext('2d');
    g.fillStyle = '#111'; g.fillRect(0, 0, 1024, 160); g.fillStyle = '#ffcf3f'; g.font = 'italic 900 100px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('START  ·  FINISH', 512, 84); return toTexture(c, { repeat: false }); }),
  crowd: () => once('crowd', () => {
    const c = canvas(512, 256), g = c.getContext('2d'), r = mulberry32(77);
    g.fillStyle = '#1c1c22'; g.fillRect(0, 0, 512, 256);
    const cols = ['#d8231b', '#ffcf3f', '#f2f2f2', '#1e5bff', '#18a558', '#ff6a00', '#c9b18a', '#6b4a3a', '#222'];
    for (let row = 0; row < 16; row++) for (let i = 0; i < 64; i++) {
      if (r() < 0.12) continue;
      const x = i * 8 + r() * 3, y = row * 16 + 3 + r() * 3;
      g.fillStyle = '#c99a78'; g.fillRect(x + 1, y, 4, 4);                 // head
      g.fillStyle = cols[(r() * cols.length) | 0]; g.fillRect(x, y + 4, 6, 8); // shirt
    }
    return toTexture(c);
  }),
  // Night building facade: color map + emissive map (lit windows), aligned 1:1
  nightFacade: v => once('nf' + v, () => {
    const S = 512, c = canvas(S), e = canvas(S), g = c.getContext('2d'), ge = e.getContext('2d'), r = mulberry32(300 + v);
    g.fillStyle = ['#2a2c33', '#33302c', '#24282e'][v % 3]; g.fillRect(0, 0, S, S); ge.fillStyle = '#000'; ge.fillRect(0, 0, S, S);
    for (let i = 0; i < 3000; i++) { g.fillStyle = `rgba(255,255,255,${r() * 0.05})`; g.fillRect(r() * S, r() * S, 2, 2); }
    const cols = 6, rows = 8, w = S / cols, h = S / rows;
    const warm = ['#ffd9a0', '#ffe8c2', '#ffc77a', '#cfe6ff', '#bfe0ff', '#fff2d6'];
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const px = x * w + w * 0.14, py = y * h + h * 0.2, pw = w * 0.72, ph = h * 0.58;
      const lit = r() < 0.38;
      g.fillStyle = lit ? warm[(r() * warm.length) | 0] : '#0c1018'; g.fillRect(px, py, pw, ph);
      if (lit) { ge.fillStyle = g.fillStyle; ge.globalAlpha = 0.55 + r() * 0.45; ge.fillRect(px, py, pw, ph); ge.globalAlpha = 1; }
      g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(px + pw / 2 - 1, py, 2, ph);
    }
    return { map: toTexture(c), emissive: toTexture(e) };
  }),
  neon: () => once('neon', () => {
    const list = [['HOTEL', '#ff2d95'], ['BAR', '#2de0ff'], ['24/7', '#ffe14d'], ['SUSHI', '#ff5a2d'], ['CLUB', '#b44dff'], ['PIZZA', '#4dff88'], ['NEON', '#ff2d55'], ['TAXI', '#ffd12d']];
    const c = canvas(1024, 512), g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, 1024, 512);
    list.forEach(([t, col], i) => {
      const x = (i % 2) * 512, y = Math.floor(i / 2) * 128;
      g.strokeStyle = col; g.lineWidth = 6; g.shadowColor = col; g.shadowBlur = 24; g.strokeRect(x + 14, y + 14, 484, 100);
      g.fillStyle = col; g.font = 'bold 74px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t, x + 256, y + 68);
      g.shadowBlur = 0; g.fillStyle = 'rgba(255,255,255,.75)'; g.font = 'bold 74px Arial, sans-serif'; g.globalAlpha = 0.35; g.fillText(t, x + 256, y + 68); g.globalAlpha = 1;
    });
    return toTexture(c, { repeat: false });
  }),
  puddles: () => once('puddles', () => {
    const S = 512, c = canvas(S), g = c.getContext('2d'), r = mulberry32(31);
    g.fillStyle = '#000'; g.fillRect(0, 0, S, S);
    for (let i = 0; i < 70; i++) {
      const x = r() * S, y = r() * S, rad = 10 + r() * 46, gr = g.createRadialGradient(x, y, 0, x, y, rad);
      gr.addColorStop(0, 'rgba(255,255,255,.95)'); gr.addColorStop(0.7, 'rgba(255,255,255,.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.beginPath(); g.ellipse(x, y, rad * (0.6 + r()), rad * 0.5, r() * 3, 0, 7); g.fill();
    }
    return toTexture(c, { srgb: false });
  }),
  // Tileable fBm noise, used by the ground shader to break up texture repetition
  noise: () => once('noise', () => {
    const S = 256, P = 16, c = canvas(S), g = c.getContext('2d'), id = g.createImageData(S, S), r = mulberry32(99);
    const lat = new Float32Array(64 * 64).map(() => r());
    const val = (x, y, p) => { const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy, ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
      const L = (i, j) => lat[((j % p + p) % p) * 64 + ((i % p + p) % p)];
      return L(ix, iy) * (1 - ux) * (1 - uy) + L(ix + 1, iy) * ux * (1 - uy) + L(ix, iy + 1) * (1 - ux) * uy + L(ix + 1, iy + 1) * ux * uy; };
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      let s = 0, a = 0.5, n = 0;
      for (let o = 0, p = P; o < 4; o++, p *= 2) { s += a * val(x / S * p, y / S * p, p); n += a; a *= 0.5; }
      const v = Math.round(s / n * 255), i = (y * S + x) * 4; id.data[i] = id.data[i + 1] = id.data[i + 2] = v; id.data[i + 3] = 255;
    }
    g.putImageData(id, 0, 0);
    return toTexture(c, { srgb: false });
  }),
};
export function nameTagTexture(text, color = '#35a8ff') {
  const c = canvas(512, 128), g = c.getContext('2d');
  g.fillStyle = 'rgba(0,0,0,.55)'; g.beginPath(); g.roundRect ? g.roundRect(8, 20, 496, 88, 30) : g.rect(8, 20, 496, 88); g.fill();
  g.strokeStyle = color; g.lineWidth = 6; g.stroke();
  g.fillStyle = '#fff'; g.font = 'bold 58px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text.slice(0, 14), 256, 66);
  return toTexture(c, { repeat: false });
}
