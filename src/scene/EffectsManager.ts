import * as THREE from 'three';
import type { EffectsController, MotorcycleRig } from '../interfaces';
import type { BikePhysicsState, BikeSpec, TimeOfDay } from '../types';

const SMOKE_COUNT = 220;
const SPARK_COUNT = 180;
const FLAME_COUNT = 48;
const SPEED_COUNT = 260;
const SPRAY_COUNT = 96;
const ROOST_COUNT = 120;
const RAIN_COUNT = 420;
const VISOR_DROP_MAX = 70;

interface Particle {
  life: number;
  maxLife: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
}

interface RainStreak {
  x: number;
  y: number;
  z: number;
  len: number;
}

interface VisorDrop {
  x: number;
  y: number;
  r: number;
  stretch: number;
  life: number;
}

interface WeatherFx {
  wetness: number;
  rainIntensity: number;
  helmetCam: boolean;
  visorRainEnabled: boolean;
  isDirt?: boolean;
}

function makePool(count: number): Particle[] {
  const pool: Particle[] = new Array(count);
  for (let i = 0; i < count; i++) {
    pool[i] = { life: 0, maxLife: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 1 };
  }
  return pool;
}

function makePoints(
  count: number,
  color: THREE.Color,
  size: number,
  blending: THREE.Blending
): { points: THREE.Points; positions: Float32Array; sizes: Float32Array; alphas: Float32Array } {
  const positions = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const alphas = new Float32Array(count);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  geo.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: color.clone() },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) }
    },
    vertexShader: `
      attribute float aSize;
      attribute float aAlpha;
      varying float vAlpha;
      uniform float uPixelRatio;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float dist = -mv.z;
        float nearFade = smoothstep(1.2, 3.2, dist);
        vAlpha = aAlpha * nearFade;
        gl_PointSize = clamp(aSize * uPixelRatio * (55.0 / max(1.2, dist)), 0.0, 26.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      varying float vAlpha;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float d = dot(p, p);
        if (d > 1.0) discard;
        float falloff = smoothstep(1.0, 0.15, d);
        gl_FragColor = vec4(uColor, vAlpha * falloff);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending
  });

  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  void size;
  return { points, positions, sizes, alphas };
}

function makeRainLines(): {
  lines: THREE.LineSegments;
  positions: Float32Array;
  material: THREE.LineBasicMaterial;
} {
  const positions = new Float32Array(RAIN_COUNT * 2 * 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const material = new THREE.LineBasicMaterial({
    color: 0xb7c8d8,
    transparent: true,
    opacity: 0.34,
    depthWrite: false
  });
  const lines = new THREE.LineSegments(geo, material);
  lines.frustumCulled = false;
  lines.visible = false;
  return { lines, positions, material };
}

function makeVisorCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.position = 'fixed';
  canvas.style.inset = '0';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.pointerEvents = 'none';
  canvas.style.zIndex = '5';
  canvas.style.display = 'none';
  document.body.appendChild(canvas);
  return canvas;
}

export function createEffectsManager(scene: THREE.Scene): EffectsController {
  const smokePool = makePool(SMOKE_COUNT);
  const sparkPool = makePool(SPARK_COUNT);
  const flamePool = makePool(FLAME_COUNT);
  const speedPool = makePool(SPEED_COUNT);
  const sprayPool = makePool(SPRAY_COUNT);
  const roostPool = makePool(ROOST_COUNT);

  const smoke = makePoints(SMOKE_COUNT, new THREE.Color('#c8c2b8'), 18, THREE.NormalBlending);
  const sparks = makePoints(SPARK_COUNT, new THREE.Color('#ffb24a'), 7, THREE.AdditiveBlending);
  const flames = makePoints(FLAME_COUNT, new THREE.Color('#ff7a28'), 14, THREE.AdditiveBlending);
  const speed = makePoints(SPEED_COUNT, new THREE.Color('#d7e6f2'), 5, THREE.AdditiveBlending);
  const spray = makePoints(SPRAY_COUNT, new THREE.Color('#c5d6e4'), 6, THREE.NormalBlending);
  const roost = makePoints(ROOST_COUNT, new THREE.Color('#a3532c'), 8, THREE.NormalBlending);
  const rain = makeRainLines();

  scene.add(smoke.points, sparks.points, flames.points, speed.points, spray.points, roost.points, rain.lines);

  const rainPool: RainStreak[] = new Array(RAIN_COUNT);
  for (let i = 0; i < RAIN_COUNT; i++) {
    rainPool[i] = { x: 0, y: -9999, z: 0, len: 0.4 };
  }

  const visorCanvas = makeVisorCanvas();
  const visorCtx = visorCanvas.getContext('2d');
  const visorDrops: VisorDrop[] = new Array(VISOR_DROP_MAX);
  for (let i = 0; i < VISOR_DROP_MAX; i++) {
    visorDrops[i] = { x: 0.5, y: 0.5, r: 4, stretch: 1, life: 0 };
  }

  const rear = new THREE.Vector3();
  const pegL = new THREE.Vector3();
  const pegR = new THREE.Vector3();
  const exhaust = new THREE.Vector3();
  const forward = new THREE.Vector3();
  const right = new THREE.Vector3();
  const camPos = new THREE.Vector3();
  const sprayMaxY = { value: 0.85 };

  let smokeCursor = 0;
  let sparkCursor = 0;
  let flameCursor = 0;
  let speedCursor = 0;
  let sprayCursor = 0;
  let roostCursor = 0;
  let lastPop = false;
  let rainSeeded = false;
  let visorActive = false;

  const spawn = (
    pool: Particle[],
    cursor: number,
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    size: number
  ): number => {
    const p = pool[cursor];
    p.life = life;
    p.maxLife = life;
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.size = size;
    return (cursor + 1) % pool.length;
  };

  const integrate = (
    pool: Particle[],
    positions: Float32Array,
    sizes: Float32Array,
    alphas: Float32Array,
    dt: number,
    drag: number,
    gravity: number,
    grow: number
  ) => {
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i];
      if (p.life <= 0) {
        alphas[i] = 0;
        sizes[i] = 0;
        positions[i * 3 + 1] = -9999;
        continue;
      }
      p.life -= dt;
      p.vx *= drag;
      p.vy = p.vy * drag + gravity * dt;
      p.vz *= drag;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const t = Math.max(0, p.life / p.maxLife);
      positions[i * 3] = p.x;
      positions[i * 3 + 1] = p.y;
      positions[i * 3 + 2] = p.z;
      sizes[i] = p.size * (1 + (1 - t) * grow);
      alphas[i] = t * t;
    }
  };

  const upload = (bundle: { points: THREE.Points; positions: Float32Array; sizes: Float32Array; alphas: Float32Array }) => {
    const geo = bundle.points.geometry;
    (geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
  };

  const hideRainVertex = (i: number): void => {
    const o = i * 6;
    rain.positions[o] = 0;
    rain.positions[o + 1] = -9999;
    rain.positions[o + 2] = 0;
    rain.positions[o + 3] = 0;
    rain.positions[o + 4] = -9999;
    rain.positions[o + 5] = 0;
  };

  const spawnRain = (streak: RainStreak, px: number, py: number, pz: number): void => {
    const lx = (Math.random() * 2 - 1) * 22;
    const ly = Math.random() * 16;
    const lz = -10 + Math.random() * 46;
    streak.x = px + right.x * lx + forward.x * lz;
    streak.y = py + ly;
    streak.z = pz + right.z * lx + forward.z * lz;
    streak.len = 0.28 + Math.random() * 0.55;
  };

  const updateRain = (
    state: BikePhysicsState,
    rainIntensity: number,
    timeOfDay: TimeOfDay,
    dt: number
  ): void => {
    if (rainIntensity < 0.02) {
      rain.lines.visible = false;
      rainSeeded = false;
      return;
    }

    rain.lines.visible = true;
    rain.material.color.set(timeOfDay === 'midnight' ? '#7ad4e8' : '#b7c8d8');
    rain.material.opacity = 0.16 + rainIntensity * 0.28;

    const px = state.x;
    const py = state.y;
    const pz = state.z;
    const active = Math.max(24, Math.round(RAIN_COUNT * Math.min(1, rainIntensity)));
    const fall = 11 + rainIntensity * 10;
    const slant = 0.18 + state.speedMs * 0.045;
    const backX = -forward.x * slant;
    const backZ = -forward.z * slant;

    if (!rainSeeded) {
      for (let i = 0; i < RAIN_COUNT; i++) spawnRain(rainPool[i], px, py, pz);
      rainSeeded = true;
    }

    for (let i = 0; i < RAIN_COUNT; i++) {
      const s = rainPool[i];
      if (i >= active) {
        hideRainVertex(i);
        continue;
      }

      s.y -= fall * dt;
      s.x += backX * dt * 8;
      s.z += backZ * dt * 8;

      const dx = s.x - px;
      const dy = s.y - py;
      const dz = s.z - pz;
      const lx = dx * right.x + dz * right.z;
      const lz = dx * forward.x + dz * forward.z;
      if (dy < -0.4 || dy > 16.5 || lx < -22 || lx > 22 || lz < -10 || lz > 36) {
        spawnRain(s, px, py, pz);
        s.y = py + 10 + Math.random() * 6;
      }

      const cx = s.x - camPos.x;
      const cy = s.y - camPos.y;
      const cz = s.z - camPos.z;
      if (cx * cx + cy * cy + cz * cz < 2.2 * 2.2) {
        hideRainVertex(i);
        continue;
      }

      const o = i * 6;
      rain.positions[o] = s.x;
      rain.positions[o + 1] = s.y;
      rain.positions[o + 2] = s.z;
      rain.positions[o + 3] = s.x + backX * s.len * 1.8;
      rain.positions[o + 4] = s.y - s.len;
      rain.positions[o + 5] = s.z + backZ * s.len * 1.8;
    }

    (rain.lines.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  };

  const resizeVisor = (): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (visorCanvas.width !== pw || visorCanvas.height !== ph) {
      visorCanvas.width = pw;
      visorCanvas.height = ph;
    }
  };

  const spawnVisorDrop = (drop: VisorDrop): void => {
    for (let n = 0; n < 8; n++) {
      const edge = Math.random();
      let x = Math.random();
      let y = Math.random();
      if (edge < 0.28) x = Math.random() < 0.5 ? Math.random() * 0.18 : 0.82 + Math.random() * 0.18;
      else if (edge < 0.52) y = Math.random() < 0.5 ? Math.random() * 0.16 : 0.84 + Math.random() * 0.16;
      const cx = x - 0.5;
      const cy = y - 0.5;
      if (cx * cx + cy * cy < 0.055) continue;
      drop.x = x;
      drop.y = y;
      drop.r = 3.2 + Math.random() * 7.5;
      drop.stretch = 1 + Math.random() * 0.8;
      drop.life = 1;
      return;
    }
    drop.x = Math.random() < 0.5 ? 0.08 : 0.92;
    drop.y = 0.12 + Math.random() * 0.76;
    drop.r = 4;
    drop.stretch = 1.2;
    drop.life = 1;
  };

  const clearVisor = (): void => {
    if (!visorCtx) return;
    visorCtx.setTransform(1, 0, 0, 1, 0, 0);
    visorCtx.clearRect(0, 0, visorCanvas.width, visorCanvas.height);
    visorCanvas.style.display = 'none';
    visorActive = false;
    for (const d of visorDrops) d.life = 0;
  };

  const updateVisor = (
    state: BikePhysicsState,
    weather: WeatherFx | undefined,
    dt: number
  ): void => {
    const want =
      !!weather &&
      weather.helmetCam &&
      weather.visorRainEnabled &&
      weather.rainIntensity > 0.05 &&
      !!visorCtx;

    if (!want || !visorCtx) {
      if (visorActive) clearVisor();
      return;
    }

    resizeVisor();
    visorCanvas.style.display = 'block';
    visorActive = true;

    const rainI = weather.rainIntensity;
    const wanted = Math.round(35 + rainI * 35);
    const w = visorCanvas.width;
    const h = visorCanvas.height;
    const speed = state.speedMs;
    const slide = 0.08 + speed * 0.012;
    const lean = state.leanAngle;

    visorCtx.setTransform(1, 0, 0, 1, 0, 0);
    visorCtx.clearRect(0, 0, w, h);
    visorCtx.save();
    visorCtx.translate(w * 0.5, h * 0.5);
    visorCtx.rotate(lean * 0.42);
    visorCtx.translate(-w * 0.5, -h * 0.5);

    for (let i = 0; i < VISOR_DROP_MAX; i++) {
      const drop = visorDrops[i];
      if (i >= wanted) {
        drop.life = 0;
        continue;
      }
      if (drop.life <= 0) spawnVisorDrop(drop);

      const dx = drop.x - 0.5;
      const dy = drop.y - 0.5;
      drop.x += dx * slide * dt * 1.6 + lean * 0.08 * dt;
      drop.y += (0.12 + slide * 0.85) * dt + Math.abs(dy) * slide * 0.25 * dt;
      drop.life -= dt * (0.08 + speed * 0.004);
      if (drop.x < -0.04 || drop.x > 1.04 || drop.y > 1.06 || drop.life <= 0) {
        spawnVisorDrop(drop);
      }

      const px = drop.x * w;
      const py = drop.y * h;
      const r = drop.r * (w / 1920);
      visorCtx.beginPath();
      visorCtx.ellipse(px, py, r * 0.72, r * drop.stretch, lean * 0.3, 0, Math.PI * 2);
      visorCtx.fillStyle = `rgba(210, 226, 236, ${0.1 + rainI * 0.12})`;
      visorCtx.fill();
      visorCtx.beginPath();
      visorCtx.ellipse(px - r * 0.18, py - r * 0.22, r * 0.22, r * 0.16, 0, 0, Math.PI * 2);
      visorCtx.fillStyle = `rgba(255, 255, 255, ${0.12 + rainI * 0.1})`;
      visorCtx.fill();
    }

    const streakN = Math.round(8 + rainI * 10);
    visorCtx.strokeStyle = `rgba(198, 220, 232, ${0.08 + rainI * 0.1})`;
    visorCtx.lineWidth = Math.max(1, w / 1600);
    visorCtx.lineCap = 'round';
    for (let i = 0; i < streakN; i++) {
      const side = i % 2 === 0 ? 0.06 + (i % 5) * 0.018 : 0.94 - (i % 5) * 0.018;
      const y0 = ((i * 0.137 + state.speedMs * 0.002) % 1) * h;
      const len = (28 + speed * 1.4) * (w / 1920);
      visorCtx.beginPath();
      visorCtx.moveTo(side * w, y0);
      visorCtx.lineTo(side * w + lean * 18, y0 + len);
      visorCtx.stroke();
    }

    visorCtx.restore();
  };

  const triggerExhaustPop = (worldPos: THREE.Vector3, forwardDir: THREE.Vector3) => {
    for (let i = 0; i < 10; i++) {
      const jx = (Math.random() - 0.5) * 0.4;
      const jy = Math.random() * 0.3;
      const jz = (Math.random() - 0.5) * 0.4;
      flameCursor = spawn(
        flamePool,
        flameCursor,
        worldPos.x,
        worldPos.y,
        worldPos.z,
        -forwardDir.x * (2.5 + Math.random() * 3) + jx,
        0.6 + jy,
        -forwardDir.z * (2.5 + Math.random() * 3) + jz,
        0.12 + Math.random() * 0.1,
        10 + Math.random() * 8
      );
    }
  };

  const reset = () => {
    for (const pool of [smokePool, sparkPool, flamePool, speedPool, sprayPool, roostPool]) {
      for (const p of pool) p.life = 0;
    }
    lastPop = false;
    rainSeeded = false;
    rain.lines.visible = false;
    clearVisor();
  };

  const update = (
    state: BikePhysicsState,
    bike: BikeSpec,
    rig: MotorcycleRig,
    timeOfDay: TimeOfDay,
    dt: number,
    weather?: WeatherFx
  ) => {
    const clampedDt = Math.min(dt, 0.05);
    rig.rearContactWorldPos(rear);
    rig.leftPegWorldPos(pegL);
    rig.rightPegWorldPos(pegR);
    rig.exhaustTipWorldPos(exhaust);

    forward.set(Math.sin(state.heading), 0, Math.cos(state.heading));
    right.set(forward.z, 0, -forward.x);

    const camAnchor = weather?.helmetCam ? rig.helmetCameraAnchor : rig.chaseCameraTarget;
    camAnchor.getWorldPosition(camPos);

    const smokeWanted = state.rearSlip > 0.45 || (state.surface === 'offtrack' && state.speedMs > 5);
    if (smokeWanted) {
      const n = state.surface === 'offtrack' ? 2 : 1;
      for (let i = 0; i < n; i++) {
        smokeCursor = spawn(
          smokePool,
          smokeCursor,
          rear.x + (Math.random() - 0.5) * 0.18,
          rear.y + 0.06,
          rear.z + (Math.random() - 0.5) * 0.18,
          -forward.x * 1.1 + (Math.random() - 0.5) * 0.9,
          0.35 + Math.random() * 0.45,
          -forward.z * 1.1 + (Math.random() - 0.5) * 0.9,
          0.32 + Math.random() * 0.22,
          2.2 + state.rearSlip * 3.0
        );
      }
    }

    if (state.scrapingPeg) {
      const peg = state.leanAngle >= 0 ? pegR : pegL;
      for (let i = 0; i < 4; i++) {
        sparkCursor = spawn(
          sparkPool,
          sparkCursor,
          peg.x,
          peg.y,
          peg.z,
          -forward.x * (6 + Math.random() * 8) + right.x * (Math.random() - 0.5) * 3,
          1.2 + Math.random() * 2.4,
          -forward.z * (6 + Math.random() * 8) + right.z * (Math.random() - 0.5) * 3,
          0.18 + Math.random() * 0.16,
          4 + Math.random() * 4
        );
      }
    }

    if (state.decelPopTrigger && !bike.perf.isElectric) {
      triggerExhaustPop(exhaust, forward);
    }
    lastPop = state.decelPopTrigger;
    void lastPop;
    void speedCursor;

    const wetness = weather?.wetness ?? 0;
    const rainIntensity = weather?.rainIntensity ?? 0;
    if (wetness > 0.25 && state.speedMs > 12 && !state.airborne) {
      const n = wetness > 0.75 ? 2 : 1;
      for (let i = 0; i < n; i++) {
        sprayCursor = spawn(
          sprayPool,
          sprayCursor,
          rear.x - forward.x * 0.22 + (Math.random() - 0.5) * 0.16,
          Math.min(rear.y + 0.05, rear.y + 0.12),
          rear.z - forward.z * 0.22 + (Math.random() - 0.5) * 0.16,
          -forward.x * (1.4 + state.speedMs * 0.04) + (Math.random() - 0.5) * 0.7,
          0.08 + Math.random() * 0.12,
          -forward.z * (1.4 + state.speedMs * 0.04) + (Math.random() - 0.5) * 0.7,
          0.22 + Math.random() * 0.16,
          1.3 + wetness * 0.9
        );
      }
    }
    sprayMaxY.value = rear.y + 0.85;

    const onDirt = Boolean(weather?.isDirt) || bike.cls === 'supermoto';
    if (onDirt && state.surface === 'asphalt' && state.throttleApplied > 0.35 && !state.airborne) {
      const n = state.throttleApplied > 0.72 ? 3 : 2;
      const mud = (weather?.wetness ?? 0) > 0.35;
      const roostMat = roost.points.material as THREE.ShaderMaterial;
      roostMat.uniforms.uColor.value.set(mud ? '#5a301c' : '#a3532c');
      for (let i = 0; i < n; i++) {
        roostCursor = spawn(
          roostPool,
          roostCursor,
          rear.x - forward.x * 0.28 + (Math.random() - 0.5) * 0.2,
          rear.y + 0.04,
          rear.z - forward.z * 0.28 + (Math.random() - 0.5) * 0.2,
          -forward.x * (1.6 + state.speedMs * 0.05) + (Math.random() - 0.5) * 0.85,
          0.12 + Math.random() * 0.22,
          -forward.z * (1.6 + state.speedMs * 0.05) + (Math.random() - 0.5) * 0.85,
          0.28 + Math.random() * 0.18,
          2.0 + state.throttleApplied * 1.6
        );
      }
    }

    integrate(smokePool, smoke.positions, smoke.sizes, smoke.alphas, clampedDt, 0.94, 0.25, 0.9);
    for (let i = 0; i < smoke.alphas.length; i++) smoke.alphas[i] *= 0.28;
    integrate(sparkPool, sparks.positions, sparks.sizes, sparks.alphas, clampedDt, 0.92, -6.5, 0.2);
    integrate(flamePool, flames.positions, flames.sizes, flames.alphas, clampedDt, 0.9, 0.8, 0.6);
    integrate(speedPool, speed.positions, speed.sizes, speed.alphas, clampedDt, 0.98, 0, 0);
    integrate(sprayPool, spray.positions, spray.sizes, spray.alphas, clampedDt, 0.9, -1.8, 0.35);
    for (let i = 0; i < sprayPool.length; i++) {
      const p = sprayPool[i];
      if (p.life <= 0) continue;
      if (p.y > sprayMaxY.value) {
        p.y = sprayMaxY.value;
        p.vy = Math.min(p.vy, 0);
        spray.positions[i * 3 + 1] = p.y;
      }
      spray.sizes[i] = Math.min(spray.sizes[i], 4.2);
      spray.alphas[i] = Math.min(0.18, spray.alphas[i] * 0.18);
    }
    integrate(roostPool, roost.positions, roost.sizes, roost.alphas, clampedDt, 0.88, -2.4, 0.45);
    for (let i = 0; i < roostPool.length; i++) {
      const p = roostPool[i];
      if (p.life <= 0) continue;
      if (p.y > rear.y + 0.55) {
        p.y = rear.y + 0.55;
        p.vy = Math.min(p.vy, 0);
        roost.positions[i * 3 + 1] = p.y;
      }
      roost.sizes[i] = Math.min(roost.sizes[i], 5.4);
      roost.alphas[i] = Math.min(0.42, roost.alphas[i] * 0.55);
    }

    updateRain(state, rainIntensity, timeOfDay, clampedDt);
    updateVisor(state, weather, clampedDt);

    upload(smoke);
    upload(sparks);
    upload(flames);
    upload(speed);
    upload(spray);
    upload(roost);
  };

  return {
    update,
    triggerExhaustPop,
    reset,
    dispose: () => {
      scene.remove(smoke.points, sparks.points, flames.points, speed.points, spray.points, roost.points, rain.lines);
      for (const bundle of [smoke, sparks, flames, speed, spray, roost]) {
        bundle.points.geometry.dispose();
        (bundle.points.material as THREE.Material).dispose();
      }
      rain.lines.geometry.dispose();
      rain.material.dispose();
      clearVisor();
      if (visorCanvas.parentElement) visorCanvas.parentElement.removeChild(visorCanvas);
    }
  };
}
