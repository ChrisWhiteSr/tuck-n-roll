/**
 * MOTOFIT // APEX — procedural motorcycle builder.
 *
 * COORDINATES: see RiderModelBuilder.ts. +Z forward, +Y up, +X = rider's LEFT, tyres touch y = 0.
 *
 * LEAN / PITCH / STEER CONVENTION (used across the whole codebase)
 *   root.rotation.y      = heading           (set by the caller, together with root.position)
 *   bikeGroup.rotation.z = +visual.leanAngle (positive = lean RIGHT: +Y swings towards -X)
 *   bikeGroup.rotation.x = -visual.pitch     (positive = nose UP, wheelie)
 *   positive steerVisualAngle / riderHangOff = towards the rider's RIGHT
 *   wheelSpinRad increasing = rolling forwards
 *
 * SCENE GRAPH
 *   root > bikeGroup (lean, pitch) > chassis (heave + dive on the suspension)
 *     chassis > steer (bars, clamps, lamp) > forkLower (slides up the fork) > frontWheel
 *       player bike only: steer > throttleGrip, brakeLever, clutchLever, mirrorGlass
 *     chassis > swingarm > rearWheel,   chassis > shocks,   chassis > rider
 *   Every node is baked to one mesh per material, so a whole bike is a few dozen draw calls.
 */
import * as THREE from 'three';
import type { BikeSpec, RiderDimensions } from '../types';
import type { BikeVisualUpdate, MotorcycleRig } from '../interfaces';
import { DEFAULT_RIDER } from '../ergonomics/motofit';
import {
  PartBatch, aim, bikeTextures, clamp, coil, createBikeMaterials, cyl, getBikeEnvMap, lathe, lerp, loft, makeCanvas, merge, mirrorX,
  plateX, rbox, sheet, smooth, strut, sweep, tube, v3, withDetail,
  type BikeMatKey, type BikeMaterialOptions, type LoftKey
} from './BikeMaterials';
import { computeBikeLayout, createRider3D, type BikeLayout, type CockpitControls, type TuckSpace } from './RiderModelBuilder';

export interface BuildMotorcycleOptions {
  isGhost?: boolean;
  ghostColor?: 'cyan' | 'amber';
  /** AI bikes skip the real SpotLight and the live dash, and use lighter tessellation. */
  isAI?: boolean;
  rider?: RiderDimensions;
  showRider?: boolean;
}

/** `MotorcycleRig` plus full-rider visibility (the base `setRiderVisible` is the first-person toggle). */
export interface MotorcycleRig3D extends MotorcycleRig {
  setRiderShown(shown: boolean): void;
  /**
   * Live rear-view mirrors. Call once per frame just before the main render; `enabled` = helmet cam with
   * mirrors on. Re-renders at 30 Hz at most, and never while disabled (the glass reverts to chrome).
   * No-op on AI and ghost bikes.
   */
  updateMirrors(renderer: THREE.WebGLRenderer, scene: THREE.Scene, enabled: boolean): void;
}

type Batch = PartBatch<BikeMatKey>;
type Pt = [number, number];
const PI = Math.PI;
const Xp = v3(1, 0, 0);
const FWD = v3(0, 0, 1);

/* ------------------------------------------------------------------------------------------------
 * Style sheet: which real-world architecture each catalogue bike gets
 * ---------------------------------------------------------------------------------------------- */

interface Style {
  frame: 'trellis' | 'spar' | 'cradle' | 'monocoque';
  wheels: 'wire' | 'five' | 'ten' | 'y';
  forks: 'usd' | 'conventional';
  rear: 'mono' | 'twin';
  drive: 'chain' | 'belt' | 'shaft' | 'hub';
  exhaust: 'none' | 'under' | 'low' | 'peashooter' | 'upswept' | 'high' | 'twinup' | 'expansion';
  tank: 'sport' | 'cafe' | 'round' | 'cruiser' | 'slim';
  seat: 'sport' | 'cafe' | 'bench' | 'moto' | 'cruiser';
  /** 'board' = motocross number plate. */
  lamp: 'nose' | 'round' | 'fighter' | 'board';
  mirrors: 'barend' | 'stalk' | 'fairing';
  fairing: 'none' | 'fly' | 'half' | 'full';
  airCooled: boolean;
  classic: boolean;
  twinDisc: boolean;
  singleSided: boolean;
  knobby: boolean;
  /** Two-stroke motocrosser: high mudguard, number boards, no road equipment. */
  mx: boolean;
  mats: BikeMaterialOptions;
}

const WIRE = new Set([
  'triumph-bonneville', 'triumph-thruxton', 'triumph-thruxton-rs', 'triumph-scrambler-400-xc', 'moto-guzzi-v7-racer',
  'moto-guzzi-v7-iii-racer', 'royal-enfield-continental-gt-650', 'ducati-scrambler-cafe-racer', 'husqvarna-svartpilen-401',
  'maeving-rm2', 'old-soren', 'stark-varg-sm'
]);
const TWIN_SHOCK = new Set([
  'triumph-bonneville', 'triumph-street-twin', 'triumph-street-cup', 'triumph-thruxton', 'triumph-thruxton-rs',
  'royal-enfield-continental-gt-650', 'kawasaki-eliminator-450', 'maeving-rm2'
]);

/** Every two-stroke in the catalogue is a motocrosser, whatever class it is filed under. */
function motocrossStyle(bike: BikeSpec): Style {
  const { make } = bike;
  const airCooled = /\bair[- ]cooled/i.test(`${bike.eng} ${bike.note}`);
  const frameColor = make === 'KTM' ? '#e2601a' : make === 'Honda' ? '#b81d18' : '#c3c7cc';
  return {
    frame: 'cradle', wheels: 'wire', forks: airCooled ? 'conventional' : 'usd', rear: 'mono', drive: 'chain',
    exhaust: 'expansion', tank: 'slim', seat: 'moto', lamp: 'board', mirrors: 'barend', fairing: 'none',
    airCooled, classic: false, twinDisc: false, singleSided: false, knobby: true, mx: true,
    mats: {
      knobby: true,
      frameColor,
      frameMetal: false,
      caliperColor: '#1c1e21',
      springColor: make === 'KTM' ? '#eceae4' : '#c62f27',
      rimColor: make === 'KTM' ? '#1b1d20' : '#c9ccd0',
      rimMetal: make === 'KTM' ? 0.6 : 0.95,
      saddleColor: make === 'Honda' ? '#1d3a86' : '#191919',
      mufflerDark: false
    }
  };
}

function resolveStyle(bike: BikeSpec): Style {
  if (bike.perf.engineType === 'two-stroke') return motocrossStyle(bike);
  const { make, cls, id } = bike;
  const engine = bike.perf.engineType;
  const electric = bike.perf.isElectric;
  const classic =
    !electric && (make === 'Triumph' || make === 'Royal Enfield' || make === 'Moto Guzzi' || cls === 'cruiser') ||
    id === 'maeving-rm2' || id === 'old-soren';
  const trellis = make === 'Ducati' || make === 'Husqvarna' || id === 'kawasaki-z400';
  const spar = id === 'aprilia-rs660' || id === 'honda-vfr750f' || make === 'Yamaha';
  const frame: Style['frame'] = electric ? 'monocoque' : trellis ? 'trellis' : spar ? 'spar' : 'cradle';
  const sporty = cls === 'sport' || cls === 'supermoto' || (cls === 'cafe' && !classic) || bike.perf.hp >= 95 || make === 'Husqvarna' || cls === 'electric';
  const wire = WIRE.has(id);
  const fairing: Style['fairing'] = bike.wind === 'fairing' ? 'full' : bike.wind === 'small' ? (cls === 'sport' ? 'half' : 'fly') : 'none';

  let exhaust: Style['exhaust'] = 'low';
  if (electric) exhaust = 'none';
  else if (engine === 'transverse-v-twin' || engine === 'boxer') exhaust = 'peashooter';
  else if (make === 'Ducati') exhaust = cls === 'sport' ? 'twinup' : 'low';
  else if (id === 'husqvarna-svartpilen-401' || id === 'husqvarna-vitpilen-701') exhaust = 'upswept';
  else if (cls === 'scrambler') exhaust = 'high';
  else if (classic && engine === 'parallel-twin' && cls !== 'cruiser') exhaust = 'peashooter';
  else if (id === 'aprilia-rs660' || id === 'yamaha-xsr900') exhaust = 'under';

  const frameColor =
    make === 'Ducati' ? '#b01d18' : make === 'Husqvarna' ? '#8a5f34' : frame === 'spar' ? '#a3a8ae' : frame === 'monocoque' ? '#8d939a' : '#131518';
  const fast = bike.perf.hp >= 90;
  return {
    frame,
    wheels: wire ? 'wire' : cls === 'sport' || fast ? 'y' : cls === 'scrambler' || make === 'Moto Guzzi' || make === 'Yamaha' ? 'ten' : 'five',
    forks: sporty || id === 'triumph-thruxton-400' || id === 'triumph-speed-400' || (cls === 'scrambler' && engine === 'single') ? 'usd' : 'conventional',
    rear: make === 'Moto Guzzi' || TWIN_SHOCK.has(id) ? 'twin' : 'mono',
    drive: id === 'maeving-rm2' ? 'hub' : engine === 'transverse-v-twin' || engine === 'boxer' ? 'shaft' : electric && cls !== 'supermoto' ? 'belt' : 'chain',
    exhaust,
    tank: cls === 'supermoto' ? 'slim' : cls === 'sport' || fast ? 'sport' : cls === 'cruiser' ? 'cruiser' : cls === 'cafe' ? 'cafe' : 'round',
    seat: cls === 'supermoto' ? 'moto' : cls === 'sport' ? 'sport' : cls === 'cafe' ? 'cafe' : cls === 'cruiser' ? 'cruiser' : cls === 'electric' ? 'sport' : 'bench',
    lamp: fairing === 'full' || fairing === 'half' ? 'nose' : make === 'Kawasaki' && cls === 'naked' || cls === 'supermoto' || id === 'zero-srf' || id === 'honda-cb500f' ? 'fighter' : 'round',
    mirrors: fairing === 'full' || fairing === 'half' ? 'fairing' : cls === 'cafe' || make === 'Husqvarna' ? 'barend' : 'stalk',
    fairing,
    airCooled: engine === 'l-twin' || engine === 'transverse-v-twin' || engine === 'boxer' || make === 'Royal Enfield',
    classic,
    twinDisc: bike.perf.hp >= 60 && cls !== 'supermoto' && cls !== 'scrambler' && !(make === 'Ducati' && cls === 'cafe') && make !== 'Moto Guzzi',
    singleSided: id === 'honda-vfr750f',
    knobby: cls === 'scrambler' || id.startsWith('husqvarna-svartpilen'),
    mx: false,
    mats: {
      knobby: cls === 'scrambler' || id.startsWith('husqvarna-svartpilen'),
      frameColor,
      frameMetal: frame === 'spar' || frame === 'monocoque',
      caliperColor: fast || make === 'Ducati' ? '#b3161b' : sporty ? '#b98a35' : '#1c1e21',
      springColor: make === 'Ducati' || cls === 'sport' ? '#c62f27' : make === 'Husqvarna' ? '#c9a02a' : classic ? '#b9bcc0' : '#d8a02c',
      rimColor: wire ? (classic && !electric ? '#c9ccd0' : '#1b1d20') : cls === 'sport' && make !== 'Honda' ? '#1b1d20' : make === 'Yamaha' || make === 'Zero' ? '#a87a2c' : '#22252a',
      rimMetal: wire && classic ? 0.95 : 0.6,
      saddleColor: id === 'old-soren' || id === 'maeving-rm2' || id === 'triumph-bonneville' ? '#5a3721' : '#191919',
      mufflerDark: cls === 'scrambler' || id === 'moto-guzzi-v7-stone-corsa' || id === 'moto-guzzi-v7-iii-stone' || id === 'triumph-thruxton-400'
    }
  };
}

/* ------------------------------------------------------------------------------------------------
 * Builder context
 * ---------------------------------------------------------------------------------------------- */

/** Parts the player bike keeps out of the static batches because they move or show the live rear view. */
interface Cockpit {
  /** [left = clutch, right = front brake], chassis space. */
  levers: [Batch, Batch];
  throttle: Batch;
  glass: Array<{ geo: THREE.BufferGeometry; onBars: boolean }>;
}

interface Ctx {
  /** Null on AI / ghost bikes, which bake everything. */
  cockpit: Cockpit | null;
  bike: BikeSpec;
  L: BikeLayout;
  st: Style;
  /** Tessellation multiplier. */
  q: number;
  /** Swingarm pivot. */
  pz: number;
  py: number;
  /** Engine bay: rear/front Z limits, centre, and underside of the tank. */
  ez0: number;
  ez1: number;
  ec: number;
  tankTop: number;
  tankBot: number;
  tankZ0: number;
  tankZ1: number;
  /** Left crankcase half-width. */
  cw: number;
}

function makeContext(bike: BikeSpec, L: BikeLayout, st: Style, q: number, cockpit: Cockpit | null): Ctx {
  const pz = L.rearZ + 0.39 * L.wheelbase;
  const py = L.rearR + 0.09;
  const ez0 = pz + 0.055;
  const ez1 = L.frontZ - L.frontR - 0.12;
  const rise = { sport: 0.185, cafe: 0.175, round: 0.19, cruiser: 0.2, slim: 0.05 }[st.tank];
  const tankTop = Math.min(L.seatY + rise, L.grip.y - 0.04, L.head.y + 0.035);
  const cw = {
    single: 0.105,
    'two-stroke': 0.088,
    'parallel-twin': 0.145,
    'v-twin': 0.13,
    'l-twin': 0.13,
    'transverse-v-twin': 0.13,
    boxer: 0.135,
    triple: 0.17,
    v4: 0.165,
    'inline-four': 0.185,
    'crossplane-i4': 0.185,
    electric: st.tank === 'slim' ? 0.095 : 0.135
  }[bike.perf.engineType];
  return {
    cockpit, bike, L, st, q, pz, py, ez0, ez1, ec: (ez0 + ez1) / 2, tankTop,
    tankBot: tankTop - { sport: 0.205, cafe: 0.205, round: 0.225, cruiser: 0.22, slim: 0.13 }[st.tank],
    tankZ0: L.seatZ + 0.135, tankZ1: L.head.z - (st.tank === 'sport' ? 0.05 : 0.022), cw
  };
}

/* ------------------------------------------------------------------------------------------------
 * Wheels, brakes, final drive
 * ---------------------------------------------------------------------------------------------- */

/** Y-axis lathe rolled onto the axle (X). */
const axle = (g: THREE.BufferGeometry): THREE.BufferGeometry => g.rotateZ(-PI / 2);

const DISC_X = 0.066;
const rimRadius = (R: number, W: number): number => R - clamp(W * 0.68, 0.078, 0.104);

function disc(b: Batch, x: number, r: number, hubR: number): void {
  b.add('rotor', new THREE.RingGeometry(r * 0.62, r, 56).rotateY(PI / 2).translate(x, 0, 0));
  const arms = 7;
  for (let i = 0; i < arms; i++) {
    const a = (i / arms) * PI * 2;
    const d = v3(0, Math.cos(a), Math.sin(a));
    const e = v3(0, Math.cos(a + 0.28), Math.sin(a + 0.28));
    b.add('gold', strut(d.multiplyScalar(hubR * 0.8).setX(x * 0.94), e.multiplyScalar(r * 0.66).setX(x), [0.0075, 0.0028], [0.006, 0.0025], { ref: Xp, segs: 8 }));
  }
  b.add('alu', axle(lathe([[hubR * 0.5, -0.006], [hubR, -0.006], [hubR, 0.006], [hubR * 0.5, 0.006]], 20)).translate(x * 0.94, 0, 0));
}

function buildWheel(c: Ctx, b: Batch, rear: boolean): void {
  const { L, st, q } = c;
  const R = rear ? L.rearR : L.frontR;
  const W = rear ? L.rearW : L.frontW;
  const rr = rimRadius(R, W);
  const crown = (R - rr) * 0.68;
  const mid = R - crown;
  const seg = Math.round(72 * q);
  // Rounded pneumatic carcass, bead to bead.
  const tyre: Pt[] = [];
  const steps = Math.round(22 * q);
  for (let i = 0; i <= steps; i++) {
    const a = lerp(-2.02, 2.02, i / steps);
    const cs = Math.cos(a);
    tyre.push([cs >= 0 ? mid + crown * Math.pow(cs, 0.92) : mid + (mid - rr + 0.004) * cs * 2.3, (W / 2) * Math.sin(a) * (cs < 0 ? 0.985 : 1)]);
  }
  b.add('tire', axle(lathe(tyre, seg, true)));
  if (st.knobby) {
    // Raised shoulder blocks break up the silhouette.
    const n = Math.round(44 * q);
    for (let i = 0; i < n; i++) {
      for (const s of [1, -1]) {
        const a = ((i + (s > 0 ? 0.5 : 0)) / n) * PI * 2;
        b.add('tire', rbox(0.022, 0.011, 0.024, 0.002, 1).rotateZ(-s * 0.62).translate(s * W * 0.33, R - crown * 0.19, 0).rotateX(a));
      }
    }
  }
  if (st.mx) {
    // Tall centre knobs, alternating pairs and singles like a real motocross tread.
    const n = Math.round(30 * q);
    for (let i = 0; i < n; i++) {
      for (const x of i % 2 ? [0] : [-0.17, 0.17]) {
        b.add('tire', rbox(W * 0.21, 0.016, 0.026, 0.002, 1).translate(x * W, R - 0.0075 - Math.abs(x) * crown * 0.3, 0).rotateX((i / n) * PI * 2));
      }
    }
  }
  const rw = W * 0.4;
  const lip: Pt[] = [[rr - 0.012, -rw + 0.006], [rr + 0.006, -rw], [rr + 0.006, -rw + 0.006], [rr - 0.006, -rw + 0.016], [rr - 0.022, -rw * 0.45],
    [rr - 0.024, 0], [rr - 0.022, rw * 0.45], [rr - 0.006, rw - 0.016], [rr + 0.006, rw - 0.006], [rr + 0.006, rw], [rr - 0.012, rw - 0.006]];
  b.add('rim', axle(lathe(lip, seg)));
  const inner = rr - 0.022;
  const hubW = rear ? 0.075 : 0.052;
  const hubR = c.st.drive === 'hub' && rear ? 0.125 : st.wheels === 'wire' ? 0.034 : 0.032;
  if (st.wheels === 'wire') {
    b.add('alu', axle(lathe([[0.014, -hubW], [hubR + 0.012, -hubW + 0.004], [hubR + 0.012, -hubW + 0.01], [hubR - 0.008, -hubW + 0.02],
      [hubR - 0.008, hubW - 0.02], [hubR + 0.012, hubW - 0.01], [hubR + 0.012, hubW - 0.004], [0.014, hubW]], 28)));
    const n = 36;
    for (let i = 0; i < n; i++) {
      const s = i % 2 ? 1 : -1;
      const cross = Math.floor(i / 2) % 2 ? 1 : -1;
      const a = (i / n) * PI * 2;
      const a0 = a + cross * (hubR > 0.1 ? 0.12 : 0.62);
      const p0 = v3(s * (hubW - 0.009), Math.cos(a0) * (hubR + 0.008), Math.sin(a0) * (hubR + 0.008));
      const p1 = v3(s * 0.006, Math.cos(a) * inner, Math.sin(a) * inner);
      b.add('steel', cyl(p0, p1, 0.0018, 0.0018, 5));
      b.add('gold', cyl(p1.clone().lerp(p0, 0.09), p1, 0.0032, 0.0032, 5));
    }
  } else {
    b.add('rim', axle(lathe([[0.014, -hubW], [hubR, -hubW], [hubR + 0.006, -hubW * 0.5], [hubR + 0.01, 0], [hubR + 0.006, hubW * 0.5], [hubR, hubW], [0.014, hubW]], 28)));
    const spoke = (a0: number, a1: number, r0: number, r1: number, w0: number, w1: number, t0: number, t1: number): void => {
      const p0 = v3(0, Math.cos(a0) * r0, Math.sin(a0) * r0);
      const p1 = v3(0, Math.cos(a1) * r1, Math.sin(a1) * r1);
      b.add('rim', strut(p0, p1, [w0, t0], [w1, t1], { ref: Xp, segs: Math.round(12 * q), n: 3.2, steps: 2 }));
    };
    const depth = rw * 0.45;
    if (st.wheels === 'y') {
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * PI * 2;
        const fork = hubR + (inner - hubR) * 0.42;
        spoke(a, a, hubR - 0.006, fork, 0.016, 0.012, depth, depth * 0.8);
        for (const s of [-1, 1]) spoke(a + s * 0.03, a + s * 0.3, fork - 0.012, inner + 0.006, 0.0085, 0.0075, depth * 0.78, depth * 0.55);
      }
    } else if (st.wheels === 'five') {
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * PI * 2;
        for (const s of [-1, 1]) spoke(a + s * 0.2, a + s * 0.13, hubR - 0.006, inner + 0.006, 0.0085, 0.0075, depth, depth * 0.6);
      }
    } else {
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * PI * 2;
        spoke(a, a + 0.1, hubR - 0.006, inner + 0.006, 0.0085, 0.007, depth, depth * 0.6);
      }
    }
  }
  // A thin pinstripe in the bike's colour on modern cast wheels.
  const stripe = new THREE.TorusGeometry(rr + 0.0035, 0.0028, 5, seg);
  if (st.wheels !== 'wire') b.pair('paint', stripe.rotateY(PI / 2).translate(rw - 0.0005, 0, 0));
  else stripe.dispose();
  b.add('steel', cyl(v3(-hubW - 0.035, 0, 0), v3(hubW + 0.035, 0, 0), 0.0105, 0.0105, 12));
  // Valve stem.
  b.add('gold', cyl(v3(0.006, inner, 0), v3(0.012, inner - 0.03, 0.002), 0.003, 0.003, 6));

  if (!rear) {
    const r = st.twinDisc ? 0.157 : 0.155;
    disc(b, DISC_X, r, 0.045);
    if (st.twinDisc) disc(b, -DISC_X, r, 0.045);
    return;
  }
  const discSide = st.drive === 'shaft' || st.singleSided ? 1 : -1;
  disc(b, discSide * (hubW + 0.008), 0.118, 0.036);
  const sx = chainX(c);
  if (st.drive === 'chain') {
    const teeth = 42;
    const shape = new THREE.Shape();
    for (let i = 0; i < teeth * 2; i++) {
      const a = (i / (teeth * 2)) * PI * 2;
      const r = i % 2 ? 0.1 : 0.107;
      if (i) shape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      else shape.moveTo(r, 0);
    }
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * PI * 2;
      const hole = new THREE.Path();
      hole.absarc(Math.cos(a) * 0.072, Math.sin(a) * 0.072, 0.019, 0, PI * 2, true);
      shape.holes.push(hole);
    }
    b.add(st.classic ? 'steel' : 'gold', new THREE.ExtrudeGeometry(shape, { depth: 0.005, bevelEnabled: false, curveSegments: 10 }).rotateY(PI / 2).translate(sx - 0.0025, 0, 0));
    b.add('alu', axle(lathe([[0.014, -0.02], [0.05, -0.02], [0.056, 0.014], [0.014, 0.018]], 24)).translate(sx - 0.018, 0, 0));
  } else if (st.drive === 'belt') {
    b.add('castBlack', axle(lathe([[0.02, -0.012], [0.11, -0.012], [0.114, -0.01], [0.108, 0], [0.114, 0.01], [0.11, 0.012], [0.02, 0.012]], 48)).translate(sx, 0, 0));
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * PI * 2;
      b.add('alu', cyl(v3(sx + 0.008, Math.cos(a) * 0.07, Math.sin(a) * 0.07), v3(sx + 0.016, Math.cos(a) * 0.07, Math.sin(a) * 0.07), 0.018, 0.016, 14));
    }
  } else if (st.drive === 'hub') {
    b.add('castBlack', axle(lathe([[0.02, -0.06], [0.1, -0.056], [0.122, -0.04], [0.126, 0], [0.122, 0.04], [0.1, 0.056], [0.02, 0.06]], 48)));
    for (const x of [-0.02, 0, 0.02]) b.add('copper', axle(new THREE.TorusGeometry(0.127, 0.003, 6, 48).rotateX(PI / 2)).translate(x, 0, 0));
  }
}

const chainX = (c: Ctx): number => c.L.rearW / 2 + 0.014;

/** Radial caliper straddling a rotor of radius `r` on `axleAt`; `ang` places it around the axle (0 = up, + = forwards). */
function caliper(b: Batch, axleAt: THREE.Vector3, x: number, r: number, ang: number, size = 1): void {
  const place = (g: THREE.BufferGeometry) => g.translate(0, r * 0.84, 0).rotateX(ang).translate(x + axleAt.x, axleAt.y, axleAt.z);
  for (const s of [1, -1]) {
    b.add('caliper', place(rbox(0.021 * size, 0.046 * size, 0.1 * size, 0.008, 3).translate(s * 0.0155 * size, 0, 0)));
    for (const z of [-0.025, 0.025]) {
      b.add('caliper', place(cyl(v3(s * 0.024 * size, 0, z * size), v3(s * 0.031 * size, 0, z * size), 0.0155 * size, 0.013 * size, 14)));
      b.add('steel', place(cyl(v3(s * 0.03 * size, 0, z * size), v3(s * 0.0325 * size, 0, z * size), 0.007 * size, 0.007 * size, 6)));
    }
  }
  b.add('caliper', place(rbox(0.05 * size, 0.014 * size, 0.06 * size, 0.005, 2).translate(0, 0.022 * size, 0)));
}

/** Crowned mudguard following a tyre. Angles in degrees: 0 = forward, 90 = up, 180 = back. */
function fender(r: number, half: number, a0: number, a1: number, q: number, drop = 0.03): THREE.BufferGeometry {
  return sheet((u, v) => {
    const a = THREE.MathUtils.degToRad(lerp(a0, a1, u));
    const t = v * 2 - 1;
    const taper = Math.pow(Math.sin(PI * clamp(u * 0.94 + 0.03, 0, 1)), 0.28);
    const rr = r - drop * Math.pow(Math.abs(t), 2.6) + 0.004 * (1 - Math.abs(t));
    return v3(t * half * taper, Math.sin(a) * rr, Math.cos(a) * rr);
  }, 26 * q, 12, v3(0, 1, 0));
}

/* ------------------------------------------------------------------------------------------------
 * Front end
 * ---------------------------------------------------------------------------------------------- */

const FORK_X = 0.101;

/** Fork lowers in steering space: local +Y is the steering axis, +Z is ahead of it. */
function buildForkLower(c: Ctx, b: Batch): void {
  const { L, st, q } = c;
  const len = L.forkLen;
  const o = L.forkOffset;
  const at = (x: number, y: number, z = 0) => v3(x, -len + y, o + z);
  const discR = 0.157;
  for (const s of st.twinDisc ? [1, -1] : [1]) {
    caliper(b, at(0, 0), s * DISC_X, discR, -0.98, st.classic ? 0.88 : 1);
    b.add('alu', strut(at(s * (FORK_X - 0.006), 0.045, -0.012), at(s * (DISC_X + 0.018), 0.06, -0.105), [0.009, 0.018], [0.007, 0.014]));
    b.add('rubber', tube([at(s * 0.085, 0.1, -0.1), at(s * 0.12, 0.17, -0.07), at(s * 0.118, 0.3, -0.035), at(s * 0.09, len * 0.62, -0.03)], 0.0042, { segs: 6 }));
  }
  if (st.forks === 'usd') {
    b.pair('gold', cyl(at(FORK_X, 0.05), at(FORK_X, len * 0.56), 0.0205, 0.0205, 20));
    b.pair('castBlack', sweep([at(FORK_X, 0.1), at(FORK_X, 0.05, 0), at(FORK_X - 0.004, 0, 0.004), at(FORK_X - 0.006, -0.03, 0.002)], [[0.024, 0.025], [0.024, 0.03], [0.02, 0.029], [0.014, 0.015]], { n: 2.6, segs: 16, round: 0.01, ref: v3(0, 0, 1) }));
  } else {
    b.pair(st.classic ? 'alu' : 'castBlack', aim(lathe([[0.0, -0.035], [0.02, -0.034], [0.026, -0.02], [0.026, 0.03], [0.0285, 0.05], [0.0285, len * 0.42], [0.032, len * 0.43], [0.032, len * 0.45], [0.022, len * 0.455]], Math.round(24 * q)), at(FORK_X, 0), v3(0, 1, 0)));
    b.pair('rubber', cyl(at(FORK_X, len * 0.45), at(FORK_X, len * 0.475), 0.03, 0.023, 20));
  }
  b.pair('steel', cyl(at(FORK_X + 0.012, 0), at(FORK_X + 0.03, 0), 0.015, 0.013, 6));

  // Mudguard (supermoto carries its tall beak on the lower clamp instead).
  if (st.tank !== 'slim') {
    const r = L.frontR + (st.knobby ? 0.03 : 0.017);
    const g = fender(r, L.frontW / 2 + 0.014, st.classic ? 38 : 48, st.classic ? 172 : 163, q);
    b.add(st.fairing === 'full' || st.tank === 'sport' ? 'paint' : st.classic ? 'paint' : 'satin', g.translate(0, -len, o));
    const ya = 0.34 * L.frontR + 0.13;
    b.pair(st.classic ? 'chrome' : 'satin', strut(at(FORK_X - 0.02, ya, 0.0), at(L.frontW / 2 + 0.008, r * 0.95, -0.02), [0.004, 0.022], [0.003, 0.03]));
    b.pair(st.classic ? 'chrome' : 'satin', strut(at(FORK_X - 0.02, ya - 0.03, -0.02), at(L.frontW / 2 + 0.004, r * 0.42, -r * 0.87), [0.0035, 0.007]));
  }
}

/** Everything that turns with the bars, in steering space (`b`) or chassis space (`w`). */
function buildSteering(c: Ctx, b: Batch, w: Batch): void {
  const { L, st, q } = c;
  const o = L.forkOffset;
  const len = L.forkLen;
  const upper = len * (st.forks === 'usd' ? 0.53 : 0.6);
  const upTop = st.seat === 'sport' || st.seat === 'cafe' ? 0.03 : 0.014;
  if (st.forks === 'usd') {
    b.pair('castBlack', aim(lathe([[0.022, -upper], [0.0275, -upper + 0.004], [0.0275, -upper * 0.62], [0.0262, -upper * 0.6], [0.0262, upTop - 0.004], [0.022, upTop]], 24), v3(FORK_X, 0, o), v3(0, 1, 0)));
    b.pair('rubber', cyl(v3(FORK_X, -upper - 0.007, o), v3(FORK_X, -upper, o), 0.0225, 0.026, 20));
  } else {
    b.pair('chrome', cyl(v3(FORK_X, -upper - 0.06, o), v3(FORK_X, upTop, o), 0.0208, 0.0208, 20));
  }
  b.pair('gold', cyl(v3(FORK_X, upTop, o), v3(FORK_X, upTop + 0.009, o), 0.019, 0.016, 6));
  b.pair('caliper', cyl(v3(FORK_X, upTop + 0.008, o), v3(FORK_X, upTop + 0.014, o), 0.009, 0.008, 12));

  // Sculpted triple clamps: waisted plates with pinch bolts.
  const clampPlate = (y: number, h: number): THREE.BufferGeometry => {
    const s = new THREE.Shape();
    s.moveTo(-0.135, o + 0.004);
    s.quadraticCurveTo(-0.13, o + 0.036, -0.095, o + 0.036);
    s.quadraticCurveTo(-0.05, o + 0.018, 0, o + 0.012);
    s.quadraticCurveTo(0.05, o + 0.018, 0.095, o + 0.036);
    s.quadraticCurveTo(0.13, o + 0.036, 0.135, o + 0.004);
    s.quadraticCurveTo(0.13, o - 0.032, 0.09, o - 0.034);
    s.quadraticCurveTo(0.045, -0.032, 0, -0.034);
    s.quadraticCurveTo(-0.045, -0.032, -0.09, o - 0.034);
    s.quadraticCurveTo(-0.13, o - 0.032, -0.135, o + 0.004);
    return new THREE.ExtrudeGeometry(s, { depth: h, bevelEnabled: true, bevelSize: 0.003, bevelThickness: 0.003, bevelSegments: 2, curveSegments: 8 })
      .rotateX(PI / 2).translate(0, y + h, 0);
  };
  b.add('alu', clampPlate(-0.016, 0.016));
  b.add('castBlack', clampPlate(-0.2, 0.026));
  b.add('steel', cyl(v3(0, 0.002, 0), v3(0, 0.014, 0), 0.019, 0.017, 6));
  b.pair('steel', cyl(v3(FORK_X - 0.02, -0.008, -0.004), v3(FORK_X + 0.014, -0.008, -0.004), 0.005, 0.005, 6));

  // Handlebar, in chassis space so the grips land exactly on MotoFit's control points.
  const G = L.grip;
  const a = L.barAxis;
  const along = (d: number, dy = 0, dz = 0) => G.clone().addScaledVector(a, d).add(v3(0, dy, dz));
  const H = L.head;
  const clip = st.seat === 'sport' || (st.seat === 'cafe' && st.lamp !== 'fighter');
  if (clip) {
    const top = v3(FORK_X, 0.004 + (G.y > H.y + 0.05 ? 0.012 : 0), o).applyAxisAngle(Xp, -L.rake).add(H);
    w.pair('castBlack', cyl(top.clone().add(v3(0, -0.018, 0.008)), top.clone().add(v3(0, 0.016, -0.007)), 0.034, 0.034, 22));
    w.pair('castBlack', tube([top.clone().add(v3(0.012, 0, 0)), top.clone().lerp(along(-0.16), 0.55).add(v3(0, 0.012, 0)), along(-0.14), along(-0.04)], 0.0125, { segs: 12 }));
  } else {
    // The centre section stays low so it never hides the bottom of the gauges, even from a full tuck.
    const ry = Math.min(G.y - 0.012, H.y + 0.03);
    const rz = H.z + 0.004;
    w.pair('castBlack', rbox(0.03, ry - H.y + 0.03, 0.036, 0.008, 3).translate(0.042, (ry + H.y) / 2 + 0.004, rz));
    const half: THREE.Vector3[] = [v3(0.0, ry, rz), v3(0.075, ry, rz), v3(0.15, lerp(ry, G.y, 0.62), lerp(rz, G.z, 0.3)), along(-0.14), along(-0.03)];
    w.pair(st.classic ? 'chrome' : 'satin', tube(half, 0.0125, { segs: 12 }));
    if (c.bike.cls === 'supermoto' || c.bike.cls === 'scrambler') {
      w.add('satin', cyl(v3(-0.15, lerp(ry, G.y, 0.62) + 0.008, lerp(rz, G.z, 0.3)), v3(0.15, lerp(ry, G.y, 0.62) + 0.008, lerp(rz, G.z, 0.3)), 0.006, 0.006, 10));
      w.add('satin', loft('z', [{ p: 0, w: 0.085, up: 0.018, n: 3 }, { p: 0.034, w: 0.085, up: 0.018, n: 3 }], { segs: 20, rings: 1, roundStart: 0.008, roundEnd: 0.008 })
        .rotateX(PI / 2).translate(0, lerp(ry, G.y, 0.62) + 0.005, lerp(rz, G.z, 0.3)));
    }
  }
  // Ribbed rubber grips, bar-end weights, switchgear and levers.
  const rib: Pt[] = [[0.013, -0.066], [0.023, -0.066], [0.023, -0.061], [0.0165, -0.058]];
  for (let i = 0; i < 14; i++) {
    const y = -0.054 + i * 0.008;
    rib.push([0.0172, y], [0.0172, y + 0.004], [0.0158, y + 0.0055]);
  }
  rib.push([0.0165, 0.064], [0.012, 0.066]);
  const grip = aim(lathe(rib, Math.round(18 * q)), G, a);
  if (c.cockpit) {
    // The throttle turns: flutes and a cable-drum collar with a pull tab make the twist readable.
    const parts: THREE.BufferGeometry[] = [grip];
    for (let i = 0; i < 9; i++) {
      parts.push(aim(rbox(0.0026, 0.112, 0.0028, 0.001, 1).translate(0, 0.004, 0.0176).rotateY((i / 9) * PI * 2), G, a));
    }
    const rubber = merge(parts);
    w.add('rubber', rubber);
    c.cockpit.throttle.add('rubber', mirrorX(rubber));
    const drum = [
      aim(lathe([[0.0165, -0.078], [0.0255, -0.077], [0.0265, -0.074], [0.0265, -0.067], [0.0235, -0.065], [0.0165, -0.065]], 28), G, a),
      aim(rbox(0.009, 0.01, 0.014, 0.0025, 2).translate(0, -0.0715, 0.029), G, a)
    ];
    for (let i = 0; i < 12; i++) drum.push(aim(rbox(0.0032, 0.009, 0.003, 0.001, 1).translate(0, -0.0705, 0.0268).rotateY((i / 12) * PI * 2), G, a));
    const collar = merge(drum);
    c.cockpit.throttle.add('castBlack', mirrorX(collar));
    collar.dispose();
    // White index mark on the side facing the rider.
    const mark = aim(rbox(0.0042, 0.0095, 0.0016, 0.0006, 1).translate(0, -0.0715, 0.0268).rotateY(PI * 0.8), G, a);
    c.cockpit.throttle.add('plate', mirrorX(mark));
    mark.dispose();
  } else w.pair('rubber', grip);
  w.pair(st.classic ? 'alu' : 'gold', aim(lathe([[0.004, 0.064], [0.0155, 0.066], [0.0165, 0.086], [0.013, 0.096], [0.0, 0.098]], 16), G, a));
  w.pair('castBlack', aim(rbox(0.032, 0.04, 0.036, 0.009, 2), along(-0.092), a));
  w.pair('satin', aim(rbox(0.022, 0.024, 0.03, 0.006, 2), along(-0.122, 0.002, 0.016), a));
  w.pair('caliper', aim(new THREE.CylinderGeometry(0.0045, 0.0045, 0.006, 8), along(-0.09, 0.014, -0.02), v3(0, 0.5, -1)));
  // Blades ride just above grip height so the rider can see them over the knuckles.
  const lever = sweep([along(-0.102, 0.004, 0.026), along(-0.075, 0.01, 0.06), along(-0.02, 0.017, 0.078), along(0.045, 0.019, 0.073), along(0.07, 0.02, 0.077)],
    [[0.008, 0.006], [0.0075, 0.005], [0.0065, 0.0042], [0.006, 0.004], [0.007, 0.0065]], { segs: 10, round: 0.004 });
  const leverMat: BikeMatKey = st.classic ? 'chrome' : c.cockpit ? 'alu' : 'satin';
  if (c.cockpit) {
    c.cockpit.levers[0].add(leverMat, lever);
    c.cockpit.levers[1].add(leverMat, mirrorX(lever));
  } else w.pair(leverMat, lever);
  // Brake master cylinder + reservoir on the rider's right.
  const mc = G.clone().setX(-G.x).addScaledVector(v3(-a.x, a.y, a.z), -0.125);
  w.add('castBlack', cyl(mc.clone().add(v3(0, 0.01, 0.022)), mc.clone().add(v3(0, 0.05, 0.03)), 0.017, 0.018, 18));
  w.add('satin', cyl(mc.clone().add(v3(0, 0.05, 0.03)), mc.clone().add(v3(0, 0.058, 0.032)), 0.02, 0.019, 18));
  // Control cables looping ahead of the clamp.
  w.pair('rubber', tube([along(-0.13, -0.006, 0.02), v3(G.x * 0.5, lerp(H.y, G.y, 0.6) + 0.018, H.z + 0.05), v3(0.045, H.y - 0.05, H.z + 0.062), v3(0.035, H.y - 0.2, H.z + 0.02)], 0.004, { segs: 6 }));

  if (st.mirrors === 'barend') {
    const e = along(0.09);
    const m = e.clone().add(v3(0.03, 0.055, 0.03));
    w.pair('castBlack', tube([e, e.clone().add(v3(0.012, 0.02, 0.012)), m], 0.0045, { segs: 8 }));
    mirrorHead(c, w, m, 0.037, 0.037, true);
  } else if (st.mirrors === 'stalk') {
    const e = along(-0.1, 0.014, 0.01);
    const m = e.clone().add(v3(0.055, 0.165, 0.05));
    w.pair(st.classic ? 'chrome' : 'satin', tube([e, e.clone().add(v3(0.006, 0.07, 0.03)), m.clone().add(v3(-0.014, -0.02, 0.004)), m.clone().add(v3(0, 0, 0.01))], 0.005, { segs: 8 }));
    if (st.classic) mirrorHead(c, w, m, 0.048, 0.048, true);
    else mirrorHead(c, w, m, 0.06, 0.036, true);
  }
}

/** Full lever travel, radians: stops just short of the fingers still wrapped around the grip. */
const LEVER_THROW = 0.17;

/** Mirror pod facing the rider; `p` is the left-hand centre. */
function mirrorHead(c: Ctx, w: Batch, p: THREE.Vector3, rx: number, ry: number, onBars: boolean): void {
  const pod = loft('z', [{ p: 0, w: rx, up: ry, n: 2.4 }, { p: 0.008, w: rx, up: ry, n: 2.4 }, { p: 0.024, w: rx * 0.55, up: ry * 0.55, n: 2.2 }], { segs: 26, rings: 3, roundEnd: 0.005 });
  const glass = loft('z', [{ p: -0.0015, w: rx * 0.9, up: ry * 0.9, n: 2.4 }, { p: 0, w: rx * 0.9, up: ry * 0.9, n: 2.4 }], { segs: 26, rings: 1 });
  if (c.cockpit) mirrorUv(glass, rx * 0.9, ry * 0.9);
  for (const g of [pod, glass]) g.rotateX(0.06).rotateY(0.14).translate(p.x, p.y, p.z);
  w.pair('satin', pod);
  if (!c.cockpit) {
    w.pair('mirror', glass);
    return;
  }
  const right = mirrorX(glass);
  const uv = right.getAttribute('uv') as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i));
  c.cockpit.glass.push({ geo: glass, onBars }, { geo: right, onBars });
}

/** Width / height of the shared rear-view image. */
const MIRROR_ASPECT = 2;

/**
 * Maps the left glass onto the rider's-left part of the rear-view image, undistorted. The rear camera's
 * image-right is the bike's left (+X), so U growing with +X is exactly the left-right flip of real glass.
 */
function mirrorUv(g: THREE.BufferGeometry, rx: number, ry: number): void {
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  const uv = g.getAttribute('uv') as THREE.BufferAttribute;
  const span = Math.min(1, rx / ry / MIRROR_ASPECT);
  for (let i = 0; i < pos.count; i++) uv.setXY(i, 1 - span * (0.5 - pos.getX(i) / (2 * rx)), 0.5 + pos.getY(i) / (2 * ry));
}

/* ------------------------------------------------------------------------------------------------
 * Lighting + upper bodywork
 * ---------------------------------------------------------------------------------------------- */

/** Returns the lamp position in chassis space. `w` turns with the bars; `f` is chassis-fixed. */
function buildLampAndFairing(c: Ctx, w: Batch, f: Batch): THREE.Vector3 {
  const { L, st, q } = c;
  const H = L.head;
  const S = (n: number) => Math.round(n * q);

  if (st.lamp === 'nose') {
    const nose: LoftKey[] = [
      { p: H.z - 0.07, cy: H.y - 0.07, w: 0.205, up: 0.07, dn: 0.1, n: 2.7, top: 0.82 },
      { p: H.z + 0.06, cy: H.y - 0.065, w: 0.196, up: 0.078, dn: 0.12, n: 2.6, top: 0.8 },
      { p: H.z + 0.17, cy: H.y - 0.078, w: 0.155, up: 0.07, dn: 0.11, n: 2.5, top: 0.78 },
      { p: H.z + 0.255, cy: H.y - 0.105, w: 0.092, up: 0.05, dn: 0.07, n: 2.3, top: 0.8 },
      { p: H.z + 0.3, cy: H.y - 0.128, w: 0.03, up: 0.02, dn: 0.026, n: 2 }
    ];
    f.add('paint', loft('z', nose, { arc: [-90, 270], segs: S(44), rings: 5 }));
    f.add('satin', loft('z', nose, { arc: [-90, 270], segs: S(32), rings: 3, inflate: -0.006, span: [0, 0.7] }));
    // Aggressive twin LED eyes under gloss-black brows, with a ram-air mouth between them.
    f.pair('satin', loft('z', nose, { arc: [-30, 40], span: [0.55, 0.9], inflate: 0.002, segs: 10, rings: 5 }));
    f.pair('headlight', loft('z', nose, { arc: [-2, 24], span: [0.6, 0.86], inflate: 0.0042, segs: 6, rings: 5 }));
    f.pair('headlight', loft('z', nose, { arc: [-22, -15], span: [0.58, 0.86], inflate: 0.0038, segs: 3, rings: 5 }));
    f.add('bore', loft('z', nose, { arc: [-122, -58], span: [0.66, 0.95], inflate: 0.002, segs: 10, rings: 4 }));
    f.add('accent', loft('z', nose, { arc: [80, 100], span: [0.42, 0.97], inflate: 0.0018, segs: 4, rings: 5 }));
    f.add('screen', bubble(H.z + 0.185, H.y - 0.022, H.z - 0.005, H.y + 0.168, 0.088, 0.135, 0.09, q));
    f.add('satin', tube([v3(-0.13, H.y + 0.012, H.z + 0.09), v3(-0.075, H.y + 0.002, H.z + 0.165), v3(0, H.y - 0.006, H.z + 0.198), v3(0.075, H.y + 0.002, H.z + 0.165), v3(0.13, H.y + 0.012, H.z + 0.09)], 0.0045, { segs: 6 }));
    // Cockpit stays and fairing mirrors.
    f.pair('satin', strut(v3(0.03, H.y - 0.06, H.z + 0.03), v3(0.12, H.y - 0.03, H.z + 0.11), [0.006, 0.01]));
    const m = v3(0.285, H.y + 0.1, H.z + 0.075);
    f.pair('satin', sweep([v3(0.14, H.y - 0.01, H.z + 0.09), v3(0.215, H.y + 0.055, H.z + 0.095), v3(0.275, H.y + 0.095, H.z + 0.09)], [[0.012, 0.008], [0.009, 0.006], [0.01, 0.007]], { segs: 10 }));
    mirrorHead(c, f, m, 0.068, 0.036, false);
    sideFairing(c, f);
    return v3(0, H.y - 0.08, H.z + 0.27);
  }

  const lampY = H.y - 0.085;
  if (st.lamp === 'fighter') {
    const z0 = H.z + 0.075;
    const face: LoftKey[] = [
      { p: z0, cy: lampY + 0.005, w: 0.112, up: 0.07, dn: 0.07, n: 2.8, top: 0.72, bot: 0.66 },
      { p: z0 + 0.06, cy: lampY, w: 0.108, up: 0.066, dn: 0.07, n: 2.7, top: 0.7, bot: 0.6 },
      { p: z0 + 0.115, cy: lampY - 0.014, w: 0.07, up: 0.046, dn: 0.05, n: 2.5, top: 0.7, bot: 0.6 },
      { p: z0 + 0.14, cy: lampY - 0.022, w: 0.032, up: 0.022, dn: 0.024, n: 2.2 }
    ];
    w.add('paint', loft('z', face, { segs: S(36), rings: 5, roundStart: 0.012, roundEnd: 0.004 }));
    w.pair('satin', loft('z', face, { arc: [-46, 38], span: [0.34, 0.94], inflate: 0.0022, segs: 10, rings: 5 }));
    w.pair('headlight', loft('z', face, { arc: [2, 26], span: [0.42, 0.9], inflate: 0.005, segs: 6, rings: 5 }));
    w.pair('headlight', loft('z', face, { arc: [-38, -22], span: [0.5, 0.86], inflate: 0.005, segs: 5, rings: 5 }));
    w.add('satin', sheet((u, v) => v3((v * 2 - 1) * lerp(0.06, 0.082, u), lerp(lampY + 0.05, lampY + 0.155, u), z0 + lerp(0.085, 0.01, u) - Math.pow(v * 2 - 1, 2) * 0.03), 8, 10, v3(0, 0.4, 1)));
    w.pair('castBlack', strut(v3(FORK_X - 0.01, lampY, H.z + 0.045), v3(0.085, lampY, z0 + 0.02), [0.006, 0.014]));
    return v3(0, lampY, z0 + 0.14);
  }

  if (st.lamp === 'board') {
    // Front number board strapped to the bars, with a slim LED bar at its chin for night stages.
    const board = (grow: number, dz: number) => sheet((u, v) => {
      const t = v * 2 - 1;
      const w = (lerp(0.072, 0.108, smooth(0, 0.55, u)) - 0.022 * smooth(0.82, 1, u)) + grow;
      return v3(t * w, lerp(H.y - 0.085 - grow, H.y + 0.118 + grow, u), H.z + lerp(0.15, 0.128, u) + dz - t * t * 0.045);
    }, 14, 14, v3(0, 0.2, 1));
    w.add('plate', board(0, 0));
    w.add('satin', board(0.006, -0.013));
    w.pair('castBlack', strut(v3(FORK_X - 0.012, H.y + 0.004, H.z + 0.04), v3(0.074, H.y + 0.01, H.z + 0.098), [0.006, 0.011]));
    const ly = H.y - 0.098;
    w.add('satin', rbox(0.15, 0.03, 0.026, 0.009, 2).translate(0, ly, H.z + 0.138));
    w.add('headlight', rbox(0.13, 0.015, 0.008, 0.003, 2).translate(0, ly, H.z + 0.15));
    return v3(0, ly, H.z + 0.15);
  }

  // Round lamp: bucket, chrome/black bezel, LED halo ring and projector core.
  const r = st.classic ? 0.088 : 0.08;
  const zl = H.z + 0.15;
  const at = v3(0, lampY, zl);
  const fwd = v3(0, -0.03, 1);
  w.add(st.fairing === 'fly' || !st.classic ? 'satin' : 'paint', aim(lathe([[0.0, -0.1], [r * 0.45, -0.094], [r * 0.82, -0.06], [r, -0.014], [r, 0]], S(40)), at, fwd));
  w.add(st.classic ? 'chrome' : 'satin', aim(lathe([[r - 0.001, -0.008], [r + 0.006, -0.004], [r + 0.006, 0.008], [r - 0.006, 0.013], [r - 0.01, 0.006]], S(40)), at, fwd));
  w.add('bore', aim(lathe([[0.0, -0.022], [r * 0.5, -0.016], [r - 0.008, 0.004]], S(32)), at, fwd));
  w.add('headlight', aim(new THREE.TorusGeometry(r * 0.78, 0.0062, 8, S(48)).rotateX(PI / 2), v3(0, lampY - 0.0005, zl + 0.004), fwd));
  w.add('headlight', aim(new THREE.SphereGeometry(r * 0.34, 20, 10, 0, PI * 2, 0, PI / 2).scale(1, 0.45, 1), v3(0, lampY, zl - 0.014), fwd));
  w.add('satin', aim(rbox(r * 1.5, 0.006, 0.007, 0.002, 1), v3(0, lampY, zl + 0.001), fwd));
  w.add('lens', aim(new THREE.SphereGeometry(r * 1.55, 28, 8, 0, PI * 2, 0, 0.66).translate(0, -r * 1.22, 0), v3(0, lampY, zl + 0.004), fwd));
  w.pair('castBlack', sweep([v3(FORK_X + 0.004, lampY + 0.02, H.z + 0.035), v3(r + 0.016, lampY + 0.006, zl - 0.06), v3(r + 0.004, lampY, zl - 0.016)], [[0.004, 0.02], [0.004, 0.016], [0.004, 0.011]], { segs: 10, n: 3 }));
  if (c.bike.make === 'Husqvarna') {
    w.add('satin', aim(lathe([[r + 0.006, -0.012], [r + 0.03, -0.018], [r + 0.032, -0.012], [r + 0.006, 0.0]], S(40)), at, fwd));
  }
  if (st.fairing === 'fly') {
    // Cafe bikini cowl wrapped round the lamp, with a short tinted screen.
    const cowl: LoftKey[] = [
      { p: H.z + 0.01, cy: lampY + 0.03, w: 0.148, up: 0.1, dn: 0.075, n: 2.4, top: 0.86 },
      { p: H.z + 0.09, cy: lampY + 0.018, w: 0.132, up: 0.098, dn: 0.085, n: 2.3, top: 0.9 },
      { p: zl - 0.01, cy: lampY + 0.004, w: 0.105, up: 0.1, dn: 0.09, n: 2.1 },
      { p: zl + 0.012, cy: lampY, w: r + 0.008, up: r + 0.008, n: 2 }
    ];
    w.add('paint', loft('z', cowl, { arc: [-38, 218], segs: S(36), rings: 5 }));
    w.add('accent', loft('z', cowl, { arc: [78, 102], span: [0.05, 0.98], inflate: 0.0018, segs: 5, rings: 5 }));
    w.add('screen', bubble(H.z + 0.1, lampY + 0.112, H.z + 0.012, lampY + 0.235, 0.085, 0.112, 0.07, q));
  }
  return at;
}

/** Tinted bubble screen from a base edge (z0, y0) back up to a lip (z1, y1). */
function bubble(z0: number, y0: number, z1: number, y1: number, w0: number, w1: number, w2: number, q: number): THREE.BufferGeometry {
  return sheet((u, v) => {
    const t = v * 2 - 1;
    const w = u < 0.5 ? lerp(w0, w1, smooth(0, 0.5, u)) : lerp(w1, w2, smooth(0.5, 1, u));
    const bulge = Math.sin(u * PI) * 0.026 * (1 - t * t);
    return v3(t * w, lerp(y0, y1, u) + bulge - t * t * (0.02 + 0.016 * u), lerp(z0, z1, Math.pow(u, 1.15)) + bulge * 0.6 - t * t * 0.085);
  }, 18 * q, 20 * q, v3(0, 0.5, 1));
}

function sideFairing(c: Ctx, f: Batch): void {
  const { L, st, q, ez0, ez1, ec, tankBot } = c;
  const H = L.head;
  const full = st.fairing === 'full';
  // Upper edge runs nose -> tank; lower edge sweeps down around the engine.
  const top: Array<[number, number, number]> = [[H.z + 0.2, H.y - 0.115, 0.135], [H.z + 0.06, H.y - 0.09, 0.2], [lerp(ec, H.z, 0.55), tankBot + 0.075, 0.2], [ec - 0.03, tankBot + 0.01, 0.168]];
  const bot: Array<[number, number, number]> = full
    ? [[H.z + 0.12, H.y - 0.27, 0.13], [ez1 + 0.03, 0.4, 0.165], [ec + 0.06, 0.235, 0.14], [ez0 - 0.02, 0.25, 0.115]]
    : [[H.z + 0.14, H.y - 0.215, 0.13], [H.z - 0.01, H.y - 0.345, 0.185], [lerp(ec, ez1, 0.55), 0.5, 0.185], [ec + 0.02, 0.57, 0.165]];
  const curve = (pts: Array<[number, number, number]>) => new THREE.CatmullRomCurve3(pts.map(([z, y, x]) => v3(x, y, z)), false, 'centripetal');
  const cT = curve(top);
  const cB = curve(bot);
  const a = v3();
  const b = v3();
  const skin = (u: number, v: number, off = 0): THREE.Vector3 => {
    cT.getPoint(u, a);
    cB.getPoint(u, b);
    const p = a.clone().lerp(b, v);
    // A crisp feature crease at 38% height, full curvature above and tucked below.
    p.x += 0.03 * Math.sin(PI * v) + 0.016 * Math.exp(-Math.pow((v - 0.38) / 0.09, 2)) + off;
    return p;
  };
  const patch = (u0: number, u1: number, v0: (u: number) => number, v1: (u: number) => number, off: number): THREE.BufferGeometry =>
    sheet((u, v) => {
      const uu = lerp(u0, u1, u);
      return skin(uu, lerp(v0(u), v1(u), v), off);
    }, 16 * q, 6, Xp);
  f.pair('paint', sheet((u, v) => skin(u, v), 30 * q, 22 * q, Xp));
  f.pair('satin', sheet((u, v) => skin(u, v, -0.006), 14, 10, v3(-1, 0, 0)));
  // Heat-extraction gills and a slashed graphic.
  for (let i = 0; i < 3; i++) {
    const u0 = 0.5 + i * 0.075;
    f.pair('bore', patch(u0, u0 + 0.045, (u) => 0.46 + u * 0.05, (u) => 0.74 - i * 0.05 + u * 0.05, 0.0022));
  }
  f.pair('accent', patch(0.12, 0.97, (u) => lerp(0.2, 0.06, u), (u) => lerp(0.3, 0.2, u), 0.0022));
  f.pair('satin', patch(0.05, 0.98, () => 0.9, () => 0.995, 0.002));
  if (full) {
    f.add('paint', loft('z', [
      { p: ez0 - 0.03, cy: 0.25, w: 0.1, up: 0.03, dn: 0.05, n: 3 },
      { p: ec, cy: 0.245, w: 0.136, up: 0.04, dn: 0.085, n: 2.8 },
      { p: ez1 + 0.02, cy: 0.33, w: 0.12, up: 0.06, dn: 0.09, n: 2.6 },
      { p: ez1 + 0.055, cy: 0.38, w: 0.07, up: 0.04, dn: 0.05, n: 2.2 }
    ], { arc: [172, 368], segs: Math.round(24 * q), rings: 5 }));
  }
}

/* ------------------------------------------------------------------------------------------------
 * Tank, seat, tail
 * ---------------------------------------------------------------------------------------------- */

function buildTank(c: Ctx, b: Batch): void {
  const { L, st, q, tankTop: T, tankBot: B, tankZ0: z0, tankZ1: z1 } = c;
  const Y = L.seatY;
  const at = (t: number) => lerp(z0, z1, t);
  const sec = (t: number, cy: number, w: number, yTop: number, yBot: number, n = 2.4, top = 0.8, bot = 0.8): LoftKey =>
    ({ p: at(t), cy, w, up: yTop - cy, dn: cy - yBot, n, top, bot });
  const h = T - B;
  let keys: LoftKey[];
  switch (st.tank) {
    case 'sport':
      keys = [
        sec(0, Y - 0.005, 0.066, Y + 0.035, Y - 0.05),
        sec(0.2, Y + 0.012, 0.092, Y + 0.088, Y - 0.07, 2.4, 0.72, 0.8),
        sec(0.45, B + h * 0.5, 0.128, T - 0.02, B + 0.02, 2.5, 0.7, 0.74),
        sec(0.68, B + h * 0.52, 0.172, T, B, 2.6, 0.66, 0.78),
        sec(0.88, B + h * 0.5, 0.168, T - 0.012, B + 0.01, 2.6, 0.66, 0.82),
        sec(1, B + h * 0.46, 0.12, T - 0.055, B + 0.035, 2.5, 0.72, 0.85)
      ];
      break;
    case 'cafe':
      keys = [
        sec(0, Y + 0.0, 0.07, Y + 0.04, Y - 0.05),
        sec(0.18, Y + 0.012, 0.098, Y + 0.088, Y - 0.07, 2.4, 0.85, 0.7),
        sec(0.45, B + h * 0.56, 0.118, T - 0.012, B + 0.015, 2.5, 0.86, 0.62),
        sec(0.72, B + h * 0.52, 0.144, T, B, 2.5, 0.8, 0.78),
        sec(0.92, B + h * 0.5, 0.134, T - 0.014, B + 0.014, 2.4, 0.8, 0.84),
        sec(1, B + h * 0.48, 0.09, T - 0.05, B + 0.05, 2.2)
      ];
      break;
    case 'cruiser':
      keys = [
        sec(0, Y + 0.02, 0.045, Y + 0.052, Y - 0.012),
        sec(0.2, Y + 0.035, 0.078, Y + 0.09, Y - 0.03, 2.2, 0.9, 0.7),
        sec(0.5, B + h * 0.52, 0.122, T - 0.022, B + 0.03, 2.2, 0.88, 0.7),
        sec(0.78, B + h * 0.5, 0.15, T, B + 0.01, 2.2, 0.86, 0.76),
        sec(0.94, B + h * 0.5, 0.132, T - 0.018, B + 0.03, 2.1, 0.86, 0.8),
        sec(1, B + h * 0.5, 0.085, T - 0.06, B + 0.07, 2)
      ];
      break;
    case 'slim':
      keys = [
        sec(0, Y - 0.02, 0.062, Y + 0.004, Y - 0.09, 3),
        sec(0.4, Y - 0.02, 0.07, Y + 0.01, B, 3, 0.9, 0.85),
        sec(0.75, Y - 0.01, 0.086, T - 0.01, B, 2.8, 0.8, 0.9),
        sec(1, Y - 0.01, 0.07, T - 0.005, B + 0.02, 2.6, 0.8, 0.9)
      ];
      break;
    default:
      keys = [
        sec(0, Y + 0.005, 0.072, Y + 0.045, Y - 0.045),
        sec(0.2, Y + 0.02, 0.104, Y + 0.1, Y - 0.06, 2.4, 0.86, 0.74),
        sec(0.5, B + h * 0.52, 0.136, T - 0.008, B + 0.01, 2.5, 0.82, 0.7),
        sec(0.75, B + h * 0.52, 0.158, T, B, 2.5, 0.78, 0.8),
        sec(0.93, B + h * 0.5, 0.144, T - 0.016, B + 0.016, 2.4, 0.78, 0.84),
        sec(1, B + h * 0.48, 0.096, T - 0.055, B + 0.05, 2.2)
      ];
  }
  b.add('paint', loft('z', keys, { segs: Math.round(52 * q), rings: 7, roundStart: 0.008, roundEnd: 0.016 }));
  const patch = (arc: Pt, span: Pt, inflate = 0.0016, rings = 6) => loft('z', keys, { arc, span, inflate, segs: Math.round(10 * q) + 4, rings });

  if (st.tank === 'slim') {
    // Motocross shrouds.
    const shroud = (off: number, u0 = 0, u1 = 1, v0 = 0, v1 = 1) => sheet((uu, vv) => {
      const u = lerp(u0, u1, uu);
      const v = lerp(v0, v1, vv);
      const z = lerp(at(0.2), L.head.z + 0.085, u) - v * 0.075 * u;
      return v3(0.085 + 0.065 * Math.sin(u * PI * 0.62) + 0.02 * Math.sin(v * PI) + off, lerp(Y + 0.012 + u * 0.035, lerp(Y - 0.11, Y - 0.31, Math.pow(u, 1.5)), v), z);
    }, 20 * q, 14 * q, Xp);
    b.pair('paint', shroud(0));
    b.pair('accent', shroud(0.002, 0.3, 0.97, 0.3, 0.52));
    b.pair('satin', shroud(0.0025, 0.35, 0.9, 0.62, 0.72));
    return;
  }
  // Graphics: centre stripe(s), then flank pads and the maker's name.
  if (st.tank === 'sport') {
    b.pair('accent', patch([-38, -14], [0.34, 0.98]));
    b.add('satin', patch([72, 108], [0.08, 0.34], 0.0018));
  } else {
    b.add('accent', patch([82.5, 97.5], [0.04, 0.99]));
    b.pair('accent', patch([75.5, 78.5], [0.04, 0.99]));
  }
  if (st.classic || st.tank === 'cafe' || st.tank === 'round') b.pair('rubber', patch([-42, 12], [0.13, 0.5], 0.004));
  {
    const span: Pt = st.tank === 'sport' ? [0.5, 0.92] : [0.53, 0.93];
    const right = loft('z', keys, { arc: [-8, 30], span, inflate: 0.0022, segs: 14, rings: 8, unitUv: true });
    const left = right.clone();
    const uv = left.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i));
    b.add('decal', left, mirrorX(right));
    right.dispose();
  }
  // Flush filler cap with ring of bolts.
  const capZ = at(st.tank === 'cruiser' ? 0.72 : 0.7);
  const cap = v3(0, T - 0.002, capZ);
  const up = v3(0, 1, -0.02);
  b.add(st.classic ? 'chrome' : 'satin', aim(lathe([[0.046, 0], [0.046, 0.005], [0.04, 0.008], [0.032, 0.0085], [0.03, 0.006], [0.0, 0.0065]], 32), cap, up));
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * PI * 2;
    b.add('steel', new THREE.CylinderGeometry(0.0028, 0.0028, 0.003, 6).translate(Math.cos(a) * 0.037, T + 0.007, capZ + Math.sin(a) * 0.037));
  }
  if (st.classic && c.bike.cls !== 'cruiser') b.add('chrome', sweep([v3(0, T - 0.05 + 0.049, capZ + 0.055), v3(0, T + 0.0005, capZ + 0.09), v3(0, T - 0.006, at(0.94))], [[0.007, 0.002], [0.007, 0.002], [0.006, 0.002]], { segs: 8 }));
}

function buildSeatAndTail(c: Ctx, b: Batch): THREE.Vector3 {
  const { L, st, q } = c;
  const Y = L.seatY;
  const S = L.seatZ;
  const R = Math.round;
  const pad = (z: number, top: number, w: number, th = 0.055, n = 3): LoftKey => ({ p: S + z, cy: Y + top - th / 2, w, up: th / 2, dn: th / 2, n, bot: 0.92 });
  const tailZ = Math.max(L.rearZ - 0.2, S - 0.5) - S;
  const bench = clamp(L.rearZ + 0.04 - S, -0.56, -0.4);
  let pads: LoftKey[][];
  let ribs: Pt | null = null;
  switch (st.seat) {
    case 'sport':
      pads = [
        [pad(-0.19, 0.034, 0.1, 0.05), pad(-0.13, 0.008, 0.128), pad(0, 0, 0.13), pad(0.1, 0.006, 0.092), pad(0.17, 0.022, 0.062, 0.05)],
        [pad(tailZ + 0.09, 0.108, 0.05, 0.03), pad(-0.3, 0.1, 0.085, 0.04), pad(-0.215, 0.08, 0.1, 0.045)]
      ];
      break;
    case 'cafe':
      pads = [[pad(-0.2, 0.034, 0.118, 0.06), pad(-0.13, 0.006, 0.13), pad(0, 0, 0.13), pad(0.1, 0.008, 0.096), pad(0.17, 0.024, 0.07, 0.05)]];
      ribs = [-0.15, 0.06];
      break;
    case 'moto':
      pads = [[pad(-0.4, 0.016, 0.075, 0.05), pad(-0.2, 0.004, 0.1, 0.06), pad(0, 0, 0.092, 0.07), pad(0.14, 0.006, 0.075, 0.07), pad(0.3, 0.03, 0.055, 0.05), pad(0.36, 0.05, 0.04, 0.03)]];
      ribs = [-0.3, 0.12];
      break;
    case 'cruiser':
      pads = [
        [pad(-0.17, 0.036, 0.13, 0.07), pad(-0.1, 0.004, 0.155, 0.07), pad(0, 0, 0.15, 0.07), pad(0.1, 0.008, 0.1, 0.06), pad(0.17, 0.028, 0.06, 0.045)],
        [pad(-0.43, 0.088, 0.085, 0.05), pad(-0.32, 0.094, 0.11, 0.055), pad(-0.185, 0.074, 0.11, 0.055)]
      ];
      ribs = [-0.1, 0.04];
      break;
    default:
      pads = [[pad(bench, 0.05, 0.1, 0.06), pad(-0.31, 0.046, 0.118, 0.065), pad(-0.16, 0.022, 0.126, 0.065), pad(0, 0, 0.128, 0.065), pad(0.1, 0.006, 0.098, 0.06), pad(0.17, 0.026, 0.07, 0.05)]];
      ribs = [bench + 0.05, 0.05];
  }
  for (const p of pads) {
    b.add('leather', loft('z', p, { segs: R(36 * q), rings: 6, roundStart: 0.016, roundEnd: 0.012 }));
    b.pair('accent', loft('z', p, { arc: [-14, -9], span: [0.02, 0.98], inflate: 0.0014, segs: 2, rings: 6 }));
  }
  if (ribs) {
    // Tuck-and-roll stitching: slim raised rolls following the pad's crown.
    const main = pads[0];
    const n = R((ribs[1] - ribs[0]) / 0.032);
    for (let i = 0; i <= n; i++) {
      const z = S + lerp(ribs[0], ribs[1], i / n);
      const k = Math.max(1, main.findIndex((m) => m.p >= z));
      const f = smooth(main[k - 1].p, main[k].p, z);
      const top = lerp(main[k - 1].cy! + main[k - 1].up, main[k].cy! + main[k].up, f);
      const w = lerp(main[k - 1].w, main[k].w, f) * 0.74;
      b.add('leather', sweep([v3(-w, top - 0.006, z), v3(-w * 0.5, top, z), v3(0, top + 0.001, z), v3(w * 0.5, top, z), v3(w, top - 0.006, z)], [[0.0125, 0.0045], [0.0125, 0.005], [0.0125, 0.005], [0.0125, 0.005], [0.0125, 0.0045]], { segs: 8, steps: 10, round: 0.006 }));
    }
  }

  let lamp: THREE.Vector3;
  let guardR = 0;
  const wheelClear = L.rearR * 2 + Math.min(0.14, L.travelR) * 0.8;
  if (st.seat === 'sport' || st.seat === 'cafe') {
    const round = st.seat === 'cafe';
    const end = round ? Math.max(tailZ, -0.44) : tailZ;
    const rise = round ? 0.035 : 0.088;
    const tail: LoftKey[] = round
      ? [
          { p: S + end, cy: Y + rise, w: 0.05, up: 0.026, dn: 0.03, n: 2.2 },
          { p: S + end + 0.035, cy: Y + rise - 0.004, w: 0.084, up: 0.05, dn: 0.05, n: 2.3 },
          { p: S - 0.28, cy: Y + 0.018, w: 0.116, up: 0.068, dn: 0.062, n: 2.5, top: 0.86 },
          { p: S - 0.195, cy: Y - 0.004, w: 0.128, up: 0.058, dn: 0.06, n: 2.8, top: 0.9 },
          { p: S - 0.1, cy: Y - 0.04, w: 0.132, up: 0.022, dn: 0.045, n: 3 },
          { p: S + 0.14, cy: Y - 0.045, w: 0.082, up: 0.018, dn: 0.04, n: 3 }
        ]
      : [
          { p: S + end, cy: Y + rise, w: 0.03, up: 0.012, dn: 0.016, n: 2.4 },
          { p: S + end + 0.08, cy: Y + rise - 0.012, w: 0.064, up: 0.022, dn: 0.03, n: 2.6, bot: 0.7 },
          { p: S - 0.26, cy: Y + 0.034, w: 0.108, up: 0.026, dn: 0.055, n: 2.8, bot: 0.62 },
          { p: S - 0.13, cy: Y - 0.022, w: 0.132, up: 0.012, dn: 0.07, n: 3, bot: 0.7 },
          { p: S + 0.02, cy: Y - 0.048, w: 0.125, up: 0.012, dn: 0.06, n: 3, bot: 0.8 },
          { p: S + 0.15, cy: Y - 0.045, w: 0.074, up: 0.012, dn: 0.05, n: 3 }
        ];
    b.add('paint', loft('z', tail, { segs: R(40 * q), rings: 6, roundStart: 0.008, roundEnd: 0.006 }));
    if (round) b.add('accent', loft('z', tail, { arc: [80, 100], span: [0.06, 0.52], inflate: 0.0016, segs: 5, rings: 6 }));
    else b.pair('accent', loft('z', tail, { arc: [-16, 14], span: [0.12, 0.62], inflate: 0.0016, segs: 5, rings: 6 }));
    lamp = v3(0, Y + rise - 0.004, S + end);
    b.add('taillight', loft('z', tail, { arc: [-70, 250], span: [0, round ? 0.1 : 0.16], inflate: 0.0025, segs: 22, rings: 6 }));
    b.add('taillight', rbox(round ? 0.08 : 0.05, 0.016, 0.014, 0.006, 2).translate(0, lamp.y, lamp.z - 0.007));
  } else if (st.seat === 'moto') {
    b.add('paint', sheet((u, v) => {
      const t = v * 2 - 1;
      return v3(t * lerp(0.1, 0.055, u), Y - 0.04 + u * 0.07 - t * t * 0.03, S - 0.24 - u * 0.44);
    }, 16, 12, v3(0, 1, 0)));
    b.pair(st.mx ? 'plate' : 'accent', plateX([[S - 0.38, Y - 0.05], [S - 0.05, Y - 0.06], [S - 0.02, Y - 0.19], [S - 0.2, Y - 0.2]], 0.006, 0.002, 0.108));
    lamp = v3(0, Y + 0.018, S - 0.66);
    b.add('taillight', rbox(0.07, 0.018, 0.016, 0.006, 2).translate(0, lamp.y, lamp.z));
  } else {
    // Classic loop tail: painted guard, chrome/black hoop, stand-alone lamp.
    const top = pads[pads.length - 1][0];
    const r = Math.max(L.rearR + 0.07, wheelClear - L.rearR - 0.02);
    guardR = r;
    b.add('paint', fender(r, L.rearW / 2 + 0.02, 62, 150, q, 0.04).translate(0, L.rearR, L.rearZ));
    const hoopY = top.cy! - 0.04;
    b.add(st.classic ? 'chrome' : 'satin', tube([v3(-0.118, Y - 0.07, S - 0.05), v3(-0.12, hoopY, S - 0.3), v3(-0.085, hoopY + 0.004, top.p - 0.012), v3(0, hoopY + 0.006, top.p - 0.04), v3(0.085, hoopY + 0.004, top.p - 0.012), v3(0.12, hoopY, S - 0.3), v3(0.118, Y - 0.07, S - 0.05)], 0.011, { segs: 10 }));
    b.pair(st.classic ? 'chrome' : 'satin', tube([v3(0.108, hoopY - 0.004, top.p + 0.06), v3(L.rearW / 2 + 0.018, L.rearR + r * 0.87, L.rearZ - r * 0.24), v3(L.rearW / 2 + 0.014, L.rearR + r * 0.68, L.rearZ - r * 0.58)], 0.0055, { segs: 7 }));
    lamp = v3(0, hoopY - 0.038, Math.min(top.p - 0.03, L.rearZ - 0.12));
    b.add('castBlack', strut(v3(0, hoopY - 0.01, top.p), lamp.clone().add(v3(0, 0.01, 0.02)), [0.03, 0.012]));
    b.add(st.classic ? 'chrome' : 'satin', aim(lathe([[0.0, -0.045], [0.026, -0.04], [0.041, -0.01], [0.041, 0.006]], 28), lamp, v3(0, 0, -1)));
    b.add('taillight', aim(lathe([[0.038, 0.0], [0.038, 0.01], [0.03, 0.018], [0, 0.021]], 28), lamp, v3(0, 0, -1)));
    b.add('satin', loft('z', [{ p: top.p + 0.03, cy: top.cy! - 0.042, w: 0.09, up: 0.014, n: 3 }, { p: S + 0.12, cy: Y - 0.075, w: 0.095, up: 0.02, n: 3 }], { segs: 20, rings: 3, roundStart: 0.01, roundEnd: 0.01 }));
  }

  if (st.mx) return lamp;

  // Number-plate hanger and indicators.
  const ph = v3(0, lamp.y - 0.19, Math.min(lamp.z - 0.02, L.rearZ - L.rearR * 0.62));
  if (guardR) {
    // Sit the plate on the outside of the guard.
    const dy = ph.y - L.rearR;
    ph.z = L.rearZ - Math.sqrt(Math.max(0.01, guardR * guardR - dy * dy)) - 0.03;
  }
  b.add('satin', sweep([lamp.clone().add(v3(0, -0.02, 0.05)), v3(0, lamp.y - 0.08, lerp(lamp.z, ph.z, 0.5)), ph.clone().add(v3(0, 0.05, 0.008))], [[0.03, 0.007], [0.022, 0.006], [0.035, 0.006]], { segs: 10, n: 3 }));
  b.add('plate', rbox(0.17, 0.115, 0.003, 0.001, 1).rotateX(0.24).translate(ph.x, ph.y, ph.z));
  b.add('satin', rbox(0.184, 0.128, 0.003, 0.001, 1).rotateX(0.24).translate(ph.x, ph.y - 0.001, ph.z + 0.004));
  const ind = v3(0.085, lamp.y - 0.075, lerp(lamp.z, ph.z, 0.5) + 0.004);
  b.pair('satin', strut(v3(0.015, ind.y, ind.z), ind, [0.006, 0.004]));
  b.pair('indicator', loft('z', [{ p: -0.016, w: 0.017, up: 0.009, n: 2.4 }, { p: 0.016, w: 0.014, up: 0.007, n: 2.4 }], { segs: 14, rings: 2, roundStart: 0.006, roundEnd: 0.008 }).translate(ind.x + 0.012, ind.y, ind.z));
  return lamp;
}

/* ------------------------------------------------------------------------------------------------
 * Frames
 * ---------------------------------------------------------------------------------------------- */

function buildFrame(c: Ctx, b: Batch): void {
  const { L, st, pz, py, ez0, ez1, ec, tankBot, cw } = c;
  const H = L.head;
  const Y = L.seatY;
  const S = L.seatZ;
  const axisAt = (d: number) => v3(0, H.y - d * Math.cos(L.rake), H.z + d * Math.sin(L.rake));
  const hi = axisAt(0.045);
  const lo = axisAt(0.17);
  b.add('frame', cyl(axisAt(0.022), axisAt(0.178), 0.034, 0.034, 24));
  b.add('castBlack', cyl(axisAt(0.018), axisAt(0.032), 0.038, 0.038, 24), cyl(axisAt(0.168), axisAt(0.182), 0.038, 0.038, 24));
  const off = (p: THREE.Vector3, x: number, dy = 0, dz = 0) => v3(x, p.y + dy, p.z + dz);
  const railY = Math.min(tankBot - 0.008, Y - 0.07);
  const mainY = Math.min(railY, 0.74);
  const r = 0.0145;
  const T = (pts: THREE.Vector3[], rad = r) => b.pair('frame', tube(pts, rad, { segs: 10 }));

  if (st.frame === 'trellis') {
    const wx = Math.max(cw - 0.005, 0.12);
    const up: THREE.Vector3[] = [off(hi, 0.028, -0.01, -0.02), v3(0.1, tankBot + 0.012, H.z - 0.12), v3(wx, mainY + 0.02, ec + 0.02), v3(wx, mainY - 0.04, ez0 + 0.02)];
    const dn: THREE.Vector3[] = [off(lo, 0.028, 0, -0.015), v3(0.1, lo.y - 0.045, lerp(ec, ez1, 0.72)), v3(wx + 0.004, 0.6, ec + 0.01), v3(wx, 0.52, ez0 + 0.0)];
    T(up, 0.0155);
    T(dn, 0.0155);
    // Zig-zag bracing between the rails gives the signature lattice.
    const cu = new THREE.CatmullRomCurve3(up, false, 'centripetal');
    const cd = new THREE.CatmullRomCurve3(dn, false, 'centripetal');
    for (let i = 0; i < 6; i++) {
      const a = i % 2 ? cd.getPoint(0.14 + i * 0.145) : cu.getPoint(0.14 + i * 0.145);
      const d = i % 2 ? cu.getPoint(0.14 + (i + 1) * 0.145) : cd.getPoint(0.14 + (i + 1) * 0.145);
      T([a, d], 0.0118);
    }
    T([dn[3], v3(0.115, py, pz)]);
    T([up[3], v3(0.118, py + 0.06, pz)]);
    b.pair('castBlack', plateX([[pz - 0.045, py - 0.07], [pz + 0.05, py - 0.06], [pz + 0.055, py + 0.05], [pz + 0.02, py + 0.11], [pz - 0.03, py + 0.07]], 0.022, 0.006, 0.122));
  } else if (st.frame === 'spar') {
    const spar = [off(hi, 0.03, -0.045, -0.012), v3(0.118, tankBot + 0.015, H.z - 0.11), v3(cw + 0.018, mainY - 0.015, ec + 0.03), v3(cw + 0.006, 0.57, ez0 + 0.02), v3(0.122, py + 0.03, pz)];
    b.pair('frame', sweep(spar, [[0.02, 0.06], [0.017, 0.058], [0.0165, 0.052], [0.018, 0.055], [0.02, 0.062]], { n: 4, segs: 18, round: 0.006 }));
    b.pair('castBlack', sweep(spar.slice(1, 4).map((p) => p.clone().add(v3(0.0135, 0, 0))), [[0.006, 0.008], [0.006, 0.02], [0.006, 0.01]], { n: 3, segs: 10, round: 0.01 }));
    b.pair('frame', plateX([[pz - 0.045, py - 0.085], [pz + 0.045, py - 0.1], [pz + 0.06, py + 0.06], [pz - 0.02, py + 0.1]], 0.03, 0.008, 0.118));
    b.pair('steel', cyl(v3(cw + 0.03, 0.6, ez0 + 0.05), v3(cw + 0.04, 0.6, ez0 + 0.05), 0.013, 0.012, 6));
  } else if (st.frame === 'cradle') {
    b.add('frame', tube([off(hi, 0, -0.01, -0.02), v3(0, tankBot + 0.018, H.z - 0.14), v3(0, railY + 0.01, c.tankZ0 + 0.02)], 0.022, { segs: 12 }));
    const cx = Math.min(cw + 0.006, 0.12);
    // Motocrossers carry the whole cradle higher for ground clearance.
    const up = st.mx ? 0.065 : 0;
    T([off(lo, 0.03, 0.01, 0), v3(0.07, 0.62, ez1 + 0.012), v3(cx * 0.8, 0.36 + up, ez1 + 0.004), v3(cx * 0.82, 0.248 + up, ez1 - 0.07), v3(cx * 0.85, 0.24 + up, ez0 + 0.06), v3(0.115, 0.3 + up * 0.6, pz + 0.02), v3(0.118, py, pz)], 0.016);
    T([v3(0.118, py - 0.02, pz), v3(0.12, lerp(py, railY, 0.55), pz + 0.015), v3(0.1, railY, S + 0.12), v3(0.05, railY + 0.012, S + 0.2)], 0.016);
    b.pair('frame', plateX([[pz - 0.03, py - 0.06], [pz + 0.04, py - 0.06], [pz + 0.045, py + 0.05], [pz + 0.005, py + 0.1], [pz - 0.03, py + 0.05]], 0.016, 0.005, 0.12));
    b.pair('frame', plateX([[H.z - 0.01, lo.y + 0.1], [H.z - 0.1, tankBot + 0.03], [lo.z - 0.02, lo.y]], 0.006, 0.002, 0.024));
  } else {
    // Sculpted aluminium monocoque flanks around the battery.
    const wx = cw + 0.012;
    b.pair('frame', sweep([off(hi, 0.03, -0.05, -0.012), v3(wx * 0.86, tankBot + 0.0, H.z - 0.1), v3(wx, lerp(tankBot, 0.6, 0.45), ec + 0.05), v3(wx, 0.56, ez0 + 0.03), v3(0.122, py + 0.02, pz)],
      [[0.018, 0.055], [0.014, 0.05], [0.012, 0.04], [0.014, 0.05], [0.02, 0.07]], { n: 3.6, segs: 18, round: 0.006 }));
    b.pair('glow', sweep([v3(wx * 0.86 + 0.0135, tankBot + 0.0, H.z - 0.1), v3(wx + 0.0115, lerp(tankBot, 0.6, 0.45), ec + 0.05), v3(wx + 0.0135, 0.56, ez0 + 0.03)], [[0.002, 0.003], [0.002, 0.004], [0.002, 0.003]], { segs: 8, round: 0.004 }));
  }

  // Subframe under the seat.
  const tailEnd = Math.max(L.rearZ - 0.06, S - 0.42);
  const sf: BikeMatKey = st.frame === 'trellis' ? 'frame' : 'castBlack';
  b.pair(sf, tube([v3(0.1, railY + 0.005, S + 0.15), v3(0.108, Y - 0.085, S), v3(0.1, Y - 0.05, S - 0.22), v3(0.07, Y - 0.01, tailEnd)], 0.0115, { segs: 8 }));
  b.pair(sf, tube([v3(0.116, py + 0.09, pz + 0.0), v3(0.112, lerp(py, Y, 0.6), lerp(pz, S - 0.2, 0.55)), v3(0.1, Y - 0.06, S - 0.22)], 0.0105, { segs: 8 }));
  // Airbox / electronics tray fills the triangle under the saddle.
  if (st.mx) {
    // Airbox stops short of the barrel: the carburettor lives in the gap.
    b.add('castBlack', loft('z', [
      { p: pz - 0.1, cy: Y - 0.15, w: 0.055, up: 0.06, dn: 0.05, n: 3.4 },
      { p: pz - 0.01, cy: Y - 0.19, w: 0.066, up: 0.095, dn: 0.1, n: 3.6 },
      { p: pz + 0.045, cy: Y - 0.22, w: 0.05, up: 0.07, dn: 0.07, n: 3 }
    ], { segs: 20, rings: 3, roundStart: 0.01, roundEnd: 0.01 }));
  } else b.add('castBlack', loft('z', [
    { p: Math.max(pz - 0.06, S - 0.12), cy: Y - 0.13, w: 0.06, up: 0.05, dn: 0.05, n: 3.4 },
    { p: lerp(pz, ec, 0.3), cy: lerp(0.56, Y - 0.08, 0.5), w: 0.085, up: (Y - 0.08 - 0.5) * 0.5, dn: (Y - 0.08 - 0.5) * 0.5, n: 3.6 },
    { p: ec + 0.05, cy: lerp(0.58, tankBot, 0.6), w: 0.08, up: 0.06, dn: 0.07, n: 3 }
  ], { segs: 20, rings: 3, roundStart: 0.01, roundEnd: 0.01 }));
  if (st.seat !== 'sport' && st.frame !== 'monocoque' && st.seat !== 'moto') {
    // Painted side covers.
    const zc = clamp(S - 0.02, pz - 0.02, ec - 0.12);
    const yc = lerp(0.52, Y, 0.52);
    const hh = (Y - 0.52) * 0.34;
    b.pair(st.classic ? 'paint' : 'satin', loft('z', [
      { p: -0.085, cy: 0.012, w: 0.01, up: hh * 0.5, n: 2.4 },
      { p: 0, w: 0.026, up: hh, n: 2.6 },
      { p: 0.095, cy: -0.005, w: 0.012, up: hh * 0.72, n: 2.4 }
    ], { segs: 24, rings: 5, roundStart: 0.012, roundEnd: 0.012 }).translate(0.108, yc, zc));
    b.pair('chrome', cyl(v3(0.132, yc, zc), v3(0.137, yc, zc), 0.011, 0.009, 16));
  }

  // Footpegs on machined hangers, gear and brake pedals.
  const P = L.peg;
  const hz = clamp(P.z - 0.01, pz + 0.005, ez1 - 0.06);
  const hanger = Math.max(cw + 0.012, 0.128);
  b.pair('alu', sweep([v3(hanger - 0.01, Math.max(py + 0.03, P.y + 0.05), hz - 0.03), v3(hanger + 0.004, P.y + 0.02, lerp(hz, P.z, 0.5)), v3(0.15, P.y, P.z)], [[0.009, 0.026], [0.008, 0.021], [0.01, 0.017]], { n: 3, segs: 12, round: 0.008 }));
  b.pair('steel', cyl(v3(0.145, P.y, P.z), v3(P.x + 0.052, P.y, P.z), 0.0105, 0.0095, 12));
  b.pair(st.classic || st.seat === 'bench' ? 'rubber' : 'alu', strut(v3(0.16, P.y + 0.003, P.z), v3(P.x + 0.056, P.y + 0.003, P.z), [0.017, 0.0115], [0.0155, 0.0105], { n: 3.5, round: 0.004 }));
  // Motocross pegs bolt straight to the cradle; everything else gets a hanger with a heel guard.
  if (st.mx) b.pair('frame', strut(v3(0.07, P.y + 0.012, ez1 + 0.008), v3(0.142, P.y + 0.012, P.z), [0.008, 0.014]));
  else b.pair('satin', plateX([[P.z - 0.1, P.y + 0.015], [P.z - 0.02, P.y + 0.015], [P.z - 0.035, P.y + 0.1], [P.z - 0.085, P.y + 0.095]], 0.005, 0.0015, hanger + 0.012));
  const pedal = (s: number): void => {
    b.add('alu', sweep([v3(s * 0.15, P.y - 0.014, P.z + 0.02), v3(s * 0.152, P.y - 0.02, P.z + 0.1), v3(s * 0.158, P.y + 0.0, P.z + 0.165)], [[0.005, 0.009], [0.004, 0.008], [0.004, 0.007]], { segs: 10 }));
    b.add(s > 0 ? 'rubber' : 'alu', cyl(v3(s * 0.158, P.y + 0.002, P.z + 0.165), v3(s * 0.2, P.y + 0.002, P.z + 0.163), 0.0085, 0.0085, 12));
  };
  if (!c.bike.perf.isElectric) pedal(1);
  pedal(-1);
  // Folded side-stand on the left.
  if (!st.mx) b.add('castBlack', strut(v3(0.125, 0.285, pz + 0.07), v3(0.15, 0.235, pz - 0.15), [0.01, 0.009], [0.008, 0.007]));
}

/* ------------------------------------------------------------------------------------------------
 * Engines
 * ---------------------------------------------------------------------------------------------- */

interface Port { p: THREE.Vector3; d: THREE.Vector3 }

/** One cylinder + head along +Y from the origin, `w` across X and `d` deep in Z. */
function cylinder(b: Batch, m: THREE.Matrix4, w: number, d: number, h: number, finned: boolean, body: BikeMatKey, headMat: BikeMatKey): void {
  const put = (k: BikeMatKey, g: THREE.BufferGeometry) => b.add(k, g.applyMatrix4(m));
  const jug = h * 0.56;
  if (finned) {
    put(body, cyl(v3(), v3(0, h * 0.86, 0), Math.min(w, d) * 0.4, Math.min(w, d) * 0.4, 20));
    const n = Math.max(6, Math.round(h / 0.0165));
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      const k = t < 0.62 ? lerp(0.96, 1, t / 0.62) : lerp(1.04, 0.94, (t - 0.62) / 0.38);
      put(body, rbox(w * k, 0.0052, d * k, 0.002, 1).translate(0, h * 0.06 + t * h * 0.78, 0));
    }
    put(headMat, rbox(w * 0.8, h * 0.13, d * 0.78, 0.018, 3).translate(0, h * 0.9, 0));
  } else {
    put(body, rbox(w * 0.95, jug, d * 0.9, 0.012, 2).translate(0, jug / 2, 0));
    put(body, rbox(w, h * 0.27, d, 0.014, 2).translate(0, jug + h * 0.13, 0));
    put(headMat, rbox(w * 0.97, h * 0.17, d * 0.94, 0.02, 3).translate(0, h * 0.9, 0));
    for (const y of [0.16, 0.3, 0.44]) put('castBlack', rbox(w * 0.97, 0.006, d * 0.93, 0.002, 1).translate(0, h * y, 0));
  }
  for (const x of [-1, 1]) for (const z of [-1, 1]) put('steel', cyl(v3(x * w * 0.34, h * 0.96, z * d * 0.3), v3(x * w * 0.34, h * 0.985, z * d * 0.3), 0.006, 0.006, 6));
}

function orient(at: THREE.Vector3, dir: THREE.Vector3, spin = 0): THREE.Matrix4 {
  const q = new THREE.Quaternion().setFromUnitVectors(v3(0, 1, 0), dir.clone().normalize());
  if (spin) q.multiply(new THREE.Quaternion().setFromAxisAngle(v3(0, 1, 0), spin));
  return new THREE.Matrix4().compose(at, q, v3(1, 1, 1));
}

/** Stepped engine cover with a bolt circle, facing outboard on side `s`. */
function coverDisk(b: Batch, s: number, x: number, y: number, z: number, r: number, t: number, k: BikeMatKey): void {
  b.add(k, aim(lathe([[r * 1.04, -0.01], [r * 1.04, t * 0.45], [r, t * 0.62], [r * 0.82, t * 0.72], [r * 0.78, t * 0.96], [r * 0.3, t], [0, t]], 36), v3(s * x, y, z), v3(s, 0, 0)));
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * PI * 2 + 0.2;
    b.add('steel', cyl(v3(s * (x + t * 0.6), y + Math.sin(a) * r * 0.91, z + Math.cos(a) * r * 0.91), v3(s * (x + t * 0.78), y + Math.sin(a) * r * 0.91, z + Math.cos(a) * r * 0.91), 0.0042, 0.0042, 6));
  }
}

function crankcase(c: Ctx, b: Batch, mat: BikeMatKey, cover: BikeMatKey): void {
  const { ez0, ez1, ec, cw } = c;
  const width = cw * 2;
  b.add(mat, plateX([[ez0 - 0.01, 0.36], [ez0 + 0.005, 0.47], [ez0 + 0.09, 0.525], [ec + 0.06, 0.52], [ez1 - 0.03, 0.47], [ez1 - 0.005, 0.39], [ez1 - 0.03, 0.3], [ec + 0.06, 0.24], [ec - 0.08, 0.235], [ez0 + 0.03, 0.28]], width * 0.86, 0.014));
  // Stepped clutch (right) and alternator (left) covers with bolt circles.
  const disk = (s: number, z: number, y: number, r: number, t: number, k: BikeMatKey): void => coverDisk(b, s, width * 0.43, y, z, r, t, k);
  disk(-1, ec - 0.045, 0.385, 0.078, 0.044, cover);
  disk(1, ec + 0.05, 0.38, 0.07, 0.042, cover);
  disk(1, ez0 + 0.03, 0.4, 0.042, 0.02, 'castBlack');
  disk(-1, ec + 0.085, 0.36, 0.038, 0.03, cover);
  // Sump fins and oil filter.
  for (let i = 0; i < 5; i++) b.add(mat, rbox(0.006, 0.02, 0.16, 0.002, 1).translate((i - 2) * width * 0.16, 0.232, ec - 0.01));
  b.add('castBlack', cyl(v3(0, 0.345, ez1 - 0.02), v3(0, 0.335, ez1 + 0.035), 0.033, 0.033, 20));
}

function radiator(c: Ctx, b: Batch, w: number, y0: number, y1: number): void {
  const z = c.ez1 + 0.046;
  const g = sheet((u, v) => {
    const t = v * 2 - 1;
    return v3(t * w, lerp(y0, y1, u), z + u * 0.03 - t * t * 0.03);
  }, 4, 12, v3(0, 0, 1));
  const back = g.clone().translate(0, 0, -0.024);
  b.add('radiator', g, back);
  b.pair('castBlack', rbox(0.018, y1 - y0 + 0.016, 0.034, 0.006, 2).rotateX(0.12).translate(w, (y0 + y1) / 2, z - 0.026));
  b.add('castBlack', rbox(w * 2, 0.012, 0.03, 0.005, 1).translate(0, y1 + 0.004, z + 0.005), rbox(w * 2, 0.012, 0.03, 0.005, 1).translate(0, y0 - 0.004, z - 0.022));
  b.pair('rubber', tube([v3(w * 0.9, y0 + 0.02, z - 0.04), v3(w * 0.95, y0 - 0.03, c.ez1 - 0.04), v3(w * 0.7, y0 - 0.05, c.ez1 - 0.1)], 0.014, { segs: 10 }));
}

/** Vertical scale of a motocrosser's engine bay: 1 on a full-size bike, ~0.87 on an 80. */
const mxScale = (c: Ctx): number => clamp(c.L.seatY / 0.95, 0.8, 1.04);

/** Compact two-stroke motocross single: no cam gear, just cases, a finned barrel, a low head and a carb. */
function buildTwoStroke(c: Ctx, b: Batch): Port[] {
  const { L, st, ez0, ez1, ec, cw, tankBot, pz } = c;
  const k = mxScale(c);
  const y = (v: number) => v * k;
  // Small egg-shaped cases, tight behind the crank.
  b.add('cast', plateX([[ez0 - 0.005, y(0.4)], [ez0 + 0.005, y(0.49)], [ez0 + 0.07, y(0.535)], [ec + 0.06, y(0.535)], [ec + 0.125, y(0.47)], [ec + 0.13, y(0.39)], [ec + 0.07, y(0.325)], [ez0 + 0.07, y(0.32)], [ez0 + 0.01, y(0.35)]], cw * 1.72, 0.016));
  const x = cw * 0.86;
  coverDisk(b, -1, x, y(0.425), ec - 0.045, 0.073 * k, 0.034, 'alu');
  coverDisk(b, -1, x, y(0.4), ec + 0.068, 0.036 * k, 0.024, 'satin');
  coverDisk(b, 1, x, y(0.425), ec + 0.045, 0.062 * k, 0.03, 'satin');
  b.add('steel', cyl(v3(x, c.py, pz + 0.062), v3(chainX(c) + 0.012, c.py, pz + 0.062), 0.016, 0.016, 14));
  // Folded kick-starter on the right.
  const kick = v3(-x - 0.022, y(0.43), ez0 + 0.005);
  b.add('steel', cyl(kick, kick.clone().add(v3(-0.03, 0, 0)), 0.014, 0.013, 14));
  b.add('alu', sweep([kick.clone().add(v3(-0.022, 0, 0)), kick.clone().add(v3(-0.03, 0.07 * k, -0.026)), kick.clone().add(v3(-0.022, 0.15 * k, -0.034))], [[0.007, 0.011], [0.006, 0.009], [0.006, 0.008]], { segs: 10, round: 0.004, ref: v3(0, 0, 1) }));
  b.add('castBlack', cyl(kick.clone().add(v3(-0.018, 0.15 * k, -0.034)), kick.clone().add(v3(-0.052, 0.152 * k, -0.034)), 0.008, 0.008, 10));

  // Barrel and head.
  const lean = 0.1;
  const d = v3(0, Math.cos(lean), Math.sin(lean));
  const fwd = v3(0, -Math.sin(lean), Math.cos(lean));
  const base = v3(0, y(0.52), ec + 0.02);
  const h = clamp(tankBot - 0.045 - base.y, 0.19, 0.27 * k);
  const jug = h * 0.66;
  const big = st.airCooled ? 1 : 0.82;
  const m = orient(base, d);
  const put = (mat: BikeMatKey, g: THREE.BufferGeometry) => b.add(mat, g.applyMatrix4(m));
  put('cast', cyl(v3(), v3(0, h * 0.9, 0), 0.046 * k, 0.046 * k, 24));
  put('cast', rbox(0.118 * k, 0.014, 0.128 * k, 0.005, 2).translate(0, 0.007, 0));
  // Barrel fins, then a clear gasket line, then the head: wide sunburst fins if air-cooled, a low dome if not.
  const fins = st.airCooled ? 9 : 7;
  for (let i = 0; i < fins; i++) {
    const t = (i + 0.5) / fins;
    const w = lerp(0.118, 0.15, smooth(0, 0.6, t)) * k * big;
    put('cast', rbox(w, 0.0055, w * 1.04, 0.0025, 1).translate(0, 0.02 + t * (jug - 0.02), 0));
  }
  put('steel', rbox(0.108 * k, 0.005, 0.112 * k, 0.002, 1).translate(0, jug + 0.004, 0));
  if (st.airCooled) {
    for (let i = -4; i <= 4; i++) {
      const w = 0.158 * k * (1 - 0.018 * i * i * 0.5);
      put('cast', rbox(0.0055, h - jug - 0.006 - Math.abs(i) * 0.005, w, 0.0025, 1).translate(i * 0.0165 * k, lerp(jug, h, 0.5), 0));
    }
  } else {
    put('alu', lathe([[0.058 * k, 0], [0.06 * k, 0.006], [0.06 * k, 0.026], [0.05 * k, 0.04], [0.026 * k, 0.048], [0, 0.049]], 32).translate(0, jug + 0.007, 0));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * PI * 2 + 0.3;
      put('steel', new THREE.CylinderGeometry(0.0062, 0.0062, 0.012, 6).translate(Math.cos(a) * 0.05 * k, jug + 0.046, Math.sin(a) * 0.05 * k));
    }
  }
  // Plug, cap and HT lead.
  const plug = base.clone().addScaledVector(d, st.airCooled ? h : jug + 0.05);
  b.add('plate', cyl(plug, plug.clone().addScaledVector(d, 0.018), 0.0075, 0.0075, 10));
  const cap = plug.clone().addScaledVector(d, 0.014);
  b.add('rubber', tube([cap, cap.clone().addScaledVector(d, 0.022), cap.clone().add(v3(0.03, 0.022, -0.045)), v3(0.045, tankBot - 0.01, pz + 0.09)], 0.0065, { segs: 8 }));

  // Reed block, round-slide carburettor with its float bowl, and the boot back to the airbox.
  const intake = base.clone().addScaledVector(d, jug * 0.3).addScaledVector(fwd, -0.05 * k);
  const back = v3(0, 0.16, -1).normalize();
  const along = (n: number) => intake.clone().addScaledVector(back, n * k);
  b.add('castBlack', strut(intake, along(0.032), [0.036 * k, 0.027 * k], [0.027 * k, 0.027 * k], { n: 3.5 }));
  b.add('rubber', cyl(along(0.03), along(0.05), 0.026 * k, 0.024 * k, 18));
  b.add('alu', cyl(along(0.046), along(0.108), 0.025 * k, 0.027 * k, 20));
  const carb = along(0.078);
  b.add('alu', cyl(carb, carb.clone().add(v3(0, 0.052 * k, 0)), 0.019 * k, 0.019 * k, 18));
  b.add('castBlack', cyl(carb.clone().add(v3(0, 0.05 * k, 0)), carb.clone().add(v3(0, 0.063 * k, 0)), 0.0205 * k, 0.018 * k, 18));
  b.add('alu', rbox(0.042 * k, 0.034 * k, 0.046 * k, 0.008, 2).translate(carb.x, carb.y - 0.04 * k, carb.z));
  b.add('rubber', strut(along(0.104), v3(0, L.seatY - 0.2, pz - 0.0), [0.03 * k, 0.03 * k], [0.044, 0.05], { n: 2.4, segs: 18 }));

  if (!st.airCooled) {
    // Twin radiators tucked inside the tank shrouds, plumbed to the head and the water pump.
    const ry = lerp(tankBot, L.seatY, 0.1);
    const rz = L.head.z - 0.085;
    const hh = 0.1 * k;
    b.pair('radiator', rbox(0.062, hh * 2, 0.024, 0.004, 1).translate(0.108, ry, rz));
    b.pair('alu', rbox(0.066, 0.022, 0.03, 0.006, 2).translate(0.108, ry + hh, rz), rbox(0.066, 0.02, 0.03, 0.006, 2).translate(0.108, ry - hh, rz));
    b.pair('rubber', tube([v3(0.09, ry + hh - 0.012, rz - 0.01), v3(0.055, ry + hh * 0.3, rz - 0.06), plug.clone().addScaledVector(d, -0.02).addScaledVector(fwd, 0.03).setX(0.022)], 0.0105, { segs: 10 }));
    b.add('rubber', tube([v3(-0.1, ry - hh - 0.004, rz), v3(-0.098, y(0.6), ez1 - 0.02), v3(-x - 0.012, y(0.425), ec + 0.085)], 0.0105, { segs: 10 }));
  }
  const p = base.clone().addScaledVector(d, jug * 0.5).addScaledVector(fwd, 0.056 * k);
  b.add('cast', cyl(base.clone().addScaledVector(d, jug * 0.5), p, 0.036 * k, 0.031 * k, 18));
  return [{ p, d: fwd }];
}

function buildEngine(c: Ctx, b: Batch): Port[] {
  const { bike, st, ec, ez1, cw, tankBot } = c;
  const engine = bike.perf.engineType;
  const ports: Port[] = [];
  const caseMat: BikeMatKey = st.classic && !st.mats.mufflerDark ? 'cast' : 'castBlack';
  const coverMat: BikeMatKey = st.classic && !st.mats.mufflerDark ? 'alu' : 'satin';

  if (engine === 'electric') {
    buildElectric(c, b);
    return ports;
  }
  if (engine === 'two-stroke') return buildTwoStroke(c, b);
  crankcase(c, b, caseMat, coverMat);

  if (engine === 'transverse-v-twin' || engine === 'boxer') {
    // Transverse V-twin (45 deg up) or BMW Boxer (horizontal flat-twin jutting straight out both sides!).
    const isBoxer = engine === 'boxer';
    for (const s of [1, -1]) {
      const dir = v3(s, isBoxer ? 0.06 : 1, 0.04).normalize();
      const at = v3(s * 0.065, isBoxer ? 0.43 : 0.475, ec + 0.03 + s * 0.015);
      const m = orient(at, dir);
      cylinder(b, m, 0.15, 0.158, isBoxer ? 0.23 : 0.215, true, caseMat, coverMat);
      const tip = at.clone().addScaledVector(dir, isBoxer ? 0.23 : 0.215);
      b.add(coverMat, aim(rbox(0.108, 0.034, 0.126, 0.015, 3), tip, dir));
      for (let i = -2; i <= 2; i++) b.add(caseMat, aim(rbox(0.1, 0.005, 0.006, 0.002, 1), tip.clone().addScaledVector(dir, 0.018).add(v3(0, 0, i * 0.02)), dir));
      b.add('castBlack', aim(new THREE.CylinderGeometry(0.008, 0.01, 0.04, 10), at.clone().addScaledVector(dir, 0.17).add(v3(0, 0.02, 0.088)), v3(0, 0.3, 1)));
      b.add('rubber', tube([at.clone().addScaledVector(dir, 0.17).add(v3(0, 0.02, -0.06)), v3(s * 0.13, 0.64, ec - 0.1), v3(s * 0.07, 0.65, ec - 0.17)], 0.023, { segs: 12 }));
      ports.push({ p: at.clone().addScaledVector(dir, 0.165).add(v3(0, -0.02, 0.07)), d: v3(s * 0.12, -0.25, 1) });
    }
    b.add(caseMat, cyl(v3(0, 0.41, ez1 - 0.05), v3(0, 0.41, ez1 + 0.03), 0.1, 0.094, 36));
    b.add(coverMat, cyl(v3(0, 0.41, ez1 + 0.028), v3(0, 0.41, ez1 + 0.036), 0.078, 0.07, 32));
    return ports;
  }

  if (engine === 'l-twin') {
    // 90 degree L: front pot nearly horizontal, rear pot nearly upright, belt covers on the right.
    const tilt = 0.3;
    const f = v3(0, Math.sin(tilt), Math.cos(tilt));
    const r = v3(0, Math.cos(tilt), -Math.sin(tilt));
    const hub = v3(0, 0.43, ec - 0.01);
    const hF = clamp(ez1 + 0.05 - hub.z - 0.03, 0.17, 0.235);
    const hR = clamp(tankBot - 0.43 - 0.06, 0.17, 0.235);
    for (const [d, h, off] of [[f, hF, 0.008], [r, hR, -0.008]] as Array<[THREE.Vector3, number, number]>) {
      const at = hub.clone().addScaledVector(d, 0.065).add(v3(off, 0, 0));
      cylinder(b, orient(at, d), 0.15, 0.155, h, true, 'cast', 'castBlack');
      const end = at.clone().addScaledVector(d, h * 0.93);
      b.pair('castBlack', cyl(v3(0.07, end.y, end.z), v3(0.088, end.y, end.z), 0.032, 0.028, 20));
    }
    const pr = v3(-0.098, 0.43, ec - 0.01);
    for (const [d, h] of [[f, hF], [r, hR]] as Array<[THREE.Vector3, number]>) {
      const e = pr.clone().addScaledVector(d, h + 0.055);
      b.add('satin', strut(pr, e, [0.05, 0.016], [0.042, 0.014], { ref: Xp, n: 4, segs: 20, round: 0.03 }));
      b.add('caliper', cyl(e.clone().add(v3(-0.012, 0, 0)), e.clone().add(v3(-0.018, 0, 0)), 0.02, 0.018, 20));
    }
    ports.push({ p: hub.clone().addScaledVector(f, 0.065 + hF * 0.78).add(v3(-0.012, -0.07, 0)), d: v3(-0.1, -1, 0.1) });
    ports.push({ p: hub.clone().addScaledVector(r, 0.065 + hR * 0.78).add(v3(-0.03, 0.0, -0.075)), d: v3(-0.4, -0.3, -1) });
    return ports;
  }

  // Inline + V4 blocks.
  const count = { single: 1, 'parallel-twin': 2, triple: 3, v4: 2, 'v-twin': 1, 'inline-four': 4, 'crossplane-i4': 4 }[engine];
  const lean = engine === 'v4' ? 0.72 : engine === 'inline-four' || engine === 'crossplane-i4' ? 0.36 : st.classic ? 0.05 : 0.3;
  const d = v3(0, Math.cos(lean), Math.sin(lean));
  const base = v3(0, 0.485, engine === 'v4' ? ec + 0.02 : ec + (st.classic ? 0.05 : 0.03));
  const h = clamp((tankBot + 0.01 - base.y) / Math.cos(lean), 0.17, engine === 'single' ? 0.31 : 0.28) * (engine === 'v4' ? 0.72 : 1);
  const w = { single: 0.145, 'parallel-twin': 0.265, triple: 0.325, v4: 0.27, 'v-twin': 0.15, 'inline-four': 0.365, 'crossplane-i4': 0.365 }[engine];
  const deep = engine === 'single' ? 0.16 : 0.165;
  const finned = st.airCooled || (st.classic && bike.cls !== 'cruiser');
  cylinder(b, orient(base, d), w, deep, h, finned, caseMat, coverMat);
  if (engine === 'v4' || engine === 'v-twin') cylinder(b, orient(v3(0, 0.49, ec - 0.06), v3(0, 1, -0.45)), w, deep * 0.95, h, false, caseMat, coverMat);
  // Cam-chain tunnel and polished end covers.
  b.add(coverMat, strut(v3(-w * 0.5, 0.47, base.z), base.clone().addScaledVector(d, h * 0.94).setX(-w * 0.49), [0.008, 0.04], [0.008, 0.045], { n: 4, ref: v3(0, 0, 1) }));
  const head = base.clone().addScaledVector(d, h * 0.72);
  const fwd = v3(0, -Math.sin(lean), Math.cos(lean));
  for (let i = 0; i < count; i++) {
    const x = count === 1 ? 0 : (i - (count - 1) / 2) * (w / count) * 0.98;
    ports.push({ p: head.clone().addScaledVector(fwd, deep * 0.46).setX(x), d: fwd.clone() });
    b.add('steel', cyl(ports[i].p.clone().addScaledVector(fwd, 0.002), ports[i].p.clone().addScaledVector(fwd, 0.01), 0.032, 0.03, 16));
    // Throttle body + intake stub.
    const back = head.clone().addScaledVector(fwd, -deep * 0.5).setX(x);
    b.add('rubber', cyl(back, back.clone().add(v3(0, 0.03, -0.05)), 0.022, 0.024, 16));
    b.add('alu', cyl(back.clone().add(v3(0, 0.03, -0.05)), back.clone().add(v3(0, 0.045, -0.085)), 0.027, 0.027, 16));
  }
  if (!st.airCooled) radiator(c, b, engine === 'single' ? 0.11 : st.classic ? 0.1 : 0.15, 0.5, Math.min(0.72, tankBot - 0.02));
  else b.add('radiator', rbox(0.2, 0.05, 0.022, 0.004, 1).translate(0, 0.66, ez1 + 0.03));
  return ports;
}

function buildElectric(c: Ctx, b: Batch): void {
  const { bike, st, ec, ez0, ez1, cw, tankBot, pz } = c;
  const slim = st.tank === 'slim';
  const top = tankBot + 0.005;
  const z0 = ez0 + 0.055;
  // Ribbed billet battery case, tapering to a keel.
  const width = cw * 2;
  const shape: Pt[] = [[z0 + 0.02, 0.5], [z0 + 0.005, top - 0.03], [z0 + 0.04, top], [ez1 - 0.03, top], [ez1 + 0.02, top - 0.08], [ez1 + 0.005, 0.44], [ez1 - 0.05, 0.28], [ec + 0.02, 0.245], [ec - 0.04, 0.26]];
  b.add('castBlack', plateX(shape, width * 0.86, 0.016));
  const n = Math.round((top - 0.33) / 0.034);
  const zAt = (y: number): Pt => {
    const f = smooth(0.26, 0.5, y);
    return [lerp(ec - 0.03, z0 + 0.03, f), lerp(ez1 - 0.07, ez1 - 0.005, smooth(0.28, 0.46, y)) - 0.06 * smooth(top - 0.1, top, y) * 0.3];
  };
  for (let i = 0; i < n; i++) {
    const y = 0.315 + i * 0.034;
    const [a, d] = zAt(y);
    b.add(i % 2 ? 'alu' : 'castBlack', rbox(width * (i % 2 ? 0.975 : 0.94), 0.0125, d - a, 0.005, 1).translate(0, y, (a + d) / 2));
  }
  // Accent light strips and a charge-status bar.
  const ym = lerp(0.3, top, 0.62);
  const [sa, sd] = zAt(ym);
  b.pair('glow', rbox(0.004, 0.006, (sd - sa) * 0.72, 0.0015, 1).translate(width * 0.488, ym, (sa + sd) / 2));
  b.pair('satin', plateX([[sa + 0.05, ym + 0.02], [sd - 0.05, ym + 0.02], [sd - 0.075, ym + 0.075], [sa + 0.075, ym + 0.075]], 0.008, 0.002, width * 0.485));
  for (let i = 0; i < 5; i++) b.pair('glow', rbox(0.003, 0.02, 0.012, 0.001, 1).translate(width * 0.485 + 0.005, ym + 0.047, (sa + sd) / 2 - 0.05 + i * 0.022));
  if (st.drive === 'hub') {
    b.add('leather', rbox(width * 0.8, 0.12, 0.1, 0.02, 3).translate(0, 0.38, z0 - 0.02));
    return;
  }
  // Transverse motor: copper windings visible between anodised end bells.
  const mr = slim ? 0.088 : bike.perf.hp > 100 ? 0.116 : 0.1;
  const mz = Math.max(pz + 0.05 + mr * 0.7, z0 - 0.01);
  const my = 0.375;
  const mw = cw + 0.008;
  b.add('castBlack', cyl(v3(-mw * 0.75, my, mz), v3(mw * 0.75, my, mz), mr * 0.97, mr * 0.97, 44));
  for (let i = -3; i <= 3; i++) b.add('copper', new THREE.TorusGeometry(mr * 0.975, 0.0055, 8, 48).rotateY(PI / 2).translate(i * mw * 0.19, my, mz));
  for (const s of [1, -1]) {
    b.add('alu', aim(lathe([[mr * 1.03, 0], [mr * 1.03, 0.018], [mr * 0.92, 0.03], [mr * 0.6, 0.034], [mr * 0.55, 0.026], [mr * 0.2, 0.026], [0, 0.03]], 44), v3(s * mw * 0.72, my, mz), v3(s, 0, 0)));
    b.add('glow', new THREE.TorusGeometry(mr * 0.58, 0.0025, 6, 44).rotateY(PI / 2).translate(s * (mw * 0.72 + 0.031), my, mz));
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * PI * 2;
      b.add('castBlack', strut(v3(s * (mw * 0.72 + 0.029), my + Math.cos(a) * mr * 0.64, mz + Math.sin(a) * mr * 0.64), v3(s * (mw * 0.72 + 0.027), my + Math.cos(a) * mr * 0.9, mz + Math.sin(a) * mr * 0.9), [0.003, 0.004], [0.004, 0.003], { ref: Xp, segs: 6 }));
    }
  }
  // Orange HV leads.
  b.pair('indicator', tube([v3(0.05, my + mr, mz), v3(0.06, my + mr + 0.06, mz + 0.01), v3(0.05, 0.6, mz + 0.07)], 0.0075, { segs: 8 }));
  if (slim) radiator(c, b, 0.085, 0.6, 0.8);
}

/* ------------------------------------------------------------------------------------------------
 * Exhausts
 * ---------------------------------------------------------------------------------------------- */

/** Silencer from `a` to `b`, with a dark hollow bore. Returns the outlet position. */
function muffler(b: Batch, a: THREE.Vector3, e: THREE.Vector3, r: number, kind: 'can' | 'pea' | 'stub', mat: BikeMatKey): THREE.Vector3 {
  const L = a.distanceTo(e);
  const dir = e.clone().sub(a).normalize();
  let prof: Pt[];
  let bore = r * 0.58;
  if (kind === 'pea') {
    prof = [[r * 0.45, 0], [r * 0.5, L * 0.04], [r * 0.95, L * 0.4], [r, L * 0.55], [r * 0.97, L * 0.72], [r * 0.66, L * 0.95], [r * 0.62, L], [r * 0.54, L]];
    bore = r * 0.54;
  } else if (kind === 'can') {
    prof = [[r * 0.5, 0], [r * 0.62, L * 0.04], [r * 0.98, L * 0.16], [r, L * 0.2], [r, L * 0.86], [r * 1.05, L * 0.87], [r * 1.05, L * 0.9], [r * 0.95, L * 0.95], [r * 0.68, L], [bore, L]];
  } else {
    prof = [[r * 0.6, 0], [r, L * 0.18], [r, L * 0.8], [r * 0.86, L], [r * 0.64, L], [bore, L]];
  }
  const squash = kind === 'can' ? 0.84 : 1;
  const shape = (g: THREE.BufferGeometry) => aim(g.scale(squash, 1, 1), a, dir);
  b.add(mat, shape(lathe(prof, 34)));
  b.add('bore', shape(lathe([[bore, L], [bore * 0.94, L - 0.07], [0, L - 0.07]], 24)));
  if (kind === 'can') {
    b.add('castBlack', shape(lathe([[r * 1.01, L * 0.2], [r * 1.025, L * 0.205], [r * 1.025, L * 0.235], [r * 1.01, L * 0.24]], 34)));
    b.add('carbon', shape(lathe([[r * 1.005, L * 0.868], [r * 1.07, L * 0.872], [r * 1.07, L * 0.9], [r * 0.97, L * 0.955], [r * 0.7, L * 1.003]], 34)));
  }
  return e.clone();
}

/**
 * The tuned pipe: a slim header that swells through the diffuser cones into a fat belly slung round the right
 * of the engine, tapers through the baffle cone to a thin stinger, and ends in a high aluminium silencer.
 */
function expansionChamber(c: Ctx, b: Batch, { p, d }: Port, pr: number): THREE.Vector3 {
  const { L, ez1, ec, pz } = c;
  const k = mxScale(c);
  const fat = (0.35 + 0.65 * k) * (L.wheelbase < 1.35 ? 0.86 : 1);
  const Y = L.seatY;
  const y = (v: number) => v * k;
  const lead = p.clone().addScaledVector(d, 0.034);
  // Header stub in heat-tinted steel (this is the part that glows), held on by springs.
  b.add('header', tube([p.clone().addScaledVector(d, -0.006), lead.clone().addScaledVector(d, -0.01), lead.clone().addScaledVector(d, 0.014)], pr * fat, { segs: 18, steps: 10 }));
  b.add('steel', cyl(p.clone().addScaledVector(d, -0.004), p.clone().addScaledVector(d, 0.008), pr * fat * 1.45, pr * fat * 1.4, 20));
  for (const s of [1, -1]) b.add('steel', cyl(p.clone().add(v3(s * 0.033 * fat, 0, 0)), lead.clone().add(v3(s * 0.029 * fat, -0.002, 0.012)), 0.0036, 0.0036, 6));

  const outlet = v3(-0.152, Y - 0.262, pz - 0.095);
  const path: Array<[THREE.Vector3, number]> = [
    [lead, 0.0255],
    [v3(-0.012, p.y - 0.045 * k, ez1 + 0.028), 0.031],
    [v3(-0.055, y(0.535), ez1 + 0.046), 0.043],
    [v3(-0.118, y(0.478), ez1 + 0.012), 0.054],
    [v3(-0.158, y(0.458), lerp(ec, ez1, 0.42)), 0.058],
    [v3(-0.168, y(0.462), ec - 0.005), 0.057],
    [v3(-0.166, y(0.5), pz + 0.095), 0.042],
    [v3(-0.16, lerp(y(0.5), outlet.y, 0.52), pz + 0.01), 0.026],
    [v3(-0.154, lerp(y(0.5), outlet.y, 0.86), pz - 0.055), 0.0165],
    [outlet, 0.016]
  ];
  const pts = path.map(([v]) => v);
  const radii = path.map(([, r]) => r * fat);
  b.add('chrome', sweep(pts, radii.map((r): Pt => [r, r]), { segs: 30, steps: 72 }));
  // Raised weld beads where the rolled cones were joined.
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  for (const i of [1, 2, 3, 4, 5, 6, 7]) {
    const r = radii[i] + 0.0006;
    b.add('steel', aim(new THREE.TorusGeometry(r, 0.0019, 6, 32).rotateX(PI / 2), pts[i], curve.getTangent(i / (pts.length - 1))));
  }
  // Rubber-mounted hangers to the frame.
  b.add('castBlack', strut(v3(-0.085, y(0.56), ez1 - 0.005), pts[3].clone().add(v3(0.01, 0.052 * fat, 0)), [0.004, 0.011]));
  b.add('castBlack', strut(v3(-0.108, pts[7].y + 0.045, pz + 0.01), pts[7].clone().add(v3(0.004, 0.02, 0)), [0.004, 0.011]));

  // Oval aluminium silencer, kicked up under the right-hand number board.
  const tip = v3(-0.16, Y - 0.168, Math.max(pz - 0.095 - 0.385 * k, L.rearZ + 0.06));
  const end = muffler(b, outlet.clone().lerp(tip, -0.02), tip, 0.043 * fat, 'can', 'alu');
  const mid = outlet.clone().lerp(tip, 0.56);
  b.add('castBlack', strut(mid.clone().add(v3(0.03, 0.02, 0)), v3(-0.1, Y - 0.075, mid.z + 0.03), [0.004, 0.012]));
  return end;
}

function buildExhaust(c: Ctx, b: Batch, ports: Port[]): THREE.Vector3 {
  const { L, st, bike, ez0, ez1, ec, pz, cw } = c;
  if (st.exhaust === 'none' || !ports.length) return v3(0, 0.34, L.rearZ - 0.1);
  const pr = {
    single: 0.0215,
    'two-stroke': 0.024,
    'parallel-twin': 0.0195,
    'v-twin': 0.021,
    'l-twin': 0.022,
    'transverse-v-twin': 0.021,
    boxer: 0.022,
    triple: 0.018,
    v4: 0.0175,
    'inline-four': 0.0165,
    'crossplane-i4': 0.0165,
    electric: 0.02
  }[bike.perf.engineType];
  const pipe = (pts: THREE.Vector3[], r = pr, k: BikeMatKey = 'header') => b.add(k, tube(pts, r, { segs: 14, steps: pts.length * 9 }));
  const mm: BikeMatKey = st.classic && !st.mats.mufflerDark ? 'chrome' : 'muffler';
  const front = ez1 + 0.052;
  const e = bike.perf.engineType;

  if (e === 'two-stroke') return expansionChamber(c, b, ports[0], pr);

  if (e === 'transverse-v-twin' || e === 'boxer') {
    let tip = v3();
    ports.forEach(({ p, d }, i) => {
      const s = i ? -1 : 1;
      const x = s * 0.168;
      pipe([p, p.clone().addScaledVector(d, 0.055), v3(s * 0.2, 0.5, ez1 + 0.035), v3(s * 0.172, 0.34, ez1 + 0.0), v3(x, 0.275, ec), v3(x, 0.28, pz)]);
      b.add('chrome', cyl(p.clone().addScaledVector(d, -0.004), p.clone().addScaledVector(d, 0.014), 0.034, 0.031, 20));
      b.add('castBlack', strut(v3(s * 0.12, 0.38, pz - 0.02), v3(x, 0.315, pz - 0.14), [0.005, 0.014]));
      tip = muffler(b, v3(x, 0.28, pz - 0.0), v3(x + s * 0.016, 0.335, L.rearZ - 0.13), 0.05, 'pea', mm);
    });
    return tip;
  }

  if (e === 'l-twin') {
    const [f, r] = ports;
    const low = st.exhaust === 'low';
    const join = v3(-0.085, 0.255, ec - 0.06);
    pipe([f.p, f.p.clone().add(v3(-0.015, -0.055, 0.018)), v3(-0.05, 0.27, ez1 - 0.02), v3(-0.075, 0.23, ec + 0.05), join]);
    if (low) {
      pipe([r.p, r.p.clone().add(v3(-0.05, -0.02, -0.045)), v3(-0.15, 0.5, ez0 - 0.0), v3(-0.152, 0.34, ez0 + 0.02), v3(-0.125, 0.275, ez0 - 0.02)]);
      pipe([join, v3(-0.11, 0.262, ez0 - 0.01), v3(-0.14, 0.29, pz - 0.06)], pr * 1.15, 'steel');
      muffler(b, v3(-0.15, 0.285, pz - 0.05), v3(-0.168, 0.37, pz - 0.35), 0.046, 'stub', 'muffler');
      return muffler(b, v3(-0.15, 0.375, pz - 0.07), v3(-0.168, 0.455, pz - 0.35), 0.046, 'stub', 'muffler');
    }
    pipe([r.p, r.p.clone().add(v3(-0.03, -0.03, -0.05)), v3(-0.12, 0.5, pz + 0.01), v3(-0.1, 0.36, pz + 0.02), v3(-0.06, 0.26, pz + 0.03)]);
    b.add('steel', rbox(0.17, 0.05, 0.1, 0.02, 3).translate(0, 0.245, ez0 - 0.005));
    pipe([join, v3(-0.06, 0.25, ez0 + 0.02)], pr * 1.1, 'steel');
    let tip = v3();
    for (const s of [1, -1]) {
      pipe([v3(s * 0.07, 0.25, ez0 - 0.02), v3(s * 0.145, 0.28, pz - 0.04), v3(s * 0.168, 0.37, pz - 0.14), v3(s * 0.168, 0.43, pz - 0.22)], pr * 1.1, 'steel');
      tip = muffler(b, v3(s * 0.168, 0.425, pz - 0.21), v3(s * 0.172, 0.6, L.rearZ - 0.13), 0.057, 'can', 'muffler');
    }
    return tip;
  }

  // Inline engines and the V4.
  const drop = (p: THREE.Vector3, x: number): THREE.Vector3[] => [
    p, p.clone().add(v3(0, -0.012, Math.max(0.03, (front - p.z) * 0.72))), v3(lerp(p.x, x, 0.25), lerp(p.y, 0.3, 0.5), front), v3(lerp(p.x, x, 0.6), 0.31, front - 0.012)
  ];
  if (st.exhaust === 'peashooter') {
    let tip = v3();
    ports.forEach(({ p }) => {
      const s = p.x > 0 ? 1 : -1;
      const x = s * 0.155;
      pipe([...drop(p, s * 0.14), v3(x * 0.95, 0.235, ez1 - 0.05), v3(x, 0.235, ec), v3(x, 0.262, pz)]);
      tip = muffler(b, v3(x, 0.26, pz + 0.01), v3(x + s * 0.03, 0.335, L.rearZ - 0.12), 0.051, 'pea', mm);
      b.add('castBlack', strut(v3(s * 0.122, 0.37, pz - 0.02), v3(x, 0.3, pz - 0.14), [0.005, 0.014]));
    });
    b.add('steel', cyl(v3(-0.14, 0.236, ec + 0.02), v3(0.14, 0.236, ec + 0.02), 0.014, 0.014, 14));
    return tip;
  }
  if (st.exhaust === 'high') {
    // Scrambler high-level twin silencers hugging the right side, with a drilled heat shield.
    const p = ports[0].p;
    const hx = -Math.max(cw + 0.055, 0.165);
    pipe([p, p.clone().add(v3(-0.02, -0.01, 0.055)), v3(-0.08, p.y - 0.07, front - 0.004), v3(hx + 0.005, 0.56, ez1 - 0.03), v3(hx, 0.545, ec), v3(hx, 0.565, pz + 0.05)], pr * 1.05);
    muffler(b, v3(hx, 0.545, pz + 0.07), v3(hx - 0.012, 0.64, L.rearZ + 0.02), 0.04, 'can', 'muffler');
    const tip = muffler(b, v3(hx, 0.625, pz + 0.05), v3(hx - 0.012, 0.725, L.rearZ + 0.04), 0.04, 'can', 'muffler');
    b.add('steel', rbox(0.05, 0.13, 0.05, 0.016, 2).translate(hx, 0.585, pz + 0.07));
    b.add('alu', sheet((u, v) => v3(hx - 0.03 - 0.014 * Math.sin(v * PI), lerp(0.518, 0.592, v) + u * 0.02, lerp(ez1 - 0.05, pz + 0.11, u)), 14, 8, v3(-1, 0, 0)));
    return tip;
  }
  const up = st.exhaust === 'upswept';
  const cx = up ? -0.09 : -0.045;
  const col = v3(cx, 0.212, ec + 0.0);
  ports.forEach(({ p }, i) => {
    const spread = ports.length > 1 ? (i - (ports.length - 1) / 2) * pr * 2.15 : 0;
    pipe([...drop(p, spread), v3(spread * 1.1 + cx * 0.5, 0.222, ez1 - 0.035), v3(cx + spread * 0.55, 0.212, ec + 0.03)]);
  });
  b.add('steel', strut(col.clone().add(v3(0, 0, 0.045)), col.clone().add(v3(0, 0, -0.055)), [pr * (ports.length > 1 ? 2.5 : 1.3), pr * 1.5], [pr * 1.3, pr * 1.3], { n: 2.4, segs: 18 }));
  if (st.exhaust === 'under') {
    b.add('steel', loft('z', [
      { p: ez0 - 0.02, cy: 0.222, w: 0.085, up: 0.036, dn: 0.034, n: 3 },
      { p: ec - 0.06, cy: 0.215, w: 0.1, up: 0.03, dn: 0.036, n: 3 },
      { p: ec - 0.01, cy: 0.212, w: 0.06, up: 0.028, n: 2.6 }
    ], { segs: 26, rings: 4, roundStart: 0.012 }));
    return muffler(b, v3(-0.085, 0.232, ez0 + 0.03), v3(-0.15, 0.285, pz - 0.13), 0.038, 'stub', 'muffler');
  }
  const mx = -Math.max(L.rearW / 2 + 0.075, 0.155);
  if (up) {
    pipe([col.clone().add(v3(0, 0, -0.05)), v3(-0.12, 0.225, ez0 + 0.02), v3(mx, 0.3, pz - 0.01), v3(mx, 0.42, pz - 0.08)], pr * 1.15, 'steel');
    return muffler(b, v3(mx, 0.405, pz - 0.07), v3(mx - 0.014, 0.6, pz - 0.38), 0.055, 'can', 'muffler');
  }
  pipe([col.clone().add(v3(0, 0, -0.05)), v3(-0.1, 0.222, ez0 + 0.0), v3(mx, 0.26, pz - 0.07)], pr * 1.15, 'steel');
  return muffler(b, v3(mx, 0.256, pz - 0.05), v3(mx - 0.014, bike.cls === 'cruiser' ? 0.32 : 0.385, bike.cls === 'cruiser' ? L.rearZ - 0.05 : pz - 0.4), 0.056, 'can', mm === 'chrome' ? 'chrome' : 'muffler');
}

/* ------------------------------------------------------------------------------------------------
 * Swingarm (pivot-local space) + shocks
 * ---------------------------------------------------------------------------------------------- */

function buildSwingarm(c: Ctx, b: Batch): void {
  const { L, st, pz, py } = c;
  const A = v3(0, L.rearR - py, L.rearZ - pz);
  const ax = L.rearW / 2 + 0.036;
  const thick = st.singleSided ? 1.35 : 1;
  const metal: BikeMatKey = st.classic || st.frame === 'trellis' ? 'castBlack' : 'alu';
  const arm = (): THREE.BufferGeometry =>
    st.classic
      ? sweep([v3(0.09, 0, 0), v3(ax, A.y * 0.4, A.z * 0.35), v3(ax, A.y, A.z - 0.03)], [[0.014, 0.022], [0.013, 0.021], [0.011, 0.02]], { n: 3.2, segs: 14, round: 0.008 })
      : sweep([v3(0.085, 0, 0), v3(ax - 0.004, A.y * 0.25 + 0.016, A.z * 0.36), v3(ax, A.y * 0.7 + 0.006, A.z * 0.72), v3(ax, A.y, A.z - 0.035)], [[0.017, 0.042], [0.015 * thick, 0.038], [0.012 * thick, 0.025], [0.01 * thick, 0.02]], { n: 3.4, segs: 16, round: 0.008 });
  if (st.singleSided) b.add(metal, arm());
  else b.pair(metal, arm());
  b.add(metal, cyl(v3(-0.1, 0, 0), v3(0.1, 0, 0), 0.03, 0.03, 20));
  b.add(metal, rbox(0.17, 0.05, 0.05, 0.014, 2).translate(0, A.y * 0.2 + 0.006, A.z * 0.17));
  b.pair('steel', cyl(v3(0.1, 0, 0), v3(0.137, 0, 0), 0.017, 0.016, 6));
  for (const s of st.singleSided ? [1] : [1, -1]) {
    b.add('steel', cyl(v3(s * (ax + 0.008), A.y, A.z), v3(s * (ax + 0.022), A.y, A.z), 0.016, 0.014, 6));
    b.add('gold', rbox(0.006, 0.03, 0.045, 0.003, 1).translate(s * (ax + 0.0115), A.y, A.z - 0.02));
  }
  // Rear caliper hangs off the arm.
  const discSide = st.drive === 'shaft' || st.singleSided ? 1 : -1;
  b.add('caliper', rbox(0.046, 0.04, 0.07, 0.009, 3).translate(0, 0.1, 0).rotateX(0.75).translate(discSide * 0.083, A.y, A.z));
  b.add('castBlack', strut(v3(discSide * (ax - 0.006), A.y + 0.01, A.z + 0.045), v3(discSide * 0.09, A.y + 0.07, A.z + 0.07), [0.006, 0.014]));

  const cx = chainX(c);
  if (st.drive === 'chain' || st.drive === 'belt') {
    const chain = st.drive === 'chain';
    const rf = chain ? 0.036 : 0.042;
    const rb = chain ? 0.102 : 0.11;
    const front = v3(cx, 0.0, 0.062);
    const run = (s: number): THREE.BufferGeometry => {
      const g = strut(v3(cx, front.y + s * rf, front.z), v3(cx, A.y + s * rb, A.z), chain ? [0.0075, 0.0075] : [0.011, 0.0035], undefined, { n: 5, segs: 12 });
      const uv = g.getAttribute('uv') as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getY(i), uv.getX(i) * 20);
      return g;
    };
    const k: BikeMatKey = chain ? 'chain' : 'rubber';
    b.add(k, run(1), run(-1));
    // Wrap around the rear of the sprocket.
    const wrap = new THREE.TorusGeometry(rb, chain ? 0.0075 : 0.005, 6, 26, PI).rotateZ(PI / 2).rotateY(-PI / 2);
    const uv = wrap.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * rb * PI);
    b.add(k, wrap.translate(cx, A.y, A.z));
    b.add('steel', cyl(v3(cx - 0.005, front.y, front.z), v3(cx + 0.005, front.y, front.z), rf, rf, 20));
    // Chain guard.
    b.add('satin', sheet((u, v) => v3(cx - 0.012 + v * 0.03, lerp(front.y + rf, A.y + rb, u) + 0.018 - v * v * 0.012, lerp(front.z - 0.1, A.z + 0.02, u)), 8, 4, v3(0, 1, 0)));
  } else if (st.drive === 'shaft') {
    // Guzzi's shaft tube and bevel box on the right.
    b.add('cast', sweep([v3(-0.1, 0.0, 0.03), v3(-ax - 0.004, A.y * 0.5, A.z * 0.5), v3(-ax, A.y, A.z + 0.07)], [[0.03, 0.034], [0.025, 0.028], [0.028, 0.032]], { segs: 18 }));
    b.add('cast', aim(lathe([[0.03, -0.045], [0.072, -0.03], [0.078, 0.005], [0.064, 0.026], [0.03, 0.034], [0, 0.035]], 32), v3(-ax + 0.01, A.y, A.z), v3(-1, 0, 0)));
  }
}

interface Shock {
  node: THREE.Group;
  top: THREE.Vector3;
  /** Lower eye in swingarm space. */
  low: THREE.Vector3;
  rest: number;
  spring: THREE.Group;
}

/* ------------------------------------------------------------------------------------------------
 * Live instrument cluster
 * ---------------------------------------------------------------------------------------------- */

const AMBER = '#ffae2b';

// Shared manifest of real dashboard photos placed in /dashes/<bikeId>.jpg
let dashManifestPromise: Promise<Record<string, { file: string }>> | null = null;
function loadDashManifest(): Promise<Record<string, { file: string }>> {
  if (!dashManifestPromise) {
    dashManifestPromise = fetch('./dashes/manifest.json')
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({}));
  }
  return dashManifestPromise;
}

class LiveDash {
  readonly texture: THREE.CanvasTexture;
  readonly material: THREE.MeshStandardMaterial;
  private readonly ctx: CanvasRenderingContext2D;
  private timer = 0;
  private signature = '';
  private photoImg: HTMLImageElement | null = null;
  private lastDrawArgs: [number, number, number, number, boolean] = [0, 0, 1, 10000, false];

  constructor(private readonly twin: boolean, private readonly electric: boolean, bikeId?: string) {
    const [canvas, ctx] = makeCanvas(512, 256);
    this.ctx = ctx;
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    this.texture.generateMipmaps = false;
    this.texture.minFilter = THREE.LinearFilter;
    this.material = new THREE.MeshStandardMaterial({
      color: '#000000', emissive: '#ffffff', emissiveMap: this.texture, emissiveIntensity: 1.12, roughness: 0.25
    });
    this.draw(0, 0, 1, 10000);

    if (bikeId && typeof Image !== 'undefined') {
      void loadDashManifest().then((manifest) => {
        const entry = manifest[bikeId];
        if (!entry?.file) return;
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          this.photoImg = img;
          this.signature = '';
          this.draw(...this.lastDrawArgs);
        };
        img.src = entry.file.startsWith('/') ? `.${entry.file}` : entry.file;
      });
    }
  }

  /** Throttled to ~20 Hz, and skipped when nothing visible changed (so a parked bike uploads nothing). */
  update(v: BikeVisualUpdate, dt: number): void {
    this.timer += dt;
    if (this.timer < 0.05) return;
    this.timer = 0;
    const kmh = Math.round(Math.abs(v.speedMs) * 3.6);
    const rpm = Math.round(v.rpm / 50) * 50;
    const sig = `${kmh}|${rpm}|${v.gear}|${v.headlightOn}`;
    if (sig === this.signature) return;
    this.signature = sig;
    this.draw(rpm, kmh, v.gear, v.redlineRpm || 10000, v.headlightOn);
  }

  private draw(rpm: number, kmh: number, gear: number, redline: number, lights = false): void {
    this.lastDrawArgs = [rpm, kmh, gear, redline, lights];
    const g = this.ctx;
    const f = clamp(rpm / redline, 0, 1.05);
    g.fillStyle = '#0b0c0e';
    g.fillRect(0, 0, 512, 256);
    const gearText = this.electric ? 'D' : gear <= 0 ? 'N' : String(gear);
    const mph = Math.round(kmh * 0.621371);
    const text = (s: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign = 'center'): void => {
      g.font = `700 ${size}px "Consolas", "SF Mono", monospace`;
      g.textAlign = align;
      g.textBaseline = 'middle';
      g.fillStyle = color;
      g.fillText(s, x, y);
    };

    // Real high-resolution motorcycle dashboard photo + crisp live digital HUD bar!
    if (this.photoImg && this.photoImg.naturalWidth > 0) {
      const iw = this.photoImg.naturalWidth;
      const ih = this.photoImg.naturalHeight;
      const targetAspect = 512 / 256;
      const srcAspect = iw / ih;
      let sx = 0, sy = 0, sw = iw, sh = ih;
      if (srcAspect > targetAspect) {
        sw = ih * targetAspect;
        sx = (iw - sw) * 0.5;
      } else {
        sh = iw / targetAspect;
        sy = (ih - sh) * 0.5;
      }
      g.drawImage(this.photoImg, sx, sy, sw, sh, 0, 0, 512, 256);

      // Subtle dark vignette at bottom for razor-sharp live RPM / Speed / Gear readout
      const grad = g.createLinearGradient(0, 178, 0, 256);
      grad.addColorStop(0, 'rgba(8, 10, 14, 0)');
      grad.addColorStop(0.42, 'rgba(8, 10, 14, 0.78)');
      grad.addColorStop(1, 'rgba(8, 10, 14, 0.94)');
      g.fillStyle = grad;
      g.fillRect(0, 178, 512, 78);

      // Live RPM bar across bottom edge
      const barW = 472;
      g.fillStyle = 'rgba(255,255,255,0.16)';
      g.fillRect(20, 196, barW, 8);
      g.fillStyle = f > 0.88 ? '#ff3b28' : AMBER;
      g.fillRect(20, 196, barW * clamp(f, 0, 1), 8);

      text(`${mph} MPH`, 24, 232, 32, '#fff5e0', 'left');
      text(`${Math.round(rpm).toLocaleString()} RPM`, 256, 232, 22, '#cfd6e0', 'center');
      text(`G${gearText}`, 488, 232, 32, f > 0.94 ? '#ff3b28' : AMBER, 'right');
      this.texture.needsUpdate = true;
      return;
    }
    if (this.twin) {
      const dial = (cx: number, frac: number, n: number, red: number, label: string, value: string): void => {
        const a0 = PI * 0.75;
        const sweepA = PI * 1.5;
        g.lineWidth = 7;
        g.strokeStyle = '#3a2a10';
        g.beginPath();
        g.arc(cx, 128, 104, a0, a0 + sweepA);
        g.stroke();
        g.strokeStyle = '#e03a24';
        g.beginPath();
        g.arc(cx, 128, 104, a0 + sweepA * red, a0 + sweepA);
        g.stroke();
        for (let i = 0; i <= n; i++) {
          const a = a0 + (sweepA * i) / n;
          g.lineWidth = i % 2 ? 2 : 4;
          g.strokeStyle = '#e9dcc0';
          g.beginPath();
          g.moveTo(cx + Math.cos(a) * 98, 128 + Math.sin(a) * 98);
          g.lineTo(cx + Math.cos(a) * (i % 2 ? 90 : 84), 128 + Math.sin(a) * (i % 2 ? 90 : 84));
          g.stroke();
        }
        text(value, cx, 168, 44, AMBER);
        text(label, cx, 204, 18, '#9a8a68');
        const a = a0 + sweepA * clamp(frac, 0, 1);
        g.lineWidth = 6;
        g.strokeStyle = '#ff6a1c';
        g.beginPath();
        g.moveTo(cx - Math.cos(a) * 16, 128 - Math.sin(a) * 16);
        g.lineTo(cx + Math.cos(a) * 88, 128 + Math.sin(a) * 88);
        g.stroke();
        g.fillStyle = '#2a2c30';
        g.beginPath();
        g.arc(cx, 128, 12, 0, 7);
        g.fill();
      };
      dial(128, kmh / 260, 13, 1, 'KM/H', String(kmh));
      dial(384, f, Math.max(6, Math.round(redline / 1000)), 0.88, this.electric ? 'kW' : 'RPM x1000', gearText);
      this.texture.needsUpdate = true;
      return;
    }
    // TFT: segmented tach arc across the top, big speed, boxed gear.
    const n = 36;
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const on = t <= f;
      const hot = t > 0.86;
      const h = 30 + 26 * t;
      g.fillStyle = on ? (hot ? '#ff3b28' : AMBER) : hot ? '#3a1512' : '#2c2413';
      g.fillRect(20 + i * 13.2, 74 - h, 10, h);
    }
    g.fillStyle = f > 0.96 && !this.electric ? '#ff3b28' : '#1b1d21';
    g.beginPath();
    g.roundRect(24, 98, 118, 134, 12);
    g.fill();
    text(gearText, 83, 158, 104, f > 0.96 && !this.electric ? '#0b0c0e' : AMBER);
    text(this.electric ? 'DRIVE' : 'GEAR', 83, 218, 17, '#9a8a68');
    text(String(kmh), 392, 150, 122, '#fff2d6', 'right');
    text('KM/H', 406, 122, 24, AMBER, 'left');
    text(`${mph} MPH`, 406, 160, 20, '#9a8a68', 'left');
    text(this.electric ? "TUCK 'N ROLL // EV" : `${(rpm / 1000).toFixed(1)} x1000 RPM`, 166, 226, 20, '#9a8a68', 'left');
    g.fillStyle = lights ? '#4aa3ff' : '#1d2733';
    g.beginPath();
    g.arc(480, 226, 8, 0, 7);
    g.fill();
  }

  dispose(): void {
    this.texture.dispose();
    this.material.dispose();
  }
}

/* ------------------------------------------------------------------------------------------------
 * Live rear-view mirrors
 * ---------------------------------------------------------------------------------------------- */

/** One low-resolution rear view shared by both mirrors. Allocates nothing on the GPU until first enabled. */
class RearView {
  /** 30 Hz, with slack so 60 / 120 Hz frame jitter still lands on every 2nd / 4th frame. */
  private static readonly INTERVAL_MS = 1000 / 30 - 3;
  private readonly camera: THREE.PerspectiveCamera;
  private target: THREE.WebGLRenderTarget | null = null;
  private material: THREE.MeshBasicMaterial | null = null;
  private live = false;
  private last = 0;

  constructor(parent: THREE.Object3D, L: BikeLayout, private readonly glass: THREE.Mesh[], private readonly chrome: THREE.Material) {
    // The near plane sits just behind the tail, so neither the bike nor its rider can block the view.
    // (Hiding the bike instead would also remove its headlight and recompile every lit shader.)
    const near = L.head.z - L.rearZ + L.rearR + 0.15;
    this.camera = new THREE.PerspectiveCamera(30, MIRROR_ASPECT, near, 450);
    this.camera.name = 'rearView';
    this.camera.position.set(0, L.grip.y + 0.13, L.head.z);
    this.camera.rotation.x = -0.04;
    parent.add(this.camera);
  }

  update(renderer: THREE.WebGLRenderer, scene: THREE.Scene, enabled: boolean): void {
    if (!enabled) {
      if (this.live) {
        this.live = false;
        for (const m of this.glass) m.material = this.chrome;
      }
      return;
    }
    const now = performance.now();
    if (this.live && now - this.last < RearView.INTERVAL_MS) return;
    this.last = now;
    if (!this.target || !this.material) {
      // Linear half-float: the image is tone mapped once, together with the rest of the frame.
      this.target = new THREE.WebGLRenderTarget(256, 256 / MIRROR_ASPECT, { type: THREE.HalfFloatType, samples: 4 });
      this.target.texture.name = 'rearView';
      this.material = new THREE.MeshBasicMaterial({ map: this.target.texture, color: '#e4eaee', fog: false });
    }
    this.render(renderer, scene, this.target);
    if (!this.live) {
      this.live = true;
      for (const m of this.glass) m.material = this.material;
    }
  }

  private render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, target: THREE.WebGLRenderTarget): void {
    const prevTarget = renderer.getRenderTarget();
    const { autoClear, shadowMap } = renderer;
    const { autoUpdate, needsUpdate } = shadowMap;
    const background = scene.background;
    renderer.autoClear = true;
    // Last frame's shadow maps are plenty at this size.
    shadowMap.autoUpdate = false;
    shadowMap.needsUpdate = false;
    // The sky dome lies beyond the far plane; the reflection map already holds the same sky.
    const sky = getBikeEnvMap();
    if (sky) scene.background = sky;
    // Sampling the target while drawing into it is illegal.
    for (const m of this.glass) m.visible = false;
    try {
      renderer.setRenderTarget(target);
      renderer.render(scene, this.camera);
    } finally {
      for (const m of this.glass) m.visible = true;
      scene.background = background;
      shadowMap.autoUpdate = autoUpdate;
      shadowMap.needsUpdate = needsUpdate;
      renderer.autoClear = autoClear;
      renderer.setRenderTarget(prevTarget);
    }
  }

  dispose(): void {
    for (const m of this.glass) m.material = this.chrome;
    this.live = false;
    this.target?.dispose();
    this.material?.dispose();
    this.target = this.material = null;
    this.camera.removeFromParent();
  }
}

/* ------------------------------------------------------------------------------------------------
 * Assembly
 * ---------------------------------------------------------------------------------------------- */

/** Tilt of the instrument panel, radians: local +Z of the panel points back and up at the visor. */
const DASH_TILT = 0.72;

/** Room for a chin-on-the-tank tuck, measured against the bodywork this bike was actually given. */
function tuckSpace(c: Ctx, dash: THREE.Vector3, dials: boolean): TuckSpace {
  const { L, st } = c;
  const H = L.head;
  // Highest point of the gauge bezel.
  const bezel = dash.y + (dials ? 0.0475 : 0.044) * Math.cos(DASH_TILT) + 0.007;
  const obstacles = [v3(0, bezel, dash.z - 0.03)];
  if (st.lamp === 'nose') obstacles.push(v3(0, H.y + 0.168, H.z - 0.005));
  if (st.fairing === 'fly') obstacles.push(v3(0, H.y + 0.15, H.z + 0.012));
  if (c.bike.cls === 'supermoto' || c.bike.cls === 'scrambler') obstacles.push(v3(0, H.y + 0.1, H.z - 0.014));
  const [slide, slideRise] = {
    sport: [0.16, -0.012], cafe: [0.15, -0.012], bench: [0.3, 0.012], moto: [0.26, -0.015], cruiser: [0.1, -0.006]
  }[st.seat];
  return {
    tankTop: c.tankTop, tankZ0: c.tankZ0, tankZ1: c.tankZ1, obstacles, slide, slideRise,
    // Clear of the bezel and the filler cap even with the near plane and braking dip taken off.
    eye: v3(0, Math.max(bezel + 0.05, c.tankTop + 0.14), Math.min(H.z - 0.245, L.grip.z - 0.15))
  };
}

export function buildMotorcycle3D(bike: BikeSpec, options: BuildMotorcycleOptions = {}): MotorcycleRig3D {
  return withDetail(options.isGhost || options.isAI ? 0.55 : 1, () => assemble(bike, options));
}

function assemble(bike: BikeSpec, options: BuildMotorcycleOptions): MotorcycleRig3D {
  const isGhost = options.isGhost ?? false;
  const lite = isGhost || (options.isAI ?? false);
  const L = computeBikeLayout(bike);
  const st = resolveStyle(bike);
  const matSet = createBikeMaterials(bike, { ...st.mats, isGhost, ghostColor: options.ghostColor });
  const batch = (): Batch => new PartBatch<BikeMatKey>(matSet.mats);
  const cockpit: Cockpit | null = lite ? null : { levers: [batch(), batch()], throttle: batch(), glass: [] };
  const c = makeContext(bike, L, st, lite ? 0.62 : 1, cockpit);
  const owned: THREE.BufferGeometry[] = [];
  const ownedMats: THREE.Material[] = [];
  const group = (name: string, parent: THREE.Object3D): THREE.Group => {
    const g = new THREE.Group();
    g.name = name;
    parent.add(g);
    return g;
  };
  const marker = (name: string, parent: THREE.Object3D, p: THREE.Vector3): THREE.Object3D => {
    const o = new THREE.Object3D();
    o.name = name;
    o.position.copy(p);
    parent.add(o);
    return o;
  };

  const root = new THREE.Group();
  root.name = `motorcycle:${bike.id}`;
  const bikeGroup = group('bikeGroup', root);
  const chassis = group('chassis', bikeGroup);

  // Steering: `steerBase` carries the rake, `steer` turns about its local Y (the steering axis).
  const steerBase = group('steerBase', chassis);
  steerBase.position.copy(L.head);
  steerBase.rotation.x = -L.rake;
  const steer = group('steer', steerBase);
  const forkLower = group('forkLower', steer);
  const frontWheel = group('frontWheel', forkLower);
  frontWheel.position.set(0, -L.forkLen, L.forkOffset);
  steerBase.updateMatrix();
  const toSteer = steerBase.matrix.clone().invert();

  const swing = group('swingarm', chassis);
  swing.position.set(0, c.py, c.pz);
  const rearWheel = group('rearWheel', swing);
  rearWheel.position.set(0, L.rearR - c.py, L.rearZ - c.pz);
  const swingLen = Math.hypot(L.rearR - c.py, L.rearZ - c.pz);

  const wf = batch();
  buildWheel(c, wf, false);
  wf.build(frontWheel, owned);
  const wr = batch();
  buildWheel(c, wr, true);
  wr.build(rearWheel, owned);
  const fl = batch();
  buildForkLower(c, fl);
  fl.build(forkLower, owned);
  const sw = batch();
  buildSwingarm(c, sw);
  sw.build(swing, owned);

  const body = batch();
  const steerLocal = batch();
  const steerWorld = batch();
  buildSteering(c, steerLocal, steerWorld);
  const lampPos = buildLampAndFairing(c, steerWorld, body);
  buildTank(c, body);
  const tailPos = buildSeatAndTail(c, body);
  buildFrame(c, body);
  const exhaustTip = buildExhaust(c, body, buildEngine(c, body));
  if (st.tank === 'slim') {
    // Supermoto beak: high front guard under the lower clamp, plus the front number board.
    const H = L.head;
    steerWorld.add('paint', sheet((u, v) => {
      const t = v * 2 - 1;
      const w = lerp(0.075, 0.05, smooth(0.35, 1, u)) * (0.75 + 0.25 * Math.sin(PI * clamp(u * 1.1, 0, 1)));
      if (st.mx) {
        // Motocross: longer, wider and kicked up at the nose, with a stiffening channel down the middle.
        const kick = 0.05 * u + 0.03 * smooth(0.7, 1, u);
        return v3(t * w * 1.16, H.y - 0.222 + kick - Math.pow(Math.abs(t), 2.4) * 0.034 - 0.006 * Math.exp(-t * t * 18), lerp(H.z - 0.07, H.z + 0.6, u));
      }
      return v3(t * w, H.y - 0.215 - 0.02 * Math.pow(u * 2 - 0.9, 2) - t * t * 0.03, lerp(H.z - 0.06, H.z + 0.52, u));
    }, 24, st.mx ? 18 : 12, v3(0, 1, 0)));
  }
  body.build(chassis, owned);
  steerLocal.build(steer, owned);
  steerWorld.build(steer, owned, toSteer);

  // --- Cockpit controls + mirrors (player bike) ----------------------------------------------------
  type Turn = (angle: number) => void;
  /** Hinges chassis-space parts on `steer`, turning about `axis` through `at`. */
  const hinge = (name: string, parts: Batch, at: THREE.Vector3, axis: THREE.Vector3): Turn => {
    const g = group(name, steer);
    g.position.copy(at).applyMatrix4(toSteer);
    const dir = axis.clone().transformDirection(toSteer);
    parts.build(g, owned, new THREE.Matrix4().makeTranslation(-g.position.x, -g.position.y, -g.position.z).multiply(toSteer));
    return (angle) => g.quaternion.setFromAxisAngle(dir, angle);
  };
  let turnThrottle: Turn | null = null;
  let pullClutch: Turn | null = null;
  let pullBrake: Turn | null = null;
  let rearView: RearView | null = null;
  if (cockpit) {
    const out = (s: number) => v3(L.barAxis.x * s, L.barAxis.y, L.barAxis.z);
    const at = (s: number) => v3(L.grip.x * s, L.grip.y, L.grip.z);
    const lever = (name: string, parts: Batch, s: number): Turn =>
      hinge(name, parts, at(s).addScaledVector(out(s), -0.102).add(v3(0, 0.004, 0.026)), FWD.clone().cross(out(s)).normalize());
    turnThrottle = hinge('throttleGrip', cockpit.throttle, at(-1), out(-1));
    pullClutch = lever('clutchLever', cockpit.levers[0], 1);
    pullBrake = lever('brakeLever', cockpit.levers[1], -1);
    const glass = cockpit.glass.map(({ geo, onBars }) => {
      if (onBars) geo.applyMatrix4(toSteer);
      owned.push(geo);
      const m = new THREE.Mesh(geo, matSet.mats.mirror);
      m.name = 'mirrorGlass';
      (onBars ? steer : chassis).add(m);
      return m;
    });
    if (glass.length) rearView = new RearView(chassis, L, glass, matSet.mats.mirror);
  }

  // --- Shocks -----------------------------------------------------------------------------------
  const shocks: Shock[] = [];
  const A = v3(0, L.rearR - c.py, L.rearZ - c.pz);
  const mounts: Array<[THREE.Vector3, THREE.Vector3]> = st.rear === 'twin'
    ? ([1, -1] as const).map((s) => [v3(s * 0.142, L.seatY - 0.085, L.rearZ + 0.19), v3(s * (L.rearW / 2 + 0.062), A.y + 0.026, A.z + 0.045)])
    : [[v3(st.frame === 'trellis' ? 0.05 : 0, Math.min(c.py + 0.3, L.seatY - 0.1), c.pz - 0.045), v3(st.frame === 'trellis' ? 0.05 : 0, A.y * 0.3 + 0.03, A.z * 0.3)]];
  for (const [top, low] of mounts) {
    const node = group('shock', chassis);
    node.position.copy(top);
    const rest = low.clone().add(swing.position).distanceTo(top);
    const spring = group('spring', node);
    const twin = st.rear === 'twin';
    const r = twin ? 0.026 : 0.034;
    // Modelled along local +Z (towards the lower eye) so `lookAt` can aim it.
    const sb = batch();
    sb.add('spring', coil(r, twin ? 0.0042 : 0.0062, rest * 0.66, twin ? 9 : 6.5).translate(0, rest * 0.16, 0).rotateX(PI / 2));
    sb.build(spring, owned);
    const bd = batch();
    bd.add('castBlack', cyl(v3(), v3(0, rest * 0.5, 0), r * 0.62, r * 0.62, 16).rotateX(PI / 2));
    bd.add(twin ? 'chrome' : 'gold', cyl(v3(0, rest * 0.1, 0), v3(0, rest * 0.155, 0), r * 1.16, r * 1.16, 22).rotateX(PI / 2));
    bd.add('steel', cyl(v3(-0.018, 0, 0), v3(0.018, 0, 0), 0.014, 0.014, 14));
    if (bike.perf.hp >= 60) bd.add('gold', cyl(v3(0, rest * 0.02, -r * 1.35), v3(0, rest * 0.36, -r * 1.35), r * 0.5, r * 0.5, 14).rotateX(PI / 2));
    bd.build(node, owned);
    const sl = batch();
    sl.add('steel', cyl(v3(0, rest * 0.3, 0), v3(0, rest, 0), r * 0.3, r * 0.3, 12).rotateX(PI / 2));
    sl.add('castBlack', cyl(v3(0, rest * 0.82, 0), v3(0, rest * 0.86, 0), r * 1.16, r * 1.1, 22).rotateX(PI / 2));
    sl.add('steel', cyl(v3(-0.016, rest, 0), v3(0.016, rest, 0), 0.013, 0.013, 14).applyMatrix4(new THREE.Matrix4().makeRotationX(PI / 2)));
    const lower = group('shockLower', node);
    sl.build(lower, owned);
    shocks.push({ node, top, low, rest, spring });
  }

  // --- Instruments ------------------------------------------------------------------------------
  const dials = st.classic || bike.id === 'ducati-900ss' || bike.id === 'honda-vfr750f';
  const fixedDash = st.lamp === 'nose';
  const padded = bike.cls === 'supermoto' || bike.cls === 'scrambler';
  const dashPos = v3(0, L.head.y + (fixedDash ? 0.052 : padded ? 0.125 : 0.07), L.head.z + (fixedDash ? 0.035 : 0.058));
  let dash: LiveDash | null = null;
  {
    const holder = group('dash', fixedDash ? chassis : steer);
    // Face the rider: local +Z of the panel points back and up at the visor.
    const M = new THREE.Matrix4().makeRotationY(PI).multiply(new THREE.Matrix4().makeRotationX(-DASH_TILT));
    M.premultiply(new THREE.Matrix4().makeTranslation(dashPos.x, dashPos.y, dashPos.z));
    if (!fixedDash) M.premultiply(toSteer);
    holder.applyMatrix4(M);
    const shell = batch();
    const faces: THREE.BufferGeometry[] = [];
    if (dials) {
      for (const s of [-1, 1]) {
        const x = s * 0.052;
        shell.add(st.classic ? 'chrome' : 'satin', lathe([[0.0, -0.05], [0.034, -0.048], [0.046, -0.02], [0.0475, 0.004], [0.044, 0.007], [0.043, 0.002]], 36).rotateX(PI / 2).translate(x, 0, 0));
        const disk = new THREE.CircleGeometry(0.0435, 40).translate(x, 0, 0.0005);
        const uv = disk.getAttribute('uv') as THREE.BufferAttribute;
        for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * 0.5 + (s > 0 ? 0.5 : 0));
        faces.push(disk);
      }
      shell.add('castBlack', rbox(0.14, 0.02, 0.02, 0.006, 2).translate(0, -0.02, -0.03));
    } else {
      shell.add('satin', rbox(0.152, 0.088, 0.018, 0.008, 3).translate(0, 0, -0.0098));
      shell.add('castBlack', rbox(0.1, 0.05, 0.02, 0.008, 2).translate(0, -0.01, -0.026));
      faces.push(new THREE.PlaneGeometry(0.138, 0.069));
    }
    shell.build(holder, owned);
    const faceGeo = merge(faces);
    if (isGhost) faceGeo.dispose();
    else {
      owned.push(faceGeo);
      let mat: THREE.Material;
      if (lite) {
        mat = new THREE.MeshStandardMaterial({ color: '#0b0c0e', roughness: 0.2 });
        ownedMats.push(mat);
      } else {
        dash = new LiveDash(dials, bike.perf.isElectric, bike.id);
        mat = dash.material;
      }
      holder.add(new THREE.Mesh(faceGeo, mat));
    }
  }

  // --- Lights -----------------------------------------------------------------------------------
  let spot: THREE.SpotLight | null = null;
  let headGlow: THREE.Sprite | null = null;
  let tailGlow: THREE.Sprite | null = null;
  if (!isGhost) {
    const sprite = (color: string, size: number, parent: THREE.Object3D, p: THREE.Vector3): THREE.Sprite => {
      const m = new THREE.SpriteMaterial({ map: bikeTextures.glow(), color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
      ownedMats.push(m);
      const s = new THREE.Sprite(m);
      s.scale.setScalar(size);
      s.position.copy(p);
      s.visible = false;
      parent.add(s);
      return s;
    };
    headGlow = sprite('#dfeaff', 0.62, fixedDash ? chassis : steer, lampPos.clone().add(v3(0, 0, 0.05)).applyMatrix4(fixedDash ? new THREE.Matrix4() : toSteer));
    tailGlow = sprite('#ff1426', 0.42, chassis, tailPos.clone().add(v3(0, 0, -0.03)));
    if (!lite) {
      // Stays in the scene at zero intensity when off: toggling light *count* would recompile every shader.
      spot = new THREE.SpotLight('#eaf1ff', 0, 75, 0.46, 0.65, 1.35);
      spot.castShadow = false;
      spot.position.copy(lampPos).add(v3(0, 0.02, 0.06));
      spot.target.position.copy(lampPos).add(v3(0, -0.95, 12));
      chassis.add(spot, spot.target);
    }
  }
  let headlightOn = false;
  const setHeadlight = (on: boolean): void => {
    if (on === headlightOn) return;
    headlightOn = on;
    matSet.setHeadlight(on);
    if (spot) spot.intensity = on ? 160 : 0;
    if (headGlow) headGlow.visible = on;
  };

  // --- Rider + anchors --------------------------------------------------------------------------
  const rider = createRider3D(bike, options.rider ?? DEFAULT_RIDER, {
    isGhost, ghostColor: options.ghostColor, layout: L, animatedHands: !lite, tuck: tuckSpace(c, dashPos, dials)
  });
  rider.group.visible = options.showRider ?? true;
  chassis.add(rider.group, rider.eyeAnchor);
  const chaseCameraTarget = marker('chaseCameraTarget', bikeGroup, v3(0, L.seatY + 0.16, L.seatZ + 0.14));
  const exhaustAnchor = marker('exhaustTip', chassis, exhaustTip);
  const rearContact = marker('rearContact', bikeGroup, v3(0, 0, L.rearZ));
  const pegs = [1, -1].map((s) => marker(s > 0 ? 'pegL' : 'pegR', chassis, v3(s * (L.peg.x + 0.055), L.peg.y, L.peg.z)));

  // --- Animation --------------------------------------------------------------------------------
  const crownR = (L.frontW + L.rearW) / 4;
  const eye = v3();
  const half = L.wheelbase / 2;

  function pose(frontC: number, rearC: number): void {
    const dF = clamp(frontC, 0, 1) * L.travelF;
    const dR = clamp(rearC, 0, 1) * L.travelR;
    forkLower.position.y = dF;
    const swingA = Math.asin(clamp(dR / swingLen, -0.9, 0.9));
    swing.rotation.x = swingA;
    // Wheels stay on the road: the sprung mass sinks and dives to absorb both strokes.
    const sinkF = dF * Math.cos(L.rake);
    const sinkR = Math.sin(swingA + Math.atan2(rearWheel.position.y, -rearWheel.position.z)) * swingLen - rearWheel.position.y;
    chassis.position.y = -(sinkF + sinkR) / 2;
    chassis.rotation.x = Math.atan2(sinkF - sinkR, L.wheelbase);
    for (const s of shocks) {
      eye.copy(s.low).applyAxisAngle(Xp, swingA).add(swing.position).sub(s.top);
      const len = eye.length();
      s.node.quaternion.setFromUnitVectors(FWD, eye.divideScalar(len));
      s.spring.scale.z = (len - s.rest * 0.3) / (s.rest * 0.7);
      s.node.children[s.node.children.length - 1].position.z = len - s.rest;
    }
  }

  const controls: CockpitControls = { throttle: 0, brake: 0, clutch: 0 };
  let heat = 0;
  let lastGear: number | null = null;
  let shiftPull = 0;

  function animateCockpit(v: BikeVisualUpdate, step: number): void {
    // Clutchless inputs still get a quick dab of the lever on every gear change.
    if (lastGear !== null && v.gear !== lastGear && !v.isElectric) shiftPull = 1;
    lastGear = v.gear;
    const pull = Math.max(v.clutch ?? 0, shiftPull > 0.35 ? 1 : 0);
    shiftPull = Math.max(0, shiftPull - step / 0.24);
    const follow = (from: number, to: number, rate: number) => lerp(from, clamp(to, 0, 1), 1 - Math.exp(-rate * step));
    controls.throttle = follow(controls.throttle, v.throttle, 18);
    controls.brake = follow(controls.brake, v.braking, 20);
    controls.clutch = follow(controls.clutch, pull, 24);
    turnThrottle?.(controls.throttle * THREE.MathUtils.degToRad(55));
    pullBrake?.(controls.brake * LEVER_THROW);
    pullClutch?.(controls.clutch * LEVER_THROW);
  }

  function update(v: BikeVisualUpdate, dt: number): void {
    const step = clamp(dt, 0, 0.1);
    const lean = v.leanAngle;
    bikeGroup.rotation.set(-v.pitch, 0, lean);
    // Roll on the tyre crowns rather than a knife-edge, so leaned tyres neither sink nor float.
    const rollY = crownR * (1 - Math.cos(lean));
    // `pitch` mixes road grade with wheelies/stoppies. Grades pivot about mid-wheelbase (where the
    // caller samples the road); genuine wheelies pivot about the tyre still on the ground.
    const lift = half * Math.sin(Math.abs(v.pitch)) * smooth(0.11, 0.26, Math.abs(v.pitch)) + L.rearR * (1 - Math.cos(v.pitch));
    bikeGroup.position.set(crownR * Math.sin(lean), rollY + lift, 0);
    rearContact.position.set(-crownR * Math.sin(lean), rollY, L.rearZ);

    steer.rotation.y = -v.steerVisualAngle;
    const spin = v.wheelSpinRad % (PI * 2);
    frontWheel.rotation.x = spin;
    rearWheel.rotation.x = spin;
    pose(v.frontCompression, v.rearCompression);

    setHeadlight(v.headlightOn);
    const braking = clamp(v.braking, 0, 1);
    matSet.setBrake(braking);
    if (tailGlow) {
      tailGlow.visible = braking > 0.05;
      tailGlow.material.opacity = 0.3 + 0.25 * braking;
    }
    // No visible glow until ~0.45, then a creep from dull cherry to orange.
    heat = lerp(heat, smooth(0.42, 1.02, v.exhaustTemp ?? 0), 1 - Math.exp(-2.5 * step));
    matSet.setHeaderGlow(heat);
    if (cockpit) animateCockpit(v, step);
    dash?.update(v, dt);
    rider.update(v, dt, cockpit ? controls : undefined);
  }
  pose(0, 0);

  return {
    root,
    bikeGroup,
    helmetCameraAnchor: rider.eyeAnchor,
    chaseCameraTarget,
    exhaustTipWorldPos: (out) => exhaustAnchor.getWorldPosition(out),
    rearContactWorldPos: (out) => rearContact.getWorldPosition(out),
    leftPegWorldPos: (out) => pegs[0].getWorldPosition(out),
    rightPegWorldPos: (out) => pegs[1].getWorldPosition(out),
    update,
    setRiderDimensions: (r) => rider.setRiderDimensions(r),
    setRiderVisible: (visible) => rider.setRiderVisible(visible),
    setRiderShown(shown) {
      rider.group.visible = shown;
    },
    setHeadlight,
    updateMirrors: (renderer, scene, enabled) => rearView?.update(renderer, scene, enabled),
    dispose() {
      root.removeFromParent();
      rearView?.dispose();
      rider.dispose();
      owned.forEach((g) => g.dispose());
      owned.length = 0;
      ownedMats.forEach((m) => m.dispose());
      dash?.dispose();
      spot?.dispose();
      matSet.dispose();
      root.clear();
    }
  };
}
