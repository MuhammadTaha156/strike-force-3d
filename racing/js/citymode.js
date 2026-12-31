// STORY missions and FREE ROAM in Port Velocity: the player's car, traffic, police, missions, side jobs,
// fuel and damage, and the city HUD (objective, GPS minimap, wanted stars, dialogues).
import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { buildCity, LOC, L, GRID, RHW, ORG, BLOCK, CURB, headingOf } from './city.js';
import { CityDriver, Traffic, Police } from './citydrive.js';
import { Car, collideCars, SPEC } from './car.js';
import { STORY, PEOPLE, JOBS, CITY_ENV } from './story.js';
import { loadGltf, nameTagTexture } from './assets.js';
import { $, clamp, fmt, mulberry32, esc, ORD, IS_TOUCH } from './util.js';
import { CAR_COLORS, RIM_COLORS } from './levels.js';

const STEP = 1 / 120, AI_EVERY = 4;
const COMPLAINTS = ['Hey! Watch the road!', 'Are you trying to kill me?!', 'Easy on the brakes!', 'I want to arrive alive!', 'My coffee is everywhere!'];
const PASSENGERS = ['Mr. Lee', 'Ms. Garcia', 'Dr. Brown', 'Mrs. Okoro', 'Mr. Novak', 'Ms. Kim'];
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
// stop a car and keep it still (the brake pedal at a standstill selects reverse)
const hold = c => { const i = c.input; i.throttle = 0; i.brake = c.vF > 0.3 ? 1 : 0; i.steer = 0; i.nitro = false; i.drift = false; };

// ---------------------------------------------------------------- markers: light beam + ground ring (+ label)
let beamTex = null;
function beamTexture() {
  if (beamTex) return beamTex;
  const c = document.createElement('canvas'); c.width = 4; c.height = 128; const g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 0, 128);
  gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.7, 'rgba(255,255,255,.3)'); gr.addColorStop(1, 'rgba(255,255,255,.85)');
  g.fillStyle = gr; g.fillRect(0, 0, 4, 128); beamTex = new THREE.CanvasTexture(c); return beamTex;
}
class Marker {
  constructor(parent, color, r = 4, label = '') {
    this.g = new THREE.Group(); this.parent = parent; this.r = r; this.t = Math.random() * 6; this.color = color;
    const col = new THREE.Color(color);
    this.beam = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.72, r * 0.72, 30, 24, 1, true), new THREE.MeshBasicMaterial({ color: col, map: beamTexture(), transparent: true, opacity: 0.7, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false }));
    this.beam.position.y = 15;
    this.ring = new THREE.Mesh(new THREE.RingGeometry(r - 0.45, r, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    this.ring.position.y = 0.24;
    this.g.add(this.beam, this.ring);
    if (label) { this.tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: nameTagTexture(label, color), transparent: true, depthWrite: false, fog: false })); this.tag.scale.set(7, 1.75, 1); this.tag.position.y = 6.5; this.g.add(this.tag); }
    parent.add(this.g);
  }
  at(x, z) { this.g.position.set(x, 0, z); this.x = x; this.z = z; return this; }
  update(dt) { this.t += dt; const k = 1 + Math.sin(this.t * 4) * 0.06; this.ring.scale.set(k, 1, k); this.beam.material.opacity = 0.55 + Math.sin(this.t * 3) * 0.15; }
  dispose() {
    this.parent.remove(this.g);
    this.g.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) { if (o.material.map && o.material.map !== beamTex) o.material.map.dispose(); o.material.dispose(); } });
  }
}

// ---------------------------------------------------------------- people (passengers)
let human = null, humanScale = 1;
async function loadHuman() {
  if (human === null) {
    human = (await loadGltf('models/Soldier.glb')) || false;
    if (human) { human.scene.updateMatrixWorld(true); const h = new THREE.Box3().setFromObject(human.scene).getSize(new THREE.Vector3()).y; humanScale = h > 0.01 ? 1.78 / h : 1; }
  }
  return human;
}
class Person {
  constructor(parent) {
    this.parent = parent; this.root = new THREE.Group(); parent.add(this.root);
    if (human) {
      const vis = cloneSkinned(human.scene); vis.scale.setScalar(humanScale);
      vis.traverse(o => { if (o.isMesh) { o.castShadow = true; o.frustumCulled = false; } });
      this.root.add(vis); this.mixer = new THREE.AnimationMixer(vis); this.acts = {};
      for (const clip of human.animations) this.acts[clip.name] = this.mixer.clipAction(clip);
    } else {
      const m = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 1.1, 4, 8), new THREE.MeshStandardMaterial({ color: 0x3a5a8a })); m.position.y = 0.85; this.root.add(m);
    }
    this.play('Idle');
  }
  play(name) { if (!this.acts || this.cur === name || !this.acts[name]) return; if (this.cur) this.acts[this.cur].fadeOut(0.25); this.acts[name].reset().fadeIn(0.25).play(); this.cur = name; }
  at(x, z, face) { this.root.position.set(x, CURB, z); this.root.rotation.y = face; this.root.visible = true; this.goal = null; this.play('Idle'); return this; }
  walkTo(x, z, speed, done) { this.goal = { x, z, speed, done }; this.play('Walk'); }
  update(dt) {
    if (this.mixer) this.mixer.update(dt);
    const g = this.goal; if (!g) return;
    const p = this.root.position, dx = g.x - p.x, dz = g.z - p.z, d = Math.hypot(dx, dz);
    if (d < 0.2) { this.goal = null; this.play('Idle'); if (g.done) g.done(); return; }
    this.root.rotation.y = Math.atan2(dx, dz);
    const s = Math.min(d, g.speed * dt); p.x += dx / d * s; p.z += dz / d * s;
  }
  dispose() { this.parent.remove(this.root); }
}

// ---------------------------------------------------------------- the mode
export class CityMode {
  // ctx: { scene, camera, getFleet, audio, input, hud, save, saveGame, toast, quality, applyEnv, startCity, exitCity, shake, setPaused }
  constructor(ctx) {
    this.ctx = ctx; this.active = false; this.world = null; this.cars = []; this.rng = mulberry32(99); this.auto = false;
    this.markers = []; this.people = []; this.extra = []; this.dialog = null; this.subT = 0; this.bannerT = 0; this.frame = 0;
    this.mm = $('minimap').getContext('2d');
    const advance = () => this.advanceDialog();
    $('cDialog').addEventListener('pointerdown', e => { e.preventDefault(); advance(); });
    $('cSkip').addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); this.skipDialog(); });
    addEventListener('keydown', e => { if (this.dialog && ['Enter', 'KeyE', 'NumpadEnter'].includes(e.code)) advance(); });
    $('crNext').addEventListener('click', () => { const i = this.result?.index; if (i != null) this.ctx.startCity({ mission: i + 1 }); });
    $('crRetry').addEventListener('click', () => { const i = this.result?.index; if (i != null) this.ctx.startCity({ mission: i }); });
    $('crRoam').addEventListener('click', () => this.ctx.startCity({ roam: true, time: this.time }));
    $('crMenu').addEventListener('click', () => this.ctx.exitCity());
  }
  get player() { return this.p; }
  allCars() { return [this.p, ...this.traffic.cars, ...this.police.units, ...this.extra]; }

  async start(opts) {
    const { Q, name } = this.ctx.quality(), low = name === 'low';
    const mission = opts.mission ?? null, time = mission !== null ? STORY[mission].time : (opts.time || 'day'), env = CITY_ENV[time];
    this.stop();
    if (this.world && (this.world.night !== !!env.night || this.worldQ !== name)) { this.world.group.traverse(o => { if (o.geometry) o.geometry.dispose(); }); this.world = null; }
    if (!this.world) { this.world = await buildCity({ Q, night: !!env.night }); this.worldQ = name; }
    this.time = time; this.env = env; this.low = low;
    this.root = new THREE.Group(); this.ctx.scene.add(this.world.group, this.root);
    await this.ctx.applyEnv(env, 7);
    await loadHuman();
    this.makeArrow();
    this.reset(low, name);
    $('cityRes').classList.add('hidden');
    if (mission !== null) this.beginStory(mission);
    else this.beginRoam(opts.spawn);
    this.active = true;
  }
  stop() {
    clearTimeout(this.resTimer); this.result = null;
    if (!this.active && !this.root) return;
    this.closeDialog(); this.clearMission(); this.clearMarkers();
    if (this.world) this.ctx.scene.remove(this.world.group);
    if (this.root) { this.ctx.scene.remove(this.root); this.root = null; }
    this.cars = []; this.active = false; this.extra = [];
    $('cityHud').classList.add('hidden'); $('cityRes').classList.add('hidden');
    this.ctx.audio.siren?.(0, 0);
  }
  reset(low, qname) {
    const s = this.ctx.save, up = s.up;
    this.p = new Car({ name: 'YOU', isPlayer: true, power: 1 + up.engine * 0.05, grip: 1 + up.tyres * 0.035, nitroCap: 1 + up.nitro * 0.22, color: CAR_COLORS[s.color] ?? CAR_COLORS[0], rim: RIM_COLORS[s.rim] ?? RIM_COLORS[0] });
    this.basePower = this.p.power;
    this.envP = { city: this.world, grip: 1, assist: !!s.set.assist };
    this.envAI = { city: this.world, grip: 1, assist: true };
    this.traffic = new Traffic(this.world, low ? 8 : qname === 'medium' ? 12 : 15, this.rng);
    this.police = new Police(this.world, this.rng, low ? 3 : 4, low ? 1 : 2);
    this.extra = []; this.health = 100; this.fuel = 1; this.acc = 0; this.stepN = 0; this.t = 0; this.frozen = 0;
    this.mission = null; this.obj = null; this.cargo = null; this.comfort = null; this.passenger = null; this.target = null; this.race = null;
    this.gps = null; this.gpsT = 0; this.lastCross = -1; this.complainT = 0; this.fuelWarn = false; this.respawn = null; this.ad = null; this.paused = false;
  }
  placePlayer(loc) {
    const p = this.p; p.pos.set(loc.x, loc.z); p.heading = loc.h || 0; p.vel.set(0, 0); p.omega = 0; p.steer = 0; p.gear = 0; p.rpm = SPEC.idle;
    p.y = this.world.groundY(loc.x, loc.z); p.savePrev();
    this.traffic.cars = this.traffic.cars.filter(c => Math.hypot(c.pos.x - loc.x, c.pos.y - loc.z) > 18);
  }
  loc(k) { return typeof k === 'string' ? LOC[k] : k; }
  // R / RESET: put the car back on the nearest street, in the right-hand lane, pointing the way it was going
  resetCar() {
    const p = this.p; if (this.frozen > 0 || this.dialog) return;
    const i = clamp(Math.round((p.pos.x - ORG) / BLOCK), 0, GRID - 1), j = clamp(Math.round((p.pos.y - ORG) / BLOCK), 0, GRID - 1);
    const dx = p.pos.x - L(i), dz = p.pos.y - L(j);
    let x, z, h;
    if (Math.abs(dx) < Math.abs(dz)) { const s = p.fwdZ >= 0 ? 1 : -1; x = L(i) - s * 3.5; z = clamp(p.pos.y, L(0), L(GRID - 1)); h = headingOf(0, s); }
    else { const s = p.fwdX >= 0 ? 1 : -1; z = L(j) + s * 3.5; x = clamp(p.pos.x, L(0), L(GRID - 1)); h = headingOf(s, 0); }
    this.placePlayer({ x, z, h });
    this.toast('Car reset');
  }

  // ================================================================ per-frame
  update(dt) {
    if (!this.active) return;
    this.frame++;
    if (this.dialog || this.paused) { this.hud(dt); return; }
    this.acc = Math.min(this.acc + dt, 0.25);
    while (this.acc >= STEP) { this.physics(STEP); this.acc -= STEP; }
    this.t += dt;
    this.world.update(dt, this.t);
    for (const m of this.markers) m.update(dt);
    if (this.objMarker) this.objMarker.update(dt);
    for (const h of this.people) h.update(dt);
    if (this.frozen > 0) { this.frozen -= dt; if (this.frozen <= 0 && this.respawn) { const r = this.respawn; this.respawn = null; r(); } }
    if (this.mission) this.updateObjective(dt); else this.updateRoam(dt);
    this.checkRedLight();
    this.traffic.manage(dt, this.p.pos.x, this.p.pos.y, [this.p, ...this.police.units, ...this.extra]);
    for (const c of this.traffic.cars) if (c.honk) { c.honk = false; const d = Math.hypot(c.pos.x - this.p.pos.x, c.pos.y - this.p.pos.y); this.ctx.audio.horn?.(Math.min(1, 12 / (d + 4))); }
    const near = this.police.units.filter(u => u.beacon).reduce((m, u) => Math.min(m, Math.hypot(u.pos.x - this.p.pos.x, u.pos.y - this.p.pos.y)), Infinity);
    this.ctx.audio.siren?.(near < 260 ? Math.min(1, 30 / (near + 10)) : 0);
    this.cars = this.allCars();
    this.hud(dt);
  }
  physics(h) {
    const p = this.p, all = this.allCars();
    this.stepN++;
    for (const c of all) if (!c.kinematic) c.savePrev();
    const tick = this.stepN % AI_EVERY === 0;
    if (this.frozen > 0 || this.raceWait) hold(p);
    else if (this.auto) { if (tick) this.autoDrive(h * AI_EVERY, all); }
    else this.ctx.input.read(p.input);
    if (this.fuel <= 0) { p.input.throttle = 0; p.input.nitro = false; }
    p.power = this.basePower * (this.health < 15 ? 0.6 : 1);
    if (tick) {
      const r = this.police.update(h * AI_EVERY, p, all);
      if (r) this.onPolice(r);
      for (const c of this.extra) {
        if (c.stopped || this.raceWait) hold(c);
        else if (c.ai) c.ai.update(h * AI_EVERY, all);
      }
      for (const c of this.traffic.cars) if (!c.kinematic) hold(c);
    }
    this.traffic.step(h, all, p, this.t);
    for (const c of all) if (!c.kinematic) c.step(h, c === p ? this.envP : this.envAI);
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      let a = all[i], b = all[j];
      if (a.kinematic && b.kinematic) continue;
      if (a.kinematic) [a, b] = [b, a];
      const dx = a.pos.x - b.pos.x, dz = a.pos.y - b.pos.y; if (dx * dx + dz * dz > 25) continue;
      const vx = a.vel.x, vz = a.vel.y, imp = collideCars(a, b);
      if (imp > 0 && b.kinematic && b.traffic && (b.pushT = (b.pushT || 0) + h) > 0.5) { b.kinematic = false; b.wrecked = true; }
      if (imp > 0.5) this.onCarHit(a, b, imp, a.vel.x - vx, a.vel.y - vz);
    }
    if (p.contact > 4) this.damage((p.contact - 4) * 0.6, p.contact);
    const burn = p.input.throttle * (0.0008 + p.rpm / 9000 * 0.0014) + (p.nitroOn ? 0.002 : 0);
    if (!this.mission || this.mission.kind !== 'story') this.fuel = Math.max(0, this.fuel - h * burn);
    else if (this.mission.index === 0) this.fuel = Math.max(0.05, this.fuel - h * burn);   // never stranded in a story mission
    this.complainT -= h;
    if (this.comfort) this.rideComfort(h);
  }
  // a dynamic car (a) touched another car (b); dvx/dvz: velocity change of a
  onCarHit(a, b, imp, dvx, dvz) {
    const p = this.p;
    for (const c of [a, b]) if (c.traffic && c.kinematic && imp > (a === p || b === p ? 2.4 : 3.5)) {
      c.kinematic = false; c.wrecked = true;
      if (c === b) { b.vel.x -= dvx; b.vel.y -= dvz; }   // the hit car takes the momentum it would have got
    }
    if (a !== p && b !== p) {
      const t = a.isTarget ? a : b.isTarget ? b : null;
      if (t && imp > 2) t.hp -= imp * 3;
      return;
    }
    const o = a === p ? b : a;
    if (imp > 2) this.damage(imp * (o.isTarget ? 0.3 : 0.7), imp);
    if (o.isTarget && imp > 1) { o.hp = Math.max(0, o.hp - imp * 7.5); this.ctx.shake(0.4); }
    if (!this.mission || this.mission.crime) {
      const mine = p.speed > Math.max(5, o.speed + 1);           // the player drove into the other car
      if (o.police && imp > 1.5 && mine) this.crime('You rammed a police car!', true);
      else if (o.traffic && imp > 3 && mine) this.crime('Hit and run!', false);
    }
  }
  damage(d, imp) {
    if (this.frozen > 0) return;
    this.health = Math.max(0, this.health - d);
    if (this.cargo) this.cargo.hp = Math.max(0, this.cargo.hp - Math.max(0, imp - 1.5) * 7);
    if (this.comfort) this.comfort.hp = Math.max(0, this.comfort.hp - imp * 4);
    if (this.passenger && imp > 3 && this.complainT <= 0) { this.complainT = 6; this.say(this.passenger.key, COMPLAINTS[(this.rng() * COMPLAINTS.length) | 0], this.passenger.name); }
    this.ctx.shake(Math.min(1, imp / 12));
    if (this.health <= 0) this.onWrecked();
  }
  rideComfort(h) {
    const p = this.p, c = this.comfort, over = p.speed - c.limit;
    if (over > 0) c.hp -= over * 2.2 * h;
    if (Math.abs(p.axF) > 7) c.hp -= (Math.abs(p.axF) - 7) * 2 * h;
    if (Math.abs(p.slipR) > 0.12 && p.speed > 5) c.hp -= 12 * h;
    c.hp = Math.max(0, c.hp);
    c.warn = over > 0;
  }
  crime(text, always) {
    if (this.mission && !this.mission.crime) return;
    const seen = this.police.wanted > 0 || this.police.sees(this.p) || (always && this.rng() < 0.6);
    if (!seen) return;
    if (this.police.raise(1)) this.toast(text + (this.police.wanted === 1 ? ' The police are after you!' : ''));
  }
  checkRedLight() {
    const p = this.p, i = Math.round((p.pos.x - ORG) / BLOCK), j = Math.round((p.pos.y - ORG) / BLOCK), id = i + j * GRID;
    const inside = i >= 0 && j >= 0 && i < GRID && j < GRID && Math.abs(p.pos.x - L(i)) < RHW - 1 && Math.abs(p.pos.y - L(j)) < RHW - 1;
    if (!inside) { if (this.lastCross >= 0 && (Math.abs(p.pos.x - L(i)) > RHW + 6 || Math.abs(p.pos.y - L(j)) > RHW + 6)) this.lastCross = -1; return; }
    if (this.lastCross === id || !this.world.lit.has(id)) return;
    this.lastCross = id;
    const axis = Math.abs(p.vel.x) > Math.abs(p.vel.y) ? 'x' : 'z';
    if (p.speed < 6 || this.world.signalAt(id, axis, this.t) !== 'R' || this.mission) return;
    if (this.police.sees(p, 110)) this.crime('You ran a red light!', false);
    else if (this.rng() < 0.35 && this.ctx.save.coins >= 50) { this.ctx.save.coins -= 50; this.ctx.saveGame(); this.toast('Traffic camera: red light fine, -50 coins'); }
  }
  onPolice(r) {
    if (r === 'escaped') { this.toast('You lost the police!'); return; }
    if (this.mission) { this.police.removeAll(); this.fail('BUSTED! The police caught you.'); return; }
    const s = this.ctx.save, fine = Math.min(500, Math.floor(s.coins * 0.1));
    s.coins -= fine; this.ctx.saveGame();
    this.banner('BUSTED', fine ? `Fine: ${fine} coins` : '', '#4d8bff');
    this.police.removeAll();
    this.freeze(2.8, () => { this.placePlayer(LOC.POLICE); });
  }
  onWrecked() {
    if (this.mission) { this.fail('Your car is wrecked!'); return; }
    const s = this.ctx.save, fee = Math.min(200, s.coins); s.coins -= fee; this.ctx.saveGame();
    this.banner('WRECKED', `Towed to the garage: ${fee} coins`, '#ff3b30');
    this.police.removeAll();
    this.freeze(2.8, () => { this.health = 100; this.placePlayer(LOC.GARAGE); });
  }
  freeze(t, then) { this.frozen = t; this.respawn = then; }
  farFromPlayer(c) { const p = this.p, d = Math.hypot(c.pos.x - p.pos.x, c.pos.y - p.pos.y); return d > 45 || (d > 20 && !this.world.sight(p.pos.x, p.pos.y, c.pos.x, c.pos.y)); }

  // ================================================================ story / jobs
  beginStory(i) {
    const def = STORY[i];
    this.placePlayer(LOC[def.start]);
    this.traffic.fill(this.p.pos.x, this.p.pos.y, [this.p]);
    if (i === 0) this.fuel = 0.22;
    this.runMission({ kind: 'story', index: i, title: def.title, reward: def.reward, steps: def.steps });
    this.banner(`MISSION ${i + 1}`, def.title.toUpperCase(), '#ffcf3f');
  }
  beginRoam(spawn) {
    this.mission = null; this.obj = null;
    this.placePlayer(spawn || LOC.GARAGE);
    this.traffic.fill(this.p.pos.x, this.p.pos.y, [this.p]);
    this.roamMarkers();
    this.banner('FREE ROAM', 'Drive into a marker to start a job', '#35ff6a');
  }
  roamMarkers() {
    this.clearMarkers();
    const next = this.ctx.save.story || 0;
    if (next < STORY.length) {
      const l = LOC[STORY[next].start], m = new Marker(this.root, '#ffcf3f', 5, 'MISSION ' + (next + 1)).at(l.x, l.z);
      m.job = { id: 'story', index: next }; this.markers.push(m);
    }
    const spotOf = { taxi: { x: -22, z: 184.6, h: -Math.PI / 2, r: 5 }, parking: { x: -112, z: 136, h: 0, r: 5 }, repair: { x: -246, z: 207, h: 0, r: 5 } };
    for (const j of JOBS) {
      const l = spotOf[j.id] || LOC[j.at], m = new Marker(this.root, j.color, 4.5, j.label).at(l.x, l.z);
      m.job = { id: j.id, loc: l }; this.markers.push(m);
    }
    for (const m of this.markers) m.armed = Math.hypot(m.x - this.p.pos.x, m.z - this.p.pos.y) > m.r + 3;
  }
  clearMarkers() { for (const m of this.markers) m.dispose(); this.markers = []; }
  updateRoam(dt) {
    const p = this.p;
    let prompt = '';
    for (const m of this.markers) {
      const d = Math.hypot(m.x - p.pos.x, m.z - p.pos.y);
      if (d > m.r + 4) m.armed = true;
      if (d < m.r + 1 && m.armed) {
        prompt = `Stop here: ${m.job.id === 'story' ? 'start ' + STORY[m.job.index].title.toUpperCase() : m.tagText || JOBS.find(j => j.id === m.job.id).label}`;
        if (p.speed < 2.5) { m.armed = false; this.startJob(m.job); return; }
      }
    }
    if (this.health <= 0 && !(this.frozen > 0)) { this.onWrecked(); return; }
    if (this.fuel <= 0 && p.speed < 1 && !(this.frozen > 0)) {
      const fee = Math.min(150, this.ctx.save.coins); this.ctx.save.coins -= fee; this.ctx.saveGame();
      this.banner('OUT OF FUEL', `Towed to the gas station: ${fee} coins`, '#ff8a2a');
      this.freeze(2.8, () => { this.fuel = 0.35; this.placePlayer(LOC.GAS); });
    }
    if (this.fuel < 0.15 && !this.fuelWarn) { this.fuelWarn = true; this.toast('Low fuel! Drive to the gas station (orange marker).'); }
    if (this.fuel > 0.3) this.fuelWarn = false;
    this.setPrompt(prompt);
  }
  startJob(job) {
    const s = this.ctx.save, p = this.p;
    if (job.id === 'story') { this.clearMarkers(); this.beginStoryHere(job.index); return; }
    if (job.id === 'fuel') {
      if (this.fuel > 0.97) { this.toast('The tank is already full'); return; }
      const cost = Math.ceil((1 - this.fuel) * 160);
      if (s.coins < cost) { this.toast(`Fuel costs ${cost} coins. Not enough coins!`); return; }
      s.coins -= cost; this.ctx.saveGame();
      this.runMission({ kind: 'service', title: 'Fuel', reward: 0, steps: [{ do: 'refuel' }], quiet: true });
      this.toast(`Refueling: ${cost} coins`); return;
    }
    if (job.id === 'repair') {
      if (this.health > 97) { this.toast('Your car is in perfect shape'); return; }
      const cost = Math.ceil((100 - this.health) * 6);
      if (s.coins < cost) { this.toast(`Repair costs ${cost} coins. Not enough coins!`); return; }
      s.coins -= cost; this.ctx.saveGame(); this.health = 100;
      this.banner('REPAIRED', `-${cost} coins`, '#35ff6a'); this.ctx.audio.jingle?.(true); return;
    }
    if (job.id === 'taxi') {
      const a = this.randomSpot(110, 300, p.pos.x, p.pos.y), b = this.randomSpot(260, 520, a.x, a.z), d = Math.hypot(b.x - a.x, b.z - a.z), name = PASSENGERS[(this.rng() * PASSENGERS.length) | 0];
      this.runMission({ kind: 'job', title: 'Taxi Job', reward: Math.round(160 + d * 0.9), steps: [
        { do: 'pickup', at: a, who: 'FARE', name, text: `Pick up ${name}` },
        { do: 'say', who: 'FARE', name, text: 'Hi! Take me to this address, please. I am in a hurry.' },
        { do: 'goto', to: b, text: `Drive ${name} to the address`, time: Math.round(d / 8.5 + 30) },
        { do: 'drop' }] });
      return;
    }
    if (job.id === 'delivery') {
      const b = this.randomSpot(260, 520, p.pos.x, p.pos.y), d = Math.hypot(b.x - p.pos.x, b.z - p.pos.y);
      this.runMission({ kind: 'job', title: 'Delivery Job', reward: Math.round(140 + d * 0.8), steps: [{ do: 'cargo' }, { do: 'goto', to: b, text: 'Deliver the fragile parcel', time: Math.round(d / 9 + 25) }] });
      return;
    }
    if (job.id === 'parking') this.runMission({ kind: 'job', title: 'Parking Challenge', reward: 300, steps: [{ do: 'park', at: 'random', text: 'Park in the green bay', time: 45 }] });
  }
  beginStoryHere(i) {
    const def = STORY[i];
    if (def.time !== this.time) { this.ctx.startCity({ mission: i }); return; }   // other time of day: rebuild the lighting
    this.runMission({ kind: 'story', index: i, title: def.title, reward: def.reward, steps: def.steps });
    this.banner(`MISSION ${i + 1}`, def.title.toUpperCase(), '#ffcf3f');
  }
  randomSpot(min, max, x, z) {
    const sp = this.world.spots;
    for (let k = 0; k < 200; k++) { const s = sp[(this.rng() * sp.length) | 0], d = Math.hypot(s.x - x, s.z - z); if (d > min && d < max) return { ...s, r: 5 }; }
    return { ...sp[0], r: 5 };
  }
  runMission(m) {
    this.clearMarkers(); this.clearMission();
    this.mission = { ...m, k: -1, crime: false };
    this.nextStep();
  }
  clearMission() {
    if (this.objMarker) { this.objMarker.dispose(); this.objMarker = null; }
    for (const h of this.people) h.dispose(); this.people = [];
    this.extra = []; this.cargo = null; this.comfort = null; this.passenger = null; this.target = null; this.race = null; this.raceWait = false;
    if (this.bay) { this.root.remove(this.bay); this.bay = null; }
    this.obj = null; this.mission = null; this.gps = null;
    if (this.traffic) this.traffic.max = this.traffic.baseMax ?? this.traffic.max;
    this.setPrompt('');
  }
  nextStep() {
    const m = this.mission; if (!m) return;
    m.k++; this.obj = null;
    if (this.objMarker) { this.objMarker.dispose(); this.objMarker = null; }
    const st = m.steps[m.k];
    if (!st) { this.pass(); return; }
    switch (st.do) {
      case 'talk': this.openDialog(st.lines, () => this.nextStep()); break;
      case 'say': this.say(st.who, st.text, st.name); this.nextStep(); break;
      case 'goto': this.setObj({ kind: 'goto', loc: this.loc(st.to), text: st.text, time: st.time }); break;
      case 'refuel': this.setObj({ kind: 'refuel', text: 'Refueling... stay still', t: 0 }); break;
      case 'pickup': this.startPickup(st); break;
      case 'drop': this.dropPassenger(); this.nextStep(); break;
      case 'cargo': this.cargo = { hp: 100 }; this.nextStep(); break;
      case 'comfort': this.comfort = { hp: 100, limit: st.limit / 3.6 }; this.nextStep(); break;
      case 'wanted': this.police.setWanted(st.stars); this.police.ambush(this.p, 2); this.nextStep(); break;
      case 'escape': this.setObj({ kind: 'escape', text: st.text }); break;
      case 'chase': this.startChase(st); break;
      case 'race': this.startRace(st); break;
      case 'park': this.startPark(st); break;
      default: this.nextStep();
    }
  }
  setObj(o) {
    this.obj = o; o.timeLeft = o.time; this.gpsT = 0;
    if (o.loc && !o.noMarker) this.objMarker = new Marker(this.root, o.loc.color || '#ffcf3f', Math.max(3, o.loc.r || 5)).at(o.loc.x, o.loc.z);
  }
  // where the GPS and the test autopilot should go
  objTarget() {
    const o = this.obj; if (!o) return null;
    if (o.kind === 'chase' && this.target) return { x: this.target.pos.x, z: this.target.pos.y, car: this.target };
    if (o.kind === 'race') { const q = o.pts[Math.min(o.cp, o.pts.length - 1)]; return { x: q.x, z: q.z }; }
    if (o.kind === 'park') return { x: o.bay.x, z: o.bay.z, bay: o.bay };
    if (o.loc) return { x: o.loc.x, z: o.loc.z, r: o.loc.r };
    return null;
  }
  updateObjective(dt) {
    const o = this.obj, p = this.p;
    if (!o) { this.setPrompt(''); return; }
    if (o.timeLeft !== undefined && !this.raceWait) { o.timeLeft -= dt; if (o.timeLeft <= 0) { this.fail("Time's up!"); return; } }
    let prompt = '';
    const dist = o.loc ? Math.hypot(o.loc.x - p.pos.x, o.loc.z - p.pos.y) : 0;
    switch (o.kind) {
      case 'goto': {
        if (dist < (o.loc.r || 5) + 1) { prompt = 'Stop here'; if (p.speed < 2) { o.hold = (o.hold || 0) + dt; if (o.hold > 0.35) { this.nextStep(); return; } } } else o.hold = 0;
        break;
      }
      case 'refuel': {
        if (p.speed < 1) { o.t += dt; this.fuel = Math.min(1, this.fuel + dt * 0.45); }
        prompt = `Refueling... ${Math.round(this.fuel * 100)}%`;
        if (o.t > 2.2) { this.fuel = 1; this.nextStep(); return; }
        break;
      }
      case 'pickup': {
        const h = o.person;
        if (!o.boarding && dist < 9) { prompt = `Stop next to ${o.name}`; if (p.speed < 1.5) { o.boarding = true; const rx = -p.fwdZ, rz = p.fwdX; h.walkTo(p.pos.x + rx * 1.3, p.pos.y + rz * 1.3, 1.9, () => { h.root.visible = false; this.passenger = { key: o.who, name: o.name }; this.say(o.who, 'Hello! Thanks for picking me up.', o.name); this.nextStep(); }); } }
        if (o.boarding) { prompt = `${o.name} is getting in...`; this.frozen = Math.max(this.frozen, 0.05); }
        break;
      }
      case 'escape': if (this.police.wanted === 0) { this.nextStep(); return; } prompt = this.police.seen ? 'They can see you! Break the line of sight.' : 'Hide! Stay out of sight...'; break;
      case 'chase': if (this.updateChase(dt)) return; break;
      case 'race': if (this.updateRace(dt)) return; break;
      case 'park': if (this.updatePark(dt)) return; prompt = this.parkPrompt; break;
    }
    if (this.cargo && this.cargo.hp <= 0) { this.fail('The parcel is broken!'); return; }
    if (this.comfort && this.comfort.hp <= 0) { this.fail(`${this.passenger?.name || 'Your passenger'} got out. Too rough!`); return; }
    if (this.comfort?.warn && this.frame % 120 === 0) this.toast('Too fast! Stay under ' + Math.round(this.comfort.limit * 3.6) + ' km/h');
    this.setPrompt(prompt);
  }
  startPickup(st) {
    const l = this.loc(st.at), rx = Math.cos(l.h), rz = -Math.sin(l.h);         // right of the stop heading = the sidewalk
    const who = PEOPLE[st.who], name = st.name || who?.name || 'Passenger';
    const h = new Person(this.root).at(l.x + rx * 3.7, l.z + rz * 3.7, Math.atan2(-rx, -rz));
    this.people.push(h);
    this.setObj({ kind: 'pickup', loc: { ...l, r: 5, color: '#35a8ff' }, text: st.text, person: h, who: st.who, name, noMarker: false });
  }
  dropPassenger() {
    const p = this.p; if (!this.passenger) return;
    const rx = -p.fwdZ, rz = p.fwdX, h = new Person(this.root).at(p.pos.x + rx * 1.4, p.pos.y + rz * 1.4, Math.atan2(rx, rz));
    this.people.push(h); h.walkTo(p.pos.x + rx * 5, p.pos.y + rz * 5, 1.6, () => {});
    this.passenger = null; this.comfort = null;
  }
  startChase(st) {
    const p = this.p;
    let best = null;
    for (let k = 0; k < 60; k++) { const id = (this.rng() * 49) | 0, [x, z] = this.world.nodePos(id), d = Math.hypot(x - p.pos.x, z - p.pos.y); if (d > 120 && d < 200) { best = { id, x, z }; break; } }
    best = best || { id: 24, x: 0, z: 0 };
    const nb = this.world.neighbors(best.id)[0], [bx, bz] = this.world.nodePos(nb), dx = Math.sign(bx - best.x), dz = Math.sign(bz - best.z);
    const c = new Car({ name: st.car.name, color: st.car.color, power: 0.9 });
    c.pos.set(best.x + dx * 15 - dz * 3, best.z + dz * 15 + dx * 3); c.heading = headingOf(dx, dz); c.savePrev();
    c.ai = new CityDriver(c, this.world, { mode: 'flee', target: p, vmax: 28, skill: 0.7, rng: this.rng }); c.ai.canTeleport = () => this.farFromPlayer(c);
    c.hp = 100; c.isTarget = true;
    this.extra.push(c); this.target = c;
    this.setObj({ kind: 'chase', text: st.text, time: st.time, farT: 0 });
  }
  updateChase(dt) {
    const c = this.target, p = this.p, o = this.obj;
    const d = Math.hypot(c.pos.x - p.pos.x, c.pos.y - p.pos.y);
    if (c.hp <= 0 && !c.stopped) { c.stopped = true; c.ai = null; this.say('DIAZ', 'Target stopped! Good work.'); o.endT = 2.2; this.ctx.audio.jingle?.(true); }
    if (c.stopped) { o.endT -= dt; if (o.endT <= 0) { this.nextStep(); return true; } }
    else {
      if (c.ai) c.ai.vmax = d > 160 ? 17 : d > 90 ? 24 : 30;         // he only races when you are close
      o.farT = d > 330 ? o.farT + dt : 0; if (o.farT > 20) { this.fail(`${c.name} got away!`); return true; }
    }
    return false;
  }
  startRace(st) {
    const pts = st.route.map(([x, z]) => ({ x, z })), p = this.p;
    const dx = Math.sign(pts[1].x - pts[0].x), dz = Math.sign(pts[1].z - pts[0].z), rx = -dz, rz = dx, h = headingOf(dx, dz);
    const slot = (k) => ({ x: pts[0].x - dx * (8 + Math.floor(k / 2) * 9) + rx * (k % 2 ? 2.6 : -2.6), z: pts[0].z - dz * (8 + Math.floor(k / 2) * 9) + rz * (k % 2 ? 2.6 : -2.6), h });
    this.placePlayer(slot(0));
    this.traffic.baseMax = this.traffic.baseMax ?? this.traffic.max;
    this.traffic.max = Math.round(this.traffic.baseMax * 0.25);
    this.traffic.cars = this.traffic.cars.filter(c => Math.hypot(c.pos.x - pts[0].x, c.pos.y - pts[0].z) > 120).slice(0, this.traffic.max);
    const rivals = st.rivals.map((r, k) => {
      const c = new Car({ name: r.name, color: r.color, power: 0.88 + r.skill * 0.12 }), s = slot(k + 1);
      c.pos.set(s.x, s.z); c.heading = s.h; c.savePrev();
      c.ai = new CityDriver(c, this.world, { mode: 'route', vmax: 28 + r.skill * 16, skill: r.skill, side: 0, rng: this.rng, racer: true }); c.ai.cornerK = 0.72 + 0.25 * r.skill; c.ai.brakeA = 5 + 2.5 * r.skill; c.ai.setPath(pts); c.ai.fixedPath = true; c.ai.canTeleport = () => this.farFromPlayer(c);
      c.rival = true; return c;
    });
    this.extra.push(...rivals);
    const track = new CityDriver(p, this.world); track.setPath(pts);
    this.race = { pts, rivals, track, finished: [] };
    this.raceWait = true; this.countT = 3.6;
    this.setObj({ kind: 'race', text: st.text, pts, cp: 1 });
    this.cpMarker = this.objMarker = new Marker(this.root, '#ffcf3f', 7).at(pts[1].x, pts[1].z);
  }
  updateRace(dt) {
    const r = this.race, o = this.obj, p = this.p;
    if (this.raceWait) {
      this.countT -= dt;
      const n = Math.ceil(this.countT - 0.6);
      if (n !== this.lastCount) { this.lastCount = n; if (n > 0 && n <= 3) { this.bigCount(String(n)); this.ctx.audio.beep(false); } }
      if (this.countT <= 0.6) { this.raceWait = false; this.bigCount('GO!'); this.ctx.audio.beep(true); }
      return false;
    }
    const cp = o.pts[o.cp];
    if (Math.hypot(cp.x - p.pos.x, cp.z - p.pos.y) < 14) {
      o.cp++; this.ctx.audio.click();
      if (o.cp >= o.pts.length) {
        const place = 1 + r.finished.length;
        if (place === 1) { this.nextStep(); return true; }
        this.fail(`You finished ${ORD(place)}. Only a win counts!`); return true;
      }
      const q = o.pts[o.cp]; if (this.objMarker) this.objMarker.at(q.x, q.z);
    }
    for (const c of r.rivals) if (!c.done && c.ai.length - c.ai.progress() < 8) { c.done = true; r.finished.push(c); c.stopped = true; }
    const me = r.track.progress() + 0;
    o.place = 1 + r.rivals.filter(c => c.done || c.ai.progress() > me).length;
    return false;
  }
  startPark(st) {
    let bay;
    if (st.at === 'random') { const k = (this.rng() * 12) | 0, row = this.rng() < 0.5; bay = { x: L(1) + RHW + 4 + 3 + (k + 0.5) * 2.9, z: row ? 120.75 : 150.25, h: row ? 0 : Math.PI, w: 2.9, l: 5.5, painted: true }; }
    else { const l = LOC[st.at]; bay = { x: l.x, z: l.z, h: l.h, w: 3.4, l: 6, painted: false }; }
    const g = new THREE.Group(); g.position.set(bay.x, CURB + 0.02, bay.z); g.rotation.y = bay.h;
    const lm = new THREE.MeshBasicMaterial({ color: 0x35ff6a, toneMapped: false });
    for (const [w, l, x, z] of [[bay.w, 0.14, 0, -bay.l / 2], [bay.w, 0.14, 0, bay.l / 2], [0.14, bay.l, -bay.w / 2, 0], [0.14, bay.l, bay.w / 2, 0]]) { const q = new THREE.Mesh(new THREE.PlaneGeometry(w, l).rotateX(-Math.PI / 2), lm); q.position.set(x, 0.01, z); g.add(q); }
    const fill = new THREE.Mesh(new THREE.PlaneGeometry(bay.w, bay.l).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x35ff6a, transparent: true, opacity: 0.18, depthWrite: false })); g.add(fill);
    const coneGeo = new THREE.ConeGeometry(0.2, 0.6, 10).translate(0, 0.3, 0), coneMat = new THREE.MeshStandardMaterial({ color: 0xff6a00, roughness: 0.6 }), cones = [];
    for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [-1, 0], [1, 0]]) {
      const m = new THREE.Mesh(coneGeo, coneMat); m.position.set(x * (bay.w / 2 + 0.35), 0, z * (bay.l / 2 + 0.1)); m.castShadow = true; g.add(m);
      cones.push({ m, down: false });
    }
    this.root.add(g); this.bay = g;
    this.setObj({ kind: 'park', bay, text: st.text, time: st.time, cones, hits: 0, hold: 0, loc: { x: bay.x, z: bay.z, r: 3, color: '#35ff6a' }, noMarker: true });
    this.parkPrompt = '';
  }
  updatePark(dt) {
    const o = this.obj, b = o.bay, p = this.p, ch = Math.cos(b.h), sh = Math.sin(b.h);
    const fwdX = -sh, fwdZ = -ch, rgtX = ch, rgtZ = -sh, dx = p.pos.x - b.x, dz = p.pos.y - b.z;
    const along = dx * fwdX + dz * fwdZ, lat = dx * rgtX + dz * rgtZ, ang = Math.abs(wrap(p.heading - b.h)), dist = Math.hypot(dx, dz);
    // cones: knocked over when the car body reaches them
    const pf = p.fwdX, pz = p.fwdZ;
    for (const c of o.cones) {
      if (c.down) continue;
      const wp = new THREE.Vector3(); c.m.getWorldPosition(wp);
      const qx = wp.x - p.pos.x, qz = wp.z - p.pos.y, lz = qx * pf + qz * pz, lx = qx * -pz + qz * pf;
      if (Math.abs(lx) < SPEC.halfW + 0.2 && Math.abs(lz) < SPEC.halfL + 0.2) { c.down = true; c.m.rotation.z = 1.4; c.m.position.y = 0.2; o.hits++; this.ctx.audio.impact(0.2); this.toast(`Cone hit! (${o.hits})`); }
    }
    if (this.mission.kind === 'story' && o.hits > 2) { this.fail('You knocked over too many cones!'); return true; }
    if (dist < 14) this.parkPrompt = `Parking: ${Math.max(0, Math.hypot(along, lat) - 0.3).toFixed(1)} m off · angle ${Math.round(ang * 57.3)}°` + (Math.abs(lat) < 0.7 && Math.abs(along) < 1.1 && ang < 0.21 ? ' · STOP!' : '');
    else this.parkPrompt = '';
    if (Math.abs(lat) < 0.7 && Math.abs(along) < 1.1 && ang < 0.21 && p.speed < 0.4) { o.hold += dt; if (o.hold > 0.9) {
      if (this.mission.kind === 'job') this.mission.reward = Math.max(60, this.mission.reward - o.hits * 80);
      this.nextStep(); return true; } }
    else o.hold = 0;
    return false;
  }
  pass() {
    const m = this.mission; if (!m) return;
    const s = this.ctx.save, reward = m.reward || 0;
    this.clearMission();
    s.coins += reward;
    if (m.kind === 'story') s.story = Math.max(s.story || 0, m.index + 1);
    this.ctx.saveGame();
    if (m.kind === 'service') { this.roamMarkers(); return; }
    this.ctx.audio.jingle?.(true);
    this.banner(m.kind === 'story' ? 'MISSION PASSED' : 'JOB DONE', reward ? `+${reward.toLocaleString()} coins` : '', '#ffcf3f');
    if (m.kind === 'story') this.showResult(m, true, reward);
    else this.roamMarkers();
  }
  fail(reason) {
    const m = this.mission; if (!m) return;
    this.clearMission();
    this.ctx.audio.jingle?.(false);
    this.banner(m.kind === 'story' ? 'MISSION FAILED' : 'JOB FAILED', reason, '#ff3b30');
    if (m.kind === 'story') this.showResult(m, false, 0, reason);
    else this.roamMarkers();
  }
  showResult(m, ok, reward, reason = '') {
    this.result = m;
    clearTimeout(this.resTimer);
    this.resTimer = setTimeout(() => {
      if (!this.active || this.result !== m) return;
      const last = m.index >= STORY.length - 1;
      $('crKind').textContent = `STORY · MISSION ${m.index + 1}`;
      $('crTitle').textContent = ok ? 'MISSION PASSED' : 'MISSION FAILED';
      $('crTitle').style.color = ok ? '' : '#ff5a4a';
      $('crMsg').textContent = ok ? (last ? 'THE END. You are the King of Port Velocity!' : `Next: ${STORY[m.index + 1].title}`) : reason;
      $('crCoins').innerHTML = reward ? `<span class="coin"></span>+${reward.toLocaleString()}` : '';
      $('crNext').classList.toggle('hidden', !ok || last);
      $('crRetry').classList.toggle('hidden', ok);
      $('cityRes').classList.remove('hidden');
      this.bannerT = 0; $('cBanner').style.opacity = 0;
      this.paused = true;
      this.ctx.audio.silence();
    }, 2600);
  }

  // ================================================================ dialogues, subtitles, banners
  openDialog(lines, done) {
    if (this.auto) { done(); return; }          // test autopilot: no reading
    this.dialog = { lines, k: 0, done };
    $('cDialog').classList.remove('hidden');
    this.showLine();
    this.ctx.audio.silence();
  }
  showLine() {
    const d = this.dialog, [who, text] = d.lines[d.k], P = PEOPLE[who] || { name: who, color: '#fff' };
    $('cdFace').textContent = P.name[0]; $('cdFace').style.background = P.color;
    $('cdWho').textContent = P.name.toUpperCase() + (P.role ? '  ·  ' + P.role : '');
    $('cdText').textContent = text;
    $('cdNext').textContent = d.k < d.lines.length - 1 ? (IS_TOUCH ? 'TAP TO CONTINUE ▶' : 'CLICK / ENTER TO CONTINUE ▶') : (IS_TOUCH ? 'TAP TO DRIVE ▶' : 'CLICK / ENTER TO DRIVE ▶');
  }
  advanceDialog() {
    const d = this.dialog; if (!d) return;
    this.ctx.audio.click();
    if (++d.k < d.lines.length) { this.showLine(); return; }
    this.closeDialog(); d.done();
  }
  skipDialog() { const d = this.dialog; if (!d) return; this.closeDialog(); d.done(); }
  closeDialog() { this.dialog = null; $('cDialog').classList.add('hidden'); }
  say(who, text, name) {
    const P = PEOPLE[who] || { name: name || who, color: '#fff' };
    $('cSub').innerHTML = `<b style="color:${P.color}">${esc(name || P.name)}:</b> ${esc(text)}`;
    $('cSub').classList.remove('hidden'); this.subT = 4.5;
  }
  banner(title, sub = '', color = '#ffcf3f') {
    $('cbTitle').textContent = title; $('cbTitle').style.color = color; $('cbSub').textContent = sub;
    $('cBanner').style.opacity = 1; this.bannerT = 3;
  }
  bigCount(t) { $('cCount').textContent = t; $('cCount').style.opacity = 1; this.countShowT = 0.9; }
  setPrompt(t) { if (t !== this.promptTxt) { this.promptTxt = t; $('cPrompt').textContent = t; $('cPrompt').classList.toggle('hidden', !t); } }
  toast(t) { this.ctx.toast(t); }

  // ================================================================ GPS arrow, HUD, minimap
  makeArrow() {
    const s = new THREE.Shape(); s.moveTo(0, 1.1); s.lineTo(0.75, 0); s.lineTo(0.28, 0); s.lineTo(0.28, -0.9); s.lineTo(-0.28, -0.9); s.lineTo(-0.28, 0); s.lineTo(-0.75, 0); s.closePath();
    this.arrow = new THREE.Mesh(new THREE.ShapeGeometry(s).scale(0.7, 0.7, 0.7).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffcf3f, transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }));
    this.arrow.renderOrder = 3; this.root.add(this.arrow);
  }
  hud(dt) {
    const p = this.p, o = this.obj, tgt = this.objTarget();
    // GPS route (recomputed every second)
    this.gpsT -= dt;
    if (tgt && this.gpsT <= 0) { this.gpsT = 1; this.gps = o.kind === 'race' ? { pts: o.pts.slice(o.cp) } : this.world.route(p.pos.x, p.pos.y, p.fwdX, p.fwdZ, tgt.x, tgt.z, 0); }
    if (!tgt) this.gps = null;
    // arrow above the car towards the next turn
    let ax = null, az = null;
    if (tgt) {
      const dT = Math.hypot(tgt.x - p.pos.x, tgt.z - p.pos.y);
      if (dT < 30 || !this.gps) { ax = tgt.x; az = tgt.z; }
      else for (const q of this.gps.pts) if (Math.hypot(q.x - p.pos.x, q.z - p.pos.y) > 16) { ax = q.x; az = q.z; break; }
    }
    this.arrow.visible = ax !== null && !this.dialog && Math.hypot(tgt.x - p.pos.x, tgt.z - p.pos.y) > 7;
    if (this.arrow.visible) { this.arrow.position.set(p.rx ?? p.pos.x, (p.ry ?? p.y) + 2.7, p.rz ?? p.pos.y); this.arrow.rotation.y = Math.atan2(-(ax - p.pos.x), -(az - p.pos.y)); }
    // texts
    let objTxt = o ? o.text || '' : '';
    if (tgt && o && o.kind !== 'race' && o.kind !== 'refuel') objTxt += `  ·  ${Math.round(Math.hypot(tgt.x - p.pos.x, tgt.z - p.pos.y))} m`;
    if (!o && !this.mission) objTxt = 'FREE ROAM: drive into a marker';
    if (o && o.kind === 'race') objTxt = `${o.text}  ·  POSITION ${o.place || 1}/${this.race.rivals.length + 1}  ·  CHECKPOINT ${Math.min(o.cp, o.pts.length - 1)}/${o.pts.length - 1}`;
    if (objTxt !== this.objTxt) { this.objTxt = objTxt; $('cObj').textContent = objTxt; }
    const tl = o && o.timeLeft !== undefined ? Math.max(0, o.timeLeft) : null;
    $('cTimer').textContent = tl !== null ? fmt(tl).replace(/\.\d+$/, '') : '';
    $('cTimer').classList.toggle('warn', tl !== null && tl < 15);
    // wanted stars
    const w = this.police.wanted, lit = this.police.seen || ((this.frame >> 4) & 1), wk = w + ':' + lit;
    if (wk !== this.wk) { this.wk = wk; $('cWanted').innerHTML = w ? `<span class="${lit ? 'on' : ''}">${'★'.repeat(w)}</span><span class="off">${'★'.repeat(5 - w)}</span>` : ''; }
    // meters
    const bars = [['FUEL', this.fuel * 100, this.fuel < 0.15 ? '#ff3b30' : '#ffcf3f'], ['CAR', this.health, this.health < 30 ? '#ff3b30' : '#35ff6a']];
    if (this.cargo) bars.push(['PARCEL', this.cargo.hp, '#35a8ff']);
    if (this.comfort) bars.push(['COMFORT', this.comfort.hp, this.comfort.warn ? '#ff3b30' : '#ff8ad8']);
    if (this.target && !this.target.stopped) bars.push([this.target.name.toUpperCase(), this.target.hp, '#ff3b30']);
    const bk = bars.map(b => b[0] + Math.round(b[1])).join();
    if (bk !== this.bk) { this.bk = bk; $('cMeters').innerHTML = bars.map(([n, v, c]) => `<div class="meter"><span>${n}</span><i><b style="width:${clamp(v, 0, 100).toFixed(0)}%;background:${c}"></b></i></div>`).join(''); }
    const ct = this.ctx.save.coins.toLocaleString(); if (ct !== this.ct) { this.ct = ct; document.querySelectorAll('#cityHud .coinTxt').forEach(e => { e.textContent = ct; }); }
    // timed texts
    if (this.subT > 0) { this.subT -= dt; if (this.subT <= 0) $('cSub').classList.add('hidden'); }
    if (this.bannerT > 0) { this.bannerT -= dt; $('cBanner').style.opacity = Math.min(1, this.bannerT * 2); }
    if (this.countShowT > 0) { this.countShowT -= dt; $('cCount').style.opacity = Math.min(1, this.countShowT * 2.5); }
    this.ctx.hud.speedo(p);
    if (this.frame % 2 === 0) this.drawMap();
  }
  drawMap() {
    const m = this.mm, p = this.p, px = p.rx ?? p.pos.x, pz = p.rz ?? p.pos.y, k = 1.2, R = 146;
    const th = -Math.PI / 2 - Math.atan2(p.fwdZ, p.fwdX), cs = Math.cos(th), sn = Math.sin(th);
    const scr = (x, z) => { const dx = (x - px) * k, dz = (z - pz) * k; return [150 + dx * cs - dz * sn, 150 + dx * sn + dz * cs]; };
    m.clearRect(0, 0, 300, 300);
    m.save(); m.beginPath(); m.arc(150, 150, R, 0, 7); m.clip();
    m.fillStyle = '#141619'; m.fillRect(0, 0, 300, 300);
    m.translate(150, 150); m.rotate(th); m.scale(k, k); m.translate(-px, -pz);
    m.drawImage(this.world.map, -300, -300, 600, 600);
    if (this.gps && this.gps.pts.length) {
      m.beginPath(); m.moveTo(px, pz); for (const q of this.gps.pts) m.lineTo(q.x, q.z);
      m.strokeStyle = '#d84cff'; m.lineWidth = 6 / k; m.lineJoin = 'round'; m.stroke();
    }
    m.restore();
    const dot = (x, z, col, r = 7, label = '') => {
      let [sx, sy] = scr(x, z); const dx = sx - 150, dy = sy - 150, d = Math.hypot(dx, dy);
      if (d > R - 10) { sx = 150 + dx / d * (R - 10); sy = 150 + dy / d * (R - 10); }
      m.beginPath(); m.arc(sx, sy, r, 0, 7); m.fillStyle = col; m.fill(); m.lineWidth = 2.5; m.strokeStyle = '#000'; m.stroke();
      if (label) { m.fillStyle = '#000'; m.font = 'bold 12px Arial'; m.textAlign = 'center'; m.textBaseline = 'middle'; m.fillText(label, sx, sy + 0.5); }
    };
    for (const mk of this.markers) dot(mk.x, mk.z, mk.color, 9, mk.job.id === 'story' ? 'M' : (JOBS.find(j => j.id === mk.job.id)?.icon || ''));
    const tgt = this.objTarget(); if (tgt) dot(tgt.x, tgt.z, tgt.car ? '#ff3b30' : '#ffcf3f', 9);
    for (const u of this.police.units) if (u.beacon || Math.hypot(u.pos.x - px, u.pos.y - pz) < 120) dot(u.pos.x, u.pos.y, u.beacon ? ((this.frame >> 3) & 1 ? '#ff3b30' : '#3a7bff') : '#9ab', 5);
    for (const c of this.extra) if (c.rival) dot(c.pos.x, c.pos.y, '#ff8a2a', 6);
    // player arrow
    m.save(); m.translate(150, 150); m.beginPath(); m.moveTo(0, -11); m.lineTo(8, 9); m.lineTo(0, 4); m.lineTo(-8, 9); m.closePath();
    m.fillStyle = '#35ff6a'; m.fill(); m.lineWidth = 2.5; m.strokeStyle = '#000'; m.stroke(); m.restore();
    m.beginPath(); m.arc(150, 150, R, 0, 7); m.lineWidth = 5; m.strokeStyle = 'rgba(0,0,0,.65)'; m.stroke();
    m.fillStyle = '#fff'; m.font = 'bold 15px Arial'; m.textAlign = 'center'; m.textBaseline = 'middle';
    const [nx, ny] = scr(px, pz - 1000), nd = Math.hypot(nx - 150, ny - 150); m.fillText('N', 150 + (nx - 150) / nd * (R - 14), 150 + (ny - 150) / nd * (R - 14));
  }

  // ================================================================ test autopilot (drives to the objective)
  autoDrive(dt, all) {
    const p = this.p, o = this.obj, tgt = this.objTarget();
    if (!this.ad) { this.ad = new CityDriver(p, this.world, { vmax: 30, skill: 0.85, rng: this.rng, racer: true }); this.ad.brakeA = 8.5; this.ad.cornerK = 0.9; }
    const ad = this.ad;
    if (!o || o.kind === 'refuel' || (o.kind === 'pickup' && o.boarding)) { hold(p); return; }
    if (o.kind === 'escape') {   // drive to the street crossing that is farthest from every police car
      const us = this.police.units.filter(x => !x.leaving);
      ad.mode = 'route'; ad.vmax = 60;
      this.escT = (this.escT || 0) - dt;
      if (this.escT <= 0 || ad.length - ad.progress() < 20) {
        this.escT = 4; let best = null, bd = -1;
        for (let id = 0; id < 49; id++) {
          const [x, z] = this.world.nodePos(id), dMe = Math.hypot(x - p.pos.x, z - p.pos.y);
          if (dMe < 120) continue;
          const dPol = us.reduce((m, u) => Math.min(m, Math.hypot(u.pos.x - x, u.pos.y - z)), 1e9) - dMe * 0.3;
          if (dPol > bd) { bd = dPol; best = [x, z]; }
        }
        if (best) ad.routeTo(best[0], best[1]);
      }
    } else if (!tgt) { hold(p); return; }
    else if (o.kind === 'chase') { ad.mode = 'chase'; ad.target = this.target; ad.vmax = 45; }
    else if (o.kind === 'race') { ad.mode = 'route'; ad.vmax = 70; if (ad.pathFor !== 'race') { ad.setPath(o.pts); ad.pathFor = 'race'; } }
    else {
      ad.mode = 'route'; ad.vmax = o.kind === 'park' ? 9 : this.comfort ? this.comfort.limit * 0.85 : 30;
      const key = o.kind + ':' + tgt.x.toFixed(1) + ',' + tgt.z.toFixed(1);
      if (ad.pathFor !== key || (ad.off > 25 && (this.repT = (this.repT || 0) + dt) > 3)) {
        this.repT = 0; ad.routeTo(tgt.x, tgt.z, true); ad.pathFor = key;
        if (tgt.bay) { const b = tgt.bay, fx = -Math.sin(b.h), fz = -Math.cos(b.h); ad.path.splice(ad.path.length - 1, 1, { x: b.x - fx * 14, z: b.z - fz * 14 }, { x: b.x - fx * 6, z: b.z - fz * 6 }, { x: b.x, z: b.z }); ad.setPath(ad.path, true); }
      }
    }
    ad.update(dt, all);
    if (o.kind === 'park' && ad.length - ad.progress() < 0.6) hold(p);
  }
}
