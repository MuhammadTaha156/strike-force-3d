import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Lensflare, LensflareElement } from 'three/addons/objects/Lensflare.js';
import { $, clamp, lerp, wrapAngle, IS_TOUCH, fmt, ORD, esc, hexCss, mulberry32, sleep } from './util.js';
import { LEVELS, CAR_COLORS, RIM_COLORS, AI_NAMES, UPGRADES, REWARDS, QUALITY } from './levels.js';
import { manager, configureAssets, loadGltf, loadTexture, loadEnv, nameTagTexture } from './assets.js';
import { bakeSky } from './sky.js';
import { buildTrack, speedProfile, lapTimeFromProfile, HW } from './track.js';
import { buildWorld } from './world.js';
import { Car, CarFleet, collideCars, performance as carPerf, SPEC, steerLimit } from './car.js';
const SPEC_STEER = c => steerLimit(Math.abs(c.vF), true, c.grip);
import { AIDriver } from './ai.js';
import { FX } from './fx.js';
import { Audio } from './audio.js';
import { Input } from './input.js';
import { HUD } from './hud.js';
import { Room, cleanName, normCode } from './net.js';
import { Voice } from './voice.js';
import { CityMode } from './citymode.js';
import { STORY } from './story.js';

// =====================================================================
// SAVE DATA
// =====================================================================
const DEF = { unlocked: 1, stars: {}, best: {}, coins: 0, up: { engine: 0, tyres: 0, nitro: 0 }, color: 0, rim: 0, name: '',
  set: { quality: 'auto', steer: 'buttons', autoGas: IS_TOUCH, assist: true, cam: 0, sound: true, fps: false } };
function loadSave() {
  let s = null;
  try { s = JSON.parse(localStorage.getItem('vr2_save')); } catch (e) { s = null; }
  const fresh = !s;
  s = Object.assign(JSON.parse(JSON.stringify(DEF)), s || {});
  s.set = Object.assign({}, DEF.set, s.set); s.up = Object.assign({}, DEF.up, s.up);
  if (fresh) try {   // carry progress over from the first version of the game
    const old = JSON.parse(localStorage.getItem('vr_progress') || 'null');
    if (old) { s.unlocked = Math.min(3, Math.max(1, old.unlocked | 0)); for (let i = 0; i < 3; i++) if (old.stars?.[i]) s.stars[i] = old.stars[i]; }
    const oc = +localStorage.getItem('vr_color'); if (oc >= 0 && oc < CAR_COLORS.length) s.color = oc;
  } catch (e) { /* ignore */ }
  return s;
}
const save = loadSave();
const saveGame = () => { try { localStorage.setItem('vr2_save', JSON.stringify(save)); } catch (e) { /* storage full / private mode */ } };

// =====================================================================
// RENDERER, SCENE, POST
// =====================================================================
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', stencil: false });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
document.body.prepend(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(64, innerWidth / innerHeight, 0.1, 6000);
camera.rotation.order = 'YXZ';

const sun = new THREE.DirectionalLight(0xffffff, 3);
sun.castShadow = true; sun.shadow.camera.near = 1; sun.shadow.camera.far = 800;
sun.shadow.bias = -0.0002; sun.shadow.normalBias = 0.04;
scene.add(sun, sun.target);
const hemi = new THREE.HemisphereLight(0xcfe0ff, 0x4a4030, 0.3); scene.add(hemi);
const headlight = new THREE.SpotLight(0xfff2d8, 0, 150, 0.5, 0.5, 1.5); scene.add(headlight, headlight.target);
const sunDir = new THREE.Vector3(0, 1, 0);

function detectQuality() {
  const gl = renderer.getContext(), dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const r = String((dbg && gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || '');
  const mem = navigator.deviceMemory || 4, cores = navigator.hardwareConcurrency || 4, phone = IS_TOUCH && Math.min(screen.width, screen.height) < 900;
  let tier = phone ? 1 : 2;
  if (/SwiftShader|llvmpipe|Software|Basic Render/i.test(r)) tier = 0;
  if (phone) {
    if (/Adreno \(TM\) ([1-5]\d\d|6[0-3]\d)|Mali-(4|T|G3\d|G5[12])|PowerVR|Vivante|VideoCore/i.test(r) || mem <= 3 || cores <= 4) tier = 0;
    if (/Adreno \(TM\) (7\d\d|8\d\d)|Mali-G7[1-9]|Mali-G[6-9]\d\d|Immortalis|Xclipse/i.test(r) && mem >= 6) tier = 1;
  } else if (/Intel/i.test(r) && !/Arc/i.test(r)) tier = Math.min(tier, 1);
  return { tier: ['low', 'medium', 'high'][tier], gpu: r };
}
const detected = detectQuality();
let qName = 'low', Q = QUALITY.low, scale = 1, composer = null, bloom = null;
function setScale(s) {
  scale = s; renderer.setPixelRatio(s); renderer.setSize(innerWidth, innerHeight);
  if (composer) { composer.setPixelRatio(s); composer.setSize(innerWidth, innerHeight); }
}
function applyQuality() {
  qName = save.set.quality === 'auto' ? detected.tier : save.set.quality;
  Q = QUALITY[qName];
  renderer.shadowMap.type = Q.soft ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
  sun.shadow.mapSize.set(Q.shadow, Q.shadow);
  if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
  const S = Q.shadowSize; Object.assign(sun.shadow.camera, { left: -S, right: S, top: S, bottom: -S }); sun.shadow.camera.updateProjectionMatrix();
  if (Q.post && !composer) {
    composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(innerWidth, innerHeight, { type: THREE.HalfFloatType, samples: 4 }));
    composer.addPass(new RenderPass(scene, camera));
    bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.3, 0.5, 0.9); composer.addPass(bloom);
    composer.addPass(new OutputPass());
  }
  configureAssets(renderer, Q);
  scene.traverse(o => { if (o.material) [].concat(o.material).forEach(m => { m.needsUpdate = true; }); });
  setScale(Math.min(Q.maxScale, devicePixelRatio || 1));
}
applyQuality();
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); setScale(scale); });

// dynamic resolution: keeps the frame rate up on weak GPUs; the HTML HUD stays sharp
const dyn = { t: 0, frames: 0, good: 0, fps: 60 };
function dynamicResolution(dt) {
  dyn.t += dt; dyn.frames++;
  if (dyn.t < 1) return;
  dyn.fps = dyn.frames / dyn.t; dyn.t = 0; dyn.frames = 0;
  if (save.set.fps) $('fpsTxt').textContent = `${Math.round(dyn.fps)} FPS · ${Math.round(scale * 100)}%`;
  if (!['race', 'countdown', 'city'].includes(G.state)) return;
  const max = Math.min(Q.maxScale, devicePixelRatio || 1);
  if (dyn.fps < 47 && scale > Q.minScale) { setScale(Math.max(Q.minScale, scale * 0.86)); dyn.good = 0; }
  else if (dyn.fps > 57 && scale < max) { if (++dyn.good >= 4) { setScale(Math.min(max, scale * 1.08)); dyn.good = 0; } }
  else dyn.good = 0;
}

// lens flare (day levels, medium/high)
const flare = new Lensflare();
(async () => {
  const [f0, f3] = await Promise.all([loadTexture('flare/lensflare0.png'), loadTexture('flare/lensflare3.png')]);
  if (!f0 || !f3) return;
  flare.addElement(new LensflareElement(f0, 420, 0, new THREE.Color(1, 0.95, 0.85)));
  [[60, 0.6], [70, 0.7], [120, 0.9], [70, 1]].forEach(([s, d]) => flare.addElement(new LensflareElement(f3, s, d)));
})();

// =====================================================================
// CORE OBJECTS
// =====================================================================
manager.onProgress = (u, l, t) => { $('loadFill').style.width = (l / t * 100).toFixed(0) + '%'; };
const audio = new Audio(); audio.enabled = save.set.sound;
const input = new Input(); input.mode = save.set.steer; input.autoGas = save.set.autoGas;
const hud = new HUD();
let fx = new FX(scene, Q, qName === 'low');
let fleet = null, carModels = null;
async function ensureFleet() {
  if (!carModels) carModels = await Promise.all([loadGltf('models/car_hi.glb'), loadGltf('models/car_lo.glb'), loadGltf('models/car_far.glb'), loadTexture('models/ferrari_ao.png')]);
  if (fleet && fleet.physical === Q.physicalPaint && fleet.low === (qName === 'low')) return;
  if (fleet) scene.remove(fleet.group);
  const [hi, lo, far, ao] = carModels;
  fleet = new CarFleet({ hi, lo, far, ao, max: 24, physical: Q.physicalPaint, hiDist: qName === 'low' ? 14 : qName === 'medium' ? 26 : 40, loDist: qName === 'low' ? 32 : 55 });
  fleet.physical = Q.physicalPaint; fleet.low = qName === 'low';
  scene.add(fleet.group);
}

// =====================================================================
// GAME STATE
// =====================================================================
const G = {
  state: 'boot', levelIdx: 0, level: null, track: null, world: null, cars: [], ais: [], player: null, playerAI: null, profile: null,
  raceTime: 0, startAt: 0, warp: 0, laps: 3, mode: 'race', order: [], finishOrder: [], elimDone: 0, targets: null,
  room: null, online: null, remote: null, lastSend: 0, sky: null, acc: 0, resultsShown: false, lightsOn: -1, envP: null, envAI: null,
};
const STEP = 1 / 120;
const clock = () => (G.room ? G.room.now() : performance.now()) + G.warp;
const cam = { pos: new THREE.Vector3(), heading: 0, mode: +save.set.cam || 0, shake: 0, t: 0, garage: false };

function disposeWorld() {
  if (!G.world) return;
  scene.remove(G.world.group);
  G.world.group.traverse(o => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) [].concat(o.material).forEach(m => m.dispose());
  });
  G.world = null;
}

async function loadLevel(idx, opts = {}) {
  G.state = 'loading'; G.busy = true;
  $('loading').classList.remove('hidden'); $('loadTxt').textContent = 'BUILDING TRACK...'; $('loadFill').style.width = '5%';
  hideOverlays(); $('hud').classList.add('hidden'); $('touch').classList.add('hidden');
  await sleep(30);
  await ensureFleet();
  const base = LEVELS[idx], online = opts.online || null;
  const L = { ...base, laps: online ? online.laps : base.laps, ai: online ? online.ai : base.ai, mode: online ? 'race' : base.mode };
  G.levelIdx = idx; G.level = L; G.laps = L.laps; G.mode = L.mode; G.online = online;
  disposeWorld();
  if (fx.low !== (qName === 'low')) { scene.remove(fx.group); fx = new FX(scene, Q, qName === 'low'); }
  fx.clear();
  const track = buildTrack(L.track); G.track = track;
  const grip = L.env.grip || 1;
  G.profile = speedProfile(track, carPerf(grip, 1));
  G.world = await buildWorld({ level: L, track, Q }); scene.add(G.world.group);
  await applyEnv(L.env, L.track.seed);
  // cars
  setupCars(L, track, opts);
  hud.setTrack(track);
  G.envP = { track, grip, assist: !!save.set.assist, surface: G.world.surface };
  G.envAI = { track, grip, assist: true, surface: G.world.surface };
  if (L.mode === 'time') {
    const ideal = lapTimeFromProfile(track, speedProfile(track, carPerf(grip, 1))) * L.laps + 3.2;
    G.targets = { gold: ideal * 1.14, silver: ideal * 1.22, bronze: ideal * 1.34 };
  } else G.targets = null;
  try { await renderer.compileAsync?.(scene, camera); } catch (e) { /* optional */ }
  G.busy = false;
  $('loading').classList.add('hidden');
}

// lighting & atmosphere of a race level or of the city
async function applyEnv(env, seed) {
  const night = !!env.night;
  const el = THREE.MathUtils.degToRad(env.sun.elev), az = THREE.MathUtils.degToRad(env.sun.az);
  sunDir.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));
  sun.color.set(env.sun.color); sun.intensity = env.sun.int; hemi.intensity = night ? 0.22 : env.sky.storm ? 0.45 : 0.25;
  scene.fog = new THREE.FogExp2(env.fog.color, env.fog.density);
  renderer.toneMappingExposure = env.exposure;
  scene.environment = await loadEnv(renderer, env.hdr);
  if (G.sky) G.sky.dispose();
  G.sky = bakeSky(renderer, { ...env, seed }, sunDir, Q.skyRes); scene.background = G.sky.texture;
  if (bloom) { bloom.strength = night ? 0.75 : env.sky.storm ? 0.25 : 0.32; bloom.threshold = night ? 0.6 : 0.92; }
  fleet.setNight(night);
  for (const m of Object.values(fleet.mats)) if (m.envMapIntensity !== undefined) m.envMapIntensity = env.envInt || 1;
  headlight.intensity = night ? 1100 : 0;
  scene.remove(flare); if (!night && !env.sky.storm && Q.flare) scene.add(flare);
  fx.setWeather(env.weather || null);
  G.lightning = env.sky.storm ? 4 : 0;
}

// =====================================================================
// CITY: STORY missions and FREE ROAM
// =====================================================================
const city = new CityMode({
  scene, camera, audio, input, hud, save, saveGame, toast: t => toast(t),
  quality: () => ({ Q, name: qName }), applyEnv,
  startCity: o => startCity(o), exitCity: () => exitCity(),
  shake: k => { cam.shake = Math.min(1, cam.shake + k); },
});
async function startCity(opts) {
  if (G.busy) return;
  G.busy = true; G.state = 'loading';
  $('loading').classList.remove('hidden'); $('loadTxt').textContent = 'LOADING PORT VELOCITY...'; $('loadFill').style.width = '5%';
  hideOverlays(); $('hud').classList.add('hidden'); $('touch').classList.add('hidden');
  await sleep(30);
  try {
    await ensureFleet();
    if (fx.low !== (qName === 'low')) { scene.remove(fx.group); fx = new FX(scene, Q, qName === 'low'); }
    fx.clear();
    disposeWorld(); G.track = null; G.level = null; G.online = null; G.remote = null; G.ais = [];
    G.inCity = true;
    await city.start(opts);
    G.player = city.player; G.cars = city.cars;
    try { await renderer.compileAsync?.(scene, camera); } catch (e) { /* optional */ }
  } finally { G.busy = false; $('loading').classList.add('hidden'); }
  G.state = 'city'; cam.t = 0; cam.heading = G.player.heading; cam.y = undefined;
  $('hud').classList.remove('hidden'); $('touch').classList.toggle('hidden', !IS_TOUCH); $('lights').classList.add('hidden');
  $('cityHud').classList.remove('hidden'); document.body.classList.add('playing', 'city');
  input.calibrate();
}
async function exitCity() {
  city.stop(); G.inCity = false; document.body.classList.remove('city', 'playing');
  $('cityHud').classList.add('hidden'); $('cityRes').classList.add('hidden');
  await loadLevel(G.levelIdx || 0);           // a race track is the backdrop of the menus
  toMenu();
}
function updateCityFrame(dt) {
  if (G.state === 'city') city.update(dt);
  const p = city.player; if (!p) return;
  G.player = p; G.cars = city.cars.length ? city.cars : [p];
  p.smoking = city.health < 35;
  if (fleet) fleet.interpolate(G.cars, G.state === 'city' ? city.acc / STEP : 1);
  updateCamera(dt);
  camera.updateMatrixWorld();
  if (fleet) {
    fleet.hiDist = qName === 'low' ? 0 : qName === 'medium' ? 18 : 30; fleet.loDist = qName === 'low' ? 15 : 30; fleet.shadowDist = qName === 'low' ? 40 : 80;
    fleet.update(G.cars, camera);
  }
  updateShadowCamera();
  fx.update(dt, camera, G.cars, fleet, { night: !!city.env?.night, wet: false, dustColor: [0.55, 0.5, 0.45], time: city.t });
  let rival = null, rd = 1e9;
  for (const c of G.cars) { if (c === p || !c.visible) continue; const d = Math.hypot(c.pos.x - p.pos.x, c.pos.y - p.pos.y); if (d < rd) { rd = d; rival = c; } }
  const pan = rival ? clamp(((rival.pos.x - p.pos.x) * Math.cos(cam.heading) - (rival.pos.y - p.pos.y) * Math.sin(cam.heading)) / Math.max(rd, 1), -1, 1) * 0.8 : 0;
  audio.update(dt, { active: G.state === 'city' && !city.dialog && !city.paused && !document.hidden, car: p, rival, rivalDist: rd, rivalPan: pan, rain: false });
}

function setupCars(L, track, opts) {
  G.cars = []; G.ais = []; G.finishOrder = []; G.elimDone = 0; G.resultsShown = false; G.remote = null; G.lastSend = 0;
  const N = track.N, online = opts.online, rng = mulberry32((L.track.seed * 7 + (online ? 99 : 0)) | 0);
  const up = online ? { engine: 0, tyres: 0, nitro: 0 } : save.up;
  const mkPlayer = () => new Car({ name: online ? cleanName(save.name) : 'YOU', isPlayer: true, power: 1 + up.engine * 0.05, grip: 1 + up.tyres * 0.035,
    nitroCap: 1 + up.nitro * 0.22, color: CAR_COLORS[save.color] ?? CAR_COLORS[0], rim: RIM_COLORS[save.rim] ?? RIM_COLORS[0] });
  const slots = []; // grid: rows of two, behind the start line
  const total = L.ai + 1 + (online ? 1 : 0);
  for (let k = 0; k < total; k++) slots.push({ i: (N - 5 - Math.floor(k / 2) * 6) % N, lane: k % 2 ? -3.1 : 3.1 });
  // career: the player starts in the middle of the grid; online: both humans start on the back row
  if (!online && L.ai > 0) { const mid = Math.min(L.ai, Math.floor(total / 2)); const ps = slots.splice(mid, 1)[0]; slots.push(ps); }
  let s = 0;
  for (let k = 0; k < L.ai; k++) {
    const c = new Car({ name: AI_NAMES[k % AI_NAMES.length], power: 0.9 + 0.12 * L.skill + (rng() - 0.5) * 0.02, color: CAR_COLORS[(save.color + 1 + k) % CAR_COLORS.length], rim: RIM_COLORS[(k + 1) % RIM_COLORS.length] });
    c.skill = clamp(L.skill + (rng() - 0.5) * 0.08 + (k - L.ai / 2) * 0.012, 0.2, 1);
    if (online && online.role === 'guest') { c.remote = true; c.kinematic = true; }
    c.place(track, slots[s].i, slots[s].lane); s++;
    G.cars.push(c);
    if (!c.remote) G.ais.push(new AIDriver(c, track, G.profile, c.skill, rng));
  }
  const p = mkPlayer();
  if (online) {
    const fr = new Car({ name: G.room?.peer?.name || 'Friend', color: G.room?.peer?.color ?? 0x1e5bff, rim: RIM_COLORS[0] });
    fr.remote = true; fr.kinematic = true; fr.friend = true; G.remote = fr;
    const hostSlot = slots[s], guestSlot = slots[s + 1];
    const [mine, theirs] = online.role === 'host' ? [hostSlot, guestSlot] : [guestSlot, hostSlot];
    p.place(track, mine.i, mine.lane); fr.place(track, theirs.i, theirs.lane);
    G.cars.push(p, fr);
    fr.tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: nameTagTexture(fr.name, hexCss(fr.color)), depthTest: false, transparent: true }));
    fr.tag.scale.set(2.6, 0.65, 1); fr.tag.renderOrder = 5; scene.add(fr.tag);
  } else {
    const sl = L.mode === 'time' ? slots[0] : slots[s];
    p.place(track, sl.i, sl.lane); G.cars.push(p);
  }
  G.player = p;
  G.playerAI = new AIDriver(p, track, G.profile, 1, rng);
  for (const a of G.ais) a.player = p;
  G.order = [...G.cars];
}

function startCountdown(startAt) {
  G.state = 'countdown'; G.startAt = startAt; G.raceTime = -4; G.lightsOn = -1; G.acc = 0;
  clearInterval(G.readyT); clearTimeout(G.waitT); hud.showCenter('', 0);
  if (G.room) G.room.patience = 25000;
  cam.t = 0; cam.heading = G.player.heading; cam.y = undefined;
  const p = G.player; cam.pos.set(p.pos.x + Math.sin(p.heading) * -9, p.y + 3, p.pos.y + Math.cos(p.heading) * -9);
  $('hud').classList.remove('hidden'); $('touch').classList.toggle('hidden', !IS_TOUCH); $('lights').classList.remove('hidden');
  $('modeTxt').textContent = G.mode === 'elim' ? 'ELIMINATION' : G.mode === 'time' ? 'TIME TRIAL' : G.online ? 'ONLINE RACE' : '';
  $('netTxt').textContent = ''; $('board').innerHTML = '';
  document.body.classList.add('playing');
  input.calibrate();
  if (G.world.startLights) G.world.startLights.forEach(m => m.color.setHex(0x220000));
}

// =====================================================================
// RACE LOGIC
// =====================================================================
function standings() {
  const N = G.track.N;
  return [...G.cars].sort((a, b) => {
    if (a.eliminated !== b.eliminated) return a.eliminated ? 1 : -1;
    if (a.eliminated) return (b.elimTime || 0) - (a.elimTime || 0);
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    if (a.finished !== b.finished) return a.finished ? -1 : 1;
    return b.progress(N) - a.progress(N);
  });
}
function lapLogic(c) {
  if (c.eliminated) return;
  const N = G.track.N, prev = c.lastIdx, cur = c.idx;
  if (prev > N * 0.75 && cur < N * 0.25) {
    if (c.lap === 0 || c.passedHalf) {
      if (c.lap > 0) { const lt = G.raceTime - c.lapStart; c.lastLap = lt; c.bestLap = Math.min(c.bestLap, lt); if (c === G.player && !c.finished) hud.showNotice(`LAP ${fmt(lt)}${lt <= c.bestLap ? '  ·  BEST' : ''}`, 2.2); }
      c.lap++; c.passedHalf = false; c.lapStart = G.raceTime;
      if (G.mode === 'elim') checkElimination();
      if (c.lap > G.laps && !c.finished && !c.eliminated) finishCar(c);
      else if (c === G.player && c.lap === G.laps && G.laps > 1) hud.showNotice('FINAL LAP', 2);
    }
  } else if (prev < N * 0.25 && cur > N * 0.75) { c.lap = Math.max(0, c.lap - 1); c.passedHalf = true; }
  if (cur > N * 0.45 && cur < N * 0.55) c.passedHalf = true;
}
// Knockout: the last car to complete each lap (except the final one) is out. It is decided when every
// other car still in the race has crossed the line, so the player always has the whole lap to recover.
function checkElimination() {
  for (;;) {
    const k = G.elimDone + 1;
    if (k >= G.laps) return;
    const alive = G.cars.filter(x => !x.eliminated && x.visible);
    if (alive.length <= 1) return;
    const behind = alive.filter(x => !x.finished && x.lap <= k);
    if (behind.length !== 1) return;
    const last = behind[0];
    G.elimDone = k;
    last.eliminated = true; last.elimTime = G.raceTime; last.elimAt = performance.now();
    hud.showNotice(`${last.name.toUpperCase()} ELIMINATED`, 2.5);
    if (last === G.player) { G.state = 'finished'; hud.showCenter('ELIMINATED', 2.5); setTimeout(showResults, 2600); return; }
  }
}
function finishCar(c) {
  c.finished = true; c.finishTime = G.raceTime; G.finishOrder.push(c);
  if (!c.isPlayer && !c.remote) c.finishedCoast = true;
  if (c === G.player) {
    G.state = 'finished'; G.playerAI.car.finishedCoast = true;
    const pos = standings().indexOf(c) + 1;
    hud.showCenter(G.mode === 'time' ? 'FINISH' : pos === 1 ? 'WINNER!' : ORD(pos), 2.5);
    if (G.online) sendState(true);
    setTimeout(showResults, 2800);
  }
}

function physicsStep(h) {
  const racing = G.state === 'race' || G.state === 'finished' || G.state === 'results';
  for (const c of G.cars) if (!c.remote) c.savePrev();
  if (!racing) return;
  G.stepN = (G.stepN || 0) + 1;
  const p = G.player;
  if (G.state === 'race' && !p.finished && !p.eliminated && !G.autopilot) input.read(p.input);
  else if (G.stepN % 4 === 0) {
    G.playerAI.update(h * 4, G.cars, G.raceTime);
    if ((G.autopilot === 'digital' || G.autopilot === 'autogas') && G.state === 'race') G.tapSteer = p.input.steer;   // test mode, see below
  }
  if ((G.autopilot === 'digital' || G.autopilot === 'autogas') && G.state === 'race' && !p.finished) {
    // drive like a phone player: buttons are only on/off, so hold / release them while watching the car
    const i = p.input, want = -(G.tapSteer || 0) * SPEC_STEER(p), err = want - p.steer, db = 0.12 * SPEC_STEER(p);
    G.tapHold = err > db ? -1 : err < -db ? 1 : Math.abs(want) < db * 0.5 ? 0 : (G.tapHold || 0);
    i.steer = G.tapHold;
    i.throttle = i.throttle > 0.3 ? 1 : 0; i.brake = i.brake > 0.3 ? 1 : 0;
    if (G.autopilot === 'autogas') i.throttle = i.brake ? 0 : 1;   // phone default: AUTO ACCELERATE on
  }
  if (G.stepN % 4 === 0) for (const ai of G.ais) ai.update(h * 4, G.cars, G.raceTime);
  for (const c of G.cars) if (!c.remote && c.visible) c.step(h, c === p ? G.envP : G.envAI);
  // collisions
  const cs = G.cars;
  for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) {
    let a = cs[i], b = cs[j];
    if (!a.visible || !b.visible || (a.remote && b.remote) || a.eliminated || b.eliminated) continue;
    if (a.remote) [a, b] = [b, a];
    const imp = collideCars(a, b);
    if (imp > 0.5 && (a === p || b === p)) { cam.shake = Math.min(1, cam.shake + imp / 12); if (imp > 2) audio.impact(Math.min(1, imp / 10)); if (navigator.vibrate && IS_TOUCH) try { navigator.vibrate(25); } catch (e) { /* no-op */ } }
  }
  if (p.contact > 3) { cam.shake = Math.min(1, cam.shake + p.contact / 25); if (!G.impT || performance.now() - G.impT > 180) { audio.impact(Math.min(1, p.contact / 18)); G.impT = performance.now(); } }
  for (const c of cs) if (!c.remote && c.visible) lapLogic(c);
  for (const c of cs) if (c.eliminated && c.visible && G.raceTime - (c.elimTime || 0) > 3.5) c.visible = false;
}

// =====================================================================
// ONLINE
// =====================================================================
const NUM = v => (typeof v === 'number' && isFinite(v) ? v : 0);
function packCar(c) {
  const fl = (c.input.brake > 0 ? 1 : 0) | (c.nitroOn ? 2 : 0) | (c.input.throttle > 0 ? 4 : 0) | (c.eliminated ? 8 : 0);
  const r2 = x => Math.round(x * 100) / 100, r3 = x => Math.round(x * 1000) / 1000;
  return [r2(c.pos.x), r2(c.pos.y), r2(c.y), r3(c.heading), r2(c.vel.x), r2(c.vel.y), r3(c.omega), r3(c.steer), fl, c.lap, c.idx,
    c.finished ? r3(c.finishTime) : 0, Math.round(c.rpm), isFinite(c.bestLap) ? r3(c.bestLap) : 0, r3(c.pitch), r3(c.roll)];
}
function sendState(force) {
  const r = G.room; if (!r || !G.online) return;
  const now = performance.now(), interval = r.dcOpen ? 45 : 100;
  if (!force && now - G.lastSend < (G.player.finished ? 400 : interval)) return;
  G.lastSend = now;
  const d = { t: Math.round(r.now()), c: packCar(G.player) };
  if (G.online.role === 'host' && G.ais.length) d.ai = G.ais.map(a => packCar(a.car));
  r.sendFast('st', d);
}
function applySnap(c, a, t) {
  if (!Array.isArray(a) || a.length < 16) return;
  if (c.net && c.net.t > t) return;
  const v = a.map(NUM);
  c.net = { t, x: v[0], z: v[1], y: v[2], h: v[3], vx: clamp(v[4], -120, 120), vz: clamp(v[5], -120, 120), w: clamp(v[6], -6, 6), st: clamp(v[7], -0.7, 0.7),
    fl: v[8] | 0, lap: clamp(v[9] | 0, 0, 99), idx: clamp(v[10] | 0, 0, G.track.N - 1), fin: Math.max(0, v[11]), rpm: clamp(v[12], 0, 9500), bl: v[13], pitch: clamp(v[14], -0.4, 0.4), roll: clamp(v[15], -0.2, 0.2) };
}
function onState(d) {
  if (!G.track || !d || !['countdown', 'race', 'finished', 'results'].includes(G.state)) return;
  const t = NUM(d.t);
  if (G.remote) applySnap(G.remote, d.c, t);
  if (G.online?.role === 'guest' && Array.isArray(d.ai)) G.cars.filter(c => c.remote && !c.friend).forEach((c, i) => applySnap(c, d.ai[i], t));
}
function updateKinematic(c, dt) {
  const s = c.net; if (!s || !G.room) return;
  const age = clamp((G.room.now() - s.t) / 1000, 0, 0.5);
  const px = s.x + s.vx * age, pz = s.z + s.vz * age, ph = s.h + s.w * age;
  const ex = px - c.pos.x, ez = pz - c.pos.y, k = 1 - Math.exp(-dt * 10);
  if (ex * ex + ez * ez > 144) { c.pos.set(px, pz); c.heading = ph; }
  else { c.pos.x += ex * k; c.pos.y += ez * k; c.heading += wrapAngle(ph - c.heading) * k; }
  c.vel.set(s.vx, s.vz); c.omega = s.w; c.steer = s.st; c.y = lerp(c.y, s.y, k); c.pitch = s.pitch; c.roll = s.roll;
  c.spin += c.vF / SPEC.wheelR * dt; c.rpm = s.rpm;
  c.input.brake = s.fl & 1 ? 1 : 0; c.nitroOn = !!(s.fl & 2); c.input.throttle = s.fl & 4 ? 1 : 0;
  if ((s.fl & 8) && !c.eliminated) { c.eliminated = true; c.elimTime = G.raceTime; }
  const n = G.track.nearest(c.pos.x, c.pos.y, c.idx), N = G.track.N; c.idx = n.i; c.near = n;
  // the shown position may cross the start line slightly before / after the snapshot does
  c.lap = Math.max(0, s.lap + (s.idx > N * 0.75 && n.i < N * 0.25 ? 1 : s.idx < N * 0.25 && n.i > N * 0.75 ? -1 : 0));
  if (s.fin > 0 && !c.finished) { c.finished = true; c.finishTime = s.fin; if (!G.finishOrder.includes(c)) G.finishOrder.push(c); }
  if (s.bl) c.bestLap = s.bl;
  c.savePrev();
  if (c.tag) { c.tag.position.set(c.pos.x, c.y + 2.2, c.pos.y); c.tag.visible = c.visible; }
}
function bindRoom(room) {
  G.room = room;
  G.voice = new Voice(() => { audio.init(); return audio.ctx; }, (k, d) => room.sendFast(k, d, false));
  document.body.classList.add('online'); G.voiceKey = '';
  room.on('msg', (k, d) => {
    if (k === 'vo') G.voice?.onFrame(d);
    else if (k === 'st') onState(d);
    else if (k === 'room' && room.role === 'guest') {
      G.lobbyState = d; renderLobby();
      if (d?.phase === 'lobby' && ['results', 'menu'].includes(G.state)) { toMenuScene(); showLobby(); }
      if (d?.phase === 'race') onRaceMsg(d);
    }
    else if ((k === 'start' || k === 'go') && room.role === 'guest') onRaceMsg(d);
    else if (k === 'ready' && room.role === 'host' && NUM(d?.id) === G.raceId) { G.peerReady = G.raceId; hostGo(false); }
  });
  room.on('peer', () => { toast(`${room.peer.name} joined!`); if (G.remote) G.remote.visible = true; renderLobby(); pushRoom(); });
  room.on('leave', () => {
    toast(room.role === 'host' ? 'Friend left the room' : 'Host left the room');
    if (room.role === 'guest') { leaveRoom(); return; }
    if (G.remote) { G.remote.visible = false; if (G.remote.tag) G.remote.tag.visible = false; }
    hostGo(true);          // do not keep waiting for a friend who left
    renderLobby();
  });
  room.on('link', m => { $('linkTxt').textContent = m; });
}
function pushRoom() {
  const r = G.room; if (!r || r.role !== 'host') return;
  const race = G.lobbyPhase === 'race' && G.race;
  r.roomState = race ? { phase: 'race', ...race } : { phase: G.lobbyPhase || 'lobby', lv: G.lobby.lv, ai: G.lobby.ai, laps: G.lobby.laps, id: 0, at: 0 };
  r.send('room', r.roomState);
}
function leaveRoom() {
  if (G.room) { G.room.close(); G.room = null; }
  if (G.voice) { G.voice.dispose(); G.voice = null; updateVoiceUI(); }
  document.body.classList.remove('online');
  G.online = null; clearInterval(G.roomT);
  if (G.remote?.tag) scene.remove(G.remote.tag);
  clearInterval(G.readyT); clearTimeout(G.waitT);
  if (['waiting', 'countdown', 'race', 'finished', 'results'].includes(G.state)) toMenu(); else show('online');
}
// Online start: 'start' makes both sides load the track; the guest then reports 'ready' and the host
// picks the start time ('go'). Both messages are also repeated in every room update, so a lost message
// cannot block the race, and a slow phone that loads longer does not start behind.
function onRaceMsg(d) {   // guest side
  const id = NUM(d?.id) | 0, at = NUM(d?.at); if (!id || !G.room) return;
  if (id !== G.raceId) {
    if (G.busy || ['loading', 'waiting', 'countdown', 'race', 'finished'].includes(G.state)) return;
    if (at && G.room.now() - at > 15000) return;            // that race is already well underway
    startOnline({ lv: clamp(d.lv | 0, 0, LEVELS.length - 1), ai: clamp(d.ai | 0, 0, 5), laps: clamp(d.laps | 0, 1, 9), id, at: 0 });
    return;
  }
  if (at > 0) { if (G.state === 'waiting') startCountdown(at); else if (G.state === 'loading') G.goAt = at; }
}
function hostGo(force) {
  const r = G.room;
  if (!r || r.role !== 'host' || G.state !== 'waiting' || !G.race || G.race.at) return;
  if (!force && G.peerReady !== G.raceId) return;
  clearTimeout(G.waitT);
  G.race.at = r.now() + 3500;
  r.send('go', { id: G.race.id, at: G.race.at }); pushRoom();
  startCountdown(G.race.at);
}
async function startOnline(race) {
  if (G.busy || !G.room) return;
  const host = G.room.role === 'host';
  G.lobbyPhase = 'race'; G.raceId = race.id; G.goAt = 0;
  if (host) { G.peerReady = 0; pushRoom(); }
  G.room.patience = 60000;                                   // the friend's phone may take a while to load
  await loadLevel(race.lv, { online: { role: G.room.role, ai: race.ai, laps: race.laps } });
  if (!G.room) { toMenuScene(); show('online'); return; }
  if (G.raceId !== race.id) return;
  G.state = 'waiting'; G.raceTime = 0;
  cam.t = 0; cam.heading = G.player.heading; cam.y = undefined;
  $('hud').classList.remove('hidden'); $('touch').classList.toggle('hidden', !IS_TOUCH); $('lights').classList.add('hidden');
  $('modeTxt').textContent = 'ONLINE RACE'; $('board').innerHTML = ''; document.body.classList.add('playing');
  hud.showCenter('WAITING FOR ' + (G.room.peer?.name || 'FRIEND').toUpperCase() + '...', 60);
  if (host) { G.waitT = setTimeout(() => hostGo(true), 25000); hostGo(false); return; }
  const ready = () => { if (G.state === 'waiting' && G.room && G.raceId === race.id) G.room.send('ready', { id: race.id }); else clearInterval(G.readyT); };
  clearInterval(G.readyT); G.readyT = setInterval(ready, 1000); ready();
  if (G.goAt) startCountdown(G.goAt);
}

// =====================================================================
// CAMERA
// =====================================================================
const _v = new THREE.Vector3();
function updateCamera(dt) {
  const p = G.player; if (!p) return;
  const px = p.rx ?? p.pos.x, pz = p.rz ?? p.pos.y, py = p.ry ?? p.y, h = p.rh ?? p.heading;
  cam.t += dt;
  if (G.state === 'menu' || G.state === 'loading' || G.state === 'boot') {
    const a = cam.t * 0.12 + 0.6, r = cam.garage ? 6.2 : 8.5;
    camera.position.set(px + Math.sin(a) * r, py + (cam.garage ? 1.5 : 2.3), pz + Math.cos(a) * r);
    camera.fov = 50; camera.updateProjectionMatrix(); camera.lookAt(px, py + 0.55, pz);
    return;
  }
  const sp = p.speed;
  cam.shake = Math.max(0, cam.shake - dt * 2.2);
  const bump = cam.shake * 0.35 + (p.onKerb ? 0.03 : 0) + (p.dust ? 0.05 * Math.min(1, sp / 25) : 0) + Math.max(0, sp - 60) * 0.0012;
  const jx = (Math.random() - 0.5) * bump, jy = (Math.random() - 0.5) * bump;
  if (cam.mode === 2) {
    const f = fleet.localToWorld(p, 0, 1.04, -0.55, _v);
    camera.position.set(f.x + jx * 0.4, f.y + jy * 0.4, f.z);
    camera.rotation.set(p.pitch - 0.035, h, p.roll * 0.6);
  } else {
    // heading lags a little and follows the direction of travel while drifting
    let target = h;
    if (sp > 6) { const vh = Math.atan2(-p.vel.x, -p.vel.y); target = h + wrapAngle(vh - h) * 0.55; }
    cam.heading += wrapAngle(target - cam.heading) * Math.min(1, dt * 6);
    const far = cam.mode === 1, dist = (far ? 7.8 : 5.0) + sp * 0.01, height = (far ? 2.7 : 1.55) + sp * 0.003;
    let hh = cam.heading, d = dist, ht = height;
    if (G.state === 'countdown' && cam.t < 2.6) { const k = Math.min(1, cam.t / 2.6), e = k * k * (3 - 2 * k); hh = h + Math.PI * (1 - e) * 0.9; d = lerp(7.5, dist, e); ht = lerp(1.5, height, e); }
    // rigid follow (no positional lag at speed); only height is smoothed for bumps / hills
    cam.y = cam.y === undefined || G.state === 'countdown' ? py + ht : lerp(cam.y, py + ht, Math.min(1, dt * 8));
    cam.pos.set(px + Math.sin(hh) * d, cam.y, pz + Math.cos(hh) * d);
    if (G.inCity && city.world) {   // keep the camera out of buildings: slide it towards the car
      for (let k = 1; k <= 6; k++) {
        const t = k / 6, x = px + (cam.pos.x - px) * t, z = pz + (cam.pos.z - pz) * t;
        if (city.world.blocked(x, z, 0.5)) { const tt = Math.max(0.2, (k - 1.5) / 6); cam.pos.x = px + (cam.pos.x - px) * tt; cam.pos.z = pz + (cam.pos.z - pz) * tt; break; }
      }
    }
    const groundY = (G.inCity ? city.world.groundY(cam.pos.x, cam.pos.z) : G.track.nearest(cam.pos.x, cam.pos.z, p.idx).y) + 0.7;
    if (cam.pos.y < groundY) cam.pos.y = groundY;
    camera.position.set(cam.pos.x + jx, cam.pos.y + jy, cam.pos.z);
    camera.lookAt(px - Math.sin(cam.heading) * 5, py + 0.95, pz - Math.cos(cam.heading) * 5);
  }
  const fov = 58 + Math.min(11, sp * 0.12) + (p.nitroOn ? 6 : 0) + (cam.mode === 2 ? 8 : 0);
  camera.fov += (fov - camera.fov) * Math.min(1, dt * 3); camera.updateProjectionMatrix();
}
function updateShadowCamera() {
  const p = G.player; if (!p) return;
  const S = Q.shadowSize, fx = -Math.sin(cam.heading), fz = -Math.cos(cam.heading);
  const c = new THREE.Vector3((p.rx ?? p.pos.x) + fx * S * 0.45, p.ry ?? p.y, (p.rz ?? p.pos.y) + fz * S * 0.45);
  // snap to shadow texels to avoid shimmering
  const L = sunDir, right = new THREE.Vector3().crossVectors(L, new THREE.Vector3(0, 1, 0)).normalize(), up = new THREE.Vector3().crossVectors(right, L);
  const tex = 2 * S / Q.shadow, u = Math.round(c.dot(right) / tex) * tex, v = Math.round(c.dot(up) / tex) * tex, w = c.dot(L);
  c.copy(right).multiplyScalar(u).addScaledVector(up, v).addScaledVector(L, w);
  sun.target.position.copy(c); sun.position.copy(c).addScaledVector(sunDir, 350);
  if (headlight.intensity > 0) {
    const a = fleet.localToWorld(p, 0, 0.8, -2.0, new THREE.Vector3()), b = fleet.localToWorld(p, 0, -1.5, -32, new THREE.Vector3());
    headlight.position.copy(a); headlight.target.position.copy(b);
  }
  if (flare.parent) flare.position.copy(camera.position).addScaledVector(sunDir, 4500);
}

// =====================================================================
// MAIN LOOP
// =====================================================================
function updateGame(dt) {
  if (G.inCity) { updateCityFrame(dt); return; }
  const s = G.state;
  if (s === 'countdown') {
    const left = (G.startAt - clock()) / 1000;
    G.raceTime = -left;
    input.read(G.player.input);
    G.player.rpm = lerp(G.player.rpm, 1000 + 7200 * G.player.input.throttle, Math.min(1, dt * 6));
    const on = left > 3.0 ? 0 : left > 0 ? Math.min(5, Math.floor((3.0 - left) / 0.6) + 1) : 0;
    if (on !== G.lightsOn && left > 0) { G.lightsOn = on; if (on > 0) audio.beep(false); }
    const lights = $('lights').children;
    for (let i = 0; i < 5; i++) lights[i].className = left <= 0 ? 'green' : i < on ? 'red' : '';
    if (G.world.startLights) G.world.startLights.forEach((m, i) => m.color.setHex(left <= 0 ? 0x22ff55 : i < on ? 0xff2010 : 0x220000));
    for (const c of G.cars) if (c.remote) updateKinematic(c, dt);
    if (left <= 0) {
      G.state = 'race'; audio.beep(true); hud.showCenter('GO!', 1);
      setTimeout(() => { $('lights').classList.add('hidden'); G.world?.startLights?.forEach(m => m.color.setHex(0x220000)); }, 1200);
    }
  }
  if (G.state === 'race' || G.state === 'finished' || (G.state === 'results' && G.track)) {
    G.raceTime = (clock() - G.startAt) / 1000;
    G.acc = Math.min(G.acc + dt, 0.25);
    while (G.acc >= STEP) { physicsStep(STEP); G.acc -= STEP; }
    for (const c of G.cars) if (c.remote) updateKinematic(c, dt);
    if (G.player.wrongT > 1.8 && G.state === 'race') hud.showNotice('WRONG WAY!', 0.3);
    if (G.lightning && G.state !== 'results') {
      G.lightning -= dt;
      if (G.lightning <= 0) { G.lightning = 6 + Math.random() * 10; G.flash = 0.18; audio.thunder(); }
    }
    G.order = standings();
    if (G.online) sendState(false);
  }
  if (G.flash > 0) { G.flash -= dt; hemi.intensity = G.flash > 0 ? 3.5 : 0.45; }
  if (G.world) G.world.update(dt);
  if (fleet && G.cars.length) fleet.interpolate(G.cars, G.state === 'race' || G.state === 'finished' || G.state === 'results' ? G.acc / STEP : 1);
  updateCamera(dt);
  camera.updateMatrixWorld();
  if (fleet && G.cars.length) {
    // LOW: the lighter model (no cabin details) is enough behind the car; the detailed one stays for menu / garage
    fleet.hiDist = qName === 'low' ? (G.state === 'menu' ? 14 : 0) : qName === 'medium' ? 26 : 40;
    fleet.update(G.cars, camera);
  }
  updateShadowCamera();
  if (G.track && ['waiting', 'countdown', 'race', 'finished'].includes(G.state)) {
    hud.update(dt, G);
    if (G.room) $('netTxt').textContent = `${G.room.mode} · ${Math.round(G.room.rtt)} ms · ${G.voice?.on ? 'MIC ON' : 'MIC OFF'}${IS_TOUCH ? '' : ' (V)'}`;
  }
  if (G.track) fx.update(dt, camera, G.cars, fleet, { time: G.raceTime, night: !!G.level?.env.night, wet: !!G.level?.env.wet, dustColor: G.level?.env.ground === 'sand' ? [0.85, 0.72, 0.55] : G.level?.env.ground === 'snow' ? [1, 1, 1] : [0.62, 0.55, 0.45] });
  const racing = ['countdown', 'race', 'finished'].includes(G.state);
  let rival = null, rd = 1e9;
  if (racing) for (const c of G.cars) { if (c === G.player || !c.visible) continue; const d = Math.hypot(c.pos.x - G.player.pos.x, c.pos.y - G.player.pos.y); if (d < rd) { rd = d; rival = c; } }
  let pan = 0;
  if (rival) { const dx = rival.pos.x - G.player.pos.x, dz = rival.pos.y - G.player.pos.y; pan = clamp((dx * Math.cos(cam.heading) - dz * Math.sin(cam.heading)) / Math.max(rd, 1), -1, 1) * 0.8; }
  audio.update(dt, { active: racing && !document.hidden, car: G.player, rival, rivalDist: rd, rivalPan: pan, rain: G.level?.env.weather === 'rain' });
}
let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000)); last = now;
  updateGame(dt);
  dynamicResolution(dt);
  if (G.voice || G.voiceKey) updateVoiceUI();
  if (Q.post && composer) composer.render(dt); else renderer.render(scene, camera);
}

// =====================================================================
// UI
// =====================================================================
const OVERLAYS = ['menu', 'career', 'story', 'roam', 'garage', 'settings', 'online', 'lobby', 'pauseMenu', 'results', 'cityRes'];
function hideOverlays() { OVERLAYS.forEach(id => $(id).classList.add('hidden')); }
function show(id) {
  hideOverlays(); $(id).classList.remove('hidden'); cam.garage = id === 'garage';
  if (id === 'menu') renderMenu(); if (id === 'career') renderCareer(); if (id === 'story') renderStory(); if (id === 'roam') renderRoam(); if (id === 'garage') renderGarage(); if (id === 'settings') renderSettings(); if (id === 'online') renderOnline();
}
let toastT = 0;
function toast(t) { const el = $('toast'); el.textContent = t; el.style.opacity = 1; clearTimeout(toastT); toastT = setTimeout(() => { el.style.opacity = 0; }, 2600); }
function coinsUI() { document.querySelectorAll('.coinTxt').forEach(e => { e.textContent = save.coins.toLocaleString(); }); }
document.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => { audio.init(); audio.click(); show(b.dataset.go); }));
document.body.classList.toggle('touch', IS_TOUCH);
const applyBodyFlags = () => { document.body.classList.toggle('autogas', !!save.set.autoGas && IS_TOUCH); document.body.classList.toggle('tilt', save.set.steer === 'tilt' && IS_TOUCH); };
applyBodyFlags();

function renderMenu() {
  coinsUI();
  $('helpTxt').innerHTML = IS_TOUCH
    ? 'Turn your phone sideways. Steer with ◀ ▶ (or TILT in Settings), use GAS / BRAKE, NITRO for a boost and DRIFT to slide.<br>Finish in the top 3 to unlock the next level and earn coins.'
    : 'Arrow keys / WASD: drive · SHIFT: nitro · SPACE: drift · C: camera · R: reset car · ESC: pause · Gamepad supported<br>Finish in the top 3 to unlock the next level and earn coins.';
}
function renderCareer() {
  coinsUI();
  $('levels').innerHTML = LEVELS.map((l, i) => {
    const locked = i >= save.unlocked, s = save.stars[i] || 0, best = save.best[i];
    const mode = l.mode === 'time' ? 'TIME TRIAL' : l.mode === 'elim' ? 'ELIMINATION' : `${l.ai} RIVALS`;
    return `<div class="card ${locked ? 'locked' : ''}" data-i="${i}" style="background:${l.card}">
      <div class="stars">${'★'.repeat(s)}${'☆'.repeat(3 - s)}</div><h3>${i + 1}. ${esc(l.name)}</h3><p>${esc(l.desc)}</p>
      <div class="meta">${l.laps} LAPS · ${mode}${l.env.night ? ' · NIGHT' : ''}${l.env.weather ? ' · ' + l.env.weather.toUpperCase() : ''}${best ? ' · BEST ' + fmt(best) : ''}</div></div>`;
  }).join('');
  document.querySelectorAll('#levels .card').forEach(c => c.addEventListener('click', () => {
    const i = +c.dataset.i; if (i >= save.unlocked) { toast('Finish the previous level in the top 3 first'); return; }
    audio.init(); goFullscreen(); startCareer(i);
  }));
}
function renderStory() {
  coinsUI();
  const done = save.story || 0;
  $('missions').innerHTML = STORY.map((m, i) => {
    const locked = i > done, ok = i < done;
    return `<div class="card ${locked ? 'locked' : ''}" data-i="${i}" style="background:${['linear-gradient(135deg,#3a4656,#8a9bb0)', 'linear-gradient(135deg,#d9814a,#f3c86b)', 'linear-gradient(135deg,#0a3a5a,#2a8ad0)'][m.time === 'night' ? 2 : m.time === 'sunset' ? 1 : 0]}">
      <div class="stars">${ok ? '✔' : ''}</div><h3>${i + 1}. ${esc(m.title)}</h3><p>${esc(m.desc)}</p>
      <div class="meta">${m.time.toUpperCase()} · REWARD ${m.reward.toLocaleString()}</div></div>`;
  }).join('');
  document.querySelectorAll('#missions .card').forEach(c => c.addEventListener('click', () => {
    const i = +c.dataset.i; if (i > (save.story || 0)) { toast('Finish the previous mission first'); return; }
    audio.init(); goFullscreen(); startCity({ mission: i });
  }));
}
function renderRoam() {
  coinsUI();
  document.querySelectorAll('#roamTimes .card').forEach(c => { c.onclick = () => { audio.init(); goFullscreen(); startCity({ roam: true, time: c.dataset.t }); }; });
}
async function startCareer(i) {
  if (G.busy) return;
  await loadLevel(i);
  startCountdown(clock() + 4200);
}
function renderGarage() {
  coinsUI();
  $('paints').innerHTML = CAR_COLORS.map((c, i) => `<span class="sw ${i === save.color ? 'on' : ''}" data-c="${i}" style="background:${hexCss(c)}"></span>`).join('');
  $('rims').innerHTML = RIM_COLORS.map((c, i) => `<span class="sw ${i === save.rim ? 'on' : ''}" data-r="${i}" style="background:${hexCss(c)}"></span>`).join('');
  $('upgrades').innerHTML = Object.entries(UPGRADES).map(([k, u]) => {
    const lv = save.up[k], cost = u.cost[lv];
    return `<div class="up"><div><div class="n">${u.name}</div><div class="d">${u.desc}</div><div class="pips">${[0, 1, 2].map(i => `<i class="${i < lv ? 'on' : ''}"></i>`).join('')}</div></div>
      ${cost ? `<div class="btn sm ${save.coins < cost ? 'off' : ''}" data-buy="${k}"><span class="coin" style="width:14px;height:14px;margin-right:6px"></span>${cost.toLocaleString()}</div>` : '<div class="d">MAX</div>'}</div>`;
  }).join('');
  document.querySelectorAll('#paints .sw').forEach(s => s.addEventListener('click', () => { save.color = +s.dataset.c; saveGame(); G.player && (G.player.color = CAR_COLORS[save.color]); renderGarage(); }));
  document.querySelectorAll('#rims .sw').forEach(s => s.addEventListener('click', () => { save.rim = +s.dataset.r; saveGame(); G.player && (G.player.rim = RIM_COLORS[save.rim]); renderGarage(); }));
  document.querySelectorAll('[data-buy]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.buy, cost = UPGRADES[k].cost[save.up[k]];
    if (!cost || save.coins < cost) return;
    save.coins -= cost; save.up[k]++; saveGame(); audio.click(); toast(`${UPGRADES[k].name} upgraded!`); renderGarage();
  }));
}
function renderOpts(el, cur, onPick) {
  const vals = el.dataset.vals.split(','), labels = el.dataset.labels.split(',');
  el.innerHTML = vals.map((v, i) => `<span class="${String(cur) === v ? 'on' : ''}" data-v="${v}">${labels[i]}</span>`).join('');
  el.querySelectorAll('span').forEach(s => s.addEventListener('click', () => { audio.click(); onPick(s.dataset.v); }));
}
function renderSettings() {
  document.querySelectorAll('#settings .opts').forEach(el => {
    const key = el.dataset.set;
    renderOpts(el, save.set[key], async v => {
      const val = v === 'true' ? true : v === 'false' ? false : /^\d+$/.test(v) ? +v : v;
      save.set[key] = val; saveGame();
      if (key === 'quality') { applyQuality(); toast(`Graphics: ${QUALITY[qName].label} (full effect from next race)`); }
      if (key === 'steer') { input.mode = val; if (val === 'tilt') { const ok = await input.enableTilt(); if (!ok) toast('Tilt not available on this device'); } }
      if (key === 'autoGas') input.autoGas = val;
      if (key === 'assist' && G.envP) G.envP.assist = val;
      if (key === 'cam') cam.mode = val;
      if (key === 'sound') audio.setEnabled(val);
      if (key === 'fps') $('fpsTxt').textContent = '';
      applyBodyFlags(); renderSettings();
    });
  });
  $('gpuTxt').textContent = `Detected: ${QUALITY[detected.tier].label} (${detected.gpu.slice(0, 60)}). Resolution adjusts automatically to keep the game smooth.`;
}

// ---------------- online screens
G.lobby = { lv: 0, ai: 3, laps: 2 };
function renderOnline() {
  $('nameIn').value = save.name || '';
  const q = new URLSearchParams(location.search).get('room');
  if (q && !$('codeIn').value) $('codeIn').value = normCode(q);
}
$('nameIn').addEventListener('input', () => { save.name = cleanName($('nameIn').value); saveGame(); });
$('codeIn').addEventListener('input', () => { $('codeIn').value = normCode($('codeIn').value); });
function onlineMsg(t, err) { const m = $('onlineMsg'); m.textContent = t; m.classList.toggle('err', !!err); }
const ERR = { NO_SERVER: 'Could not reach the game server. Check your internet connection.', NOT_FOUND: 'Room not found. Check the code or ask the host for a new one.', FULL: 'This room is full (2 players).', BAD_CODE: 'The code must have 6 letters.' };
$('bCreate').addEventListener('click', async () => {
  if (G.room) return;
  audio.init(); save.name = cleanName($('nameIn').value || save.name); $('nameIn').value = save.name; saveGame();
  onlineMsg('Creating room...');
  try {
    const r = await Room.create(save.name, CAR_COLORS[save.color]);
    bindRoom(r); G.lobbyPhase = 'lobby';
    G.roomT = setInterval(() => { if (G.room?.role === 'host' && G.room.peer) pushRoom(); }, 1500);
    onlineMsg(''); showLobby();
  } catch (e) { onlineMsg(ERR[e.message] || 'Error: ' + e.message, true); }
});
$('bJoin').addEventListener('click', async () => {
  if (G.room) return;
  audio.init(); goFullscreen();
  save.name = cleanName($('nameIn').value || save.name); $('nameIn').value = save.name; saveGame();
  onlineMsg('Connecting...');
  try {
    const r = await Room.join($('codeIn').value, save.name, CAR_COLORS[save.color]);
    bindRoom(r); onlineMsg(''); showLobby();
  } catch (e) { onlineMsg(ERR[e.message] || 'Error: ' + e.message, true); }
});
function showLobby() { show('lobby'); renderLobby(); }
function renderLobby() {
  const r = G.room; if (!r) return;
  const host = r.role === 'host';
  $('codeBig').textContent = r.code;
  $('linkTxt').textContent = r.peer ? r.mode : '';
  const me = { name: save.name || 'You', color: CAR_COLORS[save.color] }, other = r.peer;
  const rows = host ? [[me, 'HOST · YOU'], [other, 'GUEST']] : [[other, 'HOST'], [me, 'YOU']];
  $('players').innerHTML = rows.map(([p, tag]) => p ? `<div class="pl"><span class="dot" style="background:${hexCss(p.color)}"></span>${esc(p.name)}<span class="tag">${tag}</span></div>`
    : `<div class="pl wait"><span class="dot" style="background:#555"></span>Waiting for your friend... share the code<span class="tag">${tag}</span></div>`).join('');
  $('hostOpts').classList.toggle('hidden', !host);
  if (host) {
    $('lobbyTracks').innerHTML = LEVELS.map((l, i) => `<span class="${i === G.lobby.lv ? 'on' : ''}" data-i="${i}">${i + 1}. ${esc(l.name)}</span>`).join('');
    $('lobbyTracks').querySelectorAll('span').forEach(s => s.addEventListener('click', () => { G.lobby.lv = +s.dataset.i; renderLobby(); pushRoom(); }));
    renderOpts($('optAi'), G.lobby.ai, v => { G.lobby.ai = +v; renderLobby(); pushRoom(); });
    renderOpts($('optLaps'), G.lobby.laps, v => { G.lobby.laps = +v; renderLobby(); pushRoom(); });
    $('bStart').classList.toggle('off', !r.peer);
    $('guestInfo').textContent = r.peer ? '' : 'Waiting for your friend to join...';
  } else {
    const st = G.lobbyState;
    $('guestInfo').textContent = st ? `Track: ${LEVELS[clamp(st.lv | 0, 0, 9)].name} · ${st.ai | 0} AI · ${st.laps | 0} laps. The host will start the race.` : 'Connected. The host will start the race...';
  }
}
$('bStart').addEventListener('click', () => {
  const r = G.room; if (!r || r.role !== 'host' || !r.peer || G.busy) return;
  audio.init(); goFullscreen();
  G.race = { lv: G.lobby.lv, ai: G.lobby.ai, laps: G.lobby.laps, id: 1 + ((Math.random() * 1e9) | 0), at: 0 };
  r.send('start', G.race);
  startOnline(G.race);
});
$('bLeave').addEventListener('click', () => { audio.click(); leaveRoom(); });
$('bCopy').addEventListener('click', async () => {
  const code = G.room?.code; if (!code) return;
  try { await navigator.clipboard.writeText(code); toast('Code copied: ' + code); } catch (e) { toast('Code: ' + code); }
});
$('bShare').addEventListener('click', async () => {
  const code = G.room?.code; if (!code) return;
  const url = location.origin + location.pathname + '?room=' + code;
  const text = `Race me in Velocity Rush! Invite code: ${code}`;
  try { if (navigator.share) await navigator.share({ title: 'Velocity Rush', text, url }); else { await navigator.clipboard.writeText(text + ' ' + url); toast('Invite link copied'); } }
  catch (e) { /* user cancelled */ }
});

// ---------------- voice chat
const VOICE_ERR = { UNSUPPORTED: 'Voice chat is not supported in this browser', DENIED: 'Microphone blocked. Allow it in the browser settings.', NO_MIC: 'No microphone found' };
async function toggleMic() {
  if (!G.voice) return;
  audio.init();
  const err = await G.voice.toggle();
  toast(err ? VOICE_ERR[err] : G.voice.on ? 'Microphone on. Your friend can hear you.' : 'Microphone off');
  updateVoiceUI();
}
function updateVoiceUI() {
  const v = G.voice; if (v) v.update();
  const on = !!(v && v.on), talk = !!(v && v.talking), peer = !!(v && v.peerTalking), key = `${on}${talk}${peer}`;
  if (key === G.voiceKey) return; G.voiceKey = key;
  $('bMic').textContent = on ? 'VOICE: ON' : 'VOICE: OFF';
  for (const id of ['bMic', 'tMic']) { $(id).classList.toggle('on', on); $(id).classList.toggle('talk', talk); }
  const name = G.room?.peer?.name || 'Friend';
  for (const id of ['voiceInd', 'voiceLobby']) { const el = $(id); el.textContent = peer ? `${name} is talking` : ''; el.classList.toggle('hidden', !peer); }
  audio.duck(peer);
}
$('bMic').addEventListener('click', toggleMic);

// ---------------- pause & results
input.onAction = a => {
  if (a === 'mic') { toggleMic(); return; }
  if (a === 'pause') { if (['race', 'countdown', 'city'].includes(G.state) || (G.online && G.state === 'waiting')) pauseGame(); else if (G.state === 'paused') resumeGame(); }
  if (a === 'reset' && G.state === 'city') { city.resetCar(); return; }
  if (a === 'cam') { cam.mode = (cam.mode + 1) % 3; }
  if (a === 'reset' && G.state === 'race' && !G.player.finished) {
    const n = G.track.nearest(G.player.pos.x, G.player.pos.y, G.player.idx);
    const lane = clamp(n.off, -HW + 2, HW - 2); G.player.place(G.track, n.i, lane);
  }
};
input.bindTouch($('touch'));
function pauseGame() {
  if (G.online) { $('pauseMenu').classList.remove('hidden'); $('bRestart').classList.add('hidden'); return; }
  G.pausedFrom = G.state; G.pausedAt = clock(); G.state = 'paused'; $('bRestart').classList.remove('hidden');
  $('pauseMenu').classList.remove('hidden'); audio.silence();
}
function resumeGame() {
  $('pauseMenu').classList.add('hidden');
  if (G.state !== 'paused') return;
  G.startAt += clock() - G.pausedAt; G.state = G.pausedFrom; input.calibrate();
}
$('bResume').addEventListener('click', resumeGame);
$('bRestart').addEventListener('click', () => {
  $('pauseMenu').classList.add('hidden');
  if (G.inCity) { const m = city.mission; startCity(m && m.kind === 'story' ? { mission: m.index } : { roam: true, time: city.time }); return; }
  startCareer(G.levelIdx);
});
$('bQuit').addEventListener('click', () => { $('pauseMenu').classList.add('hidden'); if (G.inCity) exitCity(); else if (G.online) leaveRoom(); else toMenu(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden && ['race', 'countdown', 'city'].includes(G.state) && !G.online) pauseGame();
  if (!document.hidden && G.room) G.room.wake();      // reconnect at once after e.g. sharing the code on WhatsApp
});
// tell the friend right away when this tab is closed or reloaded
addEventListener('pagehide', e => { if (!e.persisted && G.room) G.room.close(); });

function medalFor(t) { const m = G.targets; return !m ? 'none' : t <= m.gold ? 'gold' : t <= m.silver ? 'silver' : t <= m.bronze ? 'bronze' : 'none'; }
function showResults() {
  if (G.resultsShown || !G.track) return;
  G.resultsShown = true;
  const order = standings(), p = G.player, pos = order.indexOf(p) + 1;
  let stars = 0, coins = 0, msg = '';
  if (G.online) {
    coins = p.finished ? (pos === 1 ? REWARDS.online[0] : REWARDS.online[1]) : 0;
    const fr = G.remote, frPos = fr ? order.indexOf(fr) + 1 : 0;
    msg = fr && fr.finished ? (pos < frPos ? `You beat ${fr.name}!` : `${fr.name} won. Rematch?`) : `${fr ? fr.name : 'Your friend'} is still racing...`;
  } else if (G.mode === 'time') {
    const medal = p.finished ? medalFor(p.finishTime) : 'none';
    stars = { gold: 3, silver: 2, bronze: 1, none: 0 }[medal]; coins = REWARDS.time[medal];
    msg = medal === 'none' ? `Beat ${fmt(G.targets.bronze)} for a bronze medal` : `${medal.toUpperCase()} MEDAL!  Gold: ${fmt(G.targets.gold)}`;
  } else {
    stars = p.eliminated ? 0 : pos === 1 ? 3 : pos === 2 ? 2 : pos === 3 ? 1 : 0;
    coins = p.eliminated ? 50 : REWARDS.race[Math.min(3, pos - 1)];
    msg = p.eliminated ? 'You were eliminated. Try again!' : stars ? (G.levelIdx === LEVELS.length - 1 ? 'CHAMPION! All levels complete!' : 'Next level unlocked!') : 'Finish in the top 3 to unlock the next level.';
  }
  coins = Math.round(coins * (1 + G.levelIdx * 0.08));
  if (!G.online) {
    save.stars[G.levelIdx] = Math.max(save.stars[G.levelIdx] || 0, stars);
    if (stars > 0) save.unlocked = Math.max(save.unlocked, Math.min(LEVELS.length, G.levelIdx + 2));
    if (p.finished && (!save.best[G.levelIdx] || p.finishTime < save.best[G.levelIdx])) save.best[G.levelIdx] = p.finishTime;
  }
  save.coins += coins; saveGame();
  $('resLevel').textContent = (G.online ? 'ONLINE · ' : `LEVEL ${G.levelIdx + 1} · `) + G.level.name.toUpperCase();
  $('resPos').textContent = G.mode === 'time' ? fmt(p.finishTime) : p.eliminated ? 'OUT' : ORD(pos);
  $('resStars').textContent = G.online ? '' : '★'.repeat(stars) + '☆'.repeat(3 - stars);
  $('resMsg').textContent = msg;
  $('resCoins').innerHTML = coins ? `<span class="coin"></span>+${coins.toLocaleString()}` : '';
  renderResultsTable();
  const host = G.room?.role === 'host';
  $('bNext').textContent = G.online ? (host ? 'NEXT RACE' : 'WAITING FOR HOST') : 'NEXT LEVEL';
  $('bNext').classList.toggle('off', G.online && !host);
  $('bNext').classList.toggle('hidden', !G.online && (!(save.unlocked > G.levelIdx + 1) || G.levelIdx === LEVELS.length - 1));
  $('bRetry').classList.toggle('hidden', !!G.online);
  $('bMenu').textContent = G.online ? 'LEAVE' : 'MENU';
  $('hud').classList.add('hidden'); $('touch').classList.add('hidden'); document.body.classList.remove('playing');
  hideOverlays(); $('results').classList.remove('hidden');
  G.state = 'results';
  clearInterval(G.resT); G.resT = setInterval(() => { if (G.state === 'results') renderResultsTable(); else clearInterval(G.resT); }, 1000);
}
function renderResultsTable() {
  const order = standings();
  $('resTable').innerHTML = order.map((c, i) => `<tr class="${c === G.player ? 'me' : c.friend ? 'friend' : ''} ${c.eliminated ? 'out' : ''}"><td>${i + 1}</td><td>${esc(c.name)}</td>
    <td>${c.eliminated ? 'OUT' : c.finished ? fmt(c.finishTime) : 'racing...'}</td><td>${isFinite(c.bestLap) && c.bestLap > 0 ? 'best ' + fmt(c.bestLap) : ''}</td></tr>`).join('');
}
$('bNext').addEventListener('click', () => {
  if (G.online) { if (G.room?.role === 'host') { G.lobbyPhase = 'lobby'; pushRoom(); toMenuScene(); showLobby(); } return; }
  startCareer(Math.min(LEVELS.length - 1, G.levelIdx + 1));
});
$('bRetry').addEventListener('click', () => startCareer(G.levelIdx));
$('bMenu').addEventListener('click', () => { if (G.online) leaveRoom(); else toMenu(); });
function toMenuScene() {
  G.state = 'menu'; clearInterval(G.resT);
  if (G.remote?.tag) { scene.remove(G.remote.tag); }
  $('hud').classList.add('hidden'); $('touch').classList.add('hidden'); document.body.classList.remove('playing');
  // park the player's car for the menu backdrop
  const keep = G.player;
  if (keep && G.track) { keep.place(G.track, (G.track.N - 5) % G.track.N, 3.1); keep.visible = true; keep.finished = false; keep.eliminated = false; keep.color = CAR_COLORS[save.color]; keep.rim = RIM_COLORS[save.rim]; G.cars = [keep]; }
  G.online = null; G.remote = null; G.ais = [];
  audio.silence();
}
function toMenu() { toMenuScene(); show('menu'); }
function goFullscreen() {
  if (!IS_TOUCH) return;
  const de = document.documentElement;
  try { const r = (de.requestFullscreen || de.webkitRequestFullscreen)?.call(de); if (r && r.catch) r.catch(() => {}); } catch (e) { /* not supported */ }
  try { screen.orientation?.lock?.('landscape').catch(() => {}); } catch (e) { /* not supported */ }
}

// =====================================================================
// BOOT
// =====================================================================
(async () => {
  requestAnimationFrame(frame);
  await loadLevel(0);
  toMenuScene();
  $('loading').classList.add('hidden');
  show(new URLSearchParams(location.search).get('room') ? 'online' : 'menu');
  window.__ready = true;
})();
// handy for automated tests and debugging in the console
window.__vr = {
  G, save, LEVELS, input, renderer, scene, camera, startCareer, loadLevel, startCountdown, showResults, Room, city, startCity, exitCity, STORY,
  sim(sec, dt = 1 / 60) { for (let t = 0; t < sec; t += dt) { G.warp += dt * 1000; updateGame(dt); } },
  autopilot(on) { G.autopilot = on; },
  get quality() { return qName; }, get scale() { return scale; }, get fps() { return dyn.fps; }, get fleet() { return fleet; },
};
