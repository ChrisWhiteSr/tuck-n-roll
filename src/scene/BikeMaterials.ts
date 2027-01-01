/**
 * MOTOFIT // APEX — procedural PBR material factory + the small geometry toolkit
 * (lofts, sweeps, lathes, draw-call batching) shared by the bike and rider builders.
 *
 * GPU memory ownership
 * --------------------
 *  - Canvas textures that do not depend on a bike (carbon, leather, tread, ...) live in one bounded
 *    module-level cache and are shared by every motorcycle on track. They are NOT freed per bike;
 *    call `disposeSharedBikeTextures()` on full teardown.
 *  - Materials and per-bike textures (tank lettering) belong to a `BikeMaterialSet` and are freed by
 *    its `dispose()`. Geometries belong to the rig that built them.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { BikeSpec } from '../types';

/* ------------------------------------------------------------------------------------------------
 * Shared procedural textures
 * ---------------------------------------------------------------------------------------------- */

const textureCache = new Map<string, THREE.Texture>();

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable');
  return [canvas, ctx];
}

interface TexOptions {
  srgb?: boolean;
  /** Repeats per UV unit. Kit geometry carries UVs in metres, so 20 = one tile every 5 cm. */
  repeat?: [number, number];
  clamp?: boolean;
}

function cachedTexture(
  key: string,
  w: number,
  h: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  o: TexOptions = {}
): THREE.Texture {
  const hit = textureCache.get(key);
  if (hit) return hit;
  const [canvas, ctx] = makeCanvas(w, h);
  draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(canvas);
  tex.name = `bike:${key}`;
  tex.colorSpace = o.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = o.clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  if (o.repeat) tex.repeat.set(o.repeat[0], o.repeat[1]);
  tex.anisotropy = 8;
  textureCache.set(key, tex);
  return tex;
}

/** Frees the shared texture cache. Only call once every rig has been disposed (app teardown). */
export function disposeSharedBikeTextures(): void {
  textureCache.forEach((t) => t.dispose());
  textureCache.clear();
}

/** 2x2 twill weave. */
function drawCarbon(ctx: CanvasRenderingContext2D, w: number, h: number, bump: boolean): void {
  const n = 8;
  const c = w / n;
  ctx.fillStyle = '#101113';
  ctx.fillRect(0, 0, w, h);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const warp = (x + y) % 4 < 2;
      const px = x * c;
      const py = y * c;
      const g = warp ? ctx.createLinearGradient(px, 0, px + c, 0) : ctx.createLinearGradient(0, py, 0, py + c);
      const [lo, hi] = bump ? ['#303030', '#e0e0e0'] : warp ? ['#15171a', '#3d4147'] : ['#0b0c0e', '#22252a'];
      g.addColorStop(0, lo);
      g.addColorStop(0.5, hi);
      g.addColorStop(1, lo);
      ctx.fillStyle = g;
      ctx.fillRect(px, py, c, c);
    }
  }
}

function drawLeather(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const r = rng(11);
  ctx.fillStyle = '#9a9a9a';
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 2600; i++) {
    const v = 110 + r() * 110;
    ctx.fillStyle = `rgba(${v},${v},${v},0.35)`;
    ctx.beginPath();
    ctx.ellipse(r() * w, r() * h, 2 + r() * 4, 1.5 + r() * 3, r() * 3, 0, 7);
    ctx.fill();
  }
  // Perforations on a staggered grid.
  const n = 8;
  const c = w / n;
  ctx.fillStyle = '#080808';
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      ctx.beginPath();
      ctx.arc((x + (y % 2 ? 0.75 : 0.25)) * c, (y + 0.5) * c, c * 0.13, 0, 7);
      ctx.fill();
    }
  }
}

function drawBrushed(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const r = rng(5);
  ctx.fillStyle = '#8c8c8c';
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 1800; i++) {
    const v = 90 + r() * 130;
    ctx.fillStyle = `rgba(${v},${v},${v},0.28)`;
    const y = r() * h;
    const len = w * (0.2 + r() * 0.8);
    const x = r() * w;
    ctx.fillRect(x, y, len, 1);
    ctx.fillRect(x - w, y, len, 1);
  }
}

function drawCast(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const r = rng(23);
  ctx.fillStyle = '#909090';
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 9000; i++) {
    const v = 90 + r() * 120;
    ctx.fillStyle = `rgba(${v},${v},${v},0.4)`;
    ctx.fillRect(r() * w, r() * h, 1.6, 1.6);
  }
}

/** Flake normals: mostly flat with sparse, slightly tilted facets. */
function drawFlake(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const r = rng(77);
  ctx.fillStyle = 'rgb(128,128,255)';
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 12000; i++) {
    ctx.fillStyle = `rgb(${(128 + (r() - 0.5) * 150) | 0},${(128 + (r() - 0.5) * 150) | 0},235)`;
    ctx.fillRect(r() * w, r() * h, 1.5, 1.5);
  }
}

/** Tread: U wraps the circumference, V runs bead-to-bead (the crown is V = 0.5). White = raised rubber. */
function drawTread(ctx: CanvasRenderingContext2D, w: number, h: number, knobby: boolean): void {
  ctx.fillStyle = '#d8d8d8';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#050505';
  ctx.strokeStyle = '#050505';
  ctx.lineCap = 'round';
  if (knobby) {
    ctx.fillRect(0, h * 0.24, w, h * 0.52);
    ctx.fillStyle = '#f2f2f2';
    const rows = 5;
    for (let j = 0; j < rows; j++) {
      const y = h * (0.255 + (j * 0.49) / rows);
      const off = j % 2 ? w * 0.25 : 0;
      for (let i = -1; i < 3; i++) ctx.fillRect(off + i * w * 0.5 + 4, y + 2, w * 0.38, (h * 0.49) / rows - 7);
    }
  } else {
    ctx.lineWidth = h * 0.014;
    for (const side of [-1, 1]) {
      for (let k = -1; k < 2; k++) {
        const x0 = k * w + (side > 0 ? w * 0.5 : 0);
        ctx.beginPath();
        ctx.moveTo(x0 + w * 0.05, h * (0.5 + side * 0.035));
        ctx.quadraticCurveTo(x0 + w * 0.35, h * (0.5 + side * 0.08), x0 + w * 0.72, h * (0.5 + side * 0.24));
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x0 + w * 0.55, h * (0.5 + side * 0.09));
        ctx.lineTo(x0 + w * 0.82, h * (0.5 + side * 0.18));
        ctx.stroke();
      }
    }
  }
  // Sidewall ribs.
  ctx.fillStyle = '#707070';
  for (const y of [0.07, 0.13, 0.87, 0.93]) ctx.fillRect(0, h * y, w, 3);
}

/** Drilled + slotted rotor. Alpha is punched out for holes, slots and the centre. */
function drawRotor(ctx: CanvasRenderingContext2D, w: number): void {
  const c = w / 2;
  ctx.clearRect(0, 0, w, w);
  for (let r = c; r > c * 0.6; r -= 1) {
    const v = 168 + Math.sin(r * 1.9) * 16 + Math.sin(r * 0.37) * 14;
    ctx.fillStyle = `rgb(${v},${v},${v + 3})`;
    ctx.beginPath();
    ctx.arc(c, c, r, 0, 7);
    ctx.fill();
  }
  ctx.globalCompositeOperation = 'destination-out';
  const hole = (r: number, a: number, rad: number) => {
    ctx.beginPath();
    ctx.arc(c + Math.cos(a) * r * c, c + Math.sin(a) * r * c, rad * c, 0, 7);
    ctx.fill();
  };
  for (let i = 0; i < 36; i++) {
    const a = (i / 36) * Math.PI * 2;
    hole(0.9 - (i % 3) * 0.085, a, 0.019);
    hole(0.82 - (i % 3) * 0.06, a + 0.09, 0.016);
  }
  ctx.lineWidth = c * 0.018;
  ctx.lineCap = 'round';
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(c + Math.cos(a) * c * 0.7, c + Math.sin(a) * c * 0.7);
    ctx.lineTo(c + Math.cos(a + 0.14) * c * 0.93, c + Math.sin(a + 0.14) * c * 0.93);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(c, c, c * 0.62, 0, 7);
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
}

/** U runs along a header pipe: hot blue/purple at the port fading through straw to clean steel. */
function drawHeat(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const g = ctx.createLinearGradient(0, 0, w, 0);
  const stops: Array<[number, string]> = [
    [0, '#8a7f86'],
    [0.07, '#5f6a9c'],
    [0.15, '#8a5f8e'],
    [0.25, '#b98a55'],
    [0.38, '#cdb083'],
    [0.58, '#c9c5bd'],
    [1, '#bfc0c2']
  ];
  for (const [p, c] of stops) g.addColorStop(p, c);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

/** Companion to `drawHeat`: how hot each part of the pipe runs, brightest just below the exhaust port. */
function drawHeatGlow(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const g = ctx.createLinearGradient(0, 0, w, 0);
  const stops: Array<[number, string]> = [[0, '#b4b4b4'], [0.06, '#ffffff'], [0.3, '#d2d2d2'], [0.55, '#828282'], [0.8, '#3c3c3c'], [1, '#141414']];
  for (const [p, c] of stops) g.addColorStop(p, c);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

function drawChain(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.fillStyle = '#17181a';
  ctx.fillRect(0, 0, w, h);
  for (const x of [0.25, 0.75]) {
    ctx.fillStyle = x < 0.5 ? '#c8b27a' : '#8f7f58';
    ctx.beginPath();
    ctx.roundRect(w * (x - 0.22), h * 0.16, w * 0.44, h * 0.68, h * 0.3);
    ctx.fill();
    ctx.fillStyle = '#4a4436';
    ctx.beginPath();
    ctx.arc(w * (x - 0.12), h * 0.5, h * 0.13, 0, 7);
    ctx.arc(w * (x + 0.12), h * 0.5, h * 0.13, 0, 7);
    ctx.fill();
  }
}

function drawRadiator(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.fillStyle = '#1b1c1f';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#4b4f55';
  for (let y = 0; y < h; y += 16) ctx.fillRect(0, y, w, 5);
  ctx.fillStyle = 'rgba(120,126,134,0.5)';
  for (let x = 0; x < w; x += 6) ctx.fillRect(x, 0, 2, h);
}

function drawGlow(ctx: CanvasRenderingContext2D, w: number): void {
  const c = w / 2;
  const g = ctx.createRadialGradient(c, c, 0, c, c, c);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.12, 'rgba(255,255,255,0.65)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.16)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, w);
}

export const bikeTextures = {
  carbon: () => cachedTexture('carbon', 256, 256, (c, w, h) => drawCarbon(c, w, h, false), { srgb: true, repeat: [32, 32] }),
  carbonBump: () => cachedTexture('carbonBump', 256, 256, (c, w, h) => drawCarbon(c, w, h, true), { repeat: [32, 32] }),
  leather: () => cachedTexture('leather', 256, 256, drawLeather, { repeat: [17, 17] }),
  brushed: () => cachedTexture('brushed', 256, 256, drawBrushed, { repeat: [7, 7] }),
  cast: () => cachedTexture('cast', 256, 256, drawCast, { repeat: [12, 12] }),
  flake: () => cachedTexture('flake', 256, 256, drawFlake, { repeat: [9, 9] }),
  treadRoad: () => cachedTexture('treadRoad', 256, 512, (c, w, h) => drawTread(c, w, h, false), { repeat: [14, 1] }),
  treadKnob: () => cachedTexture('treadKnob', 128, 512, (c, w, h) => drawTread(c, w, h, true), { repeat: [26, 1] }),
  rotor: () => cachedTexture('rotor', 512, 512, drawRotor, { srgb: true, clamp: true }),
  heat: () => cachedTexture('heat', 256, 4, drawHeat, { srgb: true, clamp: true }),
  heatGlow: () => cachedTexture('heatGlow', 256, 4, drawHeatGlow, { srgb: true, clamp: true }),
  chain: () => cachedTexture('chain', 64, 32, drawChain, { srgb: true, repeat: [32, 1] }),
  radiator: () => cachedTexture('radiator', 128, 128, drawRadiator, { srgb: true, repeat: [12, 12] }),
  glow: () => cachedTexture('glow', 128, 128, drawGlow, { srgb: true, clamp: true })
};

/* ------------------------------------------------------------------------------------------------
 * Reflections. Polished metal and clearcoat need something to reflect, so bike materials carry their
 * own neutral equirect studio sky (three.js PMREM-filters it on first use). On track, hand the live
 * world map to `setBikeEnvMap`; `setBikeEnvMap(null)` goes back to the studio for the showroom.
 * Without a world map, `setBikeReflections(1, false)` inherits `scene.environment` instead.
 * ---------------------------------------------------------------------------------------------- */

let reflectionLevel = 0.75;
let useStudioSky = true;
/** Live world reflections (owned by the environment, never disposed here). Null = studio / scene fallback. */
let worldEnvMap: THREE.Texture | null = null;
let worldEnvIntensity = 0.85;
/** Every live bike/rider PBR material; each material set removes its own entries in `dispose()`. */
const liveMaterials = new Set<THREE.MeshStandardMaterial>();

function drawStudioSky(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const g = ctx.createLinearGradient(0, 0, 0, h);
  const stops: Array<[number, string]> = [
    [0, '#9fb0c6'], [0.3, '#8597b0'], [0.44, '#c9cbd0'], [0.495, '#f3e6d2'], [0.51, '#4a4742'], [0.62, '#2a2a2c'], [1, '#161719']
  ];
  for (const [p, c] of stops) g.addColorStop(p, c);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  // Soft-boxes give tanks and pipes crisp, readable highlights from every side.
  ctx.filter = 'blur(3px)';
  ctx.fillStyle = '#ffffff';
  for (const [x, y, bw, bh] of [[0.06, 0.12, 0.2, 0.1], [0.56, 0.1, 0.2, 0.12], [0.36, 0.3, 0.05, 0.14], [0.86, 0.3, 0.05, 0.14]]) {
    ctx.fillRect(x * w, y * h, bw * w, bh * h);
  }
  ctx.filter = 'none';
}

function studioSky(): THREE.Texture {
  const tex = cachedTexture('sky', 512, 256, drawStudioSky, { srgb: true });
  tex.mapping = THREE.EquirectangularReflectionMapping;
  return tex;
}

function applyReflection(m: THREE.MeshStandardMaterial): void {
  // Going between "no map" and "a map" switches shader program; three.js detects that by itself.
  m.envMap = worldEnvMap ?? (useStudioSky ? studioSky() : null);
  m.envMapIntensity = worldEnvMap ? worldEnvIntensity : reflectionLevel;
}

function registerReflective(mats: THREE.Material[]): () => void {
  const list = mats.filter((m): m is THREE.MeshStandardMaterial => m instanceof THREE.MeshStandardMaterial);
  for (const m of list) {
    applyReflection(m);
    liveMaterials.add(m);
  }
  return () => list.forEach((m) => liveMaterials.delete(m));
}

/**
 * Scales the studio / scene reflections on every live and future bike/rider (e.g. ~0.25 at midnight,
 * ~0.75 in daylight). `studio = true` also drops any world map. With `studio = false` an active world
 * map stays in charge at its own intensity: it is already as dark or bright as the sky it was baked from.
 */
export function setBikeReflections(intensity: number, studio = true): void {
  reflectionLevel = intensity;
  useStudioSky = studio;
  if (studio) worldEnvMap = null;
  liveMaterials.forEach(applyReflection);
}

/**
 * Makes every live and future bike/rider reflect the actual world (a PMREM, cube or equirect map).
 * `null` restores the dark studio for the showroom. Cheap to call every frame: no-op when unchanged.
 */
export function setBikeEnvMap(envMap: THREE.Texture | null, intensity = 0.85): void {
  if (envMap) {
    if (envMap === worldEnvMap && intensity === worldEnvIntensity) return;
    worldEnvMap = envMap;
    worldEnvIntensity = intensity;
  } else {
    if (!worldEnvMap && useStudioSky) return;
    worldEnvMap = null;
    useStudioSky = true;
    reflectionLevel = intensity;
  }
  liveMaterials.forEach(applyReflection);
}

/** The world map currently reflected by the bikes, or null in the studio. */
export function getBikeEnvMap(): THREE.Texture | null {
  return worldEnvMap;
}

/* ------------------------------------------------------------------------------------------------
 * Materials
 * ---------------------------------------------------------------------------------------------- */

const BIKE_KEYS = [
  'paint', 'accent', 'satin', 'carbon', 'leather', 'rubber', 'tire', 'alu', 'rim', 'cast', 'castBlack', 'steel',
  'chrome', 'gold', 'frame', 'header', 'muffler', 'bore', 'rotor', 'caliper', 'spring', 'chain', 'radiator',
  'copper', 'glow', 'screen', 'lens', 'headlight', 'taillight', 'indicator', 'mirror', 'plate', 'decal'
] as const;
const RIDER_KEYS = [
  'suit', 'suitAccent', 'suitDark', 'armor', 'boot', 'helmet', 'helmetAccent', 'visor', 'slider'
] as const;

export type BikeMatKey = (typeof BIKE_KEYS)[number];
export type RiderMatKey = (typeof RIDER_KEYS)[number];

export interface MaterialSet<K extends string> {
  readonly mats: Record<K, THREE.Material>;
  readonly isGhost: boolean;
  dispose(): void;
}

export interface BikeMaterialSet extends MaterialSet<BikeMatKey> {
  setHeadlight(on: boolean): void;
  /** 0 = running light, 1 = full brake. */
  setBrake(amount: number): void;
  /** Exhaust header incandescence: 0 = cold steel, 1 = bright orange after a sustained full-throttle pull. */
  setHeaderGlow(heat: number): void;
}

export interface GhostOptions {
  isGhost?: boolean;
  ghostColor?: 'cyan' | 'amber';
}

/** Translucent hologram: fresnel rim + scanlines, additive, never writes depth. */
export function createGhostMaterial(tone: 'cyan' | 'amber' = 'cyan'): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'ghost',
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uColor: { value: new THREE.Color(tone === 'cyan' ? '#22d8ff' : '#ffae2b') }
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 vN;
      varying vec3 vV;
      varying float vY;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vec4 mvPosition = viewMatrix * world;
        vN = normalize(normalMatrix * normal);
        vV = -mvPosition.xyz;
        vY = world.y;
        gl_Position = projectionMatrix * mvPosition;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform vec3 uColor;
      varying vec3 vN;
      varying vec3 vV;
      varying float vY;
      void main() {
        #include <logdepthbuf_fragment>
        float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.2);
        float scan = 0.8 + 0.2 * sin(vY * 170.0);
        gl_FragColor = vec4(uColor * (0.35 + f * 1.3), (0.05 + 0.6 * f) * scan);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  });
}

function ghostRecord<K extends string>(keys: readonly K[], mat: THREE.Material): Record<K, THREE.Material> {
  return Object.fromEntries(keys.map((k) => [k, mat])) as Record<K, THREE.Material>;
}

interface PaintScheme {
  base: THREE.Color;
  accent: THREE.Color;
  isNeutral: boolean;
}

/** Turns the catalogue hue into a deep automotive base coat plus a contrasting stripe colour. */
export function paintScheme(bike: BikeSpec): PaintScheme {
  const base = new THREE.Color(bike.hue);
  const hsl = { h: 0, s: 0, l: 0 };
  base.getHSL(hsl, THREE.SRGBColorSpace);
  const isNeutral = hsl.s < 0.18;
  if (!isNeutral) base.setHSL(hsl.h, Math.min(1, hsl.s * 1.18), hsl.l * 0.86, THREE.SRGBColorSpace);
  return { base, accent: new THREE.Color(hsl.l > 0.53 ? '#15171b' : '#eceae4'), isNeutral };
}

export interface BikeMaterialOptions extends GhostOptions {
  knobby?: boolean;
  frameColor?: string;
  /** Bare brushed alloy instead of painted tube. */
  frameMetal?: boolean;
  caliperColor?: string;
  springColor?: string;
  rimColor?: string;
  rimMetal?: number;
  saddleColor?: string;
  mufflerDark?: boolean;
}

const HEADER_CHERRY = new THREE.Color('#b3140a');
const HEADER_ORANGE = new THREE.Color('#ff4810');

export function createBikeMaterials(bike: BikeSpec, o: BikeMaterialOptions = {}): BikeMaterialSet {
  if (o.isGhost) {
    const ghost = createGhostMaterial(o.ghostColor);
    return {
      mats: ghostRecord(BIKE_KEYS, ghost),
      isGhost: true,
      setHeadlight: () => {},
      setBrake: () => {},
      setHeaderGlow: () => {},
      dispose: () => ghost.dispose()
    };
  }

  const T = bikeTextures;
  const S = THREE.MeshStandardMaterial;
  const { base, accent } = paintScheme(bike);
  const both = THREE.DoubleSide;

  const gloss = (color: THREE.Color, metalness: number): THREE.MeshPhysicalMaterial =>
    new THREE.MeshPhysicalMaterial({
      color,
      metalness,
      roughness: 0.36,
      clearcoat: 1,
      clearcoatRoughness: 0.045,
      normalMap: T.flake(),
      normalScale: new THREE.Vector2(0.11, 0.11),
      side: both
    });

  const headlight = new S({ color: '#e9eef5', emissive: '#dfeaff', emissiveIntensity: 0.25, roughness: 0.3 });
  const taillight = new S({ color: '#5a0508', emissive: '#ff0206', emissiveIntensity: 0.3, roughness: 0.35 });
  const header = new S({
    map: T.heat(), metalness: 0.95, roughness: 0.24, emissive: HEADER_ORANGE, emissiveMap: T.heatGlow(), emissiveIntensity: 0
  });
  const decalTex = makeLetteringTexture(bike, accent);

  const mats: Record<BikeMatKey, THREE.Material> = {
    paint: gloss(base, 0.42),
    accent: gloss(accent, 0.1),
    satin: new S({ color: '#1a1c20', metalness: 0.35, roughness: 0.52, side: both }),
    carbon: new THREE.MeshPhysicalMaterial({
      map: T.carbon(), bumpMap: T.carbonBump(), bumpScale: 0.4, metalness: 0.2, roughness: 0.42,
      clearcoat: 0.9, clearcoatRoughness: 0.08, side: both
    }),
    leather: new S({
      color: o.saddleColor ?? '#1b1a1a', bumpMap: T.leather(), bumpScale: 1.1, roughness: 0.74, metalness: 0, side: both
    }),
    rubber: new S({ color: '#121314', roughness: 0.86, metalness: 0, side: both }),
    tire: new S({
      color: '#222325', bumpMap: o.knobby ? T.treadKnob() : T.treadRoad(), bumpScale: o.knobby ? 7 : 3,
      roughness: 0.9, metalness: 0
    }),
    alu: new S({
      color: '#b9bdc2', metalness: 0.88, roughness: 0.5, roughnessMap: T.brushed(), bumpMap: T.brushed(), bumpScale: 0.15, side: both
    }),
    rim: new S({ color: o.rimColor ?? '#1b1d20', metalness: o.rimMetal ?? 0.6, roughness: 0.34, side: both }),
    cast: new S({ color: '#80848a', metalness: 0.72, roughness: 0.58, bumpMap: T.cast(), bumpScale: 0.45, side: both }),
    castBlack: new S({ color: '#202226', metalness: 0.5, roughness: 0.55, bumpMap: T.cast(), bumpScale: 0.45, side: both }),
    steel: new S({ color: '#8c9095', metalness: 0.9, roughness: 0.32, side: both }),
    chrome: new S({ color: '#e6e8ea', metalness: 1, roughness: 0.09, side: both }),
    gold: new S({ color: '#c8932e', metalness: 0.95, roughness: 0.22 }),
    frame: o.frameMetal
      ? new S({ color: o.frameColor ?? '#aeb2b7', metalness: 0.85, roughness: 0.44, bumpMap: T.brushed(), bumpScale: 0.15, side: both })
      : new THREE.MeshPhysicalMaterial({
          color: o.frameColor ?? '#16181b', metalness: 0.3, roughness: 0.38, clearcoat: 0.7, clearcoatRoughness: 0.15, side: both
        }),
    header,
    muffler: new S({
      color: o.mufflerDark ? '#25272a' : '#c9cbce', metalness: 0.92, roughness: o.mufflerDark ? 0.4 : 0.2, side: both
    }),
    bore: new S({ color: '#050505', roughness: 1, metalness: 0, side: both }),
    rotor: new S({ map: T.rotor(), alphaTest: 0.5, metalness: 0.9, roughness: 0.3, side: both }),
    caliper: new THREE.MeshPhysicalMaterial({
      color: o.caliperColor ?? '#1c1e21', metalness: 0.45, roughness: 0.35, clearcoat: 0.8, clearcoatRoughness: 0.1
    }),
    spring: new S({ color: o.springColor ?? '#c62f27', metalness: 0.3, roughness: 0.35 }),
    chain: new S({ map: T.chain(), metalness: 0.75, roughness: 0.42, side: both }),
    radiator: new S({ map: T.radiator(), metalness: 0.5, roughness: 0.6, side: both }),
    copper: new S({ color: '#b8693a', metalness: 0.95, roughness: 0.28 }),
    glow: new S({ color: base.clone().multiplyScalar(0.35), emissive: base, emissiveIntensity: 1.7, roughness: 0.4 }),
    screen: new THREE.MeshPhysicalMaterial({
      color: '#2a3138', metalness: 0, roughness: 0.04, clearcoat: 1, clearcoatRoughness: 0.02,
      transparent: true, opacity: 0.34, side: both, depthWrite: false
    }),
    lens: new THREE.MeshPhysicalMaterial({
      color: '#dfe7ee', roughness: 0.03, metalness: 0, clearcoat: 1, transparent: true, opacity: 0.22, depthWrite: false
    }),
    headlight,
    taillight,
    indicator: new S({ color: '#c45c08', emissive: '#ff8a10', emissiveIntensity: 0.35, roughness: 0.3 }),
    mirror: new S({ color: '#f2f5f8', metalness: 1, roughness: 0.03 }),
    plate: new S({ color: '#d9d9d4', roughness: 0.55, metalness: 0.1, side: both }),
    decal: new THREE.MeshPhysicalMaterial({
      map: decalTex, transparent: true, depthWrite: false, roughness: 0.3, metalness: 0.15, clearcoat: 1, clearcoatRoughness: 0.05,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, side: both
    })
  };

  const unregister = registerReflective(Object.values(mats));
  return {
    mats,
    isGhost: false,
    setHeadlight(on) {
      headlight.emissiveIntensity = on ? 5.5 : 0.25;
    },
    setBrake(amount) {
      taillight.emissiveIntensity = amount > 0.05 ? 1.5 + 0.5 * Math.min(1, amount) : 0.3;
    },
    setHeaderGlow(heat) {
      const t = clamp(heat, 0, 1);
      header.emissive.copy(HEADER_CHERRY).lerp(HEADER_ORANGE, t);
      header.emissiveIntensity = 0.5 * Math.pow(t, 1.3);
      // Scale forms on hot steel: less mirror-like, so daylight reflections do not wash the glow out to pink.
      header.color.setScalar(1 - 0.62 * t);
    },
    dispose() {
      unregister();
      Object.values(mats).forEach((m) => m.dispose());
      decalTex.dispose();
    }
  };
}

/** Maker's name for the tank flanks. Owned (and disposed) by the material set. */
function makeLetteringTexture(bike: BikeSpec, color: THREE.Color): THREE.Texture {
  const [canvas, ctx] = makeCanvas(1024, 256);
  const text = bike.make.toUpperCase();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let size = 156;
  do {
    size -= 6;
    ctx.font = `italic 900 ${size}px "Arial Black", "Helvetica Neue", Arial, sans-serif`;
  } while (ctx.measureText(text).width > 920 && size > 40);
  ctx.fillStyle = `#${color.getHexString()}`;
  ctx.fillText(text, 512, 118);
  ctx.fillRect(220, 204, 584, 7);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

export type RiderMaterialSet = MaterialSet<RiderMatKey>;

export function createRiderMaterials(bike: BikeSpec, o: GhostOptions = {}): RiderMaterialSet {
  if (o.isGhost) {
    const ghost = createGhostMaterial(o.ghostColor);
    return { mats: ghostRecord(RIDER_KEYS, ghost), isGhost: true, dispose: () => ghost.dispose() };
  }
  const T = bikeTextures;
  const S = THREE.MeshStandardMaterial;
  const { base, isNeutral } = paintScheme(bike);
  // Neutral (silver/grey) bikes get MOTOFIT amber so the rider still reads against the road.
  const team = isNeutral ? new THREE.Color('#e08a1c') : base;
  const suit = (color: THREE.ColorRepresentation) =>
    new S({ color, bumpMap: T.leather(), bumpScale: 0.7, roughness: 0.56, metalness: 0.02 });
  const shell = (color: THREE.ColorRepresentation) =>
    new THREE.MeshPhysicalMaterial({ color, roughness: 0.3, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0.05 });
  const mats: Record<RiderMatKey, THREE.Material> = {
    suit: suit('#1d2025'),
    suitAccent: suit(team),
    suitDark: new S({ color: '#0e0f11', roughness: 0.85 }),
    armor: shell('#33373d'),
    boot: new S({ color: '#141518', roughness: 0.45, metalness: 0.05, bumpMap: T.leather(), bumpScale: 0.3 }),
    helmet: shell('#e9e8e3'),
    helmetAccent: shell(team),
    visor: new THREE.MeshPhysicalMaterial({
      color: '#0b1016', metalness: 0.85, roughness: 0.06, clearcoat: 1, clearcoatRoughness: 0.02,
      iridescence: 0.7, iridescenceIOR: 1.6
    }),
    slider: new S({ color: '#e6e2d6', roughness: 0.62 })
  };
  const unregister = registerReflective(Object.values(mats));
  return {
    mats,
    isGhost: false,
    dispose() {
      unregister();
      Object.values(mats).forEach((m) => m.dispose());
    }
  };
}

/* ------------------------------------------------------------------------------------------------
 * Geometry toolkit. Everything returns position/normal/uv geometry; UVs are in METRES so the shared
 * textures tile at a consistent physical size (unless `unitUv` is requested).
 * ---------------------------------------------------------------------------------------------- */

export const v3 = (x = 0, y = 0, z = 0): THREE.Vector3 => new THREE.Vector3(x, y, z);
export const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smooth = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a || 1), 0, 1);
  return t * t * (3 - 2 * t);
};

let detail = 1;

/** Runs a build with every kit primitive tessellated at `q` times normal density (AI / ghost bikes). */
export function withDetail<T>(q: number, build: () => T): T {
  const previous = detail;
  detail = q;
  try {
    return build();
  } finally {
    detail = previous;
  }
}

/** Monotone cubic through uniformly indexed samples; no overshoot, so bodywork never bulges. */
export function pchip(values: number[], t: number): number {
  const n = values.length - 1;
  if (n <= 0) return values[0];
  const i = Math.min(n - 1, Math.max(0, Math.floor(t)));
  const f = t - i;
  const d = (k: number) => values[k + 1] - values[k];
  const m = (k: number): number => {
    if (k === 0) return d(0);
    if (k === n) return d(n - 1);
    const a = d(k - 1);
    const b = d(k);
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  };
  const f2 = f * f;
  const f3 = f2 * f;
  return (
    (2 * f3 - 3 * f2 + 1) * values[i] + (f3 - 2 * f2 + f) * m(i) +
    (-2 * f3 + 3 * f2) * values[i + 1] + (f3 - f2) * m(i + 1)
  );
}

/** One superelliptic cross-section of a loft. */
export interface LoftKey {
  /** Position along the loft axis. */
  p: number;
  cx?: number;
  cy?: number;
  /** Half width, and extents above/below the centre (`dn` defaults to `up`). */
  w: number;
  up: number;
  dn?: number;
  /** Superellipse exponent: 2 = ellipse, 4+ = rounded box. */
  n?: number;
  /** Width multiplier at the very top / bottom (e.g. knee cut-outs: bot < 1). */
  top?: number;
  bot?: number;
}

export interface LoftOptions {
  /** Rings per key interval. */
  rings?: number;
  segs?: number;
  /** Angular window in degrees; 0 = +x, 90 = up. Omit for a closed body. */
  arc?: [number, number];
  /** Window along the loft, 0..1 in key-index space. */
  span?: [number, number];
  /** Offsets the skin outwards: conformal decals, visors, pads. */
  inflate?: number;
  roundStart?: number;
  roundEnd?: number;
  /** UVs become (0..1 along the loft, 0..1 around the arc). */
  unitUv?: boolean;
}

/**
 * Skins smoothly interpolated superelliptic sections.
 *  axis 'z': section plane is (x, y).  axis 'y': section plane is (x, z), "up" meaning +z.
 */
export function loft(axis: 'y' | 'z', keys: LoftKey[], o: LoftOptions = {}): THREE.BufferGeometry {
  const ch = (f: (k: LoftKey) => number) => keys.map(f);
  const P = ch((k) => k.p);
  const CX = ch((k) => k.cx ?? 0);
  const CY = ch((k) => k.cy ?? 0);
  const W = ch((k) => k.w);
  const U = ch((k) => k.up);
  const D = ch((k) => k.dn ?? k.up);
  const N = ch((k) => k.n ?? 2);
  const TP = ch((k) => k.top ?? 1);
  const BT = ch((k) => k.bot ?? 1);
  const segs = Math.max(Math.min(6, o.segs ?? 6), Math.round((o.segs ?? 28) * detail));
  const closed = !o.arc;
  const [a0, a1] = o.arc ? [o.arc[0] * THREE.MathUtils.DEG2RAD, o.arc[1] * THREE.MathUtils.DEG2RAD] : [-Math.PI / 2, 1.5 * Math.PI];
  const [s0, s1] = o.span ?? [0, 1];
  const inf = o.inflate ?? 0;
  const last = keys.length - 1;

  const rings: Array<{ t: number; dp: number; k: number }> = [];
  const count = Math.max(1, Math.ceil(last * (s1 - s0) * (o.rings ?? 5) * (o.rings === 1 ? 1 : detail)));
  const dirP = P[last] >= P[0] ? 1 : -1;
  const ROUND = 5;
  if (o.roundStart) {
    for (let i = 0; i < ROUND; i++) {
      const a = (i / ROUND) * (Math.PI / 2);
      rings.push({ t: s0 * last, dp: -dirP * o.roundStart * Math.cos(a), k: Math.sin(a) });
    }
  }
  for (let i = 0; i <= count; i++) rings.push({ t: last * lerp(s0, s1, i / count), dp: 0, k: 1 });
  if (o.roundEnd) {
    for (let i = 1; i <= ROUND; i++) {
      const a = (i / ROUND) * (Math.PI / 2);
      rings.push({ t: s1 * last, dp: dirP * o.roundEnd * Math.sin(a), k: Math.cos(a) });
    }
  }

  const pos: number[] = [];
  const uv: number[] = [];
  const centers: THREE.Vector3[] = [];
  let along = 0;
  let prevP = 0;
  rings.forEach((r, ri) => {
    const p = pchip(P, r.t) + r.dp;
    const cx = pchip(CX, r.t);
    const cy = pchip(CY, r.t);
    const w = (pchip(W, r.t) + inf) * r.k;
    const u = (pchip(U, r.t) + inf) * r.k;
    const d = (pchip(D, r.t) + inf) * r.k;
    const e = 2 / pchip(N, r.t);
    const tp = pchip(TP, r.t);
    const bt = pchip(BT, r.t);
    if (ri) along += Math.abs(p - prevP);
    prevP = p;
    const perim = Math.PI * (w + (u + d) / 2);
    for (let j = 0; j <= segs; j++) {
      const a = lerp(a0, a1, j / segs);
      const c = Math.cos(a);
      const s = Math.sin(a);
      const ac = Math.pow(Math.abs(c), e);
      const as = Math.pow(Math.abs(s), e);
      const x = cx + w * Math.sign(c) * ac * lerp(1, s >= 0 ? tp : bt, as);
      const y = cy + (s >= 0 ? u : -d) * as;
      if (axis === 'z') pos.push(x, y, p);
      else pos.push(x, p, y);
      if (o.unitUv) uv.push(ri / (rings.length - 1), j / segs);
      else uv.push((j / segs) * perim * ((a1 - a0) / (Math.PI * 2)), along);
    }
    centers.push(axis === 'z' ? v3(cx, cy, p) : v3(cx, p, cy));
  });
  const idx: number[] = [];
  const row = segs + 1;
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < segs; j++) {
      const a = i * row + j;
      idx.push(a, a + 1, a + row, a + 1, a + row + 1, a + row);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const nor = g.getAttribute('normal') as THREE.BufferAttribute;
  const posA = g.getAttribute('position') as THREE.BufferAttribute;
  if (closed) {
    // Weld the seam normals at the underside.
    for (let i = 0; i < rings.length; i++) {
      const a = i * row;
      const b = a + segs;
      const n = v3(nor.getX(a) + nor.getX(b), nor.getY(a) + nor.getY(b), nor.getZ(a) + nor.getZ(b)).normalize();
      nor.setXYZ(a, n.x, n.y, n.z);
      nor.setXYZ(b, n.x, n.y, n.z);
    }
  }
  let facing = 0;
  const q = v3();
  for (let i = 0; i < rings.length; i++) {
    for (let j = 0; j < segs; j++) {
      const k = i * row + j;
      q.fromBufferAttribute(posA, k).sub(centers[i]);
      facing += q.x * nor.getX(k) + q.y * nor.getY(k) + q.z * nor.getZ(k);
    }
  }
  if (facing < 0) flipWinding(g);
  if (closed) {
    const caps: THREE.BufferGeometry[] = [];
    if (!o.roundStart) caps.push(ringCap(posA, 0, segs, centers[0], centers[0].clone().sub(centers[1])));
    if (!o.roundEnd) {
      const L = rings.length - 1;
      caps.push(ringCap(posA, L * row, segs, centers[L], centers[L].clone().sub(centers[L - 1])));
    }
    if (caps.length) return merge([g, ...caps]);
  }
  return g;
}

/** Flat fan closing one ring of a loft, facing `out`. */
function ringCap(pos: THREE.BufferAttribute, start: number, segs: number, c: THREE.Vector3, out: THREE.Vector3): THREE.BufferGeometry {
  const n = out.clone().normalize();
  const p: number[] = [c.x, c.y, c.z];
  const nn: number[] = [n.x, n.y, n.z];
  const uv: number[] = [0, 0];
  for (let j = 0; j <= segs; j++) {
    const x = pos.getX(start + j);
    const y = pos.getY(start + j);
    const z = pos.getZ(start + j);
    p.push(x, y, z);
    nn.push(n.x, n.y, n.z);
    uv.push(x - c.x, y - c.y + z - c.z);
  }
  const at = (j: number) => v3(p[3 * (1 + j)] - c.x, p[3 * (1 + j) + 1] - c.y, p[3 * (1 + j) + 2] - c.z);
  const ccw = at(0).cross(at(Math.floor(segs / 4))).dot(n) > 0;
  const idx: number[] = [];
  for (let j = 1; j <= segs; j++) {
    if (ccw) idx.push(0, j, j + 1);
    else idx.push(0, j + 1, j);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nn, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

function flipTriangles(g: THREE.BufferGeometry): void {
  const idx = g.getIndex();
  if (!idx) return;
  for (let i = 0; i < idx.count; i += 3) {
    const b = idx.getX(i + 1);
    idx.setX(i + 1, idx.getX(i + 2));
    idx.setX(i + 2, b);
  }
}

function flipWinding(g: THREE.BufferGeometry): void {
  flipTriangles(g);
  const n = g.getAttribute('normal') as THREE.BufferAttribute;
  for (let i = 0; i < n.count; i++) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
}

/** Parametric sheet (fairing panels, screens, fenders). `outward` orients the front faces. */
export function sheet(
  f: (u: number, v: number) => THREE.Vector3,
  nu: number,
  nv: number,
  outward?: THREE.Vector3
): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  nu = Math.max(2, Math.round(nu));
  nv = Math.max(2, Math.round(nv));
  for (let i = 0; i <= nu; i++) {
    for (let j = 0; j <= nv; j++) {
      const p = f(i / nu, j / nv);
      pos.push(p.x, p.y, p.z);
      uv.push((i / nu) * 0.5, (j / nv) * 0.5);
    }
  }
  const idx: number[] = [];
  const row = nv + 1;
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const a = i * row + j;
      idx.push(a, a + row, a + 1, a + 1, a + row, a + row + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  if (outward) {
    const n = g.getAttribute('normal') as THREE.BufferAttribute;
    let s = 0;
    for (let i = 0; i < n.count; i++) s += n.getX(i) * outward.x + n.getY(i) * outward.y + n.getZ(i) * outward.z;
    if (s < 0) flipWinding(g);
  }
  return g;
}

export interface SweepOptions {
  n?: number;
  segs?: number;
  steps?: number;
  /** Direction the section height is aligned to. */
  ref?: THREE.Vector3;
  round?: number;
}

const _m = new THREE.Matrix4();

function curveThrough(points: THREE.Vector3[]): THREE.Curve<THREE.Vector3> {
  return points.length > 2
    ? new THREE.CatmullRomCurve3(points, false, 'centripetal')
    : new THREE.LineCurve3(points[0], points[1]);
}

/** Variable-section sweep: `sizes[i] = [halfWidth, halfHeight]` at each control point. */
export function sweep(points: THREE.Vector3[], sizes: Array<[number, number]>, o: SweepOptions = {}): THREE.BufferGeometry {
  const curve = curveThrough(points);
  const steps = o.steps ?? (points.length > 2 ? (points.length - 1) * 7 : 1);
  const len = curve.getLength() || 1e-4;
  const keys: LoftKey[] = [];
  const W = sizes.map((s) => s[0]);
  const H = sizes.map((s) => s[1]);
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * (sizes.length - 1);
    keys.push({ p: (i / steps) * len, w: pchip(W, t), up: pchip(H, t), n: o.n ?? 2 });
  }
  const round = o.round ?? 0;
  const g = loft('z', keys, { rings: 1, segs: o.segs ?? 12, roundStart: round, roundEnd: round });
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  const nor = g.getAttribute('normal') as THREE.BufferAttribute;
  const ref = o.ref ?? v3(0, 1, 0);
  const frames: Array<{ c: THREE.Vector3; x: THREE.Vector3; y: THREE.Vector3; z: THREE.Vector3 }> = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const z = curve.getTangent(t).normalize();
    const r = Math.abs(z.dot(ref)) > 0.985 ? (Math.abs(z.z) < 0.9 ? v3(0, 0, 1) : v3(0, 1, 0)) : ref;
    const x = v3().crossVectors(r, z).normalize();
    frames.push({ c: curve.getPoint(t), x, y: v3().crossVectors(z, x).normalize(), z });
  }
  const p = v3();
  for (let i = 0; i < pos.count; i++) {
    const z = pos.getZ(i);
    const k = clamp(Math.round((z / len) * steps), 0, steps);
    const f = frames[k];
    p.copy(f.c).addScaledVector(f.x, pos.getX(i)).addScaledVector(f.y, pos.getY(i)).addScaledVector(f.z, z - (k / steps) * len);
    pos.setXYZ(i, p.x, p.y, p.z);
    p.set(0, 0, 0).addScaledVector(f.x, nor.getX(i)).addScaledVector(f.y, nor.getY(i)).addScaledVector(f.z, nor.getZ(i));
    nor.setXYZ(i, p.x, p.y, p.z);
  }
  return g;
}

/** Straight tapered bar between two points. */
export function strut(a: THREE.Vector3, b: THREE.Vector3, s0: [number, number], s1: [number, number] = s0, o: SweepOptions = {}): THREE.BufferGeometry {
  return sweep([a, b], [s0, s1], { n: 3, ...o });
}

/** Round tube along a smooth curve. UV.x = 0..1 along the pipe (drives the header heat tint). */
export function tube(points: THREE.Vector3[], r: number, o: { steps?: number; segs?: number } = {}): THREE.BufferGeometry {
  const steps = o.steps ?? (points.length > 2 ? (points.length - 1) * 7 : 1);
  return new THREE.TubeGeometry(curveThrough(points), Math.max(1, Math.round(steps * detail)), r, Math.max(5, Math.round((o.segs ?? 10) * detail)), false);
}

/** Surface of revolution about +Y from [radius, y] pairs; listed bottom-to-top it faces outwards. */
export function lathe(profile: Array<[number, number]>, segs = 32, unitUv = false): THREE.BufferGeometry {
  const g = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(Math.max(r, 1e-5), y)), segs);
  // Trust the analytic normals and make the winding agree with them.
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  const nor = g.getAttribute('normal') as THREE.BufferAttribute;
  const idx = g.getIndex();
  if (idx) {
    let s = 0;
    const [a, b, c, n] = [v3(), v3(), v3(), v3()];
    for (let i = 0; i < Math.min(idx.count, profile.length * 6); i += 3) {
      a.fromBufferAttribute(pos, idx.getX(i));
      b.fromBufferAttribute(pos, idx.getX(i + 1)).sub(a);
      c.fromBufferAttribute(pos, idx.getX(i + 2)).sub(a);
      s += b.cross(c).dot(n.fromBufferAttribute(nor, idx.getX(i)));
    }
    if (s < 0) flipTriangles(g);
  }
  if (!unitUv) {
    const uv = g.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 0.5, uv.getY(i) * 0.25);
  }
  return g;
}

/** Re-orients +Y geometry so its axis points along `dir`, then moves it to `at`. */
export function aim(g: THREE.BufferGeometry, at: THREE.Vector3, dir: THREE.Vector3, spin = 0): THREE.BufferGeometry {
  if (spin) g.rotateY(spin);
  const q = new THREE.Quaternion().setFromUnitVectors(v3(0, 1, 0), dir.clone().normalize());
  return g.applyMatrix4(_m.compose(at, q, v3(1, 1, 1)));
}

export function cyl(a: THREE.Vector3, b: THREE.Vector3, r0: number, r1 = r0, segs = 16): THREE.BufferGeometry {
  const d = b.clone().sub(a);
  const g = new THREE.CylinderGeometry(r1, r0, d.length(), Math.max(Math.min(segs, 6), Math.round(segs * detail)));
  return aim(g, a.clone().add(b).multiplyScalar(0.5), d);
}

export function rbox(w: number, h: number, d: number, r = 0.01, seg = 2): THREE.BufferGeometry {
  return new RoundedBoxGeometry(w, h, d, Math.max(1, Math.round(seg * detail)), Math.min(r, w / 2.01, h / 2.01, d / 2.01));
}

/** Bevelled side-view plate: [z, y] outline extruded symmetrically across X. */
export function plateX(outline: Array<[number, number]>, width: number, bevel = 0.006, cx = 0, curved = false): THREE.BufferGeometry {
  const pts = outline.map(([z, y]) => new THREE.Vector2(z, y));
  const shape = new THREE.Shape();
  if (curved) {
    shape.moveTo(pts[0].x, pts[0].y);
    shape.splineThru([...pts.slice(1), pts[0]]);
  } else shape.setFromPoints(pts);
  const depth = Math.max(0.0005, width - bevel * 2);
  const g = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 3, curveSegments: 8
  });
  g.translate(0, 0, -depth / 2);
  g.rotateY(-Math.PI / 2);
  return g.translate(cx, 0, 0);
}

class Helix extends THREE.Curve<THREE.Vector3> {
  constructor(private readonly r: number, private readonly len: number, private readonly turns: number) {
    super();
  }
  override getPoint(t: number, out = new THREE.Vector3()): THREE.Vector3 {
    const a = t * this.turns * Math.PI * 2;
    return out.set(Math.cos(a) * this.r, t * this.len, Math.sin(a) * this.r);
  }
}

/** Helical spring along +Y from 0 to `len`. */
export function coil(r: number, wire: number, len: number, turns: number, perTurn = 14): THREE.BufferGeometry {
  return new THREE.TubeGeometry(new Helix(r, len, turns), Math.round(turns * perTurn * detail), wire, 6, false);
}

export function mirrorX(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const c = normalizeGeometry(g.clone());
  const pos = c.getAttribute('position') as THREE.BufferAttribute;
  const nor = c.getAttribute('normal') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    pos.setX(i, -pos.getX(i));
    nor.setX(i, -nor.getX(i));
  }
  flipTriangles(c);
  return c;
}

/** Reduces any geometry to the indexed position/normal/uv layout `mergeGeometries` requires. */
function normalizeGeometry(g: THREE.BufferGeometry): THREE.BufferGeometry {
  for (const name of Object.keys(g.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
  }
  g.clearGroups();
  const count = g.getAttribute('position').count;
  if (!g.getAttribute('uv')) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2));
  if (!g.getIndex()) g.setIndex(Array.from({ length: count }, (_, i) => i));
  return g;
}

/** Merges and disposes the inputs. */
export function merge(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const out = mergeGeometries(list.map(normalizeGeometry), false);
  if (!out) throw new Error('bike geometry merge failed');
  list.forEach((g) => g.dispose());
  return out;
}

/** Collects parts for one rigid node and bakes them to a single mesh per material. */
export class PartBatch<K extends string> {
  private readonly groups = new Map<THREE.Material, THREE.BufferGeometry[]>();

  constructor(private readonly mats: Record<K, THREE.Material>) {}

  add(key: K, ...geos: THREE.BufferGeometry[]): this {
    const m = this.mats[key];
    const list = this.groups.get(m);
    if (list) list.push(...geos);
    else this.groups.set(m, [...geos]);
    return this;
  }

  /** Adds each geometry plus its mirror image across the bike's centre plane. */
  pair(key: K, ...geos: THREE.BufferGeometry[]): this {
    for (const g of geos) this.add(key, g, mirrorX(g));
    return this;
  }

  /** Bakes into `parent`; `matrix` re-expresses chassis-space parts in the parent's local space. */
  build(parent: THREE.Object3D, owned: THREE.BufferGeometry[], matrix?: THREE.Matrix4): void {
    this.groups.forEach((list, mat) => {
      const g = merge(list);
      if (matrix) g.applyMatrix4(matrix);
      const mesh = new THREE.Mesh(g, mat);
      mesh.castShadow = !mat.transparent;
      mesh.receiveShadow = !mat.transparent;
      if (mat.transparent) mesh.renderOrder = 2;
      parent.add(mesh);
      owned.push(g);
    });
    this.groups.clear();
  }
}
