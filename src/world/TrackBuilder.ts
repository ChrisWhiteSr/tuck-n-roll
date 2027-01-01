import * as THREE from 'three';
import type { TrackRuntime } from '../interfaces';
import type { TrackId, TrackPointSample, TrackQueryResult } from '../types';
import { getTrackDefinition, type TrackControlPoint, type TrackDefinition } from './TrackData';
import { CA84_REAL_DATA } from './ca84Data';

const SAMPLE_STEP_M = 2;
const QUERY_WINDOW = 60;
const CURB_WIDTH = 0.95;
const SHOULDER_WIDTH = 2.65;
const BARRIER_OFFSET = 3.25;

const _p = new THREE.Vector3();
const _t = new THREE.Vector3();
const _r = new THREE.Vector3();
const _n = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _mat = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3(1, 1, 1);
const _pos = new THREE.Vector3();
const _color = new THREE.Color();

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function wrapS(s: number, length: number): number {
  const m = s % length;
  return m < 0 ? m + length : m;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function hash2(x: number, z: number): number {
  const n = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

function makeCanvas(size: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  return { canvas, ctx };
}

function canvasTexture(canvas: HTMLCanvasElement, repeatX: number, repeatY: number, anisotropy: number): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = anisotropy;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function paintAsphalt(id: TrackId, wet: boolean): HTMLCanvasElement {
  const { canvas, ctx } = makeCanvas(1024);
  const base = wet ? 18 : id === 'alpenpass-gp' ? 42 : 36;
  ctx.fillStyle = `rgb(${base},${base + 2},${base + 4})`;
  ctx.fillRect(0, 0, 1024, 1024);

  const img = ctx.getImageData(0, 0, 1024, 1024);
  const data = img.data;
  for (let i = 0; i < data.length; i += 4) {
    const n = (Math.random() - 0.5) * (wet ? 18 : 28);
    data[i] = clamp(data[i] + n, 0, 255);
    data[i + 1] = clamp(data[i + 1] + n, 0, 255);
    data[i + 2] = clamp(data[i + 2] + n * 0.9, 0, 255);
  }
  ctx.putImageData(img, 0, 0);

  ctx.globalAlpha = 0.18;
  for (let i = 0; i < 1400; i++) {
    const x = Math.random() * 1024;
    const y = Math.random() * 1024;
    const r = 0.6 + Math.random() * 1.8;
    const g = 70 + Math.random() * 50;
    ctx.fillStyle = `rgb(${g},${g},${g + 4})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  ctx.strokeStyle = wet ? 'rgba(12,12,14,0.45)' : 'rgba(18,16,14,0.38)';
  ctx.lineWidth = 18;
  ctx.beginPath();
  ctx.moveTo(390, 0);
  ctx.bezierCurveTo(410, 260, 370, 520, 400, 1024);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(640, 0);
  ctx.bezierCurveTo(620, 280, 660, 540, 630, 1024);
  ctx.stroke();

  ctx.fillStyle = '#f4f1e8';
  ctx.fillRect(48, 0, 18, 1024);
  ctx.fillRect(958, 0, 18, 1024);

  if (id === 'ca-84') {
    ctx.fillStyle = '#f7f4ea';
    ctx.fillRect(28, 0, 26, 1024);
    ctx.fillRect(970, 0, 26, 1024);
    ctx.fillStyle = '#f0c93a';
    ctx.fillRect(486, 0, 12, 1024);
    ctx.fillRect(526, 0, 12, 1024);
  } else if (id === 'pacific-canyon') {
    ctx.fillStyle = '#e2c14a';
    ctx.fillRect(500, 0, 8, 1024);
    ctx.fillRect(516, 0, 8, 1024);
  } else if (id === 'neo-tokyo') {
    ctx.fillStyle = 'rgba(236,236,230,0.92)';
    for (let y = 0; y < 1024; y += 96) {
      ctx.fillRect(500, y, 14, 52);
    }
    ctx.fillStyle = 'rgba(80, 210, 255, 0.18)';
    ctx.fillRect(0, 0, 1024, 1024);
  } else {
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(500, 0, 10, 1024);
  }

  if (wet) {
    ctx.fillStyle = 'rgba(90, 140, 180, 0.08)';
    ctx.fillRect(0, 0, 1024, 1024);
  }
  return canvas;
}

function paintDirt(wet: boolean): HTMLCanvasElement {
  const { canvas, ctx } = makeCanvas(1024);
  ctx.fillStyle = wet ? '#3a2418' : '#8a4a2c';
  ctx.fillRect(0, 0, 1024, 1024);

  const img = ctx.getImageData(0, 0, 1024, 1024);
  const data = img.data;
  for (let i = 0; i < data.length; i += 4) {
    const n = (Math.random() - 0.5) * (wet ? 16 : 26);
    data[i] = clamp(data[i] + n * 1.15, 0, 255);
    data[i + 1] = clamp(data[i + 1] + n * 0.82, 0, 255);
    data[i + 2] = clamp(data[i + 2] + n * 0.55, 0, 255);
  }
  ctx.putImageData(img, 0, 0);

  ctx.globalAlpha = wet ? 0.28 : 0.2;
  for (let i = 0; i < 1800; i++) {
    const x = Math.random() * 1024;
    const y = Math.random() * 1024;
    const r = 0.5 + Math.random() * 1.6;
    ctx.fillStyle = wet ? `rgb(${48 + Math.random() * 22},${30 + Math.random() * 14},${18})` : `rgb(${120 + Math.random() * 40},${70 + Math.random() * 24},${40})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  const rut = (cx: number, width: number, dark: string) => {
    ctx.strokeStyle = dark;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(cx, 0);
    ctx.bezierCurveTo(cx + 18, 260, cx - 16, 540, cx + 8, 1024);
    ctx.stroke();
  };
  rut(392, wet ? 34 : 28, wet ? 'rgba(18,10,8,0.62)' : 'rgba(62,32,18,0.55)');
  rut(632, wet ? 34 : 28, wet ? 'rgba(18,10,8,0.62)' : 'rgba(62,32,18,0.55)');
  rut(512, wet ? 46 : 38, wet ? 'rgba(22,12,8,0.5)' : 'rgba(74,38,20,0.42)');

  ctx.globalAlpha = wet ? 0.35 : 0.28;
  for (let y = 0; y < 1024; y += 7) {
    for (const cx of [392, 512, 632]) {
      const wobble = Math.sin(y * 0.07) * 6;
      ctx.fillStyle = wet ? '#1a100c' : '#5a301c';
      ctx.beginPath();
      ctx.ellipse(cx + wobble + (Math.random() - 0.5) * 8, y, 3.2, 1.5, 0.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;

  const edge = ctx.createLinearGradient(0, 0, 1024, 0);
  if (wet) {
    edge.addColorStop(0, 'rgba(58,40,26,0.55)');
    edge.addColorStop(0.12, 'rgba(58,40,26,0)');
    edge.addColorStop(0.88, 'rgba(58,40,26,0)');
    edge.addColorStop(1, 'rgba(58,40,26,0.55)');
  } else {
    edge.addColorStop(0, 'rgba(168,112,68,0.5)');
    edge.addColorStop(0.12, 'rgba(168,112,68,0)');
    edge.addColorStop(0.88, 'rgba(168,112,68,0)');
    edge.addColorStop(1, 'rgba(168,112,68,0.5)');
  }
  ctx.fillStyle = edge;
  ctx.fillRect(0, 0, 1024, 1024);

  if (wet) {
    ctx.fillStyle = 'rgba(70, 48, 28, 0.16)';
    ctx.fillRect(0, 0, 1024, 1024);
    ctx.strokeStyle = 'rgba(90, 70, 48, 0.22)';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(392, 0);
    ctx.bezierCurveTo(410, 260, 376, 540, 400, 1024);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(632, 0);
    ctx.bezierCurveTo(614, 280, 650, 540, 624, 1024);
    ctx.stroke();
  }
  return canvas;
}

function paintWindows(): HTMLCanvasElement {
  const { canvas, ctx } = makeCanvas(256);
  ctx.fillStyle = '#070910';
  ctx.fillRect(0, 0, 256, 256);
  for (let y = 8; y < 248; y += 14) {
    for (let x = 8; x < 248; x += 12) {
      const lit = Math.random() > 0.38;
      if (!lit) {
        ctx.fillStyle = '#10141c';
      } else {
        const warm = Math.random() > 0.45;
        ctx.fillStyle = warm ? `rgba(255, 196, 92, ${0.55 + Math.random() * 0.45})` : `rgba(90, 230, 255, ${0.5 + Math.random() * 0.5})`;
      }
      ctx.fillRect(x, y, 7, 9);
    }
  }
  return canvas;
}

function paintSign(text: string, fg: string, bg: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 1024, 256);
  ctx.strokeStyle = fg;
  ctx.lineWidth = 10;
  ctx.strokeRect(12, 12, 1000, 232);
  ctx.fillStyle = fg;
  ctx.font = '700 92px Barlow Condensed, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 512, 136);
  return canvas;
}

function paintCurb(kind: 'gp' | 'street'): HTMLCanvasElement {
  const { canvas, ctx } = makeCanvas(256);
  const a = kind === 'gp' ? '#d32222' : '#e0a020';
  const b = kind === 'gp' ? '#f4f1ea' : '#2a2e33';
  for (let i = 0; i < 8; i++) {
    ctx.fillStyle = i % 2 === 0 ? a : b;
    ctx.fillRect(0, i * 32, 256, 32);
  }
  return canvas;
}

function interpolateAttr(
  points: TrackControlPoint[],
  t: number,
  key: 'bankDeg' | 'roadWidth',
  fallback: number,
  closed = true
): number {
  const n = points.length;
  if (n < 2) return fallback;
  const f = closed ? (((t % 1) + 1) % 1) * n : clamp(t, 0, 1) * (n - 1);
  const i = closed ? Math.floor(f) % n : Math.min(Math.floor(f), n - 2);
  const j = closed ? (i + 1) % n : i + 1;
  const u = f - Math.floor(f);
  const a = key === 'roadWidth' ? (points[i].roadWidth ?? fallback) : points[i].bankDeg;
  const b = key === 'roadWidth' ? (points[j].roadWidth ?? fallback) : points[j].bankDeg;
  return lerp(a, b, u);
}

function orthonormalize(sample: TrackPointSample): void {
  const tLen = Math.hypot(sample.tx, sample.ty, sample.tz) || 1;
  sample.tx /= tLen;
  sample.ty /= tLen;
  sample.tz /= tLen;
  const nLen = Math.hypot(sample.nx, sample.ny, sample.nz) || 1;
  sample.nx /= nLen;
  sample.ny /= nLen;
  sample.nz /= nLen;
  sample.rx = sample.ty * sample.nz - sample.tz * sample.ny;
  sample.ry = sample.tz * sample.nx - sample.tx * sample.nz;
  sample.rz = sample.tx * sample.ny - sample.ty * sample.nx;
  const rLen = Math.hypot(sample.rx, sample.ry, sample.rz) || 1;
  sample.rx /= rLen;
  sample.ry /= rLen;
  sample.rz /= rLen;
}

function buildFrames(
  curve: THREE.CatmullRomCurve3,
  def: TrackDefinition,
  totalLength: number,
  sampleStepM = SAMPLE_STEP_M
): { samples: TrackPointSample[]; step: number } {
  const closed = !def.isPointToPoint;
  const count = Math.max(64, Math.round(totalLength / sampleStepM));
  const step = totalLength / count;
  const samples: TrackPointSample[] = new Array(count);

  for (let i = 0; i < count; i++) {
    const s = i * step;
    const u = closed ? s / totalLength : clamp(s / totalLength, 0, 0.999999);
    curve.getPointAt(u, _p);
    curve.getTangentAt(u, _t).normalize();

    _r.crossVectors(_t, _up);
    if (_r.lengthSq() < 1e-8) _r.set(1, 0, 0);
    _r.normalize();
    _n.crossVectors(_r, _t).normalize();

    const authoredBank = closed
      ? interpolateAttr(def.points, curve.getUtoTmapping(u, u * totalLength), 'bankDeg', 0, true) * (Math.PI / 180)
      : 0;
    const roadWidth = closed
      ? interpolateAttr(def.points, curve.getUtoTmapping(u, u * totalLength), 'roadWidth', def.roadWidth, true)
      : def.roadWidth;

    samples[i] = {
      x: _p.x,
      y: _p.y,
      z: _p.z,
      tx: _t.x,
      ty: _t.y,
      tz: _t.z,
      rx: _r.x,
      ry: _r.y,
      rz: _r.z,
      nx: _n.x,
      ny: _n.y,
      nz: _n.z,
      bankRad: authoredBank,
      roadWidth,
      curvature: 0,
      s
    };
  }

  for (let i = 0; i < count; i++) {
    const prev = samples[closed ? (i - 2 + count) % count : Math.max(0, i - 2)];
    const next = samples[closed ? (i + 2) % count : Math.min(count - 1, i + 2)];
    const t1x = samples[i].x - prev.x;
    const t1z = samples[i].z - prev.z;
    const t2x = next.x - samples[i].x;
    const t2z = next.z - samples[i].z;
    const l1 = Math.hypot(t1x, t1z) || 1;
    const l2 = Math.hypot(t2x, t2z) || 1;
    const u1x = t1x / l1;
    const u1z = t1z / l1;
    const u2x = t2x / l2;
    const u2z = t2z / l2;
    const cross = u1x * u2z - u1z * u2x;
    const dot = clamp(u1x * u2x + u1z * u2z, -1, 1);
    const ang = Math.atan2(cross, dot);
    const ds = 0.5 * (Math.hypot(samples[i].x - prev.x, samples[i].z - prev.z) + Math.hypot(next.x - samples[i].x, next.z - samples[i].z));
    const signedK = ang / Math.max(ds, 1e-4);
    samples[i].curvature = signedK;

    const dirt = def.id === 'redwood-mx';
    const curvBank = dirt
      ? clamp(-signedK * 12.5, -0.4, 0.4)
      : clamp(-signedK * 9.5, -0.21, 0.21);
    const bank = lerp(samples[i].bankRad, curvBank, dirt ? 0.16 : 0.72);
    samples[i].bankRad = bank;

    _t.set(samples[i].tx, samples[i].ty, samples[i].tz);
    _r.crossVectors(_t, _up);
    if (_r.lengthSq() < 1e-8) _r.set(1, 0, 0);
    _r.normalize();
    _n.crossVectors(_r, _t).normalize();
    const cb = Math.cos(bank);
    const sb = Math.sin(bank);
    samples[i].nx = _n.x * cb - _r.x * sb;
    samples[i].ny = _n.y * cb - _r.y * sb;
    samples[i].nz = _n.z * cb - _r.z * sb;
    orthonormalize(samples[i]);
  }

  return { samples, step };
}

function copySample(src: TrackPointSample, s: number): TrackPointSample {
  return {
    x: src.x,
    y: src.y,
    z: src.z,
    tx: src.tx,
    ty: src.ty,
    tz: src.tz,
    rx: src.rx,
    ry: src.ry,
    rz: src.rz,
    nx: src.nx,
    ny: src.ny,
    nz: src.nz,
    bankRad: src.bankRad,
    roadWidth: src.roadWidth,
    curvature: src.curvature,
    s
  };
}

function lerpSample(a: TrackPointSample, b: TrackPointSample, t: number, s: number): TrackPointSample {
  const out: TrackPointSample = {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    z: lerp(a.z, b.z, t),
    tx: lerp(a.tx, b.tx, t),
    ty: lerp(a.ty, b.ty, t),
    tz: lerp(a.tz, b.tz, t),
    rx: lerp(a.rx, b.rx, t),
    ry: lerp(a.ry, b.ry, t),
    rz: lerp(a.rz, b.rz, t),
    nx: lerp(a.nx, b.nx, t),
    ny: lerp(a.ny, b.ny, t),
    nz: lerp(a.nz, b.nz, t),
    bankRad: lerp(a.bankRad, b.bankRad, t),
    roadWidth: lerp(a.roadWidth, b.roadWidth, t),
    curvature: lerp(a.curvature, b.curvature, t),
    s
  };
  orthonormalize(out);
  return out;
}

function roadPoint(sample: TrackPointSample, lateral: number, lift: number, out: THREE.Vector3): THREE.Vector3 {
  return out.set(
    sample.x + sample.rx * lateral + sample.nx * lift,
    sample.y + sample.ry * lateral + sample.ny * lift,
    sample.z + sample.rz * lateral + sample.nz * lift
  );
}

function buildRibbon(
  samples: TrackPointSample[],
  lat0: number | ((s: TrackPointSample) => number),
  lat1: number | ((s: TrackPointSample) => number),
  lift: number,
  vScale: number,
  closed = true,
  stepM = SAMPLE_STEP_M
): THREE.BufferGeometry {
  const n = samples.length;
  const rowCount = closed ? n + 1 : n;
  const positions = new Float32Array(rowCount * 2 * 3);
  const normals = new Float32Array(rowCount * 2 * 3);
  const uvs = new Float32Array(rowCount * 2 * 2);
  const indices: number[] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();

  for (let i = 0; i < rowCount; i++) {
    const sample = closed ? samples[i % n] : samples[i];
    const l0 = typeof lat0 === 'function' ? lat0(sample) : lat0;
    const l1 = typeof lat1 === 'function' ? lat1(sample) : lat1;
    roadPoint(sample, l0, lift, a);
    roadPoint(sample, l1, lift, b);
    const i0 = i * 2;
    positions[i0 * 3] = a.x;
    positions[i0 * 3 + 1] = a.y;
    positions[i0 * 3 + 2] = a.z;
    positions[(i0 + 1) * 3] = b.x;
    positions[(i0 + 1) * 3 + 1] = b.y;
    positions[(i0 + 1) * 3 + 2] = b.z;
    normals[i0 * 3] = sample.nx;
    normals[i0 * 3 + 1] = sample.ny;
    normals[i0 * 3 + 2] = sample.nz;
    normals[(i0 + 1) * 3] = sample.nx;
    normals[(i0 + 1) * 3 + 1] = sample.ny;
    normals[(i0 + 1) * 3 + 2] = sample.nz;
    const vEnd = closed && i === n ? (samples[n - 1].s + stepM) / vScale : sample.s / vScale;
    const v = (sample.s / vScale) + (closed && i === n ? samples[0].s / vScale + (samples[n - 1].s + stepM) / vScale - samples[0].s / vScale : 0);
    const vv = closed && i === n ? (samples[n - 1].s + (samples[1].s > 0 ? stepM : stepM)) / vScale : sample.s / vScale;
    uvs[i0 * 2] = 0;
    uvs[i0 * 2 + 1] = vEnd;
    uvs[(i0 + 1) * 2] = 1;
    uvs[(i0 + 1) * 2 + 1] = vEnd;
    void v;
    void vv;
    if (i < rowCount - 1) {
      const r0 = i * 2;
      indices.push(r0, r0 + 1, r0 + 2, r0 + 1, r0 + 3, r0 + 2);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

function setInstance(
  mesh: THREE.InstancedMesh,
  index: number,
  x: number,
  y: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  yaw: number
): void {
  _pos.set(x, y, z);
  _quat.setFromAxisAngle(_up, yaw);
  _scale.set(sx, sy, sz);
  _mat.compose(_pos, _quat, _scale);
  mesh.setMatrixAt(index, _mat);
}

function disposeObject(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mat = mesh.material;
    if (!mat) return;
    const mats = Array.isArray(mat) ? mat : [mat];
    for (const m of mats) {
      const std = m as THREE.MeshStandardMaterial;
      std.map?.dispose();
      std.emissiveMap?.dispose();
      std.normalMap?.dispose();
      std.roughnessMap?.dispose();
      std.metalnessMap?.dispose();
      std.aoMap?.dispose();
      m.dispose();
    }
  });
}

function addStartGantry(group: THREE.Group, sample: TrackPointSample, textures: THREE.Texture[]): void {
  const steel = new THREE.MeshStandardMaterial({ color: 0x8b929a, metalness: 0.82, roughness: 0.32 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x1a1d22, metalness: 0.4, roughness: 0.5 });
  const half = sample.roadWidth * 0.5 + 1.6;
  const left = roadPoint(sample, -half, 0, new THREE.Vector3());
  const right = roadPoint(sample, half, 0, new THREE.Vector3());

  const postGeo = new THREE.BoxGeometry(0.38, 7.4, 0.38);
  const postL = new THREE.Mesh(postGeo, steel);
  const postR = new THREE.Mesh(postGeo, steel);
  postL.position.set(left.x, left.y + 3.7, left.z);
  postR.position.set(right.x, right.y + 3.7, right.z);
  group.add(postL, postR);

  const beam = new THREE.Mesh(new THREE.BoxGeometry(half * 2 + 0.6, 0.42, 0.55), steel);
  beam.position.set(sample.x, sample.y + 7.15, sample.z);
  beam.quaternion.setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(
      new THREE.Vector3(sample.rx, sample.ry, sample.rz),
      new THREE.Vector3(sample.nx, sample.ny, sample.nz),
      new THREE.Vector3(sample.tx, sample.ty, sample.tz)
    )
  );
  group.add(beam);

  const signTex = canvasTexture(paintSign("TUCK 'N ROLL", '#f3d27a', '#12151b'), 1, 1, 8);
  textures.push(signTex);
  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(Math.min(10.5, sample.roadWidth * 0.78), 1.35),
    new THREE.MeshStandardMaterial({ map: signTex, emissive: 0x3a2a10, emissiveIntensity: 0.45, roughness: 0.4 })
  );
  sign.position.set(sample.x + sample.nx * 6.35, sample.y + sample.ny * 6.35, sample.z + sample.nz * 6.35);
  sign.quaternion.copy(beam.quaternion);
  group.add(sign);

  const podGeo = new THREE.SphereGeometry(0.16, 10, 10);
  for (let i = 0; i < 5; i++) {
    const lat = (i - 2) * 0.55;
    const pod = new THREE.Mesh(
      podGeo,
      new THREE.MeshStandardMaterial({
        color: 0x220808,
        emissive: i === 4 ? 0x22ff66 : 0xff2a2a,
        emissiveIntensity: 1.8,
        roughness: 0.3
      })
    );
    const p = roadPoint(sample, lat, 6.55, new THREE.Vector3());
    pod.position.copy(p);
    group.add(pod);
  }

  const checker = makeCanvas(256);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      checker.ctx.fillStyle = (x + y) % 2 === 0 ? '#f4f1ea' : '#141414';
      checker.ctx.fillRect(x * 32, y * 32, 32, 32);
    }
  }
  const checkTex = canvasTexture(checker.canvas, 1, 1, 8);
  textures.push(checkTex);
  const line = new THREE.Mesh(
    new THREE.PlaneGeometry(sample.roadWidth, 1.15),
    new THREE.MeshStandardMaterial({ map: checkTex, roughness: 0.55, metalness: 0.05 })
  );
  const lp = roadPoint(sample, 0, 0.03, new THREE.Vector3());
  line.position.copy(lp);
  line.quaternion.setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(
      new THREE.Vector3(sample.rx, sample.ry, sample.rz),
      new THREE.Vector3(sample.tx, sample.ty, sample.tz),
      new THREE.Vector3(sample.nx, sample.ny, sample.nz)
    )
  );
  group.add(line);
  void dark;
}

function buildPacificScenery(
  group: THREE.Group,
  samples: TrackPointSample[],
  textures: THREE.Texture[]
): void {
  const oceanMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uDeep: { value: new THREE.Color('#0b3a52') },
      uShallow: { value: new THREE.Color('#1f7f8c') },
      uSun: { value: new THREE.Color('#ffb15a') }
    },
    vertexShader: `
      uniform float uTime;
      varying vec2 vUv;
      varying float vWave;
      void main() {
        vUv = uv;
        vec3 p = position;
        float w = sin(p.x * 0.035 + uTime * 0.7) * 0.35 + cos(p.y * 0.028 + uTime * 0.55) * 0.28;
        p.z += w;
        vWave = w;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uDeep;
      uniform vec3 uShallow;
      uniform vec3 uSun;
      uniform float uTime;
      varying vec2 vUv;
      varying float vWave;
      void main() {
        float fres = pow(1.0 - abs(vWave) * 0.4, 2.0);
        vec3 col = mix(uDeep, uShallow, vUv.y * 0.65 + 0.2);
        col += uSun * (0.08 + 0.12 * sin(vUv.x * 40.0 + uTime));
        col += vec3(0.25, 0.32, 0.28) * fres * 0.15;
        gl_FragColor = vec4(col, 1.0);
      }
    `
  });
  const ocean = new THREE.Mesh(new THREE.PlaneGeometry(2800, 2800, 80, 80), oceanMat);
  ocean.rotation.x = -Math.PI / 2;
  ocean.position.set(-980, 3.5, 40);
  ocean.onBeforeRender = () => {
    oceanMat.uniforms.uTime.value = performance.now() * 0.001;
  };
  group.add(ocean);

  const cliffGeo = new THREE.IcosahedronGeometry(1, 2);
  {
    const pos = cliffGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i), vy = pos.getY(i), vz = pos.getZ(i);
      const n = 0.78 + 0.34 * Math.sin(vx * 3.7 + vz * 2.9) * Math.cos(vy * 4.1) + 0.16 * Math.sin(vx * 8.3 - vy * 5.2);
      pos.setXYZ(i, vx * n, vy * (vy > 0 ? 1.15 : 0.75) * n, vz * n);
    }
    cliffGeo.computeVertexNormals();
  }
  const cliffMat = new THREE.MeshStandardMaterial({ color: 0x8a5a3a, roughness: 0.92, metalness: 0.04, flatShading: true });
  const cliffCount = 220;
  const cliffs = new THREE.InstancedMesh(cliffGeo, cliffMat, cliffCount);
  cliffs.castShadow = true;
  cliffs.receiveShadow = true;
  let ci = 0;
  for (let i = 0; i < samples.length && ci < cliffCount; i += 8) {
    const s = samples[i];
    const side = s.x < 40 ? -1 : 1;
    const dist = side < 0 ? 18 + hash2(s.x, s.z) * 16 : 16 + hash2(s.z, s.x) * 22;
    const x = s.x + s.rx * side * dist;
    const z = s.z + s.rz * side * dist;
    const h = side < 0 ? 10 + hash2(x, z) * 18 : 8 + hash2(z, x) * 22;
    setInstance(cliffs, ci, x, s.y - h * 0.35, z, 7 + hash2(x, z) * 8, h, 7 + hash2(z, x) * 7, hash2(x, z) * Math.PI);
    _color.setHSL(0.06, 0.38, 0.28 + hash2(x, z) * 0.12);
    cliffs.setColorAt(ci, _color);
    ci++;
  }
  cliffs.count = ci;
  cliffs.instanceMatrix.needsUpdate = true;
  if (cliffs.instanceColor) cliffs.instanceColor.needsUpdate = true;
  group.add(cliffs);

  const trunkGeo = new THREE.CylinderGeometry(0.18, 0.28, 3.4, 6);
  const crownGeo = new THREE.ConeGeometry(1.7, 5.4, 7);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4a3424, roughness: 0.9 });
  const crownMat = new THREE.MeshStandardMaterial({ color: 0x1f4a32, roughness: 0.78 });
  const treeCount = 280;
  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCount);
  const crowns = new THREE.InstancedMesh(crownGeo, crownMat, treeCount);
  trunks.castShadow = true;
  crowns.castShadow = true;
  let ti = 0;
  for (let i = 0; i < samples.length && ti < treeCount; i += 6) {
    const s = samples[i];
    if (s.x < -180) continue;
    const side = hash2(s.s, 2.2) > 0.5 ? 1 : -1;
    const dist = 14 + hash2(s.x, s.s) * 28;
    const x = s.x + s.rx * side * dist;
    const z = s.z + s.rz * side * dist;
    const sc = 0.85 + hash2(z, x) * 0.7;
    setInstance(trunks, ti, x, s.y + 1.5 * sc, z, sc, sc, sc, 0);
    setInstance(crowns, ti, x, s.y + 5.1 * sc, z, sc, sc, sc, hash2(x, z) * 3);
    ti++;
  }
  trunks.count = ti;
  crowns.count = ti;
  trunks.instanceMatrix.needsUpdate = true;
  crowns.instanceMatrix.needsUpdate = true;
  group.add(trunks, crowns);

  const rockGeo = new THREE.IcosahedronGeometry(1, 0);
  const rockMat = new THREE.MeshStandardMaterial({ color: 0xa24a32, roughness: 0.88 });
  const rocks = new THREE.InstancedMesh(rockGeo, rockMat, 90);
  let ri = 0;
  for (let i = 0; i < samples.length && ri < 90; i += 18) {
    const s = samples[i];
    const side = s.x > 200 ? 1 : -1;
    const x = s.x + s.rx * side * (12 + hash2(s.s, 9) * 10);
    const z = s.z + s.rz * side * (12 + hash2(s.s, 9) * 10);
    const sc = 1.2 + hash2(x, z) * 2.4;
    setInstance(rocks, ri, x, s.y + sc * 0.3, z, sc, sc * 0.8, sc, hash2(z, x) * 4);
    ri++;
  }
  rocks.count = ri;
  rocks.instanceMatrix.needsUpdate = true;
  group.add(rocks);

  const postMat = new THREE.MeshStandardMaterial({ color: 0x6b4a2a, roughness: 0.8 });
  const markerGeo = new THREE.BoxGeometry(0.12, 1.1, 0.12);
  for (let i = 0; i < samples.length; i += 80) {
    const s = samples[i];
    const p = roadPoint(s, s.roadWidth * 0.5 + 2.6, 0.55, new THREE.Vector3());
    const post = new THREE.Mesh(markerGeo, postMat);
    post.position.copy(p);
    group.add(post);
  }

  const towerMat = new THREE.MeshStandardMaterial({ color: 0xb9c0c6, metalness: 0.55, roughness: 0.4 });
  const cableMat = new THREE.MeshStandardMaterial({ color: 0xd8dde2, metalness: 0.7, roughness: 0.28 });
  const bridgeSamples = samples.filter((s) => {
    const u = s.s / samples[samples.length - 1].s;
    return u >= 0.78 && u <= 0.88;
  });
  if (bridgeSamples.length > 4) {
    const a = bridgeSamples[2];
    const b = bridgeSamples[bridgeSamples.length - 3];
    for (const s of [a, b]) {
      for (const lat of [-s.roadWidth * 0.5 - 1.4, s.roadWidth * 0.5 + 1.4]) {
        const base = roadPoint(s, lat, 0, new THREE.Vector3());
        const tower = new THREE.Mesh(new THREE.BoxGeometry(1.1, 22, 1.1), towerMat);
        tower.position.set(base.x, base.y + 8, base.z);
        tower.castShadow = true;
        group.add(tower);
      }
    }
    const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 1, 6), cableMat);
    const mid = bridgeSamples[Math.floor(bridgeSamples.length / 2)];
    cable.position.set(mid.x, mid.y + 12, mid.z);
    cable.scale.set(1, 40, 1);
    cable.quaternion.setFromUnitVectors(_up, new THREE.Vector3(mid.tx, mid.ty, mid.tz));
    group.add(cable);
  }
  void textures;
}

function buildAlpenScenery(group: THREE.Group, samples: TrackPointSample[], textures: THREE.Texture[]): void {
  const meadow = new THREE.Mesh(
    new THREE.CircleGeometry(1600, 48),
    new THREE.MeshStandardMaterial({ color: 0x4f7a3c, roughness: 0.95 })
  );
  meadow.rotation.x = -Math.PI / 2;
  meadow.position.set(20, 800, 20);
  meadow.receiveShadow = true;
  group.add(meadow);

  const makeCraggyPeak = (radTop: number) => {
    const g = new THREE.ConeGeometry(1, 1, 14, 5);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i), vy = pos.getY(i), vz = pos.getZ(i);
      const hNorm = clamp(vy + 0.5, 0, 1);
      const ang = Math.atan2(vz, vx);
      const ridge = 1 + (0.28 * Math.sin(ang * 5 + vy * 3.2) + 0.16 * Math.cos(ang * 9 - vy * 4.7)) * (1 - hNorm * 0.55);
      const pinch = radTop + (1 - radTop) * (1 - hNorm);
      pos.setXYZ(i, vx * ridge * (0.9 + 0.1 * pinch), vy + Math.sin(ang * 3) * 0.04 * (1 - hNorm), vz * ridge);
    }
    g.computeVertexNormals();
    return g;
  };
  const peakGeo = makeCraggyPeak(0.05);
  const snowGeo = makeCraggyPeak(0.02);
  const peakMat = new THREE.MeshStandardMaterial({ color: 0x6f7782, roughness: 0.88, flatShading: true });
  const snowMat = new THREE.MeshStandardMaterial({ color: 0xf4f7fb, roughness: 0.65, flatShading: true });
  const peaks = new THREE.InstancedMesh(peakGeo, peakMat, 48);
  const snows = new THREE.InstancedMesh(snowGeo, snowMat, 48);
  for (let i = 0; i < 48; i++) {
    const ang = (i / 48) * Math.PI * 2 + hash2(i, 3.1) * 0.08;
    const rad = 920 + (i % 6) * 75;
    const x = Math.cos(ang) * rad;
    const z = Math.sin(ang) * rad;
    const h = 210 + (i % 7) * 44;
    const w = 165 + (i % 5) * 38;
    setInstance(peaks, i, x, 800 + h * 0.34, z, w, h, w * 0.88, ang * 1.7);
    setInstance(snows, i, x, 800 + h * 0.69, z, w * 0.44, h * 0.34, w * 0.39, ang * 1.7);
  }
  peaks.instanceMatrix.needsUpdate = true;
  snows.instanceMatrix.needsUpdate = true;
  group.add(peaks, snows);

  const trunkGeo = new THREE.CylinderGeometry(0.16, 0.24, 2.8, 5);
  const crownGeo = new THREE.ConeGeometry(1.45, 4.8, 6);
  const trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color: 0x3d2a1c, roughness: 0.9 }), 360);
  const crowns = new THREE.InstancedMesh(crownGeo, new THREE.MeshStandardMaterial({ color: 0x1d4a30, roughness: 0.8 }), 360);
  trunks.castShadow = true;
  crowns.castShadow = true;
  let ti = 0;
  for (let i = 0; i < samples.length && ti < 360; i += 5) {
    const s = samples[i];
    const side = hash2(s.s, 4) > 0.5 ? 1 : -1;
    const dist = 16 + hash2(s.x, s.z) * 34;
    const x = s.x + s.rx * side * dist;
    const z = s.z + s.rz * side * dist;
    const sc = 0.8 + hash2(z, s.s) * 0.8;
    setInstance(trunks, ti, x, s.y + 1.3 * sc, z, sc, sc, sc, 0);
    setInstance(crowns, ti, x, s.y + 4.4 * sc, z, sc, sc, sc, hash2(x, z));
    ti++;
  }
  trunks.count = ti;
  crowns.count = ti;
  trunks.instanceMatrix.needsUpdate = true;
  crowns.instanceMatrix.needsUpdate = true;
  group.add(trunks, crowns);

  const standMat = new THREE.MeshStandardMaterial({ color: 0xcfd5dc, roughness: 0.55, metalness: 0.15 });
  const seatMat = new THREE.MeshStandardMaterial({ color: 0xb4232a, roughness: 0.6 });
  const start = samples[0];
  for (let row = 0; row < 6; row++) {
    const stand = new THREE.Mesh(new THREE.BoxGeometry(42, 1.1, 3.2), row % 2 === 0 ? standMat : seatMat);
    const p = roadPoint(start, -(start.roadWidth * 0.5 + 10 + row * 2.4), 1.2 + row * 1.05, new THREE.Vector3());
    stand.position.copy(p);
    stand.lookAt(start.x, start.y, start.z);
    group.add(stand);
  }

  const garageMat = new THREE.MeshStandardMaterial({ color: 0x2a3038, roughness: 0.5, metalness: 0.2 });
  for (let i = 0; i < 8; i++) {
    const g = new THREE.Mesh(new THREE.BoxGeometry(8, 4.2, 10), garageMat);
    const s = samples[(samples.length - 18 + i * 2) % samples.length];
    const p = roadPoint(s, s.roadWidth * 0.5 + 12, 2.1, new THREE.Vector3());
    g.position.copy(p);
    group.add(g);
  }

  const boardTex = [
    canvasTexture(paintSign('150', '#111', '#f2f2f2'), 1, 1, 4),
    canvasTexture(paintSign('100', '#111', '#f2f2f2'), 1, 1, 4),
    canvasTexture(paintSign('50', '#111', '#f4d24a'), 1, 1, 4)
  ];
  textures.push(...boardTex);
  const hairpin = samples.reduce((best, s) => (Math.abs(s.curvature) > Math.abs(best.curvature) ? s : best), samples[0]);
  const marks = [150, 100, 50];
  for (let i = 0; i < 3; i++) {
    const sTarget = wrapS(hairpin.s - marks[i], samples[samples.length - 1].s + SAMPLE_STEP_M);
    const idx = Math.round(sTarget / SAMPLE_STEP_M) % samples.length;
    const s = samples[idx];
    const board = new THREE.Mesh(
      new THREE.PlaneGeometry(1.6, 1.6),
      new THREE.MeshStandardMaterial({ map: boardTex[i], roughness: 0.45 })
    );
    const p = roadPoint(s, -(s.roadWidth * 0.5 + 2.8), 1.3, new THREE.Vector3());
    board.position.copy(p);
    board.lookAt(s.x, s.y + 1.3, s.z);
    group.add(board);
  }

  const bannerTex = canvasTexture(paintSign("TUCK 'N ROLL", '#f3d27a', '#1a1010'), 1, 1, 4);
  textures.push(bannerTex);
  for (let i = 40; i < samples.length; i += 90) {
    const s = samples[i];
    const banner = new THREE.Mesh(
      new THREE.PlaneGeometry(6.5, 1.4),
      new THREE.MeshStandardMaterial({ map: bannerTex, roughness: 0.5, side: THREE.DoubleSide })
    );
    const p = roadPoint(s, s.roadWidth * 0.5 + 3.4, 1.6, new THREE.Vector3());
    banner.position.copy(p);
    banner.lookAt(s.x, s.y + 1.6, s.z);
    group.add(banner);
  }

  const pitWall = new THREE.Mesh(
    new THREE.BoxGeometry(70, 1.15, 0.4),
    new THREE.MeshStandardMaterial({ color: 0xd8dde3, roughness: 0.6 })
  );
  const pit = roadPoint(start, start.roadWidth * 0.5 + 6.5, 0.55, new THREE.Vector3());
  pitWall.position.copy(pit);
  group.add(pitWall);
}

function buildTokyoScenery(group: THREE.Group, samples: TrackPointSample[], textures: THREE.Texture[], def: TrackDefinition): void {
  const water = new THREE.Mesh(
    new THREE.PlaneGeometry(2600, 2600, 1, 1),
    new THREE.MeshStandardMaterial({ color: 0x071018, roughness: 0.12, metalness: 0.72 })
  );
  water.rotation.x = -Math.PI / 2;
  water.position.set(20, 1.2, 20);
  group.add(water);

  const pillarGeo = new THREE.CylinderGeometry(0.85, 1.15, 1, 8);
  const pillarMat = new THREE.MeshStandardMaterial({ color: 0x3a414a, roughness: 0.55, metalness: 0.25 });
  const pillars = new THREE.InstancedMesh(pillarGeo, pillarMat, 180);
  let pi = 0;
  for (let i = 0; i < samples.length && pi < 180; i += 12) {
    const s = samples[i];
    const h = Math.max(8, s.y - 1.2);
    setInstance(pillars, pi, s.x, 1.2 + h * 0.5, s.z, 1, h, 1, 0);
    pi++;
  }
  pillars.count = pi;
  pillars.instanceMatrix.needsUpdate = true;
  pillars.castShadow = true;
  group.add(pillars);

  const winTex = canvasTexture(paintWindows(), 1, 2, 4);
  textures.push(winTex);
  const towerGeo = new THREE.BoxGeometry(1, 1, 1);
  const towerMat = new THREE.MeshStandardMaterial({
    color: 0x0c1018,
    roughness: 0.42,
    metalness: 0.35,
    emissive: 0xffffff,
    emissiveMap: winTex,
    emissiveIntensity: 1.15
  });
  const towerCount = 340;
  const towers = new THREE.InstancedMesh(towerGeo, towerMat, towerCount);
  let placed = 0;
  let guard = 0;
  while (placed < towerCount && guard < 4000) {
    guard++;
    const x = -720 + hash2(guard, 1.7) * 1440;
    const z = -780 + hash2(guard, 4.1) * 1560;
    let minD = 1e9;
    for (let i = 0; i < samples.length; i += 10) {
      const d = Math.hypot(samples[i].x - x, samples[i].z - z);
      if (d < minD) minD = d;
    }
    if (minD < 28) continue;
    const w = 10 + hash2(x, z) * 18;
    const d = 10 + hash2(z, x) * 16;
    const h = 36 + hash2(x + 3, z) * 110;
    setInstance(towers, placed, x, h * 0.5, z, w, h, d, hash2(x, z) * 0.6);
    _color.setHSL(0.58 + hash2(x, z) * 0.12, 0.35, 0.45);
    towers.setColorAt(placed, _color);
    placed++;
  }
  towers.count = placed;
  towers.instanceMatrix.needsUpdate = true;
  if (towers.instanceColor) towers.instanceColor.needsUpdate = true;
  group.add(towers);

  const gantryMat = new THREE.MeshStandardMaterial({ color: 0x2a3138, metalness: 0.6, roughness: 0.35 });
  const lampWarm = new THREE.MeshStandardMaterial({ color: 0xffe1a8, emissive: 0xffc56a, emissiveIntensity: 2.4 });
  const lampCyan = new THREE.MeshStandardMaterial({ color: 0xb8f4ff, emissive: 0x55e0ff, emissiveIntensity: 2.2 });
  const total = samples[samples.length - 1].s + SAMPLE_STEP_M;
  const gantryCount = Math.ceil(total / 65);
  const beams = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.22, 0.28), gantryMat, gantryCount);
  const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(0.22, 6.4, 0.22), gantryMat, gantryCount * 2);
  const lampsW = new THREE.InstancedMesh(new THREE.SphereGeometry(0.18, 8, 8), lampWarm, gantryCount);
  const lampsC = new THREE.InstancedMesh(new THREE.SphereGeometry(0.18, 8, 8), lampCyan, gantryCount);
  let gi = 0;
  let gwi = 0;
  let gci = 0;
  let piPost = 0;
  for (let sM = 0; sM < total; sM += 65) {
    const idx = Math.round(sM / SAMPLE_STEP_M) % samples.length;
    const s = samples[idx];
    const half = s.roadWidth * 0.5 + 1.3;
    const yaw = Math.atan2(s.tx, s.tz);
    setInstance(beams, gi, s.x, s.y + 6.4, s.z, half * 2, 1, 1, yaw + Math.PI / 2);
    gi++;
    for (const lat of [-half, half]) {
      const p = roadPoint(s, lat, 3.2, new THREE.Vector3());
      setInstance(posts, piPost, p.x, p.y, p.z, 1, 1, 1, yaw);
      piPost++;
    }
    if (sM % 130 < 65) {
      setInstance(lampsW, gwi, s.x, s.y + 6.15, s.z, 1, 1, 1, 0);
      gwi++;
    } else {
      setInstance(lampsC, gci, s.x, s.y + 6.15, s.z, 1, 1, 1, 0);
      gci++;
    }
  }
  beams.count = gi;
  posts.count = piPost;
  lampsW.count = gwi;
  lampsC.count = gci;
  beams.instanceMatrix.needsUpdate = true;
  posts.instanceMatrix.needsUpdate = true;
  lampsW.instanceMatrix.needsUpdate = true;
  lampsC.instanceMatrix.needsUpdate = true;
  group.add(beams, posts, lampsW, lampsC);

  const neonMats = [
    new THREE.MeshStandardMaterial({ color: 0xff3ad2, emissive: 0xff3ad2, emissiveIntensity: 2.6 }),
    new THREE.MeshStandardMaterial({ color: 0x3df0ff, emissive: 0x3df0ff, emissiveIntensity: 2.6 }),
    new THREE.MeshStandardMaterial({ color: 0xffe14a, emissive: 0xffc14a, emissiveIntensity: 2.2 })
  ];
  const neonCount = Math.ceil(samples.length / 28) + 2;
  const neons = neonMats.map((mat) => new THREE.InstancedMesh(new THREE.BoxGeometry(0.18, 7.5, 2.4), mat, neonCount));
  const neonIdx = [0, 0, 0];
  for (let i = 0; i < samples.length; i += 28) {
    const s = samples[i];
    const side = i % 56 === 0 ? 1 : -1;
    const p = roadPoint(s, side * (s.roadWidth * 0.5 + 8), 8, new THREE.Vector3());
    const slot = i % 3;
    setInstance(neons[slot], neonIdx[slot], p.x, p.y, p.z, 1, 1, 1, Math.atan2(s.tx, s.tz));
    neonIdx[slot]++;
  }
  for (let i = 0; i < 3; i++) {
    neons[i].count = neonIdx[i];
    neons[i].instanceMatrix.needsUpdate = true;
    group.add(neons[i]);
  }

  const tunnelStart = (def.tunnelStartU ?? 0.56) * total;
  const tunnelEnd = (def.tunnelEndU ?? 0.69) * total;
  const ribMat = new THREE.MeshStandardMaterial({ color: 0x1a1e24, roughness: 0.6, metalness: 0.3 });
  const stripWarm = new THREE.MeshStandardMaterial({ color: 0xffb15a, emissive: 0xff9a3a, emissiveIntensity: 2.1 });
  const stripCyan = new THREE.MeshStandardMaterial({ color: 0x7af0ff, emissive: 0x3ad8ff, emissiveIntensity: 2.0 });
  const ribCount = Math.ceil((tunnelEnd - tunnelStart) / 8) + 2;
  const ribs = new THREE.InstancedMesh(new THREE.TorusGeometry(8.1, 0.16, 6, 16, Math.PI), ribMat, ribCount);
  const stripsW = new THREE.InstancedMesh(new THREE.BoxGeometry(12.8, 0.06, 0.08), stripWarm, ribCount);
  const stripsC = new THREE.InstancedMesh(new THREE.BoxGeometry(12.8, 0.06, 0.08), stripCyan, ribCount);
  let ri = 0;
  let swi = 0;
  let sci = 0;
  const basis = new THREE.Matrix4();
  const rx = new THREE.Vector3();
  const nx = new THREE.Vector3();
  const tx = new THREE.Vector3();
  for (let sM = tunnelStart; sM < tunnelEnd; sM += 8) {
    const idx = Math.round(sM / SAMPLE_STEP_M) % samples.length;
    const s = samples[idx];
    rx.set(s.rx, s.ry, s.rz);
    nx.set(s.nx, s.ny, s.nz);
    tx.set(s.tx, s.ty, s.tz);
    basis.makeBasis(rx, nx, tx);
    _quat.setFromRotationMatrix(basis);
    _pos.set(s.x, s.y + 0.2, s.z);
    _scale.set(1, 1, 1);
    _mat.compose(_pos, _quat, _scale);
    ribs.setMatrixAt(ri, _mat);
    ri++;
    _pos.set(s.x, s.y + 7.4, s.z);
    _mat.compose(_pos, _quat, _scale);
    if (sM % 16 < 8) {
      stripsW.setMatrixAt(swi, _mat);
      swi++;
    } else {
      stripsC.setMatrixAt(sci, _mat);
      sci++;
    }
  }
  ribs.count = ri;
  stripsW.count = swi;
  stripsC.count = sci;
  ribs.instanceMatrix.needsUpdate = true;
  stripsW.instanceMatrix.needsUpdate = true;
  stripsC.instanceMatrix.needsUpdate = true;
  group.add(ribs, stripsW, stripsC);
}

function addMxStartGate(group: THREE.Group, sample: TrackPointSample, textures: THREE.Texture[]): void {
  const steel = new THREE.MeshStandardMaterial({ color: 0xb8bec4, metalness: 0.72, roughness: 0.34 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x2a2118, roughness: 0.7 });
  const half = sample.roadWidth * 0.5 + 1.1;
  const left = roadPoint(sample, -half, 0, new THREE.Vector3());
  const right = roadPoint(sample, half, 0, new THREE.Vector3());
  const yaw = Math.atan2(sample.tx, sample.tz);

  const postGeo = new THREE.BoxGeometry(0.22, 2.4, 0.22);
  const postL = new THREE.Mesh(postGeo, steel);
  const postR = new THREE.Mesh(postGeo, steel);
  postL.position.set(left.x, left.y + 1.2, left.z);
  postR.position.set(right.x, right.y + 1.2, right.z);
  group.add(postL, postR);

  const beam = new THREE.Mesh(new THREE.BoxGeometry(half * 2 + 0.4, 0.16, 0.16), steel);
  beam.position.set(sample.x, sample.y + 2.25, sample.z);
  beam.rotation.y = yaw + Math.PI / 2;
  group.add(beam);

  const gate = new THREE.Mesh(new THREE.BoxGeometry(half * 2 - 0.3, 0.08, 0.55), dark);
  const gp = roadPoint(sample, 0, 0.42, new THREE.Vector3());
  gate.position.copy(gp);
  gate.rotation.y = yaw;
  group.add(gate);

  const signTex = canvasTexture(paintSign("TUCK 'N ROLL MX", '#f4efe4', '#c4511a'), 1, 1, 8);
  textures.push(signTex);
  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(Math.min(8.4, sample.roadWidth * 0.7), 1.15),
    new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.48 })
  );
  sign.position.set(sample.x + sample.nx * 3.15, sample.y + sample.ny * 3.15, sample.z + sample.nz * 3.15);
  sign.quaternion.setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(
      new THREE.Vector3(sample.rx, sample.ry, sample.rz),
      new THREE.Vector3(sample.nx, sample.ny, sample.nz),
      new THREE.Vector3(sample.tx, sample.ty, sample.tz)
    )
  );
  group.add(sign);

  const checker = makeCanvas(256);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      checker.ctx.fillStyle = (x + y) % 2 === 0 ? '#f4f1ea' : '#141414';
      checker.ctx.fillRect(x * 32, y * 32, 32, 32);
    }
  }
  const checkTex = canvasTexture(checker.canvas, 1, 1, 8);
  textures.push(checkTex);
  const line = new THREE.Mesh(
    new THREE.PlaneGeometry(sample.roadWidth, 1.05),
    new THREE.MeshStandardMaterial({ map: checkTex, roughness: 0.7, metalness: 0.02 })
  );
  const lp = roadPoint(sample, 0, 0.03, new THREE.Vector3());
  line.position.copy(lp);
  line.quaternion.setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(
      new THREE.Vector3(sample.rx, sample.ry, sample.rz),
      new THREE.Vector3(sample.tx, sample.ty, sample.tz),
      new THREE.Vector3(sample.nx, sample.ny, sample.nz)
    )
  );
  group.add(line);
}

function addMxFinishArch(group: THREE.Group, sample: TrackPointSample, textures: THREE.Texture[]): void {
  const steel = new THREE.MeshStandardMaterial({ color: 0xd8dde2, metalness: 0.55, roughness: 0.38 });
  const half = sample.roadWidth * 0.5 + 1.4;
  const left = roadPoint(sample, -half, 0, new THREE.Vector3());
  const right = roadPoint(sample, half, 0, new THREE.Vector3());
  const postGeo = new THREE.BoxGeometry(0.32, 6.6, 0.32);
  const postL = new THREE.Mesh(postGeo, steel);
  const postR = new THREE.Mesh(postGeo, steel);
  postL.position.set(left.x, left.y + 3.3, left.z);
  postR.position.set(right.x, right.y + 3.3, right.z);
  group.add(postL, postR);

  const beam = new THREE.Mesh(new THREE.BoxGeometry(half * 2 + 0.5, 0.38, 0.42), steel);
  beam.position.set(sample.x, sample.y + 6.4, sample.z);
  beam.quaternion.setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(
      new THREE.Vector3(sample.rx, sample.ry, sample.rz),
      new THREE.Vector3(sample.nx, sample.ny, sample.nz),
      new THREE.Vector3(sample.tx, sample.ty, sample.tz)
    )
  );
  group.add(beam);

  const checker = makeCanvas(256);
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 16; x++) {
      checker.ctx.fillStyle = (x + y) % 2 === 0 ? '#f4f1ea' : '#141414';
      checker.ctx.fillRect(x * 16, y * 64, 16, 64);
    }
  }
  const checkTex = canvasTexture(checker.canvas, 1, 1, 8);
  textures.push(checkTex);
  const banner = new THREE.Mesh(
    new THREE.PlaneGeometry(Math.min(11.2, sample.roadWidth * 0.86), 1.2),
    new THREE.MeshStandardMaterial({ map: checkTex, roughness: 0.5, side: THREE.DoubleSide })
  );
  banner.position.set(sample.x + sample.nx * 5.55, sample.y + sample.ny * 5.55, sample.z + sample.nz * 5.55);
  banner.quaternion.copy(beam.quaternion);
  group.add(banner);

  const signTex = canvasTexture(paintSign("TUCK 'N ROLL MX", '#1a120c', '#f0c14a'), 1, 1, 8);
  textures.push(signTex);
  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(Math.min(8.8, sample.roadWidth * 0.72), 1.05),
    new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.46, side: THREE.DoubleSide })
  );
  sign.position.set(sample.x + sample.nx * 4.35, sample.y + sample.ny * 4.35, sample.z + sample.nz * 4.35);
  sign.quaternion.copy(beam.quaternion);
  group.add(sign);
}

function buildRedwoodScenery(
  group: THREE.Group,
  samples: TrackPointSample[],
  textures: THREE.Texture[]
): void {
  let minY = Infinity;
  let cx = 0;
  let cz = 0;
  for (const s of samples) {
    minY = Math.min(minY, s.y);
    cx += s.x;
    cz += s.z;
  }
  cx /= samples.length;
  cz /= samples.length;

  const meadow = new THREE.Mesh(
    new THREE.CircleGeometry(980, 48),
    new THREE.MeshStandardMaterial({ color: 0x4d6a34, roughness: 0.96 })
  );
  meadow.rotation.x = -Math.PI / 2;
  meadow.position.set(cx, minY - 1.35, cz);
  meadow.receiveShadow = true;
  group.add(meadow);

  const clayBowl = new THREE.Mesh(
    new THREE.CircleGeometry(420, 40),
    new THREE.MeshStandardMaterial({ color: 0x7a4a2c, roughness: 0.94 })
  );
  clayBowl.rotation.x = -Math.PI / 2;
  clayBowl.position.set(cx, minY - 1.15, cz);
  clayBowl.receiveShadow = true;
  group.add(clayBowl);

  const hillGeo = new THREE.SphereGeometry(1, 10, 8);
  const hillMat = new THREE.MeshStandardMaterial({ color: 0x6a7a3c, roughness: 0.95, flatShading: true });
  const hills = new THREE.InstancedMesh(hillGeo, hillMat, 70);
  hills.receiveShadow = true;
  let hi = 0;
  for (let i = 0; i < 70; i++) {
    const ang = (i / 70) * Math.PI * 2 + hash2(i, 2.4) * 0.2;
    const rad = 210 + hash2(i, 5.1) * 260;
    const x = cx + Math.cos(ang) * rad;
    const z = cz + Math.sin(ang) * rad;
    let minD = 1e9;
    for (let k = 0; k < samples.length; k += 8) {
      minD = Math.min(minD, Math.hypot(samples[k].x - x, samples[k].z - z));
    }
    if (minD < 28) continue;
    const w = 18 + hash2(x, z) * 26;
    const h = 6 + hash2(z, x) * 14;
    setInstance(hills, hi, x, minY - 1.2 + h * 0.28, z, w, h, w * 0.86, ang);
    _color.setHSL(0.18 + hash2(x, z) * 0.08, 0.38, 0.28 + hash2(z, x) * 0.1);
    hills.setColorAt(hi, _color);
    hi++;
  }
  hills.count = hi;
  hills.instanceMatrix.needsUpdate = true;
  if (hills.instanceColor) hills.instanceColor.needsUpdate = true;
  group.add(hills);

  const ridgeGeo = new THREE.ConeGeometry(1, 1, 8, 3);
  const ridgeMat = new THREE.MeshStandardMaterial({ color: 0x5a6758, roughness: 0.9, flatShading: true });
  const ridges = new THREE.InstancedMesh(ridgeGeo, ridgeMat, 28);
  for (let i = 0; i < 28; i++) {
    const ang = (i / 28) * Math.PI * 2;
    const rad = 780 + (i % 5) * 40;
    const x = cx + Math.cos(ang) * rad;
    const z = cz + Math.sin(ang) * rad;
    const h = 70 + (i % 6) * 18;
    const w = 90 + (i % 4) * 22;
    setInstance(ridges, i, x, minY + h * 0.28, z, w, h, w * 0.8, ang);
  }
  ridges.instanceMatrix.needsUpdate = true;
  group.add(ridges);

  const trunkGeo = new THREE.CylinderGeometry(0.38, 0.62, 8.4, 6);
  const crownGeo = new THREE.ConeGeometry(2.6, 11.5, 7);
  const pineCrownGeo = new THREE.ConeGeometry(1.9, 8.2, 6);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5a3424, roughness: 0.92 });
  const redwoodMat = new THREE.MeshStandardMaterial({ color: 0x1d4a2c, roughness: 0.82 });
  const pineMat = new THREE.MeshStandardMaterial({ color: 0x245338, roughness: 0.8 });
  const treeCount = 420;
  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCount);
  const redwoods = new THREE.InstancedMesh(crownGeo, redwoodMat, treeCount);
  const pines = new THREE.InstancedMesh(pineCrownGeo, pineMat, treeCount);
  trunks.castShadow = true;
  redwoods.castShadow = true;
  pines.castShadow = true;
  let ti = 0;
  let pi = 0;
  let trunkI = 0;
  let guard = 0;
  while (trunkI < treeCount && guard < 5000) {
    guard++;
    const x = cx - 520 + hash2(guard, 1.9) * 1040;
    const z = cz - 540 + hash2(guard, 4.7) * 1080;
    let minD = 1e9;
    let nearY = minY;
    for (let i = 0; i < samples.length; i += 7) {
      const d = Math.hypot(samples[i].x - x, samples[i].z - z);
      if (d < minD) {
        minD = d;
        nearY = samples[i].y;
      }
    }
    if (minD < 18) continue;
    const sc = 0.85 + hash2(x, z) * 0.85;
    const y = Math.max(minY - 0.4, nearY - 1.1);
    if (hash2(z, x) > 0.38 && ti < treeCount) {
      setInstance(trunks, trunkI, x, y + 4.1 * sc, z, sc, sc * 1.15, sc, 0);
      setInstance(redwoods, ti, x, y + 12.4 * sc, z, sc, sc * 1.2, sc, hash2(x, z) * 3);
      ti++;
      trunkI++;
    } else if (pi < treeCount) {
      setInstance(trunks, trunkI, x, y + 3.4 * sc, z, sc * 0.8, sc, sc * 0.8, 0);
      setInstance(pines, pi, x, y + 9.2 * sc, z, sc, sc, sc, hash2(z, x));
      pi++;
      trunkI++;
    }
  }
  trunks.count = trunkI;
  redwoods.count = ti;
  pines.count = pi;
  trunks.instanceMatrix.needsUpdate = true;
  redwoods.instanceMatrix.needsUpdate = true;
  pines.instanceMatrix.needsUpdate = true;
  group.add(trunks, redwoods, pines);

  const stakeGeo = new THREE.BoxGeometry(0.08, 1.15, 0.08);
  const stakeWhite = new THREE.MeshStandardMaterial({ color: 0xf2f0ea, roughness: 0.55 });
  const stakeOrange = new THREE.MeshStandardMaterial({ color: 0xe07028, roughness: 0.5 });
  const stakeCount = Math.ceil(samples.length / 4) * 2;
  const stakesW = new THREE.InstancedMesh(stakeGeo, stakeWhite, stakeCount);
  const stakesO = new THREE.InstancedMesh(stakeGeo, stakeOrange, stakeCount);
  let sw = 0;
  let so = 0;
  for (let i = 0; i < samples.length; i += 4) {
    const s = samples[i];
    const yaw = Math.atan2(s.tx, s.tz);
    for (const lat of [-s.roadWidth * 0.5 - 1.55, s.roadWidth * 0.5 + 1.55]) {
      const p = roadPoint(s, lat, 0.55, new THREE.Vector3());
      if ((i / 4) % 2 === 0) {
        setInstance(stakesW, sw, p.x, p.y, p.z, 1, 1, 1, yaw);
        sw++;
      } else {
        setInstance(stakesO, so, p.x, p.y, p.z, 1, 1, 1, yaw);
        so++;
      }
    }
  }
  stakesW.count = sw;
  stakesO.count = so;
  stakesW.instanceMatrix.needsUpdate = true;
  stakesO.instanceMatrix.needsUpdate = true;
  group.add(stakesW, stakesO);

  const tapeMat = new THREE.MeshStandardMaterial({ color: 0xf0d24a, roughness: 0.45, side: THREE.DoubleSide });
  const tapeL = new THREE.Mesh(
    buildRibbon(samples, (s) => -s.roadWidth * 0.5 - 1.55, (s) => -s.roadWidth * 0.5 - 1.48, 0.92, 4),
    tapeMat
  );
  const tapeR = new THREE.Mesh(
    buildRibbon(samples, (s) => s.roadWidth * 0.5 + 1.48, (s) => s.roadWidth * 0.5 + 1.55, 0.92, 4),
    tapeMat
  );
  group.add(tapeL, tapeR);

  const baleGeo = new THREE.BoxGeometry(1.15, 0.72, 0.7);
  const baleMat = new THREE.MeshStandardMaterial({ color: 0xc9a24a, roughness: 0.88 });
  const bales = new THREE.InstancedMesh(baleGeo, baleMat, 80);
  let bi = 0;
  for (let i = 0; i < samples.length && bi < 80; i += 3) {
    const s = samples[i];
    if (Math.abs(s.curvature) < 0.018) continue;
    const side = s.curvature > 0 ? 1 : -1;
    const p = roadPoint(s, side * (s.roadWidth * 0.5 + 2.3), 0.36, new THREE.Vector3());
    setInstance(bales, bi, p.x, p.y, p.z, 1, 1, 1, Math.atan2(s.tx, s.tz));
    bi++;
  }
  bales.count = bi;
  bales.instanceMatrix.needsUpdate = true;
  group.add(bales);

  const flagGeo = new THREE.PlaneGeometry(0.55, 0.38);
  const flagMat = new THREE.MeshStandardMaterial({ color: 0xf0d000, roughness: 0.5, side: THREE.DoubleSide });
  const flags = new THREE.InstancedMesh(flagGeo, flagMat, 36);
  let fi = 0;
  for (let i = 2; i < samples.length - 2 && fi < 36; i++) {
    const prev = samples[i - 2];
    const cur = samples[i];
    const next = samples[i + 2];
    if (!(cur.y > prev.y + 0.18 && cur.y >= next.y && cur.y > 19.4)) continue;
    const p = roadPoint(cur, cur.roadWidth * 0.5 + 1.7, 1.15, new THREE.Vector3());
    setInstance(flags, fi, p.x, p.y, p.z, 1, 1, 1, Math.atan2(cur.tx, cur.tz) + Math.PI / 2);
    fi++;
    i += 6;
  }
  flags.count = fi;
  flags.instanceMatrix.needsUpdate = true;
  group.add(flags);

  const tentMatA = new THREE.MeshStandardMaterial({ color: 0xd8d2c4, roughness: 0.7 });
  const tentMatB = new THREE.MeshStandardMaterial({ color: 0xc4511a, roughness: 0.68 });
  const tentGeo = new THREE.ConeGeometry(2.4, 2.6, 4);
  const tents = new THREE.InstancedMesh(tentGeo, tentMatA, 10);
  const tentsB = new THREE.InstancedMesh(tentGeo, tentMatB, 8);
  const start = samples[0];
  for (let i = 0; i < 10; i++) {
    const p = roadPoint(start, -(start.roadWidth * 0.5 + 16 + (i % 5) * 5.2), 1.3, new THREE.Vector3());
    setInstance(tents, i, p.x + (i > 4 ? 8 : 0), p.y, p.z - Math.floor(i / 5) * 7, 1, 1, 1, 0.4);
  }
  for (let i = 0; i < 8; i++) {
    const p = roadPoint(start, start.roadWidth * 0.5 + 18 + (i % 4) * 5, 1.3, new THREE.Vector3());
    setInstance(tentsB, i, p.x, p.y, p.z - Math.floor(i / 4) * 7, 1, 1, 1, -0.3);
  }
  tents.instanceMatrix.needsUpdate = true;
  tentsB.instanceMatrix.needsUpdate = true;
  group.add(tents, tentsB);

  const truckBody = new THREE.MeshStandardMaterial({ color: 0x3a4a38, roughness: 0.55, metalness: 0.18 });
  const truckCab = new THREE.MeshStandardMaterial({ color: 0xc8c2b4, roughness: 0.48, metalness: 0.12 });
  const trucks = new THREE.InstancedMesh(new THREE.BoxGeometry(2.1, 1.15, 4.6), truckBody, 8);
  const cabs = new THREE.InstancedMesh(new THREE.BoxGeometry(2.0, 1.05, 1.5), truckCab, 8);
  for (let i = 0; i < 8; i++) {
    const s = samples[Math.floor(samples.length * 0.42 + i * 3) % samples.length];
    const side = -1;
    const p = roadPoint(s, side * (s.roadWidth * 0.5 + 14 + (i % 3) * 3.2), 0.7, new THREE.Vector3());
    const yaw = Math.atan2(s.tx, s.tz) + 0.2;
    setInstance(trucks, i, p.x, p.y, p.z, 1, 1, 1, yaw);
    setInstance(cabs, i, p.x + Math.sin(yaw) * 1.7, p.y + 0.85, p.z + Math.cos(yaw) * 1.7, 1, 1, 1, yaw);
  }
  trucks.instanceMatrix.needsUpdate = true;
  cabs.instanceMatrix.needsUpdate = true;
  group.add(trucks, cabs);
  void textures;
}

function ca84HillAtS(s: number): { left: number; right: number } {
  const pts = CA84_REAL_DATA.enuPoints;
  const maxI = pts.length - 1;
  const f = clamp(s / CA84_REAL_DATA.stepMeters, 0, maxI);
  const i = Math.min(Math.floor(f), maxI - 1);
  const t = f - i;
  return {
    left: lerp(pts[i][3], pts[i + 1][3], t),
    right: lerp(pts[i][4], pts[i + 1][4], t)
  };
}

function ca84BiomeColor(s: number, totalLength: number, out: THREE.Color): THREE.Color {
  const t = clamp(s / totalLength, 0, 1);
  if (t < 0.28) {
    return out.setRGB(0.72, 0.58, 0.28).lerp(new THREE.Color(0.14, 0.32, 0.18), t / 0.28);
  }
  if (t < 0.72) {
    return out.setRGB(0.12, 0.28, 0.16).lerp(new THREE.Color(0.08, 0.22, 0.12), (t - 0.28) / 0.44);
  }
  return out.setRGB(0.1, 0.24, 0.14).lerp(new THREE.Color(0.7, 0.66, 0.38), (t - 0.72) / 0.28);
}

function paintCaltransSign(text: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  ctx.fillStyle = '#0b6b3a';
  ctx.fillRect(0, 0, 1024, 256);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 14;
  ctx.strokeRect(16, 16, 992, 224);
  ctx.fillStyle = '#ffffff';
  const fontSize = text.length > 26 ? 48 : text.length > 18 ? 62 : 78;
  ctx.font = `700 ${fontSize}px Barlow Condensed, Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 512, 136);
  return canvas;
}

function addCaltransGantry(
  group: THREE.Group,
  sample: TrackPointSample,
  text: string,
  textures: THREE.Texture[]
): void {
  const green = new THREE.MeshStandardMaterial({ color: 0x0b6b3a, roughness: 0.42, metalness: 0.18 });
  const steel = new THREE.MeshStandardMaterial({ color: 0x8b929a, metalness: 0.72, roughness: 0.35 });
  const half = sample.roadWidth * 0.5 + 1.8;
  const left = roadPoint(sample, -half, 0, new THREE.Vector3());
  const right = roadPoint(sample, half, 0, new THREE.Vector3());
  const postGeo = new THREE.BoxGeometry(0.32, 6.6, 0.32);
  const postL = new THREE.Mesh(postGeo, steel);
  const postR = new THREE.Mesh(postGeo, steel);
  postL.position.set(left.x, left.y + 3.3, left.z);
  postR.position.set(right.x, right.y + 3.3, right.z);
  const beam = new THREE.Mesh(new THREE.BoxGeometry(half * 2 + 0.5, 0.36, 0.48), green);
  beam.position.set(sample.x, sample.y + 6.45, sample.z);
  const basis = new THREE.Matrix4().makeBasis(
    new THREE.Vector3(sample.rx, sample.ry, sample.rz),
    new THREE.Vector3(sample.nx, sample.ny, sample.nz),
    new THREE.Vector3(sample.tx, sample.ty, sample.tz)
  );
  beam.quaternion.setFromRotationMatrix(basis);
  const signTex = canvasTexture(paintCaltransSign(text), 1, 1, 8);
  textures.push(signTex);
  const signW = Math.min(12.5, sample.roadWidth * 1.05 + 3.2);
  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(signW, 1.55),
    new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.45, metalness: 0.08 })
  );
  sign.position.set(sample.x + sample.nx * 5.85, sample.y + sample.ny * 5.85, sample.z + sample.nz * 5.85);
  sign.quaternion.copy(beam.quaternion);
  group.add(postL, postR, beam, sign);
}

function buildCa84Hillside(
  samples: TrackPointSample[],
  side: -1 | 1,
  totalLength: number
): THREE.Mesh {
  const stride = Math.max(1, Math.round(samples.length / 2200));
  const rows: TrackPointSample[] = [];
  for (let i = 0; i < samples.length; i += stride) rows.push(samples[i]);
  if (rows[rows.length - 1] !== samples[samples.length - 1]) rows.push(samples[samples.length - 1]);
  const cols = 7;
  const outer = 110;
  const vertCount = rows.length * cols;
  const positions = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);
  const indices: number[] = [];
  const col = new THREE.Color();

  for (let r = 0; r < rows.length; r++) {
    const sample = rows[r];
    const hills = ca84HillAtS(sample.s);
    const delta = side < 0 ? hills.left : hills.right;
    const half = sample.roadWidth * 0.5 + 2.4;
    ca84BiomeColor(sample.s, totalLength, col);
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1);
      const lat = side * (half + outer * u);
      const rise = delta * (0.2 + u * 1.85) + (8 + Math.abs(delta) * 0.55) * u * u;
      const x = sample.x + sample.rx * lat + sample.nx * (rise * 0.02);
      const y = sample.y + sample.ry * lat + rise - 0.6;
      const z = sample.z + sample.rz * lat + sample.nz * (rise * 0.02);
      const vi = (r * cols + c) * 3;
      positions[vi] = x;
      positions[vi + 1] = y;
      positions[vi + 2] = z;
      const shade = 0.82 + u * 0.22;
      colors[vi] = col.r * shade;
      colors[vi + 1] = col.g * shade;
      colors[vi + 2] = col.b * shade;
    }
    if (r < rows.length - 1) {
      for (let c = 0; c < cols - 1; c++) {
        const a = r * cols + c;
        const b = a + 1;
        const d = a + cols;
        const e = d + 1;
        if (side < 0) indices.push(a, d, b, b, d, e);
        else indices.push(a, b, d, b, e, d);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return new THREE.Mesh(
    geo,
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.02,
      flatShading: true
    })
  );
}

function buildCa84Scenery(
  scenery: THREE.Group,
  signsGroup: THREE.Group,
  samples: TrackPointSample[],
  totalLength: number,
  textures: THREE.Texture[]
): void {
  const leftHill = buildCa84Hillside(samples, -1, totalLength);
  const rightHill = buildCa84Hillside(samples, 1, totalLength);
  leftHill.receiveShadow = true;
  rightHill.receiveShadow = true;
  scenery.add(leftHill, rightHill);

  const trunkGeo = new THREE.CylinderGeometry(0.42, 0.7, 10.5, 5);
  const redwoodCrownGeo = new THREE.ConeGeometry(2.8, 16.5, 6);
  const oakCrownGeo = new THREE.SphereGeometry(3.1, 6, 5);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4a2c1c, roughness: 0.94 });
  const redwoodMat = new THREE.MeshStandardMaterial({ color: 0x164a2c, roughness: 0.86 });
  const oakMat = new THREE.MeshStandardMaterial({ color: 0x4a6a28, roughness: 0.88 });
  const TREE_COUNT = 2800;
  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, TREE_COUNT);
  const redwoods = new THREE.InstancedMesh(redwoodCrownGeo, redwoodMat, TREE_COUNT);
  const oaks = new THREE.InstancedMesh(oakCrownGeo, oakMat, TREE_COUNT);
  let trunkI = 0;
  let redI = 0;
  let oakI = 0;
  let guard = 0;
  const stride = Math.max(1, Math.floor(samples.length / 1400));
  while (trunkI < TREE_COUNT && guard < 18000) {
    guard++;
    const si = (guard * 17) % samples.length;
    if (si % stride === 0 && guard > samples.length) {
      /* keep spreading */
    }
    const sample = samples[si];
    const t = sample.s / totalLength;
    const dens = t > 0.22 && t < 0.68 ? 1 : t < 0.1 || t > 0.88 ? 0.28 : 0.55;
    if (hash2(guard, si) > dens) continue;
    const side = hash2(si, guard) > 0.5 ? 1 : -1;
    const lat = 10 + hash2(guard, 8.1) * 96;
    if (lat < 9) continue;
    const hills = ca84HillAtS(sample.s);
    const delta = side < 0 ? hills.left : hills.right;
    const u = clamp((lat - 10) / 96, 0, 1);
    const x = sample.x + sample.rx * side * lat;
    const z = sample.z + sample.rz * side * lat;
    const y = sample.y + delta * (0.2 + u * 1.85) + (8 + Math.abs(delta) * 0.55) * u * u - 0.4;
    const sc = (t > 0.22 && t < 0.68 ? 1.15 : 0.78) + hash2(x, z) * 0.55;
    const yaw = hash2(z, x) * Math.PI * 2;
    if (t > 0.18 && t < 0.78 && hash2(z, guard) > 0.32) {
      setInstance(trunks, trunkI, x, y + 5.2 * sc, z, sc, sc * 1.35, sc, yaw);
      setInstance(redwoods, redI, x, y + 14.8 * sc, z, sc, sc * 1.25, sc, yaw);
      redI++;
    } else {
      setInstance(trunks, trunkI, x, y + 3.6 * sc, z, sc * 0.85, sc * 0.9, sc * 0.85, yaw);
      setInstance(oaks, oakI, x, y + 8.4 * sc, z, sc, sc, sc, yaw);
      oakI++;
    }
    trunkI++;
  }
  trunks.count = trunkI;
  redwoods.count = redI;
  oaks.count = oakI;
  trunks.instanceMatrix.needsUpdate = true;
  redwoods.instanceMatrix.needsUpdate = true;
  oaks.instanceMatrix.needsUpdate = true;
  scenery.add(trunks, redwoods, oaks);

  const end = samples[samples.length - 1];
  const oceanMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uDeep: { value: new THREE.Color('#0a4a6a') },
      uShallow: { value: new THREE.Color('#2a8aaa') },
      uSun: { value: new THREE.Color('#ffd08a') }
    },
    vertexShader: `
      uniform float uTime;
      varying vec2 vUv;
      varying float vWave;
      void main() {
        vUv = uv;
        vec3 p = position;
        float w = sin(p.x * 0.012 + uTime * 0.55) * 0.45 + cos(p.y * 0.01 + uTime * 0.4) * 0.32;
        p.z += w;
        vWave = w;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uDeep;
      uniform vec3 uShallow;
      uniform vec3 uSun;
      uniform float uTime;
      varying vec2 vUv;
      varying float vWave;
      void main() {
        vec3 col = mix(uDeep, uShallow, vUv.y * 0.55 + 0.18);
        col += uSun * (0.12 + 0.16 * sin(vUv.x * 28.0 + uTime));
        col += vec3(0.35, 0.4, 0.32) * abs(vWave) * 0.12;
        gl_FragColor = vec4(col, 1.0);
      }
    `
  });
  const ocean = new THREE.Mesh(new THREE.PlaneGeometry(9000, 7000, 36, 28), oceanMat);
  ocean.rotation.x = -Math.PI / 2;
  ocean.position.set(end.x - 4010, end.y - 18, end.z);
  ocean.onBeforeRender = () => {
    oceanMat.uniforms.uTime.value = performance.now() * 0.001;
  };
  scenery.add(ocean);

  const labels: Record<string, string> = {
    'PALO ALTO / WOODSIDE RD': 'PALO ALTO · CA-84 WEST',
    'WOODSIDE VILLAGE': 'WOODSIDE',
    "SKYLINE BLVD · ALICE'S": "SKYLINE BLVD · ALICE'S 1481 FT",
    'LA HONDA REDWOODS': 'LA HONDA REDWOODS',
    'SAN GREGORIO': 'SAN GREGORIO',
    'PACIFIC OCEAN · HWY 1': 'HWY 1 · PACIFIC OCEAN FINISH'
  };
  for (const lm of CA84_REAL_DATA.landmarks) {
    const idx = clamp(Math.round(lm.s / (samples[1]?.s || 6)), 0, samples.length - 1);
    const label = labels[lm.name] ?? lm.name;
    addCaltransGantry(signsGroup, samples[idx], label, textures);
  }
}

export function buildTrack(id: TrackId): TrackRuntime {
  const def = getTrackDefinition(id);
  const isPointToPoint = Boolean(def.isPointToPoint);
  const curvePoints = def.points.map((p) => new THREE.Vector3(p.x, p.y, p.z));
  const curve = new THREE.CatmullRomCurve3(curvePoints, !isPointToPoint, 'centripetal', 0.5);
  const totalLength = curve.getLength();
  const stepM = id === 'ca-84' ? 6 : SAMPLE_STEP_M;
  const { samples, step } = buildFrames(curve, def, totalLength, stepM);
  const count = samples.length;

  const group = new THREE.Group();
  group.name = `track-${id}`;
  const proceduralSceneryGroup = new THREE.Group();
  proceduralSceneryGroup.name = 'proceduralSceneryGroup';
  group.add(proceduralSceneryGroup);
  const textures: THREE.Texture[] = [];
  const anisotropy = 8;

  const isDirt = id === 'redwood-mx';
  const wetPaint = id === 'neo-tokyo';
  const asphaltCanvas = isDirt ? paintDirt(false) : paintAsphalt(id, wetPaint);
  const asphaltTex = canvasTexture(asphaltCanvas, 1, 1, anisotropy);
  textures.push(asphaltTex);
  const dirtWetTex = isDirt ? canvasTexture(paintDirt(true), 1, 1, anisotropy) : null;
  if (dirtWetTex) textures.push(dirtWetTex);
  const dryAsphaltRough = isDirt ? 0.92 : id === 'neo-tokyo' ? 0.42 : 0.78;
  const wetAsphaltRough = isDirt ? 0.22 : id === 'neo-tokyo' ? 0.09 : 0.14;
  const asphaltMat = new THREE.MeshStandardMaterial({
    map: asphaltTex,
    color: 0xffffff,
    roughness: dryAsphaltRough,
    metalness: isDirt ? 0.02 : 0.05,
    envMapIntensity: isDirt ? 0.12 : 0.25
  });

  const halfW = (s: TrackPointSample) => s.roadWidth * 0.5;
  const roadClosed = !isPointToPoint;
  const road = new THREE.Mesh(
    buildRibbon(samples, (s) => -halfW(s), (s) => halfW(s), 0.02, 8, roadClosed, stepM),
    asphaltMat
  );
  road.receiveShadow = true;
  road.castShadow = false;
  group.add(road);

  const shoulderDryColor = isDirt ? 0x8a5432 : id === 'neo-tokyo' ? 0x2a3036 : 0x5a5348;
  const shoulderMat = new THREE.MeshStandardMaterial({
    color: shoulderDryColor,
    roughness: 0.9,
    metalness: 0.04
  });
  const shoulderDry = new THREE.Color(shoulderDryColor);
  const shoulderL = new THREE.Mesh(
    buildRibbon(samples, (s) => -halfW(s) - SHOULDER_WIDTH, (s) => -halfW(s), 0.0, 10, roadClosed, stepM),
    shoulderMat
  );
  const shoulderR = new THREE.Mesh(
    buildRibbon(samples, (s) => halfW(s), (s) => halfW(s) + SHOULDER_WIDTH, 0.0, 10, roadClosed, stepM),
    shoulderMat
  );
  shoulderL.receiveShadow = true;
  shoulderR.receiveShadow = true;
  group.add(shoulderL, shoulderR);

  const curbTex = canvasTexture(paintCurb(id === 'alpenpass-gp' ? 'gp' : 'street'), 1, 8, 4);
  textures.push(curbTex);
  const curbMat = new THREE.MeshStandardMaterial({
    map: curbTex,
    color: 0xffffff,
    roughness: 0.55,
    metalness: 0.04
  });
  if (!isDirt && !isPointToPoint) {
    const curbSamples = samples.filter((s) => Math.abs(s.curvature) > 0.012);
    if (curbSamples.length > 8) {
      const curbL = new THREE.Mesh(
        buildRibbon(samples, (s) => (Math.abs(s.curvature) > 0.012 ? -halfW(s) : -halfW(s) + 0.01), (s) => (Math.abs(s.curvature) > 0.012 ? -halfW(s) + CURB_WIDTH : -halfW(s) + 0.02), 0.035, 2),
        curbMat
      );
      const curbR = new THREE.Mesh(
        buildRibbon(samples, (s) => (Math.abs(s.curvature) > 0.012 ? halfW(s) - CURB_WIDTH : halfW(s) - 0.02), (s) => (Math.abs(s.curvature) > 0.012 ? halfW(s) : halfW(s) - 0.01), 0.035, 2),
        curbMat
      );
      group.add(curbL, curbR);
    }

    const barrierMat =
      id === 'neo-tokyo'
        ? new THREE.MeshStandardMaterial({ color: 0x4b5563, roughness: 0.45, metalness: 0.32, emissive: 0x0b1a28, emissiveIntensity: 0.6 })
        : new THREE.MeshStandardMaterial({ color: 0x9aa3ab, roughness: 0.38, metalness: 0.72 });
    const barrierH = id === 'neo-tokyo' ? 0.95 : 0.72;
    const barrierL = new THREE.Mesh(
      buildRibbon(
        samples,
        (s) => -halfW(s) - BARRIER_OFFSET,
        (s) => -halfW(s) - BARRIER_OFFSET + 0.12,
        barrierH * 0.5,
        6
      ),
      barrierMat
    );
    const barrierR = new THREE.Mesh(
      buildRibbon(
        samples,
        (s) => halfW(s) + BARRIER_OFFSET - 0.12,
        (s) => halfW(s) + BARRIER_OFFSET,
        barrierH * 0.5,
        6
      ),
      barrierMat
    );
    group.add(barrierL, barrierR);
    addStartGantry(group, samples[0], textures);
  } else {
    const bermMat = new THREE.MeshStandardMaterial({ color: 0x7a4528, roughness: 0.94, metalness: 0.02 });
    const bermL = new THREE.Mesh(
      buildRibbon(samples, (s) => -halfW(s) - 1.85, (s) => -halfW(s) - 0.08, 0.28, 6),
      bermMat
    );
    const bermR = new THREE.Mesh(
      buildRibbon(samples, (s) => halfW(s) + 0.08, (s) => halfW(s) + 1.85, 0.28, 6),
      bermMat
    );
    bermL.receiveShadow = true;
    bermR.receiveShadow = true;
    group.add(bermL, bermR);
    addMxStartGate(group, samples[0], textures);
    const finishSample = samples[Math.min(samples.length - 1, Math.round(8 / SAMPLE_STEP_M))];
    addMxFinishArch(group, finishSample, textures);
  }

  if (id === 'pacific-canyon') buildPacificScenery(group, samples, textures);
  else if (id === 'alpenpass-gp') buildAlpenScenery(group, samples, textures);
  else if (id === 'redwood-mx') buildRedwoodScenery(group, samples, textures);
  else if (id === 'neo-tokyo') buildTokyoScenery(group, samples, textures, def);
  else if (id === 'ca-84') buildCa84Scenery(proceduralSceneryGroup, group, samples, totalLength, textures);

  const sampleAtS = (s: number): TrackPointSample => {
    if (isPointToPoint) {
      const sw = clamp(s, 0, totalLength - 0.01);
      const f = sw / step;
      const i = Math.min(Math.floor(f), count - 2);
      const t = f - i;
      if (t < 1e-6) return copySample(samples[i], sw);
      return lerpSample(samples[i], samples[i + 1], t, sw);
    }
    const sw = wrapS(s, totalLength);
    const f = sw / step;
    const i = Math.floor(f) % count;
    const t = f - Math.floor(f);
    if (t < 1e-6) return copySample(samples[i], sw);
    return lerpSample(samples[i], samples[(i + 1) % count], t, sw);
  };

  const dist2 = (i: number, x: number, z: number): number => {
    const dx = samples[i].x - x;
    const dz = samples[i].z - z;
    return dx * dx + dz * dz;
  };

  const searchRange = (x: number, z: number, i0: number, i1: number): { index: number; d2: number } => {
    if (isPointToPoint) {
      const lo = clamp(i0, 0, count - 1);
      const hi = clamp(i1, 0, count - 1);
      let bestI = lo;
      let bestD = dist2(bestI, x, z);
      for (let i = lo + 1; i <= hi; i++) {
        const d = dist2(i, x, z);
        if (d < bestD) {
          bestD = d;
          bestI = i;
        }
      }
      return { index: bestI, d2: bestD };
    }
    let bestI = ((i0 % count) + count) % count;
    let bestD = dist2(bestI, x, z);
    const span = i1 - i0;
    for (let k = 0; k <= span; k++) {
      const i = ((i0 + k) % count + count) % count;
      const d = dist2(i, x, z);
      if (d < bestD) {
        bestD = d;
        bestI = i;
      }
    }
    return { index: bestI, d2: bestD };
  };

  const queryPosition = (x: number, z: number, hintS?: number): TrackQueryResult => {
    let bestI = 0;
    let bestD = Infinity;
    let usedLocal = false;
    const window = isPointToPoint ? QUERY_WINDOW * 2 : QUERY_WINDOW;

    if (hintS !== undefined) {
      const hintI = isPointToPoint
        ? clamp(Math.floor(clamp(hintS, 0, totalLength - 0.01) / step), 0, count - 1)
        : Math.floor(wrapS(hintS, totalLength) / step) % count;
      const local = searchRange(x, z, hintI - window, hintI + window);
      if (isPointToPoint) {
        if (local.d2 < 40 * 40) {
          bestI = local.index;
          bestD = local.d2;
          usedLocal = true;
        }
      } else {
        const edge = Math.min(
          (local.index - (hintI - window) + count) % count,
          (hintI + window - local.index + count) % count
        );
        if (edge > 3 && local.d2 < 28 * 28) {
          bestI = local.index;
          bestD = local.d2;
          usedLocal = true;
        }
      }
    }

    if (!usedLocal) {
      let coarseI = 0;
      let coarseD = Infinity;
      const coarseStep = isPointToPoint ? 12 : 8;
      for (let i = 0; i < count; i += coarseStep) {
        const d = dist2(i, x, z);
        if (d < coarseD) {
          coarseD = d;
          coarseI = i;
        }
      }
      const finePad = isPointToPoint ? 24 : 12;
      const fine = searchRange(x, z, coarseI - finePad, coarseI + finePad);
      bestI = fine.index;
      bestD = fine.d2;
    }

    const prev = isPointToPoint ? samples[Math.max(0, bestI - 1)] : samples[(bestI - 1 + count) % count];
    const next = isPointToPoint ? samples[Math.min(count - 1, bestI + 1)] : samples[(bestI + 1) % count];
    const cur = samples[bestI];

    const projectSeg = (a: TrackPointSample, b: TrackPointSample) => {
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const ab2 = abx * abx + abz * abz || 1;
      const t = clamp(((x - a.x) * abx + (z - a.z) * abz) / ab2, 0, 1);
      const px = a.x + abx * t;
      const pz = a.z + abz * t;
      const d2 = (px - x) * (px - x) + (pz - z) * (pz - z);
      const segS = isPointToPoint ? clamp(a.s + t * step, 0, totalLength - 0.01) : wrapS(a.s + t * step, totalLength);
      return { t, d2, s: segS };
    };

    const pPrev = projectSeg(prev, cur);
    const pNext = projectSeg(cur, next);
    const s = pPrev.d2 <= pNext.d2 ? pPrev.s : pNext.s;

    const sample = sampleAtS(s);
    const hx = sample.rx;
    const hz = sample.rz;
    const hLen = Math.hypot(hx, hz) || 1;
    const lateralOffset = ((x - sample.x) * hx + (z - sample.z) * hz) / hLen;
    const distFromCenter = Math.hypot(x - sample.x, z - sample.z);
    const absLat = Math.abs(lateralOffset);
    const half = sample.roadWidth * 0.5;
    const onCorner = Math.abs(sample.curvature) > 0.012;
    let surface: TrackQueryResult['surface'] = 'offtrack';
    if (absLat <= half - (onCorner ? CURB_WIDTH : 0.05)) surface = 'asphalt';
    else if (onCorner && absLat <= half + 0.12) surface = 'curb';
    else if (absLat <= half + SHOULDER_WIDTH) surface = 'shoulder';

    return {
      s,
      t: s / totalLength,
      lateralOffset,
      sample,
      surface,
      distFromCenter
    };
  };

  const getRecommendedSpeedMs = (s: number): number => {
    const sample = sampleAtS(s);
    const k = Math.abs(sample.curvature);
    if (isDirt) {
      if (k < 1e-4) return 42;
      const latG = 8.1 * (1 + Math.abs(sample.bankRad) * 1.85);
      return clamp(Math.sqrt(latG / k), 11, 42);
    }
    if (k < 1e-4) return 72;
    const latG = 9.4 * (1 + Math.abs(sample.bankRad) * 1.6);
    return clamp(Math.sqrt(latG / k), 16, 72);
  };

  const getMinimapPoints = (): Array<{ x: number; z: number }> => {
    const pts: Array<{ x: number; z: number }> = [];
    for (let i = 0; i < count; i += 6) pts.push({ x: samples[i].x, z: samples[i].z });
    return pts;
  };

  let boundEnvMap: THREE.Texture | null = null;
  const wetRoadMats: THREE.MeshStandardMaterial[] = [asphaltMat, shoulderMat, curbMat];

  const setWetness = (wetness: number, envMap?: THREE.Texture | null): void => {
    const w = clamp(wetness, 0, 1);
    const nextMap = envMap === undefined ? boundEnvMap : envMap;
    const mapChanged = nextMap !== boundEnvMap;
    boundEnvMap = nextMap ?? null;

    if (isDirt) {
      if (dirtWetTex) asphaltMat.map = w > 0.28 ? dirtWetTex : asphaltTex;
      asphaltMat.color.setRGB(lerp(1, 0.52, w), lerp(1, 0.4, w), lerp(1, 0.3, w));
      asphaltMat.roughness = lerp(dryAsphaltRough, wetAsphaltRough, w);
      asphaltMat.metalness = lerp(0.02, 0.18, w);
      asphaltMat.envMapIntensity = 0.12 + w * 0.95;
      asphaltMat.needsUpdate = true;
    } else {
      const shade = 1 - w * 0.26;
      asphaltMat.color.setRGB(shade, shade * 1.01, shade * 1.04);
      asphaltMat.roughness = lerp(dryAsphaltRough, wetAsphaltRough, w);
      asphaltMat.metalness = lerp(0.05, 0.38, w);
      asphaltMat.envMapIntensity = 0.25 + w * 1.35;
    }

    shoulderMat.color.copy(shoulderDry).multiplyScalar(1 - w * (isDirt ? 0.34 : 0.22));
    shoulderMat.roughness = lerp(isDirt ? 0.94 : 0.9, isDirt ? 0.3 : 0.28, w);
    shoulderMat.metalness = lerp(0.04, isDirt ? 0.12 : 0.22, w);
    shoulderMat.envMapIntensity = 0.18 + w * 0.85;

    curbMat.color.setRGB(1 - w * 0.12, 1 - w * 0.1, 1 - w * 0.08);
    curbMat.roughness = lerp(0.55, 0.18, w);
    curbMat.metalness = lerp(0.04, 0.28, w);
    curbMat.envMapIntensity = 0.2 + w * 1.05;

    if (mapChanged) {
      for (const mat of wetRoadMats) {
        mat.envMap = boundEnvMap;
        mat.needsUpdate = true;
      }
    }
  };

  setWetness(0, null);

  return {
    id: def.id,
    name: def.name,
    subtitle: def.subtitle,
    location: def.location,
    defaultTimeOfDay: def.defaultTimeOfDay,
    totalLength,
    roadWidth: def.roadWidth,
    isDirt,
    isPointToPoint,
    geoOrigin:
      id === 'ca-84'
        ? { lat: CA84_REAL_DATA.originLat, lon: CA84_REAL_DATA.originLon, elevM: CA84_REAL_DATA.originElevM }
        : undefined,
    group,
    sampleAtS,
    queryPosition,
    getMinimapPoints,
    getRecommendedSpeedMs,
    setWetness,
    setProceduralSceneryVisible: (visible: boolean) => {
      proceduralSceneryGroup.visible = visible;
    },
    dispose: () => {
      disposeObject(group);
      for (const tex of textures) tex.dispose();
      group.clear();
    }
  };
}
