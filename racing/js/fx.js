// Visual effects. Each effect type is a single draw call (points / instanced / line segments).
import * as THREE from 'three';
import { TX } from './assets.js';

const PARTICLE_VS = /* glsl */`
attribute float aSize; attribute float aAlpha; attribute vec3 aColor;
varying float vAlpha; varying vec3 vColor; uniform float uScale;
void main() {
  vAlpha = aAlpha; vColor = aColor;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(aSize * uScale / -mv.z, 0.0, 512.0);
  gl_Position = projectionMatrix * mv;
}`;
const PARTICLE_FS = /* glsl */`
uniform sampler2D uMap; varying float vAlpha; varying vec3 vColor;
void main() { vec4 t = texture2D(uMap, gl_PointCoord); gl_FragColor = vec4(t.rgb * vColor, t.a * vAlpha); if (gl_FragColor.a < 0.004) discard; }`;

class Particles {
  constructor(max, map, additive) {
    this.max = max; this.n = 0;
    this.pos = new Float32Array(max * 3); this.vel = new Float32Array(max * 3); this.size = new Float32Array(max); this.alpha = new Float32Array(max);
    this.col = new Float32Array(max * 3).fill(1); this.life = new Float32Array(max); this.max0 = new Float32Array(max); this.grow = new Float32Array(max); this.grav = new Float32Array(max); this.a0 = new Float32Array(max);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3)); g.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1)); g.setAttribute('aColor', new THREE.BufferAttribute(this.col, 3));
    this.mat = new THREE.ShaderMaterial({ uniforms: { uMap: { value: map }, uScale: { value: 400 } }, vertexShader: PARTICLE_VS, fragmentShader: PARTICLE_FS,
      transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending });
    this.points = new THREE.Points(g, this.mat); this.points.frustumCulled = false; this.geo = g;
  }
  spawn(x, y, z, vx, vy, vz, size, life, alpha = 1, grow = 0, grav = 0, r = 1, gC = 1, b = 1) {
    if (this.n >= this.max) return;
    const i = this.n++;
    this.pos.set([x, y, z], i * 3); this.vel.set([vx, vy, vz], i * 3); this.col.set([r, gC, b], i * 3);
    this.size[i] = size; this.life[i] = life; this.max0[i] = life; this.alpha[i] = alpha; this.a0[i] = alpha; this.grow[i] = grow; this.grav[i] = grav;
  }
  update(dt) {
    for (let i = 0; i < this.n; i++) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {   // swap-remove
        const j = --this.n;
        if (i !== j) {
          for (const arr of [this.pos, this.vel, this.col]) { arr[i * 3] = arr[j * 3]; arr[i * 3 + 1] = arr[j * 3 + 1]; arr[i * 3 + 2] = arr[j * 3 + 2]; }
          for (const arr of [this.size, this.life, this.max0, this.alpha, this.a0, this.grow, this.grav]) arr[i] = arr[j];
        }
        i--; continue;
      }
      this.vel[i * 3 + 1] -= this.grav[i] * dt;
      this.pos[i * 3] += this.vel[i * 3] * dt; this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt; this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      const k = this.life[i] / this.max0[i];
      this.size[i] += this.grow[i] * dt; this.alpha[i] = this.a0[i] * k;
    }
    this.geo.setDrawRange(0, this.n);
    for (const a of ['position', 'aSize', 'aAlpha', 'aColor']) this.geo.attributes[a].needsUpdate = true;
  }
  clear() { this.n = 0; this.geo.setDrawRange(0, 0); }
}

export class FX {
  constructor(scene, Q, low) {
    this.scene = scene; this.low = low;
    this.group = new THREE.Group(); scene.add(this.group);
    // skid marks: instanced quads in a ring buffer
    const sg = new THREE.PlaneGeometry(0.26, 1).rotateX(-Math.PI / 2);
    this.skids = new THREE.InstancedMesh(sg, new THREE.MeshBasicMaterial({ color: 0x080808, transparent: true, opacity: 0.24, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -5 }), low ? 900 : 2000);
    this.skids.count = 0; this.skids.frustumCulled = false; this.skidHead = 0; this.group.add(this.skids);
    this.smoke = new Particles(low ? 90 : 220, TX.smoke(), false);
    this.sparks = new Particles(low ? 80 : 200, TX.spark(), true);
    this.flames = new Particles(64, TX.flame(), true);
    this.lights = new Particles(200, TX.lamp(), true);   // per-frame light glares (head/brake lights at night, police beacons)
    this.group.add(this.smoke.points, this.sparks.points, this.flames.points, this.lights.points);
    // headlight pools on the road (night)
    this.pools = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: TX.headPool(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -6 }), 12);
    this.pools.count = 0; this.pools.frustumCulled = false; this.group.add(this.pools);
    this.weather = null; this.Q = Q;
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._v = new THREE.Vector3(); this._s = new THREE.Vector3(); this._e = new THREE.Euler();
  }
  setWeather(kind) {
    if (this.weatherObj) { this.group.remove(this.weatherObj); this.weatherObj.geometry.dispose(); this.weatherObj = null; }
    this.weather = kind;
    const n = kind === 'snow' ? Math.round(this.Q.rain * 0.8) : this.Q.rain;
    if (!kind) return;
    const pos = new Float32Array(n * (kind === 'rain' ? 6 : 3)); this.wPos = pos; this.wN = n;
    for (let i = 0; i < n; i++) this.resetDrop(i, true);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    if (kind === 'rain') this.weatherObj = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xaab4c4, transparent: true, opacity: 0.38, depthWrite: false }));
    else this.weatherObj = new THREE.Points(g, new THREE.PointsMaterial({ map: TX.flake(), size: 0.16, transparent: true, depthWrite: false, opacity: 0.9 }));
    this.weatherObj.frustumCulled = false; this.group.add(this.weatherObj);
    this.wOrigin = new THREE.Vector3();
  }
  resetDrop(i, randomY) {
    const p = this.wPos, rain = this.weather === 'rain', o = this.wOrigin || { x: 0, y: 0, z: 0 };
    const x = o.x + (Math.random() - 0.5) * 60, z = o.z + (Math.random() - 0.5) * 60, y = o.y + (randomY ? Math.random() * 30 - 5 : 25);
    if (rain) { p.set([x, y, z, x + 0.15, y - 0.9, z + 0.05], i * 6); } else p.set([x, y, z], i * 3);
  }
  skid(x, y, z, yaw, len = 1) {
    this._m.compose(this._v.set(x, y + 0.02, z), this._q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), this._s.set(1, 1, len * 1.05));
    this.skids.setMatrixAt(this.skidHead, this._m);
    this.skidHead = (this.skidHead + 1) % this.skids.instanceMatrix.count;
    this.skids.count = Math.min(this.skids.instanceMatrix.count, this.skids.count + 1);
    this.skids.instanceMatrix.needsUpdate = true;
  }
  clear() { this.skids.count = 0; this.skidHead = 0; this.smoke.clear(); this.sparks.clear(); this.flames.clear(); }
  // per-frame: cars emit smoke / sparks / flames; weather follows the camera
  update(dt, camera, cars, fleet, opts) {
    const scale = innerHeight * 0.5 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    for (const p of [this.smoke, this.sparks, this.flames, this.lights]) p.mat.uniforms.uScale.value = scale;
    this.flames.n = 0; this.lights.n = 0; let pools = 0;
    for (const c of cars) {
      if (!c.visible) continue;
      const v = c.speed, h = c.rh ?? c.heading, s = Math.sin(h), co = Math.cos(h);
      c.fxT = (c.fxT || 0) - dt;
      const sliding = (Math.abs(c.slipR) > 0.17 || (c.input.drift && Math.abs(c.slipR) > 0.1)) && v > 8 && !c.dust;
      if (c.fxT <= 0 && (sliding || (c.dust && v > 10) || (opts.wet && v > 22))) {
        c.fxT = this.low ? 0.09 : 0.045;
        const back = fleet.localToWorld(c, (Math.random() - 0.5) * 1.6, 0.35, 2.0, this._v);
        if (sliding) this.smoke.spawn(back.x, back.y, back.z, (Math.random() - 0.5) * 1.5 + c.vel.x * 0.2, 0.7 + Math.random(), (Math.random() - 0.5) * 1.5 + c.vel.y * 0.2, 1.8, 1.6, 0.55, 2.6, 0, 1, 1, 1);
        else if (c.dust) this.smoke.spawn(back.x, back.y, back.z, c.vel.x * 0.15, 0.6 + Math.random() * 0.6, c.vel.y * 0.15, 2.2, 1.8, 0.5, 3.4, 0, ...opts.dustColor);
        else this.smoke.spawn(back.x, back.y - 0.1, back.z, c.vel.x * 0.5, 0.4, c.vel.y * 0.5, 1.6, 0.7, 0.32, 3.5, 0, 0.85, 0.88, 0.92);
      }
      // continuous skid marks: one quad per ~0.9 m of sliding, stretched to the distance travelled
      const rx = c.rx ?? c.pos.x, rz = c.rz ?? c.pos.y;
      if (sliding && !c.dust) {
        if (c.skidX === undefined) { c.skidX = rx; c.skidZ = rz; }
        const d = Math.hypot(rx - c.skidX, rz - c.skidZ);
        if (d > 0.9) {
          const yaw = Math.atan2(-(rx - c.skidX), -(rz - c.skidZ)), mx = (rx + c.skidX) / 2, mz = (rz + c.skidZ) / 2;
          const cs = Math.cos(h), sn = Math.sin(h);
          for (const side of [-0.84, 0.84]) {
            const wx = mx + side * cs + 1.5 * sn, wz = mz - side * sn + 1.5 * cs;
            this.skid(wx, c.ry ?? c.y, wz, yaw, Math.min(d, 4));
          }
          c.skidX = rx; c.skidZ = rz;
        }
      } else c.skidX = undefined;
      if (c.scrape > 2 || c.impact > 3) {
        const n = Math.min(12, 2 + c.impact * 1.5);
        for (let k = 0; k < n; k++) {
          const p = fleet.localToWorld(c, (Math.random() - 0.5) * 2, 0.4, (Math.random() - 0.5) * 4, this._v);
          this.sparks.spawn(p.x, p.y, p.z, c.vel.x * 0.6 + (Math.random() - 0.5) * 6, 1 + Math.random() * 4, c.vel.y * 0.6 + (Math.random() - 0.5) * 6, 0.1 + Math.random() * 0.06, 0.35, 1, 0, 9.8);
        }
        c.impact = 0;
      }
      if (c.nitroOn) for (const side of [-0.32, 0.32]) {
        const p = fleet.localToWorld(c, side, 0.42, 2.38, this._v), k = 0.7 + Math.random() * 0.6;
        this.flames.spawn(p.x, p.y, p.z, 0, 0, 0, 0.5 * k, 1e-3, 1);
      }
      if (c.beacon) {           // police light bar: red / blue flashing
        const on = (opts.time * 5) % 2 < 1;
        for (const side of [-1, 1]) {
          const b = fleet.localToWorld(c, side * 0.4, 1.3, 0.3, this._v), red = side < 0;
          this.lights.spawn(b.x, b.y, b.z, 0, 0, 0, 1.5, 1e-3, red === on ? 1 : 0.2, 0, 0, red ? 1 : 0.15, red ? 0.08 : 0.35, red ? 0.06 : 1);
        }
      }
      if (c.smoking && Math.random() < dt * 7) {   // damaged engine
        const f = fleet.localToWorld(c, (Math.random() - 0.5) * 0.8, 1.0, -1.4, this._v);
        this.smoke.spawn(f.x, f.y, f.z, c.vel.x * 0.4, 1.2 + Math.random(), c.vel.y * 0.4, 1.0, 1.5, 0.5, 2.2, 0, 0.25, 0.25, 0.27);
      }
      if (opts.night) {
        // lamps only glare towards the side they face
        const dx = camera.position.x - (c.rx ?? c.pos.x), dz = camera.position.z - (c.rz ?? c.pos.y), dl = Math.hypot(dx, dz) || 1;
        const facing = (-s * dx - co * dz) / dl;           // +1: camera in front of the car, -1: behind it
        const front = 0.2 + 0.8 * Math.max(0, facing), rear = 0.3 + 0.7 * Math.max(0, -facing);
        const braking = c.input.brake > 0 && (c.vF ?? 1) > 0.5;
        for (const side of [-0.62, 0.62]) {
          const hl = fleet.localToWorld(c, side, 0.65, -2.08, this._v); this.lights.spawn(hl.x, hl.y, hl.z, 0, 0, 0, 1.6, 1e-3, 0.9 * front, 0, 0, 1, 0.95, 0.85);
          const tl = fleet.localToWorld(c, side * 1.05, 0.72, 2.12, this._v);
          this.lights.spawn(tl.x, tl.y, tl.z, 0, 0, 0, braking ? 1.5 : 0.9, 1e-3, (braking ? 1 : 0.6) * rear, 0, 0, 1, 0.12, 0.07);
        }
        if (pools < 12) {
          const p = fleet.localToWorld(c, 0, 0.04, -11, this._v);
          this._m.compose(p, this._q.setFromEuler(this._e.set(c.pitch || 0, h, 0, 'YXZ')), this._s.set(8, 1, 18));   // tilted with the car on hills
          this.pools.setMatrixAt(pools++, this._m);
        }
      }
    }
    this.pools.count = pools; this.pools.instanceMatrix.needsUpdate = true;
    this.smoke.update(dt); this.sparks.update(dt); this.flames.update(0); this.lights.update(0);
    if (this.weatherObj) {
      this.wOrigin.copy(camera.position);
      const p = this.wPos, rain = this.weather === 'rain', o = this.wOrigin;
      for (let i = 0; i < this.wN; i++) {
        const b = i * (rain ? 6 : 3);
        if (rain) { const dy = 24 * dt; p[b + 1] -= dy; p[b + 4] -= dy; p[b] += 3 * dt; p[b + 3] += 3 * dt; }
        else { p[b + 1] -= 1.6 * dt; p[b] += Math.sin(p[b + 1] * 0.7 + i) * 0.6 * dt; p[b + 2] += 0.4 * dt; }
        if (p[b + 1] < o.y - 6 || Math.abs(p[b] - o.x) > 32 || Math.abs(p[b + 2] - o.z) > 32) this.resetDrop(i, false);
      }
      this.weatherObj.geometry.attributes.position.needsUpdate = true;
    }
  }
}
