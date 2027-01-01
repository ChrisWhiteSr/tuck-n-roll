import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { EnvironmentController } from '../interfaces';
import type { QualityPreset, TimeOfDay, WeatherMode } from '../types';

const SKY_VERT = `
varying vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const SKY_FRAG = `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uHaze;
uniform float uSunSize;
uniform float uStars;
uniform float uMoon;
uniform float uTime;
varying vec3 vWorld;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

void main() {
  vec3 dir = normalize(vWorld);
  float h = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 col = mix(uHorizon, uZenith, pow(h, 0.72));
  float haze = pow(1.0 - abs(dir.y), 3.2);
  col = mix(col, uHaze, haze * 0.55);

  float sun = pow(max(dot(dir, normalize(uSunDir)), 0.0), uSunSize);
  col += uSunColor * sun * 1.8;
  col += uSunColor * pow(max(dot(dir, normalize(uSunDir)), 0.0), 8.0) * 0.18;

  if (uStars > 0.01 && dir.y > 0.02) {
    float n = hash(floor(dir * 180.0));
    float tw = 0.55 + 0.45 * sin(uTime * 2.0 + n * 40.0);
    float star = step(0.996, n) * tw;
    col += vec3(star) * uStars;
  }

  if (uMoon > 0.01) {
    vec3 moonDir = normalize(vec3(-0.35, 0.42, -0.78));
    float md = max(dot(dir, moonDir), 0.0);
    col += vec3(0.75, 0.82, 1.0) * pow(md, 280.0) * uMoon;
    col += vec3(0.25, 0.32, 0.5) * pow(md, 12.0) * 0.18 * uMoon;
  }

  gl_FragColor = vec4(col, 1.0);
}
`;

interface TodLook {
  zenith: THREE.Color;
  horizon: THREE.Color;
  haze: THREE.Color;
  sunDir: THREE.Vector3;
  sunColor: THREE.Color;
  sunSize: number;
  stars: number;
  moon: number;
  fog: THREE.Color;
  fogNear: number;
  fogFar: number;
  sunIntensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  exposure: number;
  bloomStrength: number;
  bloomThreshold: number;
}

interface WeatherTargets {
  wetness: number;
  rain: number;
}

const DYNAMIC_CYCLE_S = 150;
const FRAME_BUDGET_MS = 8.33;
const FRAME_DOWN_MS = 9.4;
const FRAME_UP_MS = 7.2;
const RENDER_SCALE_MIN = 0.72;
const PIXEL_RATIO_THROTTLE_S = 0.5;

const _overcastZenith = new THREE.Color();
const _overcastHorizon = new THREE.Color();
const _overcastHaze = new THREE.Color();
const _overcastFog = new THREE.Color();
const _tmpColor = new THREE.Color();

function lookFor(tod: TimeOfDay): TodLook {
  if (tod === 'golden') {
    return {
      zenith: new THREE.Color('#1a3a78'),
      horizon: new THREE.Color('#f0a15a'),
      haze: new THREE.Color('#ffc48a'),
      sunDir: new THREE.Vector3(-0.55, 0.18, 0.42).normalize(),
      sunColor: new THREE.Color('#ffd19a'),
      sunSize: 420,
      stars: 0,
      moon: 0,
      fog: new THREE.Color('#e8a878'),
      fogNear: 180,
      fogFar: 2400,
      sunIntensity: 2.35,
      hemiSky: new THREE.Color('#ffd2a0'),
      hemiGround: new THREE.Color('#5a3a28'),
      hemiIntensity: 0.72,
      exposure: 1.05,
      bloomStrength: 0.28,
      bloomThreshold: 0.82
    };
  }
  if (tod === 'morning') {
    return {
      zenith: new THREE.Color('#3d7ec9'),
      horizon: new THREE.Color('#c9e4f5'),
      haze: new THREE.Color('#e8f2f8'),
      sunDir: new THREE.Vector3(0.35, 0.72, 0.28).normalize(),
      sunColor: new THREE.Color('#fff6e0'),
      sunSize: 680,
      stars: 0,
      moon: 0,
      fog: new THREE.Color('#d5e4ee'),
      fogNear: 220,
      fogFar: 2800,
      sunIntensity: 2.6,
      hemiSky: new THREE.Color('#d7ecff'),
      hemiGround: new THREE.Color('#6a7a58'),
      hemiIntensity: 0.85,
      exposure: 1.0,
      bloomStrength: 0.18,
      bloomThreshold: 0.9
    };
  }
  return {
    zenith: new THREE.Color('#050814'),
    horizon: new THREE.Color('#1a1030'),
    haze: new THREE.Color('#3a1860'),
    sunDir: new THREE.Vector3(-0.2, 0.08, -0.6).normalize(),
    sunColor: new THREE.Color('#6a80c8'),
    sunSize: 80,
    stars: 1,
    moon: 1,
    fog: new THREE.Color('#0c1428'),
    fogNear: 90,
    fogFar: 1800,
    sunIntensity: 0.92,
    hemiSky: new THREE.Color('#3b568a'),
    hemiGround: new THREE.Color('#1c2230'),
    hemiIntensity: 0.85,
    exposure: 1.12,
    bloomStrength: 0.48,
    bloomThreshold: 0.68
  };
}

function pixelRatioFor(preset: QualityPreset): number {
  const dpr = window.devicePixelRatio || 1;
  if (preset === 'ultra') return Math.min(dpr, 2);
  if (preset === 'high') return Math.min(dpr, 1.5);
  return 1;
}

function shadowMapFor(preset: QualityPreset): number {
  if (preset === 'ultra') return 4096;
  if (preset === 'high') return 2048;
  return 1024;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return lerp(current, target, 1 - Math.exp(-lambda * dt));
}

function weatherTargetsFor(mode: WeatherMode): WeatherTargets {
  if (mode === 'damp') return { wetness: 0.45, rain: 0.08 };
  if (mode === 'rain') return { wetness: 0.8, rain: 0.65 };
  if (mode === 'storm') return { wetness: 1, rain: 1 };
  return { wetness: 0, rain: 0 };
}

function dynamicWeatherAt(cycleT: number): WeatherTargets {
  const t = ((cycleT % DYNAMIC_CYCLE_S) + DYNAMIC_CYCLE_S) % DYNAMIC_CYCLE_S;
  const u = t / DYNAMIC_CYCLE_S;
  // dry -> approaching overcast -> rain shower -> drying racing line -> clearing
  if (u < 0.18) return { wetness: 0, rain: 0 };
  if (u < 0.32) {
    const k = smoothstep(0.18, 0.32, u);
    return { wetness: lerp(0, 0.42, k), rain: lerp(0, 0.1, k) };
  }
  if (u < 0.58) {
    const k = smoothstep(0.32, 0.46, u);
    const peak = u > 0.46 && u < 0.54 ? 1 : 0;
    return {
      wetness: lerp(0.42, 0.92, k) + peak * 0.08,
      rain: lerp(0.1, 0.78, k) + peak * 0.22
    };
  }
  if (u < 0.78) {
    const k = smoothstep(0.58, 0.78, u);
    return { wetness: lerp(0.95, 0.38, k), rain: lerp(0.7, 0.06, k) };
  }
  const k = smoothstep(0.78, 1, u);
  return { wetness: lerp(0.38, 0, k), rain: lerp(0.06, 0, k) };
}

function disposeIblScene(root: THREE.Scene): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    mesh.geometry?.dispose();
    const mat = mesh.material;
    if (!mat) return;
    const mats = Array.isArray(mat) ? mat : [mat];
    for (const m of mats) m.dispose();
  });
}

function buildIblScene(tod: TimeOfDay, isWet: boolean): THREE.Scene {
  const ibl = new THREE.Scene();
  const look = lookFor(tod);
  const zenith = look.zenith.clone();
  const horizon = look.horizon.clone();
  const haze = look.haze.clone();
  if (isWet) {
    zenith.lerp(new THREE.Color(tod === 'midnight' ? '#101820' : '#5c6774'), 0.55);
    horizon.lerp(new THREE.Color(tod === 'midnight' ? '#1a2430' : '#8a9098'), 0.5);
    haze.lerp(new THREE.Color('#9aa3ad'), 0.4);
  }

  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(40, 24, 16),
    new THREE.MeshBasicMaterial({ color: zenith, side: THREE.BackSide })
  );
  ibl.add(sky);

  const horizonBand = new THREE.Mesh(
    new THREE.CylinderGeometry(38, 38, 10, 28, 1, true),
    new THREE.MeshBasicMaterial({ color: horizon, side: THREE.BackSide })
  );
  horizonBand.position.y = 1.2;
  ibl.add(horizonBand);

  const hazeRing = new THREE.Mesh(
    new THREE.TorusGeometry(34, 3.4, 8, 28),
    new THREE.MeshBasicMaterial({ color: haze })
  );
  hazeRing.rotation.x = Math.PI / 2;
  hazeRing.position.y = 0.4;
  ibl.add(hazeRing);

  if (tod === 'golden') {
    const ocean = new THREE.Mesh(
      new THREE.CircleGeometry(36, 32),
      new THREE.MeshBasicMaterial({ color: isWet ? '#1a4a58' : '#1f7f8c' })
    );
    ocean.rotation.x = -Math.PI / 2;
    ocean.position.y = -1.4;
    ibl.add(ocean);

    const sheen = new THREE.Mesh(
      new THREE.CircleGeometry(18, 24),
      new THREE.MeshBasicMaterial({ color: isWet ? '#c88848' : '#ffb15a' })
    );
    sheen.rotation.x = -Math.PI / 2;
    sheen.position.set(-8, -1.32, 10);
    ibl.add(sheen);

    const sunDisc = new THREE.Mesh(
      new THREE.SphereGeometry(2.4, 12, 10),
      new THREE.MeshBasicMaterial({ color: isWet ? '#e8b078' : '#ffd19a' })
    );
    sunDisc.position.copy(look.sunDir).multiplyScalar(28);
    ibl.add(sunDisc);
  } else if (tod === 'morning') {
    const meadow = new THREE.Mesh(
      new THREE.CircleGeometry(36, 28),
      new THREE.MeshBasicMaterial({ color: isWet ? '#3d5a38' : '#4f7a3c' })
    );
    meadow.rotation.x = -Math.PI / 2;
    meadow.position.y = -1.5;
    ibl.add(meadow);

    const snow = new THREE.Mesh(
      new THREE.TorusGeometry(30, 4.2, 8, 28),
      new THREE.MeshBasicMaterial({ color: isWet ? '#d5dde6' : '#f4f7fb' })
    );
    snow.rotation.x = Math.PI / 2;
    snow.position.y = 2.4;
    ibl.add(snow);

    const peak = new THREE.Mesh(
      new THREE.ConeGeometry(7, 12, 8),
      new THREE.MeshBasicMaterial({ color: '#6f7782' })
    );
    peak.position.set(18, 4, -16);
    ibl.add(peak);
    const cap = new THREE.Mesh(
      new THREE.ConeGeometry(3.2, 4.4, 8),
      new THREE.MeshBasicMaterial({ color: '#f4f7fb' })
    );
    cap.position.set(18, 8.2, -16);
    ibl.add(cap);
  } else {
    const water = new THREE.Mesh(
      new THREE.CircleGeometry(36, 28),
      new THREE.MeshBasicMaterial({ color: isWet ? '#050c14' : '#071018' })
    );
    water.rotation.x = -Math.PI / 2;
    water.position.y = -1.5;
    ibl.add(water);

    const neonCyan = new THREE.MeshBasicMaterial({ color: isWet ? '#7af6ff' : '#3df0ff' });
    const neonMagenta = new THREE.MeshBasicMaterial({ color: isWet ? '#ff6ae0' : '#ff3ad2' });
    const neonAmber = new THREE.MeshBasicMaterial({ color: '#ffc14a' });
    for (let i = 0; i < 10; i++) {
      const ang = (i / 10) * Math.PI * 2;
      const band = new THREE.Mesh(
        new THREE.BoxGeometry(1.1, 7.5 + (i % 3) * 2.2, 0.35),
        i % 3 === 0 ? neonCyan : i % 3 === 1 ? neonMagenta : neonAmber
      );
      band.position.set(Math.cos(ang) * 26, 3.2, Math.sin(ang) * 26);
      band.lookAt(0, 3.2, 0);
      ibl.add(band);
    }
    const glow = new THREE.Mesh(
      new THREE.TorusGeometry(24, 1.1, 6, 24),
      new THREE.MeshBasicMaterial({ color: '#55e0ff' })
    );
    glow.rotation.x = Math.PI / 2;
    glow.position.y = 1.6;
    ibl.add(glow);
  }

  return ibl;
}

export function createEnvironment(container: HTMLElement): EnvironmentController {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(58, 3440 / 1440, 0.12, 12000);
  camera.position.set(0, 8, -14);

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance',
    alpha: false
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.setClearColor(0x05070c, 1);
  renderer.domElement.style.display = 'block';
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  container.appendChild(renderer.domElement);

  const hemi = new THREE.HemisphereLight(0xd7ecff, 0x3a3028, 0.8);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfff1d2, 2.4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 8;
  sun.shadow.camera.far = 280;
  sun.shadow.camera.left = -70;
  sun.shadow.camera.right = 70;
  sun.shadow.camera.top = 70;
  sun.shadow.camera.bottom = -70;
  sun.shadow.bias = -0.00025;
  sun.shadow.normalBias = 0.035;
  scene.add(sun);
  scene.add(sun.target);

  const fill = new THREE.DirectionalLight(0x88aacc, 0.45);
  fill.position.set(-40, 30, -20);
  scene.add(fill);

  // Subtle player-following neon/street pool light so Neo-Tokyo wet asphalt & bike silhouette gleam at night
  const streetPool = new THREE.PointLight(0x7cc8ff, 0, 52, 1.35);
  scene.add(streetPool);

  const skyMat = new THREE.ShaderMaterial({
    uniforms: {
      uZenith: { value: new THREE.Color() },
      uHorizon: { value: new THREE.Color() },
      uSunDir: { value: new THREE.Vector3() },
      uSunColor: { value: new THREE.Color() },
      uHaze: { value: new THREE.Color() },
      uSunSize: { value: 400 },
      uStars: { value: 0 },
      uMoon: { value: 0 },
      uTime: { value: 0 }
    },
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(6000, 32, 20), skyMat);
  sky.frustumCulled = false;
  scene.add(sky);

  const composer = new EffectComposer(renderer);
  const renderPass = new RenderPass(scene, camera);
  const bloomPass = new UnrealBloomPass(new THREE.Vector2(3440, 1440), 0.28, 0.55, 0.82);
  const outputPass = new OutputPass();
  composer.addPass(renderPass);
  composer.addPass(bloomPass);
  composer.addPass(outputPass);

  const showroom = new THREE.Group();
  showroom.visible = false;
  const floor = new THREE.Mesh(
    new THREE.CircleGeometry(18, 64),
    new THREE.MeshStandardMaterial({
      color: 0x14171c,
      metalness: 0.82,
      roughness: 0.28
    })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  showroom.add(floor);

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(4.4, 4.62, 64),
    new THREE.MeshStandardMaterial({
      color: 0xf0b45a,
      emissive: 0xc4842a,
      emissiveIntensity: 1.4,
      metalness: 0.4,
      roughness: 0.35,
      side: THREE.DoubleSide
    })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.015;
  showroom.add(ring);

  const ring2 = new THREE.Mesh(
    new THREE.RingGeometry(7.6, 7.72, 64),
    new THREE.MeshStandardMaterial({
      color: 0x8a9098,
      emissive: 0x3a4048,
      emissiveIntensity: 0.4,
      side: THREE.DoubleSide
    })
  );
  ring2.rotation.x = -Math.PI / 2;
  ring2.position.y = 0.012;
  showroom.add(ring2);

  const studioKey = new THREE.SpotLight(0xfff1dc, 18, 40, 0.55, 0.4, 1.2);
  studioKey.position.set(6, 9, 5);
  studioKey.castShadow = true;
  const studioRim = new THREE.SpotLight(0x9ec8ff, 12, 36, 0.6, 0.45, 1.1);
  studioRim.position.set(-7, 6, -4);
  const studioFill = new THREE.PointLight(0xffd8a8, 6, 22, 2);
  studioFill.position.set(0, 5.5, 0);
  const softbox = new THREE.PointLight(0xfff4e4, 10, 18, 1.6);
  showroom.add(studioKey, studioRim, studioFill, softbox);
  softbox.position.set(0, 8.5, 0);
  scene.add(showroom);

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envCache = new Map<string, THREE.WebGLRenderTarget>();
  let envTarget: THREE.WebGLRenderTarget | null = null;
  let envKey = '';

  let quality: QualityPreset = 'high';
  let tod: TimeOfDay = 'golden';
  let weatherMode: WeatherMode = 'clear';
  let showroomActive = false;
  let useComposer = true;
  let width = container.clientWidth || 3440;
  let height = container.clientHeight || 1440;
  let elapsed = 0;
  let weatherClock = 0;
  let wetness = 0;
  let rainIntensity = 0;
  let targetWetness = 0;
  let targetRain = 0;
  const sunDir = new THREE.Vector3();
  const snapped = new THREE.Vector3();
  const fog = new THREE.Fog(0xe8a878, 180, 2400);
  scene.fog = fog;

  let adaptive120Hz = true;
  let baseDpr = pixelRatioFor(quality);
  let renderScale = 1;
  let scaleTarget = 1;
  let appliedScale = 1;
  let smoothedFrameMs = FRAME_BUDGET_MS;
  let smoothedFps = 120;
  let lastFrameStamp = 0;
  let overBudgetTime = 0;
  let underBudgetTime = 0;
  let pixelRatioCooldown = 0;

  const iblKey = (): string => `${tod}:${wetness > 0.22 || rainIntensity > 0.05 ? 1 : 0}`;

  const bakeEnvMap = (key: string): void => {
    const cached = envCache.get(key);
    if (cached) {
      envTarget = cached;
      envKey = key;
      return;
    }
    const wet = key.endsWith(':1');
    const iblScene = buildIblScene(tod, wet);
    const rt = pmrem.fromScene(iblScene, 0.04, 0.1, 80);
    disposeIblScene(iblScene);
    envCache.set(key, rt);
    envTarget = rt;
    envKey = key;
  };

  const ensureEnvMap = (): void => {
    const key = iblKey();
    if (key === envKey && envTarget) return;
    bakeEnvMap(key);
  };

  const applyPixelRatio = (force = false): void => {
    const next = baseDpr * renderScale;
    if (!force && Math.abs(appliedScale - renderScale) < 0.008) return;
    renderer.setPixelRatio(next);
    composer.setPixelRatio(next);
    renderer.setSize(width, height, false);
    composer.setSize(width, height);
    bloomPass.setSize(width, height);
    appliedScale = renderScale;
  };

  const applyAtmosphere = (): void => {
    const look = lookFor(tod);
    const storminess = clamp(rainIntensity * 0.82 + wetness * 0.28, 0, 1);

    if (tod === 'midnight') {
      _overcastZenith.set('#101820');
      _overcastHorizon.set('#1a2430');
      _overcastHaze.set('#243044');
      _overcastFog.set('#121a26');
    } else if (tod === 'morning') {
      _overcastZenith.set('#5a6a7a');
      _overcastHorizon.set('#8b97a4');
      _overcastHaze.set('#a8b2bc');
      _overcastFog.set('#8e9aa6');
    } else {
      _overcastZenith.set('#4a5564');
      _overcastHorizon.set('#8a7a68');
      _overcastHaze.set('#b09a82');
      _overcastFog.set('#8a7c6c');
    }

    skyMat.uniforms.uZenith.value.copy(look.zenith).lerp(_overcastZenith, storminess * 0.78);
    skyMat.uniforms.uHorizon.value.copy(look.horizon).lerp(_overcastHorizon, storminess * 0.72);
    skyMat.uniforms.uHaze.value.copy(look.haze).lerp(_overcastHaze, storminess * 0.7);
    skyMat.uniforms.uSunDir.value.copy(look.sunDir);
    skyMat.uniforms.uSunColor.value.copy(look.sunColor);
    skyMat.uniforms.uSunSize.value = look.sunSize * (1 + storminess * 0.35);
    skyMat.uniforms.uStars.value = look.stars * (1 - storminess * 0.85);
    skyMat.uniforms.uMoon.value = look.moon * (1 - storminess * 0.55);

    sun.color.copy(look.sunColor);
    if (storminess > 0.01) {
      _tmpColor.copy(look.sunColor).lerp(_overcastHaze, storminess * 0.45);
      sun.color.copy(_tmpColor);
    }
    sun.intensity = look.sunIntensity * (1 - storminess * 0.52);
    sunDir.copy(look.sunDir);
    hemi.color.copy(look.hemiSky).lerp(_overcastHorizon, storminess * 0.45);
    hemi.groundColor.copy(look.hemiGround);
    hemi.intensity = look.hemiIntensity * (1 - storminess * 0.18);
    renderer.toneMappingExposure = look.exposure * (1 - storminess * 0.06);

    const bloomBoost = tod === 'midnight' ? storminess * 0.08 : -storminess * 0.05;
    bloomPass.strength = clamp(look.bloomStrength + bloomBoost, 0.08, 0.62);
    bloomPass.threshold = look.bloomThreshold + storminess * 0.04;

    fog.color.copy(look.fog).lerp(_overcastFog, storminess * 0.7);
    fog.near = lerp(look.fogNear, look.fogNear * 0.55, storminess);
    fog.far = lerp(look.fogFar, look.fogFar * (tod === 'midnight' ? 0.62 : 0.58), storminess);
    scene.fog = fog;
    scene.background = fog.color;
    fill.intensity = (tod === 'midnight' ? 0.52 : 0.28) * (1 - storminess * 0.2);
  };

  const applyQuality = (preset: QualityPreset): void => {
    quality = preset;
    baseDpr = pixelRatioFor(preset);
    applyPixelRatio(true);
    const map = shadowMapFor(preset);
    sun.shadow.mapSize.set(map, map);
    sun.shadow.map?.dispose();
    sun.shadow.map = null;
    useComposer = preset !== 'performance';
  };

  const resize = (w: number, h: number): void => {
    width = Math.max(1, w);
    height = Math.max(1, h);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    composer.setSize(width, height);
    bloomPass.setSize(width, height);
  };

  const refreshWeatherTargets = (): void => {
    if (weatherMode === 'dynamic') {
      const next = dynamicWeatherAt(weatherClock);
      targetWetness = next.wetness;
      targetRain = next.rain;
    } else {
      const next = weatherTargetsFor(weatherMode);
      targetWetness = next.wetness;
      targetRain = next.rain;
    }
  };

  const tickFramePacer = (dt: number): void => {
    const now = performance.now();
    const rawMs = lastFrameStamp > 0 ? now - lastFrameStamp : dt * 1000;
    lastFrameStamp = now;
    const clampedMs = clamp(rawMs, 1, 50);
    smoothedFrameMs = smoothedFrameMs * 0.88 + clampedMs * 0.12;
    smoothedFps = 1000 / Math.max(0.1, smoothedFrameMs);

    pixelRatioCooldown = Math.max(0, pixelRatioCooldown - dt);

    if (!adaptive120Hz) {
      scaleTarget = 1;
      overBudgetTime = 0;
      underBudgetTime = 0;
    } else if (smoothedFrameMs > FRAME_DOWN_MS) {
      overBudgetTime += dt;
      underBudgetTime = 0;
      if (overBudgetTime > 0.6) {
        scaleTarget = Math.max(RENDER_SCALE_MIN, scaleTarget - 0.05);
        overBudgetTime = 0;
      }
    } else if (smoothedFrameMs < FRAME_UP_MS) {
      underBudgetTime += dt;
      overBudgetTime = 0;
      if (underBudgetTime > 1.5) {
        scaleTarget = Math.min(1, scaleTarget + 0.04);
        underBudgetTime = 0;
      }
    } else {
      overBudgetTime = 0;
      underBudgetTime = 0;
    }

    renderScale = damp(renderScale, scaleTarget, 3.2, dt);
    renderScale = clamp(renderScale, RENDER_SCALE_MIN, 1);

    if (pixelRatioCooldown <= 0 && Math.abs(appliedScale - renderScale) > 0.01) {
      applyPixelRatio();
      pixelRatioCooldown = PIXEL_RATIO_THROTTLE_S;
    }
  };

  applyAtmosphere();
  applyQuality(quality);
  resize(width, height);
  ensureEnvMap();

  const setShowroomMode = (active: boolean): void => {
    showroomActive = active;
    showroom.visible = active;
    sky.visible = !active;
    sun.castShadow = !active || quality !== 'performance';
    if (active) {
      scene.fog = null;
      scene.background = new THREE.Color('#07080b');
      hemi.intensity = 0.22;
      sun.intensity = 0.15;
      fill.intensity = 0.08;
      streetPool.intensity = 0;
      bloomPass.strength = 0.16;
      bloomPass.threshold = 0.86;
      renderer.toneMappingExposure = 1.04;
    } else {
      applyAtmosphere();
      streetPool.intensity = tod === 'midnight' ? 18 : 0;
    }
  };

  const update = (playerPos: THREE.Vector3, _speedMs: number, dt: number): void => {
    const step = Math.max(0, dt);
    elapsed += step;
    skyMat.uniforms.uTime.value = elapsed;
    sky.position.copy(camera.position);
    if (step > 0) tickFramePacer(step);
    else lastFrameStamp = performance.now();

    if (weatherMode === 'dynamic') weatherClock += step;
    refreshWeatherTargets();
    wetness = damp(wetness, targetWetness, weatherMode === 'dynamic' ? 0.55 : 1.35, step);
    rainIntensity = damp(rainIntensity, targetRain, weatherMode === 'dynamic' ? 0.7 : 1.6, step);
    wetness = clamp(wetness, 0, 1);
    rainIntensity = clamp(rainIntensity, 0, 1);
    ensureEnvMap();

    if (showroomActive) {
      studioKey.target.position.set(0, 0.6, 0);
      studioRim.target.position.set(0, 0.6, 0);
      return;
    }

    applyAtmosphere();

    const mapSize = sun.shadow.mapSize.x;
    const frustum = 70;
    const texel = (frustum * 2) / mapSize;
    snapped.set(
      Math.round(playerPos.x / texel) * texel,
      playerPos.y,
      Math.round(playerPos.z / texel) * texel
    );
    sun.target.position.copy(snapped);
    sun.position.copy(snapped).addScaledVector(sunDir, 160);
    sun.target.updateMatrixWorld();

    if (tod === 'midnight') {
      streetPool.intensity = 18 + wetness * 8;
      streetPool.position.set(playerPos.x, playerPos.y + 8.5, playerPos.z);
    } else {
      streetPool.intensity = 0;
    }
  };

  const render = (): void => {
    if (useComposer) composer.render();
    else renderer.render(scene, camera);
  };

  const getGpuName = (): string => {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (!ext) return 'GPU';
    const raw = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || 'GPU');
    const rtx = raw.match(/RTX\s*\d+\w*/i);
    if (rtx) return rtx[0].replace(/\s+/g, ' ');
    const nvidia = raw.match(/NVIDIA[^,]*/i);
    if (nvidia) return nvidia[0].trim();
    return raw.slice(0, 48);
  };

  return {
    scene,
    camera,
    renderer,
    setTimeOfDay: (next) => {
      tod = next;
      envKey = '';
      ensureEnvMap();
      if (!showroomActive) applyAtmosphere();
    },
    setWeather: (mode) => {
      weatherMode = mode;
      if (mode !== 'dynamic') weatherClock = 0;
      refreshWeatherTargets();
      envKey = '';
      ensureEnvMap();
      if (!showroomActive) applyAtmosphere();
    },
    setQuality: (preset) => {
      applyQuality(preset);
    },
    setAdaptive120Hz: (enabled) => {
      adaptive120Hz = enabled;
      if (!enabled) {
        scaleTarget = 1;
        renderScale = 1;
        applyPixelRatio(true);
      }
    },
    setShowroomMode,
    getWetness: () => wetness,
    getRainIntensity: () => rainIntensity,
    getEnvMap: () => (showroomActive ? null : envTarget?.texture ?? null),
    getFrameStats: () => ({ fps: smoothedFps, frameMs: smoothedFrameMs, renderScale }),
    update,
    render,
    resize,
    getGpuName,
    dispose: () => {
      composer.dispose();
      bloomPass.dispose();
      outputPass.dispose();
      renderPass.dispose?.();
      sky.geometry.dispose();
      skyMat.dispose();
      for (const rt of envCache.values()) rt.dispose();
      envCache.clear();
      envTarget = null;
      pmrem.dispose();
      renderer.dispose();
      if (renderer.domElement.parentElement === container) {
        container.removeChild(renderer.domElement);
      }
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        const mat = mesh.material;
        if (!mat) return;
        const mats = Array.isArray(mat) ? mat : [mat];
        for (const m of mats) m.dispose();
      });
    }
  };
}
