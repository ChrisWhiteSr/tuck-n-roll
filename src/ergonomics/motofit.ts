import type { BikeSpec, ComfortAssessment, RiderDimensions, RiderPose2D, Vec2 } from '../types';

export const DEFAULT_RIDER: RiderDimensions = {
  h: 182.88,      // 6'0"
  inseam: 81.28,  // 32"
  arm: 80
};

function vsub(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y };
}
function vlen(v: Vec2): number {
  return Math.hypot(v.x, v.y);
}
function angleAt(o: Vec2, a: Vec2, b: Vec2): number {
  const v1 = vsub(a, o);
  const v2 = vsub(b, o);
  const c = (v1.x * v2.x + v1.y * v2.y) / (vlen(v1) * vlen(v2) || 1);
  return (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI;
}

export interface ControlPointsMm {
  gripF: number;
  gripY: number;
  pegF: number;
  pegY: number;
}

/**
 * Reproduces MotoFit's exact footpeg and grip coordinates (mm relative to seat contact x=0, ground y=0)
 * from each bike's published/derived riding angles at 6'0" / 32" inseam.
 */
export function fitControlsMm(b: BikeSpec): ControlPointsMm {
  const [lean, hipA, kneeA] = b.ang;
  const rad = (d: number) => (d * Math.PI) / 180;
  const H = 1828.8;
  const leg = 812.8;
  const torso = 0.288 * H;
  const arm = (0.186 + 0.146) * H;
  const thigh = 0.51 * leg;
  const shank = 0.49 * leg;
  const hip = { x: 0, y: b.seat + 85 };
  const sh = { x: torso * Math.sin(rad(lean)), y: hip.y + torso * Math.cos(rad(lean)) };
  const reach = arm * (0.48 + (0.36 * 80) / 100);
  const gripF = sh.x + reach * Math.cos(rad(40));
  const gripY = sh.y - reach * Math.sin(rad(40));
  const d = Math.sqrt(thigh * thigh + shank * shank - 2 * thigh * shank * Math.cos(rad(kneeA)));
  const bend = Math.acos(Math.max(-1, Math.min(1, (thigh * thigh + d * d - shank * shank) / (2 * thigh * d))));
  const dir = rad(lean + hipA) + bend;
  const pegF = d * Math.sin(dir);
  const pegY = hip.y + d * Math.cos(dir) - 35;
  return { gripF, gripY, pegF, pegY };
}

/**
 * Computes MotoFit's Drillis & Contini 2-bone IK rider pose in mm.
 * x = forward from seat contact, y = height above ground.
 */
export function computeRiderPose(b: BikeSpec, r: RiderDimensions = DEFAULT_RIDER): RiderPose2D {
  const ctrl = fitControlsMm(b);
  const H = r.h * 10;
  const inseam = r.inseam * 10;
  const torso = 0.288 * H;
  const upper = 0.186 * H;
  const fore = 0.146 * H;
  const leg = inseam;
  const thigh = 0.51 * leg;
  const shank = 0.49 * leg;

  const hip: Vec2 = { x: 0, y: b.seat + 85 };
  const peg: Vec2 = { x: ctrl.pegF, y: ctrl.pegY };
  const ankle: Vec2 = { x: peg.x, y: peg.y + 35 };
  const grip: Vec2 = { x: ctrl.gripF, y: ctrl.gripY };
  const armBase = upper + fore;
  const target = armBase * (0.48 + (0.36 * r.arm) / 100);

  let bestLean = 18;
  let bestSh: Vec2 = { x: 0, y: hip.y + torso };
  let bestErr = Infinity;
  for (let a = -6; a <= 78; a += 0.5) {
    const rad = (a * Math.PI) / 180;
    const sh = { x: hip.x + torso * Math.sin(rad), y: hip.y + torso * Math.cos(rad) };
    const err = Math.abs(vlen(vsub(grip, sh)) - target);
    if (err < bestErr) {
      bestErr = err;
      bestLean = a;
      bestSh = sh;
    }
  }

  const dSG = vlen(vsub(grip, bestSh));
  const reachPct = Math.round((dSG / armBase) * 100);

  // Two-bone IK: Elbow
  const dE = Math.min(dSG, upper + fore - 1);
  const u = { x: (grip.x - bestSh.x) / (dSG || 1), y: (grip.y - bestSh.y) / (dSG || 1) };
  const aL = (upper * upper - fore * fore + dE * dE) / (2 * dE);
  const hE = Math.sqrt(Math.max(0, upper * upper - aL * aL));
  const base = { x: bestSh.x + u.x * aL, y: bestSh.y + u.y * aL };
  const e1 = { x: base.x - u.y * hE, y: base.y + u.x * hE };
  const e2 = { x: base.x + u.y * hE, y: base.y - u.x * hE };
  const elbow = e1.y < e2.y ? e1 : e2;
  const wrist = { x: bestSh.x + u.x * dE, y: bestSh.y + u.y * dE };

  // Two-bone IK: Knee
  const dHA = vlen(vsub(ankle, hip));
  const dK = Math.min(dHA, thigh + shank - 1);
  const uk = { x: (ankle.x - hip.x) / (dHA || 1), y: (ankle.y - hip.y) / (dHA || 1) };
  const aK = (thigh * thigh - shank * shank + dK * dK) / (2 * dK);
  const hK = Math.sqrt(Math.max(0, thigh * thigh - aK * aK));
  const kb = { x: hip.x + uk.x * aK, y: hip.y + uk.y * aK };
  const k1 = { x: kb.x - uk.y * hK, y: kb.y + uk.x * hK };
  const k2 = { x: kb.x + uk.y * hK, y: kb.y - uk.x * hK };
  const knee = k1.x > k2.x ? k1 : k2;
  const ankleAct = { x: hip.x + uk.x * dK, y: hip.y + uk.y * dK };

  const hipAngle = angleAt(hip, bestSh, knee);
  const kneeAngle = angleAt(knee, hip, ankleAct);
  const elbowAngle = angleAt(elbow, bestSh, wrist);

  const headDir = { x: Math.sin((bestLean * Math.PI) / 180), y: Math.cos((bestLean * Math.PI) / 180) };
  const head = { x: bestSh.x + headDir.x * 115, y: bestSh.y + headDir.y * 115 };
  const toe = { x: ankleAct.x + 150, y: ankleAct.y - 40 };

  const deficit = hip.y - (leg + 70);
  const ground: RiderPose2D['ground'] =
    deficit <= 15 ? 'flat' : deficit <= 30 ? 'ball' : deficit <= 95 ? 'toe' : 'none';

  return {
    hip,
    sh: bestSh,
    elbow,
    wrist: grip,
    knee,
    ankle: ankleAct,
    toe,
    head,
    peg,
    grip,
    lean: bestLean,
    reachPct,
    hipAngle,
    kneeAngle,
    elbowAngle,
    ground
  };
}

export function assessComfort(b: BikeSpec, r: RiderDimensions = DEFAULT_RIDER): ComfortAssessment {
  const p = computeRiderPose(b, r);
  const knee = p.kneeAngle;
  const hip = p.hipAngle;
  const lean = p.lean;
  const reach = p.reachPct;

  const pen = {
    knee: knee >= 80 ? 0 : knee >= 70 ? (80 - knee) / 10 : knee >= 60 ? 1 + ((70 - knee) / 10) * 1.5 : 2.5 + Math.min(2, ((60 - knee) / 10) * 2),
    hip: hip >= 75 ? 0 : hip >= 65 ? ((75 - hip) / 10) * 0.8 : hip >= 55 ? 0.8 + ((65 - hip) / 10) * 1.2 : 2 + Math.min(2, ((55 - hip) / 10) * 2),
    lean: lean <= 8 ? 0.3 : lean <= 20 ? 0 : lean <= 30 ? ((lean - 20) / 10) * 1.5 : lean <= 40 ? 1.5 + ((lean - 30) / 10) * 2 : 3.5 + ((lean - 40) / 10) * 2,
    reach: reach > 98 ? 0.6 + ((reach - 98) / 8) * 1.5 : reach >= 60 ? 0 : 0.6,
    ground: p.ground === 'flat' ? 0 : p.ground === 'ball' ? 1.2 : p.ground === 'toe' ? 2.4 : 3.5,
    weight: b.kg > 240 ? 1.0 : b.kg > 210 ? 0.5 : 0,
    wind: lean > 20 && b.wind === 'none' ? 0.5 : lean > 20 && b.wind === 'fairing' ? -0.5 : 0
  };

  const total = Object.values(pen).reduce((a, c) => a + c, 0);
  const score = Math.round(Math.max(0, Math.min(10, 10 - total)) * 10) / 10;

  let band: ComfortAssessment['band'];
  let bandColor: string;
  if (score >= 8) {
    band = 'Comfortable';
    bandColor = '#4cd695';
  } else if (score >= 6) {
    band = 'Manageable';
    bandColor = '#e6b84c';
  } else if (score >= 4) {
    band = 'Compromised';
    bandColor = '#e66c4c';
  } else {
    band = 'Uncomfortable';
    bandColor = '#e64c4c';
  }

  const items: Array<{ w: number; key: keyof typeof pen; text: string }> = [];
  const works: string[] = [];

  if (pen.knee > 0.25) items.push({ w: pen.knee, key: 'knee', text: `Knees bent to ${Math.round(knee)}°${knee >= 70 ? ', fine for canyon sprints, tightens on long hauls.' : ', tight sport tuck.'}` });
  if (pen.hip > 0.25) items.push({ w: pen.hip, key: 'hip', text: `Hip angle ${Math.round(hip)}° — ${hip >= 65 ? 'athletic crouch.' : 'aggressive race fold.'}` });
  if (pen.lean > 0.25) items.push({ w: pen.lean, key: 'lean', text: lean <= 8 ? `Upright ${Math.round(lean)}° torso posture.` : `${Math.round(lean)}° forward lean loads wrists at low speed.` });
  if (pen.reach > 0.25) items.push({ w: pen.reach, key: 'reach', text: reach > 98 ? `Arms at ${reach}% stretch.` : `Arms folded at ${reach}% reach.` });
  if (pen.ground > 0.25) items.push({ w: pen.ground, key: 'ground', text: p.ground === 'ball' ? 'Balls of feet touch down at stops.' : p.ground === 'toe' ? 'Tip-toe stance at stops.' : 'Tall seat — one-foot shift at stops.' });
  if (pen.weight > 0.25) items.push({ w: pen.weight, key: 'weight', text: `${b.kg} kg wet weight adds stability at speed.` });
  if (pen.wind > 0.25) items.push({ w: pen.wind, key: 'wind', text: `Unfaired chest blast at ${Math.round(lean)}° lean.` });

  if (pen.knee === 0) works.push(`open ${Math.round(knee)}° knee angle`);
  if (pen.hip === 0) works.push(`relaxed ${Math.round(hip)}° hip`);
  if (p.ground === 'flat') works.push('flat-foot ground reach');
  if (reach >= 65 && reach <= 95) works.push('natural bent elbows');
  if (lean >= 5 && lean <= 25) works.push(`balanced ${Math.round(lean)}° lean`);

  items.sort((a, c) => c.w - a.w);
  const top = items[0];

  const sentence =
    band === 'Comfortable'
      ? `Dialed ergonomics: ${works[0] ? works[0] : 'balanced rider triangle'}.`
      : top
      ? top.text
      : `Balanced track-and-street ergonomics on the ${b.name}.`;

  const adj: Record<keyof typeof pen, string> = {
    knee: 'Taller seat or lowered rearsets opens the knee angle.',
    hip: 'Bar risers open the hip and ease lower-back load.',
    lean: 'Higher clip-ons or windscreen reduces wrist load.',
    reach: reach > 98 ? 'Pull bars back to keep a slight elbow bend.' : 'Lower/flatter bar opens arm reach.',
    ground: 'Shaved saddle or lowering link improves ground reach.',
    weight: 'Low-speed balance rewards smooth clutch and rear brake.',
    wind: 'Add a flyscreen to deflect highway chest blast.'
  };

  return {
    pose: p,
    score,
    band,
    bandColor,
    sentence,
    reasons: items.slice(0, 3).map((x) => x.text),
    works,
    suggestion: top ? adj[top.key] : 'Spot-on fit right off the showroom floor.'
  };
}
