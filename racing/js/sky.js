// Physically based sky (three.js Sky / Preetham model) + procedural clouds, stars and moon.
// Rendered ONCE per level into a cube map, so the per-frame cost is a single texture lookup.
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';

const EXTRA = /* glsl */`
uniform float uCover; uniform vec3 uCloudLit; uniform vec3 uCloudShade; uniform vec3 uHaze; uniform float uHazeH;
uniform float uNight; uniform float uSeed; uniform vec3 uMoonDir;
float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float h31(vec3 p) { p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y); }
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 6; i++) { s += a * vn(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; } return s / 0.984; }
vec3 nightSky(vec3 d) {
  float h = max(d.y, 0.0);
  vec3 col = mix(vec3(0.012, 0.016, 0.032), vec3(0.002, 0.004, 0.012), pow(h, 0.5));
  vec3 sp = d * 240.0; vec3 ip = floor(sp); float r = h31(ip);
  if (r > 0.982) {
    vec3 c = ip + 0.5 + (vec3(h31(ip + 1.3), h31(ip + 2.7), h31(ip + 4.1)) - 0.5) * 0.5;
    col += vec3(0.85, 0.9, 1.0) * ((r - 0.982) / 0.018) * 0.9 * smoothstep(0.45, 0.0, length(sp - c)) * smoothstep(0.02, 0.2, d.y);
  }
  float band = exp(-pow(dot(d, normalize(vec3(0.35, 0.45, 0.82))) * 3.2, 2.0));
  col += vec3(0.025, 0.026, 0.036) * band * fbm(d.xz * 7.0 + d.y * 3.0) * smoothstep(0.0, 0.3, d.y);
  float m = dot(d, uMoonDir);
  col += vec3(1.0, 0.98, 0.92) * smoothstep(0.99955, 0.99972, m) * 1.8 + vec3(0.05, 0.06, 0.09) * pow(max(m, 0.0), 40.0);
  return col;
}
`;
const COMPOSE = /* glsl */`
vec3 col = uNight > 0.5 ? nightSky(direction) : retColor;
float up = direction.y;
if (up > 0.0) {
  vec2 cp = direction.xz / (up + 0.12) * 1.35 + uSeed;
  float d = fbm(cp);
  float cov = smoothstep(1.0 - uCover - 0.06, 1.0 - uCover + 0.32, d);
  vec2 so = normalize(vSunDirection.xz + vec2(1e-4)) * 0.09;
  float lit = clamp(0.5 + (d - fbm(cp + so)) * 4.5, 0.0, 1.0);
  vec3 cc = mix(uCloudShade, uCloudLit, lit);
  cc *= 1.0 + pow(max(dot(direction, vSunDirection), 0.0), 6.0) * 0.7 * (1.0 - uNight);
  col = mix(col, cc, cov * smoothstep(0.0, 0.1, up));
}
col = mix(col, uHaze, clamp(1.0 - smoothstep(0.0, uHazeH, up), 0.0, 1.0));
gl_FragColor = vec4(col, 1.0);
`;

export function bakeSky(renderer, env, sunDir, res) {
  const rt = new THREE.WebGLCubeRenderTarget(res, { type: THREE.HalfFloatType, generateMipmaps: false });
  const cubeCam = new THREE.CubeCamera(1, 6000, rt);
  const sky = new Sky();
  sky.scale.setScalar(4000);
  const s = env.sky, night = !!env.night;
  const brightness = night ? 1 : 0.7 + 0.3 * Math.min(1, env.sun.elev / 30);   // roughly matches the Preetham sky radiance
  const uniforms = THREE.UniformsUtils.merge([Sky.SkyShader.uniforms, {
    uCover: { value: s.cover ?? 0.4 }, uHazeH: { value: s.hazeH ?? 0.08 }, uNight: { value: night ? 1 : 0 }, uSeed: { value: (env.seed || 0) * 0.37 },
    uCloudLit: { value: new THREE.Vector3(...(s.cloudLit || [1, 1, 1])).multiplyScalar(brightness * (night ? 1 : 1.25)) },
    uCloudShade: { value: new THREE.Vector3(...(s.cloudShade || [0.5, 0.55, 0.6])).multiplyScalar(brightness) },
    uHaze: { value: new THREE.Color(env.fog.color) },
    uMoonDir: { value: sunDir.clone() },
  }]);
  uniforms.turbidity.value = s.turbidity ?? 3; uniforms.rayleigh.value = s.rayleigh ?? 1;
  uniforms.mieCoefficient.value = 0.005; uniforms.mieDirectionalG.value = 0.8;
  uniforms.sunPosition.value.copy(sunDir);
  const fs = Sky.SkyShader.fragmentShader
    .replace('void main() {', EXTRA + '\nvoid main() {')
    .replace('gl_FragColor = vec4( retColor, 1.0 );', COMPOSE);
  sky.material = new THREE.ShaderMaterial({ name: 'BakedSky', uniforms, vertexShader: Sky.SkyShader.vertexShader, fragmentShader: fs, side: THREE.BackSide, depthWrite: false });
  const scene = new THREE.Scene(); scene.add(sky);
  cubeCam.update(renderer, scene);
  sky.geometry.dispose(); sky.material.dispose();
  return rt;
}
