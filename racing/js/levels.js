// Level / game configuration.
// mode: 'race' (finish top 3), 'time' (beat the medal times), 'elim' (last car is knocked out every lap)

const DAY_FOG = 0xc9d6e2;

export const LEVELS = [
  {
    name: 'Green Valley', desc: 'Sunny countryside with gentle curves. Learn the basics.', mode: 'race', laps: 2, ai: 3, skill: 0.3,
    track: { seed: 11, radius: 270, wobble: 0.30, points: 11, hills: 7, stretch: 1.25 },
    env: {
      hdr: 'quarry_01_1k', exposure: 0.62, sun: { elev: 42, az: 140, color: 0xfff1dc, int: 3.1 },
      sky: { turbidity: 2.4, rayleigh: 1.0, cover: 0.42, cloudLit: [1.0, 0.98, 0.95], cloudShade: [0.55, 0.6, 0.68], hazeH: 0.07 },
      fog: { color: DAY_FOG, density: 0.0009 },
      ground: 'grass', shoulder: 'grass', road: 'asphalt', barrier: 'armco',
      foliage: { broad: 520, pine: 320, leaf: 'green', grass: 1.0 }, rocks: 0, lamps: true, stands: true, led: 0xc8f0ff,
    },
    card: 'linear-gradient(135deg,#2e6b2e,#79b84a)',
  },
  {
    name: 'Sunrise Coast', desc: 'Early morning run along the sea. Rolling hills.', mode: 'race', laps: 3, ai: 4, skill: 0.34,
    track: { seed: 23, radius: 300, wobble: 0.42, points: 13, hills: 11, stretch: 1.2 },
    env: {
      hdr: 'blouberg_sunrise_2_1k', exposure: 0.55, sun: { elev: 9, az: 80, color: 0xffc58a, int: 2.8 },
      sky: { turbidity: 6, rayleigh: 2.2, cover: 0.38, cloudLit: [1.0, 0.78, 0.6], cloudShade: [0.45, 0.42, 0.5], hazeH: 0.09 },
      fog: { color: 0xe6c7a6, density: 0.0010 },
      ground: 'grass', shoulder: 'sand', road: 'asphalt', barrier: 'armco', beach: true,
      foliage: { broad: 380, pine: 120, leaf: 'green', grass: 0.8 }, rocks: 60, water: { level: -3 }, lamps: true, led: 0xffe0b0,
    },
    card: 'linear-gradient(135deg,#d9814a,#f3c86b)',
  },
  {
    name: 'City Circuit', desc: 'Street race between skyscrapers. Tight corners!', mode: 'race', laps: 3, ai: 5, skill: 0.4,
    track: { seed: 37, radius: 230, wobble: 0.55, points: 15, hills: 3, stretch: 1.25 },
    env: {
      hdr: 'env', exposure: 0.6, sun: { elev: 55, az: 200, color: 0xfff6ea, int: 3.0 },
      sky: { turbidity: 4, rayleigh: 1.2, cover: 0.3, cloudLit: [1, 1, 1], cloudShade: [0.6, 0.63, 0.7], hazeH: 0.06 },
      fog: { color: 0xcfd5da, density: 0.0011 },
      ground: 'concrete', shoulder: 'concrete', road: 'road', barrier: 'jersey',
      foliage: { broad: 0, pine: 0, grass: 0 }, rocks: 0, city: { count: 120 }, lamps: true, led: 0xc8f0ff,
    },
    card: 'linear-gradient(135deg,#3a4656,#8a9bb0)',
  },
  {
    name: 'Canyon Time Trial', desc: 'Just you and the clock. Win a gold medal!', mode: 'time', laps: 2, ai: 0, skill: 1,
    track: { seed: 61, radius: 260, wobble: 0.55, points: 14, hills: 14, stretch: 1.3 },
    env: {
      hdr: 'venice_sunset_1k', exposure: 0.56, sun: { elev: 24, az: 230, color: 0xffd2a0, int: 3.0 },
      sky: { turbidity: 5, rayleigh: 1.6, cover: 0.25, cloudLit: [1, 0.88, 0.75], cloudShade: [0.55, 0.5, 0.52], hazeH: 0.08 },
      fog: { color: 0xe3c4a0, density: 0.0008 },
      ground: 'sand', shoulder: 'sand', road: 'asphalt', barrier: 'armco', canyon: true,
      foliage: { broad: 0, pine: 0, grass: 0.35, dry: true }, rocks: 260, lamps: true, led: 0xffd090,
    },
    card: 'linear-gradient(135deg,#8a4b2a,#e0a060)',
  },
  {
    name: 'Storm Highway', desc: 'Heavy rain, wet road, lightning. Brake early!', mode: 'race', laps: 3, ai: 5, skill: 0.4,
    track: { seed: 71, radius: 320, wobble: 0.36, points: 12, hills: 9, stretch: 1.35 },
    env: {
      hdr: 'quarry_01_1k', envInt: 0.55, exposure: 0.9, sun: { elev: 50, az: 160, color: 0xb9c4d4, int: 0.8 },
      sky: { turbidity: 10, rayleigh: 0.6, cover: 0.97, cloudLit: [0.42, 0.44, 0.48], cloudShade: [0.16, 0.17, 0.2], hazeH: 0.14, storm: true },
      fog: { color: 0x59606a, density: 0.0022 },
      ground: 'grass', shoulder: 'grass', road: 'road', barrier: 'armco', wet: true, weather: 'rain', grip: 0.86,
      foliage: { broad: 420, pine: 260, leaf: 'green', grass: 0.8, dark: true }, rocks: 0, lamps: true, led: 0xfff2a0,
    },
    card: 'linear-gradient(135deg,#2a3340,#61707f)',
  },
  {
    name: 'Autumn Forest', desc: 'Elimination! Last car is knocked out every lap.', mode: 'elim', laps: 4, ai: 5, skill: 0.2,
    track: { seed: 83, radius: 280, wobble: 0.45, points: 13, hills: 12, stretch: 1.2 },
    env: {
      hdr: 'quarry_01_1k', exposure: 0.6, sun: { elev: 20, az: 120, color: 0xffd9a8, int: 2.8 },
      sky: { turbidity: 6, rayleigh: 1.4, cover: 0.55, cloudLit: [1, 0.9, 0.8], cloudShade: [0.5, 0.5, 0.55], hazeH: 0.1 },
      fog: { color: 0xd8c8b0, density: 0.0014 },
      ground: 'grass', shoulder: 'grass', road: 'asphalt', barrier: 'armco', autumn: true,
      foliage: { broad: 900, pine: 200, leaf: 'autumn', grass: 0.7, dry: true }, rocks: 40, lamps: true, led: 0xffe6b0,
    },
    card: 'linear-gradient(135deg,#8a3a14,#e08a2a)',
  },
  {
    name: 'Desert Sunset', desc: 'High-speed desert dunes in golden light.', mode: 'race', laps: 3, ai: 6, skill: 0.44,
    track: { seed: 41, radius: 330, wobble: 0.5, points: 13, hills: 16, stretch: 1.25 },
    env: {
      hdr: 'venice_sunset_1k', exposure: 0.5, sun: { elev: 6, az: 250, color: 0xffa860, int: 3.0 },
      sky: { turbidity: 9, rayleigh: 3, cover: 0.3, cloudLit: [1, 0.7, 0.45], cloudShade: [0.45, 0.35, 0.4], hazeH: 0.1 },
      fog: { color: 0xe0b48a, density: 0.0008 },
      ground: 'sand', shoulder: 'sand', road: 'asphalt', barrier: 'armco', dunes: true,
      foliage: { broad: 0, pine: 0, grass: 0.25, dry: true }, rocks: 200, lamps: true, led: 0xffc880,
    },
    card: 'linear-gradient(135deg,#a5482a,#f0a548)',
  },
  {
    name: 'Snow Peaks', desc: 'Icy mountain pass with falling snow. Less grip!', mode: 'race', laps: 3, ai: 6, skill: 0.4,
    track: { seed: 97, radius: 290, wobble: 0.48, points: 14, hills: 15, stretch: 1.2 },
    env: {
      hdr: 'quarry_01_1k', exposure: 0.55, sun: { elev: 28, az: 110, color: 0xffffff, int: 2.6 },
      sky: { turbidity: 3, rayleigh: 1.1, cover: 0.7, cloudLit: [1, 1, 1], cloudShade: [0.62, 0.66, 0.74], hazeH: 0.11 },
      fog: { color: 0xdfe6ee, density: 0.0015 },
      ground: 'snow', shoulder: 'snow', road: 'asphalt', barrier: 'armco', weather: 'snow', grip: 0.8, snowy: true,
      foliage: { broad: 0, pine: 900, grass: 0, snowy: true }, rocks: 80, lamps: true, led: 0x80d4ff,
    },
    card: 'linear-gradient(135deg,#7a8ca8,#e8f0ff)',
  },
  {
    name: 'Neon Nights', desc: 'Night street race through a glowing, wet city.', mode: 'race', laps: 3, ai: 6, skill: 0.48,
    track: { seed: 109, radius: 240, wobble: 0.55, points: 15, hills: 4, stretch: 1.25 },
    env: {
      hdr: 'moonless_golf_1k', envInt: 1.6, exposure: 1.0, night: true, sun: { elev: 35, az: 30, color: 0x8fa8ff, int: 0.25 },
      sky: { cover: 0.35, cloudLit: [0.1, 0.1, 0.14], cloudShade: [0.03, 0.03, 0.05], hazeH: 0.1 },
      fog: { color: 0x0b0d16, density: 0.0016 },
      ground: 'concrete', shoulder: 'concrete', road: 'road', barrier: 'jersey', wet: true,
      foliage: { broad: 0, pine: 0, grass: 0 }, rocks: 0, city: { count: 130, neon: true }, lamps: true, led: 0xff40b8,
    },
    card: 'linear-gradient(135deg,#2a0a4a,#d0208a)',
  },
  {
    name: 'Midnight Grand Prix', desc: 'The final: floodlit night circuit, 7 rivals.', mode: 'race', laps: 3, ai: 7, skill: 0.55,
    track: { seed: 53, radius: 300, wobble: 0.55, points: 15, hills: 8, stretch: 1.3 },
    env: {
      hdr: 'moonless_golf_1k', envInt: 1.4, exposure: 1.0, night: true, sun: { elev: 35, az: 30, color: 0x8fa8ff, int: 0.3 },
      sky: { cover: 0.25, cloudLit: [0.12, 0.12, 0.16], cloudShade: [0.03, 0.03, 0.05], hazeH: 0.08 },
      fog: { color: 0x05070c, density: 0.0014 },
      ground: 'grass', shoulder: 'grass', road: 'asphalt', barrier: 'armco',
      foliage: { broad: 360, pine: 300, leaf: 'green', grass: 0.8, dark: true }, rocks: 0, lamps: true, stands: true, flood: true, led: 0x7fd0ff,
    },
    card: 'linear-gradient(135deg,#0b1030,#3b3f8a)',
  },
];

export const CAR_COLORS = [0xd8231b, 0x1e5bff, 0xffcf3f, 0x161616, 0xf2f2f2, 0x18a558, 0xff6a00, 0x8a2be2, 0x00b8d4, 0xff3d9a];
export const RIM_COLORS = [0xd9d9d9, 0x222222, 0xc8a24a, 0x9aa0a8];
export const AI_NAMES = ['K. Rossi', 'M. Kato', 'L. Silva', 'A. Novak', 'R. Khan', 'D. Ivanov', 'J. Park', 'S. Meyer', 'T. Okafor'];

// Upgrades: each level costs coins and gives a small boost
export const UPGRADES = {
  engine: { name: 'ENGINE', desc: 'More power & top speed', cost: [1200, 2800, 5500] },
  tyres: { name: 'TYRES', desc: 'More grip in corners', cost: [1000, 2400, 5000] },
  nitro: { name: 'NITRO', desc: 'Bigger, faster-charging nitro', cost: [800, 2000, 4200] },
};

export const REWARDS = { race: [700, 450, 300, 120], time: { gold: 700, silver: 450, bronze: 300, none: 100 }, online: [400, 200] };

// Graphics presets. Resolution scales are adjusted at runtime to hold the frame rate.
export const QUALITY = {
  low: { label: 'LOW', maxScale: 1.0, minScale: 0.55, shadow: 1024, shadowSize: 34, soft: false, post: false, bloomRes: 0, physicalPaint: false,
    trees: 0.45, grass: 0.35, terrainSeg: 170, skyRes: 256, rain: 350, texMax: 512, treeShadows: false, flare: false, antiTile: false },
  medium: { label: 'MEDIUM', maxScale: 1.5, minScale: 0.65, shadow: 2048, shadowSize: 44, soft: true, post: true, bloomRes: 0.5, physicalPaint: true,
    trees: 0.75, grass: 0.7, terrainSeg: 230, skyRes: 512, rain: 700, texMax: 1024, treeShadows: true, flare: true, antiTile: true },
  high: { label: 'HIGH', maxScale: 2.0, minScale: 0.75, shadow: 2048, shadowSize: 58, soft: true, post: true, bloomRes: 1, physicalPaint: true,
    trees: 1.0, grass: 1.0, terrainSeg: 300, skyRes: 512, rain: 1300, texMax: 1024, treeShadows: true, flare: true, antiTile: true },
};
