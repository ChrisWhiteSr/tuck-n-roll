/**
 * MOTOFIT // APEX — bike hard-point layout + the procedural armoured rider.
 *
 * CHASSIS SPACE (shared by rider and bike, metres)
 *   +Z forward, +Y up, +X = rider's LEFT, -X = rider's RIGHT. Origin: mid-wheelbase on the ground.
 *   MotoFit mm -> chassis:  z = layout.seatZ + x / 1000,   y = y / 1000.
 *
 * SIGN CONVENTIONS
 *   leanAngle / riderHangOff > 0  -> towards the rider's RIGHT (-X)
 *   steerVisualAngle        > 0  -> front wheel points RIGHT (-X), i.e. a NEGATIVE turn about the steering axis
 */
import * as THREE from 'three';
import type { BikeSpec, RiderDimensions } from '../types';
import type { BikeVisualUpdate } from '../interfaces';
import { computeRiderPose, DEFAULT_RIDER, fitControlsMm } from '../ergonomics/motofit';
import {
  PartBatch, clamp, createRiderMaterials, cyl, lathe, lerp, loft, mirrorX, rbox, sheet, smooth, tube, v3,
  type GhostOptions, type RiderMatKey
} from './BikeMaterials';

/* ------------------------------------------------------------------------------------------------
 * Layout: every hard point derived from the spec sheet + MotoFit control positions
 * ---------------------------------------------------------------------------------------------- */

export interface BikeLayout {
  wheelbase: number;
  frontZ: number;
  rearZ: number;
  frontR: number;
  rearR: number;
  frontW: number;
  rearW: number;
  seatY: number;
  seatZ: number;
  /** Steering-axis tilt from vertical, radians. */
  rake: number;
  /** Steering axis at upper triple-clamp height. */
  head: THREE.Vector3;
  /** Distance down the steering axis from `head` to the axle, and the axle's forward offset from it. */
  forkLen: number;
  forkOffset: number;
  /** Left-hand grip / peg centres; mirror X for the right. */
  grip: THREE.Vector3;
  peg: THREE.Vector3;
  /** Left-hand bar axis, pointing outboard. */
  barAxis: THREE.Vector3;
  travelF: number;
  travelR: number;
}

const RAKE_DEG: Record<BikeSpec['cls'], number> = {
  sport: 24, cafe: 25, naked: 25, scrambler: 26, cruiser: 30, electric: 25, supermoto: 24.5
};
/** How far the grips stand above the upper triple clamp. */
const BAR_RISE: Record<BikeSpec['cls'], number> = {
  sport: 0.03, cafe: 0.055, naked: 0.115, scrambler: 0.13, cruiser: 0.135, electric: 0.1, supermoto: 0.12
};
const GRIP_HALF: Record<BikeSpec['cls'], number> = {
  sport: 0.325, cafe: 0.335, naked: 0.365, scrambler: 0.395, cruiser: 0.37, electric: 0.36, supermoto: 0.39
};

/** [front radius, rear radius, front width, rear width] */
function tyreSizes(bike: BikeSpec): [number, number, number, number] {
  if (bike.perf.engineType === 'two-stroke') {
    // Motocross: tall skinny front, fat rear. 21/19 inch on the full-size bikes, 17/14 on the minis.
    return bike.wb < 1350 ? [0.29, 0.268, 0.078, 0.106] : [0.345, 0.332, 0.088, 0.128];
  }
  const big = bike.perf.hp >= 70;
  if (bike.id === 'maeving-rm2') return [0.335, 0.325, 0.085, 0.1];
  if (bike.cls === 'scrambler') return [0.342, 0.325, 0.112, big ? 0.178 : 0.145];
  if (bike.cls === 'cruiser') return [0.325, 0.315, 0.122, 0.155];
  if (bike.cls === 'supermoto') return [0.302, 0.312, 0.122, 0.162];
  const classic = bike.make === 'Moto Guzzi' || bike.make === 'Royal Enfield' || bike.id === 'triumph-bonneville' || bike.id === 'triumph-street-twin';
  if (classic) return [0.33, 0.322, 0.106, 0.145];
  return [0.3, bike.perf.hp >= 95 ? 0.32 : 0.314, 0.12, bike.perf.hp >= 95 ? 0.19 : big ? 0.178 : 0.152];
}

export function computeBikeLayout(bike: BikeSpec): BikeLayout {
  const c = fitControlsMm(bike);
  const [frontR, rearR, frontW, rearW] = tyreSizes(bike);
  const wheelbase = bike.wb / 1000;
  const frontZ = wheelbase / 2;
  const seatY = bike.seat / 1000;
  const gripY = c.gripY / 1000;
  const rake = THREE.MathUtils.degToRad(RAKE_DEG[bike.cls]);
  const headY = Math.max(seatY + 0.1, gripY - BAR_RISE[bike.cls]);
  const forkOffset = 0.036;
  const forkLen = (headY - frontR + forkOffset * Math.sin(rake)) / Math.cos(rake);
  const headZ = frontZ - forkLen * Math.sin(rake) - forkOffset * Math.cos(rake);
  // MotoFit fixes the rider triangle but not where it sits in the wheelbase: put the grips just behind
  // the triple clamp, then keep the saddle where a real one would be.
  const seatZ = clamp(headZ - 0.1 - c.gripF / 1000, -0.35, -0.13);
  const sweepBack = bike.cls === 'cruiser' ? 0.34 : bike.cls === 'sport' || bike.cls === 'cafe' ? 0.24 : 0.17;
  const droop = bike.cls === 'sport' || bike.cls === 'cafe' ? 0.16 : 0.05;
  // Long-travel motocrossers: stop the drawn stroke where the tyre would meet the high mudguard.
  const stroke = bike.perf.engineType === 'two-stroke' ? 0.175 : Infinity;
  return {
    wheelbase, frontZ, rearZ: -frontZ, frontR, rearR, frontW, rearW, seatY, seatZ, rake,
    head: v3(0, headY, headZ), forkLen, forkOffset,
    grip: v3(GRIP_HALF[bike.cls], gripY, seatZ + c.gripF / 1000),
    peg: v3(0.205, c.pegY / 1000, seatZ + c.pegF / 1000),
    barAxis: v3(1, -droop, -sweepBack).normalize(),
    travelF: Math.min(bike.sf / 1000, stroke),
    travelR: Math.min(bike.sr / 1000, stroke)
  };
}

/* ------------------------------------------------------------------------------------------------
 * Rider
 * ---------------------------------------------------------------------------------------------- */

/** Smoothed hand-control positions, 0..1, shared with the bike so gloves and levers move as one. */
export interface CockpitControls {
  throttle: number;
  brake: number;
  clutch: number;
}

/** What the bike leaves free for a full race tuck, chassis space. Measured from the finished bodywork. */
export interface TuckSpace {
  tankTop: number;
  tankZ0: number;
  tankZ1: number;
  /** Centre-line points the helmet must stay behind: gauge bezel, bar pad, windscreen lip. */
  obstacles: THREE.Vector3[];
  /** How far back along the saddle the rider can slide, and how much the saddle climbs on the way. */
  slide: number;
  slideRise: number;
  /** First-person eye when fully tucked: just over the gauges, behind the screen. */
  eye: THREE.Vector3;
}

export interface RiderRig {
  /** Parent this under the bike's sprung chassis group. */
  readonly group: THREE.Group;
  /**
   * First-person eye point; local +Z looks where the helmet looks. Valid even when the rider is hidden.
   * It follows the visor's motion (tuck, hang-off, braking) but sits lower and further back than the
   * anatomical eye: at true eye height the bars and dash are ~60 degrees below the horizon, outside
   * any sane vertical FOV. That puts it inside the jacket, hence the torso is hidden in first person.
   * As the rider tucks it travels to `TuckSpace.eye`, right behind the screen with the gauges filling the view.
   */
  readonly eyeAnchor: THREE.Object3D;
  /** `controls` defaults to the raw inputs in `visual`. */
  update(visual: BikeVisualUpdate, dt: number, controls?: CockpitControls): void;
  setRiderDimensions(rider: RiderDimensions): void;
  /** false = first person: hides helmet, neck and jacket torso (the eye sits inside it); arms, gloves and legs stay. */
  setRiderVisible(visible: boolean): void;
  dispose(): void;
}

/** Limb geometry is modelled once at MotoFit's reference rider and scaled per bone. */
const REF = { torso: 0.5267, upper: 0.3402, fore: 0.267, thigh: 0.4145, shank: 0.3983, H: 1.8288 };

/** Tuck inertia, 1/s. The helmet camera uses the same pair so eye and body move as one. */
export const TUCK_IN_RATE = 4.5;
export const TUCK_OUT_RATE = 5.5;

const PI = Math.PI;
const damp = (a: number, b: number, rate: number, dt: number): number => lerp(a, b, 1 - Math.exp(-rate * dt));

/** Helmet skin from azimuth (0 = forward, + = left) and elevation, radians. */
function helmetPoint(az: number, el: number, inflate = 0): THREE.Vector3 {
  const ce = Math.cos(el);
  const d = v3(Math.sin(az) * ce, Math.sin(el), Math.cos(az) * ce);
  const front = Math.max(0, d.z);
  const back = Math.max(0, -d.z);
  const low = smooth(0.05, -0.75, d.y);
  const jaw = 1 - 0.1 * low;
  const chin = 0.026 * front * front * smooth(0.02, -0.4, d.y);
  const spoiler = 0.022 * Math.pow(back, 3) * Math.exp(-Math.pow((d.y - 0.3) / 0.2, 2));
  return v3(
    d.x * (0.128 * jaw + inflate),
    Math.max(d.y * (0.139 + inflate), -0.122 - inflate),
    d.z * (0.15 + inflate) + chin - spoiler - 0.01
  );
}

function helmetPatch(az: [number, number], el: (u: number) => [number, number], inflate: number, nu: number, nv: number): THREE.BufferGeometry {
  return sheet((u, v) => {
    const [e0, e1] = el(u);
    return helmetPoint(lerp(az[0], az[1], u), lerp(e0, e1, v), inflate);
  }, nu, nv, v3(Math.sin((az[0] + az[1]) / 2), 0.2, Math.cos((az[0] + az[1]) / 2)));
}

type Batch = PartBatch<RiderMatKey>;

function buildHelmet(b: Batch): void {
  // The shell is a full wrap, so orient it by winding rather than by a single outward vector.
  const shell = sheet((u, v) => helmetPoint(-PI + u * 2 * PI, lerp(-1.12, PI / 2, v)), 44, 26, v3(0, 1, 0));
  b.add('helmet', shell);
  const A = 1.28;
  const brow = (u: number): number => 0.36 - 0.1 * Math.pow(Math.abs(u * 2 - 1), 2);
  const sill = (u: number): number => -0.2 + 0.12 * Math.pow(Math.abs(u * 2 - 1), 2);
  b.add('suitDark', helmetPatch([-A - 0.05, A + 0.05], (u) => [sill(u) - 0.045, brow(u) + 0.045], 0.0015, 26, 8));
  b.add('visor', helmetPatch([-A, A], (u) => [sill(u), brow(u)], 0.0045, 26, 8));
  for (const s of [1, -1]) {
    // Visor pivots, side swoosh, intakes and the rear winglet.
    const pv = helmetPoint(s * 1.4, 0.08, 0.002);
    b.add('suitDark', cyl(pv, pv.clone().add(v3(s * 0.006, 0, 0)), 0.02, 0.016, 16));
    b.add('helmetAccent', helmetPatch([s * 1.62, s * 2.75], (u) => [lerp(0.02, 0.24, u), lerp(0.22, 0.46, u)], 0.0016, 12, 4));
    b.add('helmetAccent', helmetPatch([s * 0.5, s * 2.3], (u) => [lerp(-0.62, -0.34, u), lerp(-0.5, -0.1, u) - 0.02], 0.0016, 16, 4));
    b.add('suitDark', helmetPatch([s * 0.16, s * 0.46], () => [0.62, 0.7], 0.004, 5, 3));
    b.add('suitDark', helmetPatch([s * 0.06, s * 0.42], (u) => [-0.5, -0.38 - 0.03 * u], 0.0035, 5, 3));
  }
  // Twin stripes running over the crown.
  for (const x of [-0.03, 0.03]) {
    b.add('helmetAccent', sheet((u, v) => {
      const t = lerp(0.47, PI - 0.5, u);
      const d = v3((x + (v - 0.5) * 0.028) / 0.13, Math.sin(t), Math.cos(t)).normalize();
      return helmetPoint(Math.atan2(d.x, d.z), Math.asin(d.y), 0.0018);
    }, 22, 2, v3(0, 1, 0)));
  }
  b.add('helmetAccent', loft('z', [
    { p: -0.2, cy: 0.05, w: 0.035, up: 0.003 },
    { p: -0.165, cy: 0.055, w: 0.075, up: 0.008 },
    { p: -0.1, cy: 0.075, w: 0.06, up: 0.01 }
  ], { segs: 14, rings: 3, roundStart: 0.004 }));
  b.add('suitDark', lathe([[0.075, -0.128], [0.098, -0.12], [0.1, -0.112]], 24));
}

function buildTorso(b: Batch): void {
  const keys = [
    { p: -0.05, cy: 0.0, w: 0.158, up: 0.105, dn: 0.11, n: 2.5 },
    { p: 0.1, cy: -0.014, w: 0.15, up: 0.108, dn: 0.098, n: 2.5 },
    { p: 0.25, cy: -0.032, w: 0.172, up: 0.122, dn: 0.108, n: 2.5 },
    { p: 0.39, cy: -0.03, w: 0.198, up: 0.118, dn: 0.11, n: 2.5 },
    { p: 0.475, cy: -0.014, w: 0.186, up: 0.088, dn: 0.096, n: 2.4 },
    { p: 0.53, cy: 0.004, w: 0.105, up: 0.064, dn: 0.07, n: 2.2 },
    { p: 0.56, cy: 0.012, w: 0.07, up: 0.056, dn: 0.058, n: 2 }
  ];
  b.add('suit', loft('y', keys, { segs: 36, rings: 4 }));
  // Chest and flank panels: conformal windows of the same loft.
  b.add('suitAccent', loft('y', keys, { arc: [52, 128], span: [0.42, 0.72], inflate: 0.003, segs: 14, rings: 4 }));
  b.pair('suitAccent', loft('y', keys, { arc: [-34, 8], span: [0.06, 0.66], inflate: 0.0025, segs: 8, rings: 4 }));
  b.add('armor', loft('y', keys, { arc: [66, 114], span: [0.5, 0.64], inflate: 0.008, segs: 10, rings: 4 }));
  // Aerodynamic speed hump + spine plates.
  const hump = [
    { p: 0.2, cy: -0.122, w: 0.03, up: 0.03, dn: 0.014 },
    { p: 0.32, cy: -0.13, w: 0.066, up: 0.05, dn: 0.044 },
    { p: 0.45, cy: -0.112, w: 0.082, up: 0.06, dn: 0.068 },
    { p: 0.55, cy: -0.07, w: 0.064, up: 0.05, dn: 0.066 },
    { p: 0.595, cy: -0.05, w: 0.03, up: 0.024, dn: 0.03 }
  ];
  b.add('suit', loft('y', hump, { segs: 22, rings: 4, roundEnd: 0.012 }));
  b.add('suitAccent', loft('y', hump, { arc: [235, 305], span: [0.25, 0.93], inflate: 0.0022, segs: 10, rings: 4 }));
  for (let i = 0; i < 4; i++) {
    b.add('armor', rbox(0.056 - i * 0.004, 0.032, 0.014, 0.006).translate(0, 0.04 + i * 0.042, -0.108 - i * 0.006));
  }
  b.add('suitDark', tube([v3(0, 0.03, 0.112), v3(0, 0.25, 0.095), v3(0, 0.4, 0.092), v3(0, 0.53, 0.073)], 0.004, { segs: 5 }));
  b.add('suitDark', loft('y', [{ p: 0.535, cy: 0.01, w: 0.076, up: 0.062, dn: 0.064 }, { p: 0.582, cy: 0.02, w: 0.072, up: 0.06, dn: 0.06 }], { segs: 22, rings: 2 }));
}

function buildPelvis(b: Batch): void {
  const keys = [
    { p: -0.07, cy: -0.004, w: 0.118, up: 0.082, dn: 0.1, n: 2.6 },
    { p: -0.03, cy: -0.006, w: 0.158, up: 0.1, dn: 0.126, n: 2.6 },
    { p: 0.04, cy: -0.004, w: 0.162, up: 0.106, dn: 0.122, n: 2.5 },
    { p: 0.11, cy: 0, w: 0.15, up: 0.102, dn: 0.104, n: 2.5 }
  ];
  b.add('suit', loft('y', keys, { segs: 30, rings: 4, roundStart: 0.016 }));
  b.add('suitDark', loft('y', keys, { arc: [215, 325], span: [0.08, 0.9], inflate: 0.0025, segs: 12, rings: 3 }));
}

/** Limb segments run from 0 to their length along +Y; +Z is the knee-cap / elbow-point side. */
function buildUpperArm(add: (k: RiderMatKey, g: THREE.BufferGeometry) => void): void {
  const L = REF.upper;
  const keys = [
    { p: 0, w: 0.068, up: 0.07 },
    { p: 0.1, w: 0.061, up: 0.062 },
    { p: 0.22, w: 0.054, up: 0.054 },
    { p: L, w: 0.046, up: 0.049 }
  ];
  add('suit', loft('y', keys, { segs: 20, rings: 4, roundStart: 0.055, roundEnd: 0.03 }));
  add('suitAccent', loft('y', keys, { arc: [-50, 60], span: [0.3, 0.8], inflate: 0.0025, segs: 8, rings: 4 }));
  // Floating shoulder cup.
  const cup = [
    { p: -0.055, cx: 0.012, w: 0.045, up: 0.045 },
    { p: -0.02, cx: 0.012, w: 0.072, up: 0.072 },
    { p: 0.05, cx: 0.01, w: 0.074, up: 0.072 },
    { p: 0.085, cx: 0.006, w: 0.066, up: 0.06 }
  ];
  add('armor', loft('y', cup, { arc: [-75, 75], segs: 12, rings: 3, inflate: 0.004 }));
}

function buildForearm(add: (k: RiderMatKey, g: THREE.BufferGeometry) => void): void {
  const L = REF.fore;
  const keys = [
    { p: 0, w: 0.046, up: 0.05 },
    { p: 0.07, w: 0.051, up: 0.05 },
    { p: 0.17, w: 0.041, up: 0.04 },
    { p: L - 0.01, w: 0.034, up: 0.032 }
  ];
  add('suit', loft('y', keys, { segs: 20, rings: 4, roundStart: 0.035, roundEnd: 0.01 }));
  add('suitAccent', loft('y', keys, { arc: [-40, 35], span: [0.18, 0.62], inflate: 0.0022, segs: 7, rings: 4 }));
  add('armor', loft('y', [
    { p: -0.035, w: 0.03, up: 0.04 },
    { p: 0, w: 0.045, up: 0.056 },
    { p: 0.06, w: 0.043, up: 0.054 },
    { p: 0.105, w: 0.028, up: 0.044 }
  ], { arc: [30, 150], segs: 10, rings: 3, inflate: 0.004 }));
  // Race gauntlet cuff.
  const cuff = [
    { p: 0.165, w: 0.051, up: 0.049 },
    { p: 0.21, w: 0.048, up: 0.045 },
    { p: L, w: 0.039, up: 0.035 }
  ];
  add('boot', loft('y', cuff, { segs: 20, rings: 3, roundEnd: 0.01 }));
  add('suitAccent', loft('y', cuff, { arc: [20, 160], span: [0.05, 0.6], inflate: 0.002, segs: 9, rings: 3 }));
}

/** Knuckle line of the glove: the two lever fingers hinge here. */
const KNUCKLE = v3(0, 0.026, 0.004);

/** Fingers `from`..`to` (0 = index, 3 = little) wrapped around the grip. */
function buildFingers(add: (k: RiderMatKey, g: THREE.BufferGeometry) => void, from: number, to: number): void {
  for (let i = from; i <= to; i++) {
    const x = -0.034 + i * 0.0225;
    add('boot', tube([
      v3(x, 0.028, 0.004), v3(x, 0.022, 0.029), v3(x, -0.006, 0.034), v3(x, -0.026, 0.016), v3(x, -0.027, -0.01)
    ], 0.0115 - (i === 3 ? 0.0015 : 0), { steps: 12, segs: 8 }));
    add('armor', rbox(0.017, 0.01, 0.022, 0.004).rotateX(0.5).translate(x, 0.041, 0.014));
  }
}

/** Left glove around a bar lying along X at the origin; wrist behind (-Z), knuckles on top. */
function buildGlove(add: (k: RiderMatKey, g: THREE.BufferGeometry) => void): void {
  add('boot', loft('z', [
    { p: -0.088, cy: 0.002, w: 0.031, up: 0.026 },
    { p: -0.05, cy: 0.012, w: 0.041, up: 0.022, dn: 0.024 },
    { p: -0.005, cy: 0.022, w: 0.046, up: 0.018, dn: 0.012 },
    { p: 0.016, cy: 0.022, w: 0.044, up: 0.015, dn: 0.01 }
  ], { segs: 18, rings: 3, roundStart: 0.016, roundEnd: 0.01 }));
  add('boot', tube([v3(-0.036, 0.008, -0.045), v3(-0.052, -0.008, -0.018), v3(-0.05, -0.026, 0.004), v3(-0.036, -0.032, 0.018)], 0.0125, { steps: 10, segs: 8 }));
  add('armor', rbox(0.052, 0.01, 0.034, 0.005).rotateX(-0.22).translate(0, 0.036, -0.03));
}

function buildThigh(add: (k: RiderMatKey, g: THREE.BufferGeometry) => void): void {
  const L = REF.thigh;
  const keys = [
    { p: 0, w: 0.083, up: 0.09 },
    { p: 0.12, w: 0.083, up: 0.088 },
    { p: 0.28, w: 0.07, up: 0.073 },
    { p: L, w: 0.056, up: 0.06 }
  ];
  add('suit', loft('y', keys, { segs: 24, rings: 4, roundStart: 0.07, roundEnd: 0.035 }));
  add('suitAccent', loft('y', keys, { arc: [-32, 30], span: [0.12, 0.86], inflate: 0.0025, segs: 8, rings: 5 }));
  add('suitDark', loft('y', keys, { arc: [140, 215], span: [0.3, 0.98], inflate: 0.002, segs: 8, rings: 4 }));
}

function buildShin(add: (k: RiderMatKey, g: THREE.BufferGeometry) => void): void {
  const L = REF.shank;
  const keys = [
    { p: 0, w: 0.056, up: 0.058 },
    { p: 0.09, cy: -0.008, w: 0.06, up: 0.056, dn: 0.066 },
    { p: 0.2, cy: -0.004, w: 0.049, up: 0.048, dn: 0.05 },
    { p: L, w: 0.04, up: 0.042 }
  ];
  add('suit', loft('y', keys, { segs: 22, rings: 4, roundStart: 0.045 }));
  // Knee cup, then the replaceable slider puck on its outboard face.
  add('armor', loft('y', [
    { p: -0.055, w: 0.04, up: 0.046 },
    { p: -0.01, w: 0.058, up: 0.066 },
    { p: 0.05, w: 0.057, up: 0.064 },
    { p: 0.12, w: 0.038, up: 0.05 }
  ], { arc: [25, 155], segs: 14, rings: 3, inflate: 0.005 }));
  add('slider', loft('z', [
    { p: -0.034, w: 0.006, up: 0.026 },
    { p: 0, w: 0.016, up: 0.04 },
    { p: 0.034, w: 0.006, up: 0.026 }
  ], { segs: 16, rings: 3, roundStart: 0.006, roundEnd: 0.006 }).rotateY(-0.5).translate(0.066, 0.022, 0.03));
  // Boot shaft with shin plate and buckle straps.
  const shaft = [
    { p: 0.15, cy: -0.004, w: 0.061, up: 0.058, dn: 0.064 },
    { p: 0.25, cy: -0.004, w: 0.054, up: 0.053, dn: 0.056 },
    { p: L, w: 0.045, up: 0.05, dn: 0.05 }
  ];
  add('boot', loft('y', shaft, { segs: 22, rings: 4, roundEnd: 0.02 }));
  add('suitAccent', loft('y', shaft, { arc: [55, 125], span: [0.04, 0.8], inflate: 0.005, segs: 9, rings: 5 }));
  add('armor', loft('y', shaft, { arc: [-40, 40], span: [0.28, 0.42], inflate: 0.005, segs: 8, rings: 5 }));
  add('armor', loft('y', shaft, { arc: [-40, 40], span: [0.62, 0.76], inflate: 0.005, segs: 8, rings: 5 }));
}

/** Foot from the ankle joint: sole bottom at y = -0.095, toes along +Z. */
function buildBoot(add: (k: RiderMatKey, g: THREE.BufferGeometry) => void): void {
  const keys = [
    { p: -0.075, cy: -0.048, w: 0.03, up: 0.03, dn: 0.034, n: 2.6 },
    { p: -0.045, cy: -0.04, w: 0.041, up: 0.05, dn: 0.044, n: 2.6 },
    { p: 0.02, cy: -0.042, w: 0.042, up: 0.048, dn: 0.042, n: 2.6 },
    { p: 0.09, cy: -0.055, w: 0.047, up: 0.027, dn: 0.029, n: 2.8 },
    { p: 0.16, cy: -0.062, w: 0.045, up: 0.018, dn: 0.022, n: 2.8 },
    { p: 0.19, cy: -0.064, w: 0.034, up: 0.013, dn: 0.018, n: 2.6 }
  ];
  add('boot', loft('z', keys, { segs: 22, rings: 4, roundStart: 0.012, roundEnd: 0.018 }));
  add('suitDark', loft('z', [
    { p: -0.078, cy: -0.087, w: 0.03, up: 0.008, n: 4 },
    { p: -0.03, cy: -0.087, w: 0.042, up: 0.009, n: 4 },
    { p: 0.09, cy: -0.087, w: 0.049, up: 0.008, n: 4 },
    { p: 0.195, cy: -0.084, w: 0.034, up: 0.007, n: 4 }
  ], { segs: 14, rings: 3, roundStart: 0.01, roundEnd: 0.014 }));
  add('suitAccent', loft('z', keys, { arc: [-20, 60], span: [0.5, 0.92], inflate: 0.0025, segs: 8, rings: 3 }));
  add('slider', rbox(0.01, 0.018, 0.05, 0.004).rotateY(0.18).translate(0.047, -0.062, 0.145));
  add('armor', rbox(0.012, 0.034, 0.034, 0.005).translate(0.043, -0.004, -0.004));
}

interface Side {
  s: 1 | -1;
  upper: THREE.Group;
  fore: THREE.Group;
  hand: THREE.Group;
  /** Index + middle finger, hinged at the knuckles. Null when they are baked into the glove. */
  lever: THREE.Group | null;
  thigh: THREE.Group;
  shin: THREE.Group;
  boot: THREE.Group;
}

export interface CreateRiderOptions extends GhostOptions {
  layout?: BikeLayout;
  /** Player bike: lever fingers are separate nodes that reach for the brake and clutch. */
  animatedHands?: boolean;
  tuck?: TuckSpace;
}

/** Generic tuck envelope for a rider built without its bike. */
function defaultTuckSpace(L: BikeLayout): TuckSpace {
  const dash = v3(0, L.head.y + 0.11, L.head.z + 0.02);
  return {
    tankTop: Math.min(L.seatY + 0.18, L.head.y + 0.03), tankZ0: L.seatZ + 0.135, tankZ1: L.head.z - 0.03,
    obstacles: [dash], slide: 0.14, slideRise: 0, eye: v3(0, dash.y + 0.05, L.head.z - 0.28)
  };
}

export function createRider3D(bike: BikeSpec, rider: RiderDimensions = DEFAULT_RIDER, options: CreateRiderOptions = {}): RiderRig {
  const layout = options.layout ?? computeBikeLayout(bike);
  const matSet = createRiderMaterials(bike, options);
  const owned: THREE.BufferGeometry[] = [];
  const group = new THREE.Group();
  group.name = 'rider';
  const eyeAnchor = new THREE.Object3D();
  eyeAnchor.name = 'riderEyes';

  const node = (name: string, fill: (b: Batch) => void, parent: THREE.Object3D = group): THREE.Group => {
    const g = new THREE.Group();
    g.name = name;
    const b: Batch = new PartBatch(matSet.mats);
    fill(b);
    b.build(g, owned);
    parent.add(g);
    return g;
  };
  const limb = (name: string, s: 1 | -1, fill: (add: (k: RiderMatKey, g: THREE.BufferGeometry) => void) => void, parent?: THREE.Object3D): THREE.Group =>
    node(`${name}${s > 0 ? 'L' : 'R'}`, (b) =>
      fill((k, g) => {
        if (s > 0) b.add(k, g);
        else {
          b.add(k, mirrorX(g));
          g.dispose();
        }
      }),
      parent
    );

  const head = node('head', buildHelmet);
  const neck = node('neck', (b) => b.add('suitDark', cyl(v3(0, -0.03, 0), v3(0, 1, 0), 0.06, 0.056, 18)));
  const torso = node('torso', buildTorso);
  const pelvis = node('pelvis', buildPelvis);
  const animatedHands = options.animatedHands ?? false;
  const sides = ([1, -1] as const).map((s): Side => {
    const hand = limb('glove', s, (add) => {
      buildGlove(add);
      buildFingers(add, animatedHands ? 2 : 0, 3);
    });
    let lever: THREE.Group | null = null;
    if (animatedHands) {
      lever = limb('leverFingers', s, (add) => buildFingers((k, g) => add(k, g.translate(-KNUCKLE.x, -KNUCKLE.y, -KNUCKLE.z)), 0, 1), hand);
      lever.position.copy(KNUCKLE);
    }
    return {
      s,
      upper: limb('upperArm', s, buildUpperArm),
      fore: limb('forearm', s, buildForearm),
      hand,
      lever,
      thigh: limb('thigh', s, buildThigh),
      shin: limb('shin', s, buildShin),
      boot: limb('boot', s, buildBoot)
    };
  });

  // --- Style: how this class of bike is ridden -------------------------------------------------
  const legOut = bike.cls === 'supermoto' || bike.cls === 'scrambler';
  const hang = { sport: 1, cafe: 0.85, naked: 0.8, electric: 0.8, cruiser: 0.4, scrambler: 0.5, supermoto: 0.5 }[bike.cls];
  /** How far the knees close on the tank in a tuck. Forward-set cruiser pegs push them up, so they splay instead. */
  const kneeIn = bike.cls === 'cruiser' ? -0.25 : 0.12;
  const space = options.tuck ?? defaultTuckSpace(layout);

  // --- Rider dimensions -------------------------------------------------------------------------
  let baseLean = 0;
  const len = { torso: 0, upper: 0, fore: 0, thigh: 0, shank: 0 };
  let scale = 1;
  function applyDimensions(r: RiderDimensions): void {
    const pose = computeRiderPose(bike, r);
    baseLean = THREE.MathUtils.degToRad(pose.lean);
    const H = r.h / 100;
    const leg = r.inseam / 100;
    len.torso = 0.288 * H;
    len.upper = 0.186 * H;
    len.fore = 0.146 * H;
    len.thigh = 0.51 * leg;
    len.shank = 0.49 * leg;
    scale = clamp(H / REF.H, 0.82, 1.18);
    solveTuck();
  }

  /** Full tuck for this rider on this bike: torso pitch, slide back along the saddle, and neck pitch. */
  const tucked = { lean: 0, slide: 0, neck: 0 };
  /** Height of the tank (or saddle) under the rider's chest, along the centre line. */
  function tankSurface(z: number): number {
    const t = (z - space.tankZ0) / (space.tankZ1 - space.tankZ0);
    return t > 1 ? space.tankTop - 0.05 : lerp(layout.seatY + 0.03, space.tankTop, smooth(-0.05, 0.5, t));
  }
  /**
   * Lays the chest as flat on the tank as the bodywork allows, chin on the filler cap. Searches from
   * horizontal upwards, sliding the hips back before giving up any flatness.
   */
  function solveTuck(): void {
    const chest = 0.088 * scale;
    const helmet = lerp(1, scale, 0.35);
    const neckLen = 0.2 * scale;
    for (let deg = 82; deg > 20; deg -= 0.5) {
      const lean = THREE.MathUtils.degToRad(deg);
      const sin = Math.sin(lean);
      const cos = Math.cos(lean);
      for (let slide = 0; slide <= space.slide + 1e-6; slide += 0.01) {
        const hipY = layout.seatY + 0.085 + (space.slideRise * slide) / (space.slide || 1);
        const hipZ = layout.seatZ - slide;
        let clear = true;
        for (const u of [0.5, 0.7, 0.85, 1]) {
          const d = len.torso * u;
          if (hipY + d * cos - chest * sin < tankSurface(hipZ + d * sin + chest * cos)) clear = false;
        }
        if (!clear) continue;
        const shY = hipY + len.torso * cos;
        const shZ = hipZ + len.torso * sin;
        // Chin on the tank, unless the bars stand so tall that the visor would end up behind the gauges.
        const chinY = Math.max(tankSurface(shZ + neckLen * 0.9) + 0.126 * helmet, space.eye.y - 0.035);
        const neck = Math.acos(clamp((chinY - shY) / neckLen, 0.06, 0.9));
        const headY = shY + neckLen * Math.cos(neck);
        const headZ = shZ + neckLen * Math.sin(neck) + 0.012;
        // The shell is ~15 cm in radius and bulges forward at the chin bar.
        if (space.obstacles.some((o) => o.z < headZ || Math.hypot(o.z - headZ - 0.006, o.y - headY) < 0.158 * helmet)) continue;
        tucked.lean = Math.max(lean, baseLean + 0.05);
        tucked.slide = slide;
        tucked.neck = neck;
        return;
      }
    }
    tucked.lean = baseLean + 0.2;
    tucked.slide = space.slide;
    tucked.neck = tucked.lean * 0.9;
  }
  applyDimensions(rider);

  // --- Per-frame scratch (no allocations in update) ---------------------------------------------
  const [hipC, shC, sh, hip, grip, wrist, mid, end, pole, t0, t1, t2, axis, neckBase, neckDir] = Array.from({ length: 15 }, () => v3());
  const qTorso = new THREE.Quaternion();
  const qPelvis = new THREE.Quaternion();
  const qa = new THREE.Quaternion();
  const m = new THREE.Matrix4();
  const X = v3(1, 0, 0);
  const Y = v3(0, 1, 0);
  const Z = v3(0, 0, 1);
  const visor = v3();
  const visorRest = v3();
  const visorTuck = v3();
  const cockpitEye = v3();
  const EYE_FOLLOW = v3(0.6, 0.36, 0.36);
  const steerAxis = v3(0, Math.cos(layout.rake), -Math.sin(layout.rake));

  const euler = (out: THREE.Quaternion, roll: number, yaw: number, pitch: number): THREE.Quaternion =>
    out.setFromAxisAngle(Z, roll).multiply(qa.setFromAxisAngle(Y, yaw)).multiply(qa.setFromAxisAngle(X, pitch));

  /** Two-bone IK. Over-long reaches stretch both bones slightly so hands/feet never leave the controls. */
  function solve(a: THREE.Vector3, target: THREE.Vector3, l1: number, l2: number, poleDir: THREE.Vector3): number {
    t0.subVectors(target, a);
    const d = Math.max(1e-4, t0.length());
    t0.divideScalar(d);
    const stretch = Math.max(1, d / ((l1 + l2) * 0.999));
    const a1 = l1 * stretch;
    const a2 = l2 * stretch;
    const dd = Math.max(d, Math.abs(a1 - a2) + 1e-3);
    const x = (a1 * a1 - a2 * a2 + dd * dd) / (2 * dd);
    const h = Math.sqrt(Math.max(0, a1 * a1 - x * x));
    t1.copy(poleDir).addScaledVector(t0, -poleDir.dot(t0)).normalize();
    mid.copy(a).addScaledVector(t0, x).addScaledVector(t1, h);
    end.copy(target);
    return stretch;
  }

  function placeBone(obj: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3, refLen: number, front: THREE.Vector3): void {
    t0.subVectors(b, a);
    const L = Math.max(1e-4, t0.length());
    t0.divideScalar(L);
    t2.copy(front).addScaledVector(t0, -front.dot(t0)).normalize();
    t1.crossVectors(t0, t2);
    m.makeBasis(t1, t0, t2);
    obj.quaternion.setFromRotationMatrix(m);
    obj.position.copy(a);
    obj.scale.set(scale, L / refLen, scale);
  }

  // --- Smoothed state ---------------------------------------------------------------------------
  let h = 0;
  let tuck = 0;
  let brake = 0;
  let clock = 0;
  const hands: CockpitControls = { throttle: 0, brake: 0, clutch: 0 };

  function pose(steer: number, lean: number): void {
    const H = h * hang;
    const aH = Math.abs(H);
    const breathe = Math.sin(clock * 1.7) * 0.0025;

    // Torso chain. Supermoto/scrambler riders stay on top and push the bike down beneath them.
    const theta = lerp(baseLean, tucked.lean, tuck) + (brake * 0.07 + aH * 0.1) * (1 - tuck);
    const roll = legOut ? -h * 0.3 : H * 0.27;
    const yaw = -H * 0.16;
    hipC.set(
      legOut ? h * 0.05 : -H * 0.115,
      layout.seatY + 0.085 - aH * 0.022 * (1 - 0.7 * tuck) + tuck * space.slideRise * (tucked.slide / (space.slide || 1)),
      layout.seatZ - tuck * tucked.slide - aH * 0.02 + brake * 0.02 * (1 - 0.8 * tuck)
    );
    euler(qTorso, roll, yaw, theta);
    euler(qPelvis, roll * 0.5, yaw, theta * 0.4);
    shC.set(0, len.torso + breathe, 0).applyQuaternion(qTorso).add(hipC);
    torso.position.copy(hipC);
    torso.quaternion.copy(qTorso);
    torso.scale.set(scale, len.torso / REF.torso, scale);
    pelvis.position.copy(hipC);
    pelvis.quaternion.copy(qPelvis);
    pelvis.scale.set(scale, 1, scale);

    // Neck straightens more than the spine; the helmet stays nearly level with the horizon.
    neckBase.set(0, -0.01, 0.012).applyQuaternion(qTorso).add(shC);
    const neckPitch = lerp(theta * 0.62, tucked.neck, tuck);
    neckDir.set(-Math.sin(roll * 0.7), Math.cos(neckPitch), Math.sin(neckPitch)).normalize();
    head.position.copy(neckBase).addScaledVector(neckDir, lerp(0.212, 0.2, tuck) * scale);
    euler(head.quaternion, -lean * 0.42 * (1 - 0.3 * tuck), clamp(-H * 0.34 - steer * 0.7, -0.6, 0.6), lerp(0.05, 0.02, tuck) + aH * 0.03 * (1 - tuck));
    head.scale.setScalar(lerp(1, scale, 0.35));
    placeBone(neck, neckBase, head.position, 1, Z);
    visor.set(0, 0.028, 0.105).applyQuaternion(head.quaternion).add(head.position);
    // Tuck carries the eye from the relaxed cockpit view to the screen; everything else is a share of the
    // visor's own motion, and a deep tuck never lets it sink into the gauges.
    t0.lerpVectors(visorRest, visorTuck, tuck);
    eyeAnchor.position.copy(visor).sub(t0).multiply(EYE_FOLLOW).add(t1.lerpVectors(cockpitEye, space.eye, tuck));
    eyeAnchor.position.y = Math.max(eyeAnchor.position.y, space.eye.y - 0.006);
    eyeAnchor.quaternion.copy(head.quaternion);

    for (const side of sides) {
      const s = side.s;
      // --- Arm: glove locked to the grip, which swings with the bars ---
      qa.setFromAxisAngle(steerAxis, -steer);
      grip.set(layout.grip.x * s, layout.grip.y, layout.grip.z).sub(layout.head).applyQuaternion(qa).add(layout.head);
      axis.set(layout.barAxis.x * s, layout.barAxis.y, layout.barAxis.z).applyQuaternion(qa);
      sh.set(s * 0.192 * scale, -0.045, -0.008).applyQuaternion(qTorso).add(shC);
      t2.subVectors(sh, grip).normalize();
      t2.y = Math.max(t2.y, 0.12) * 0.8;
      t2.addScaledVector(axis, -t2.dot(axis)).normalize();
      // Throttle hand: wrist carried slightly high when shut, rolled down and back as the grip opens.
      if (s < 0) t2.applyAxisAngle(axis, lerp(-0.1, 0.42, hands.throttle));
      wrist.copy(grip).addScaledVector(t2, 0.086);
      // Glove basis: X along the bar, +Z from wrist to grip, +Y over the knuckles.
      t0.copy(axis).multiplyScalar(s);
      t1.copy(t2).negate();
      m.makeBasis(t0, t2.crossVectors(t1, t0), t1);
      side.hand.quaternion.setFromRotationMatrix(m);
      side.hand.position.copy(grip);
      if (side.lever) {
        // Two fingers stretch over the lever at first touch, then curl back with it as it is squeezed.
        const pull = s < 0 ? hands.brake : hands.clutch;
        const reach = smooth(0, 0.14, pull);
        side.lever.rotation.x = reach * (0.24 * pull - 0.42);
        side.lever.scale.z = 1 + reach * (1.15 - 0.55 * pull);
      }
      // Attack position carries the elbows out; tucked, they drop in against the knees and bodywork.
      const elbowOut = lerp(legOut ? 1.25 : 0.75, 0.2, tuck);
      pole.set(s * elbowOut, lerp(legOut ? -0.5 : -0.75, -1, tuck), lerp(-0.35, -0.12, tuck));
      solve(sh, wrist, len.upper, len.fore, pole);
      placeBone(side.upper, sh, mid, REF.upper, pole);
      placeBone(side.fore, mid, end, REF.fore, pole);

      // --- Leg ---
      const inside = clamp(-s * H, 0, 1);
      const outside = clamp(s * H, 0, 1);
      hip.set(s * 0.09 * scale, -0.008, 0.012).applyQuaternion(qPelvis).add(hipC);
      t2.set(s * layout.peg.x, layout.peg.y + 0.112, layout.peg.z - 0.05);
      let bootPitch = 0.1 + tuck * 0.12;
      let bootYaw = s * (0.08 + inside * 0.4);
      pole.set(s * (0.26 - kneeIn * tuck + inside * 1.45 - outside * 0.1 * (1 - tuck)), 0.7 - inside * 0.15, 1 - inside * 0.35);
      if (legOut) {
        // True supermoto: boot off the peg, thrown forward and out, skimming the tarmac at any lean.
        const k = smooth(0.3, 0.85, clamp(-s * h, 0, 1));
        if (k > 0) {
          const legL = (len.thigh + len.shank) * 0.94;
          const into = clamp(-s * lean, 0, 1.05);
          const px = s * 0.5;
          grip.set(px, (0.15 + Math.abs(px) * Math.sin(into)) / Math.cos(into), layout.peg.z + 0.4);
          axis.subVectors(grip, hip);
          if (axis.length() > legL) grip.copy(hip).addScaledVector(axis.normalize(), legL);
          t2.lerp(grip, k);
          t2.y += Math.sin(k * PI) * 0.05;
          bootPitch = lerp(bootPitch, -0.25, k);
          bootYaw = lerp(bootYaw, s * 0.2, k);
          pole.lerp(axis.set(s * 0.55, 1, 0.45), k);
        }
      }
      end.copy(t2);
      grip.copy(t2);
      solve(hip, grip, len.thigh, len.shank, pole);
      placeBone(side.thigh, hip, mid, REF.thigh, pole);
      placeBone(side.shin, mid, end, REF.shank, pole);
      side.boot.position.copy(end);
      euler(side.boot.quaternion, 0, bootYaw, bootPitch);
    }
  }
  /** Re-bases the first-person eye on the current rider's relaxed posture. */
  function rebaseEye(): void {
    const keep = [h, tuck, brake];
    h = brake = 0;
    tuck = 1;
    pose(0, 0);
    visorTuck.copy(visor);
    tuck = 0;
    pose(0, 0);
    visorRest.copy(visor);
    // Off-road bars and their gauges stand taller, and so does whoever rides behind them.
    const tall = bike.cls === 'supermoto' || bike.cls === 'scrambler' ? 0.05 : 0;
    cockpitEye.set(0, layout.head.y + 0.35 + tall + (scale - 1) * 0.5, layout.head.z - 0.46);
    [h, tuck, brake] = keep;
    pose(0, 0);
  }
  rebaseEye();

  return {
    group,
    eyeAnchor,
    update(visual, dt, controls) {
      const step = clamp(dt, 0, 0.1);
      clock += step;
      h = damp(h, clamp(visual.riderHangOff, -1, 1), 7, step);
      // Ducking is a controlled drop of a heavy torso; sitting up gets help from the wind.
      const tuckTo = clamp(visual.tuckAmount, 0, 1);
      tuck = damp(tuck, tuckTo, tuckTo > tuck ? TUCK_IN_RATE : TUCK_OUT_RATE, step);
      brake = damp(brake, clamp(visual.braking, 0, 1), 6, step);
      hands.throttle = clamp(controls?.throttle ?? visual.throttle, 0, 1);
      hands.brake = clamp(controls?.brake ?? visual.braking, 0, 1);
      hands.clutch = clamp(controls?.clutch ?? visual.clutch ?? 0, 0, 1);
      pose(visual.steerVisualAngle, visual.leanAngle);
    },
    setRiderDimensions(r) {
      applyDimensions(r);
      rebaseEye();
    },
    setRiderVisible(visible) {
      head.visible = visible;
      neck.visible = visible;
      torso.visible = visible;
      for (const side of sides) side.upper.visible = visible;
    },
    dispose() {
      group.removeFromParent();
      owned.forEach((g) => g.dispose());
      owned.length = 0;
      matSet.dispose();
    }
  };
}
