import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// Fetch real California State Route 84 (Palo Alto / Woodside -> Skyline / Alice's -> La Honda -> San Gregorio / Hwy 1 Ocean)
// 1. Real OpenStreetMap road geometry via OSRM
// 2. Real USGS/SRTM terrain elevation via AWS Open Data Terrarium DEM tiles (zero rate limits!)
const OUT_RAW = path.resolve(process.cwd(), 'data/ca84-raw.json');
const TMP_DIR = path.resolve(process.cwd(), 'data/.tmp-dem');

const WAYPOINTS = [
  [-122.2285, 37.4508], // Palo Alto / Woodside Rd
  [-122.2539, 37.4299], // Woodside Village (CA-84)
  [-122.2654, 37.3865], // Skyline Blvd & CA-84 (Alice's Restaurant)
  [-122.2742, 37.3191], // La Honda (CA-84)
  [-122.3865, 37.3266], // San Gregorio (CA-84)
  [-122.3995, 37.3243]  // Pacific Ocean — CA-84 & CA-1 (San Gregorio State Beach)
];

function haversineM(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Slippy-map Web Mercator tile coordinates
function latLonToTileFloat(lat, lon, z) {
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const latRad = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { x, y };
}

const tileCache = new Map();
async function getTerrariumTile(z, tx, ty) {
  const key = `${z}/${tx}/${ty}`;
  if (tileCache.has(key)) return tileCache.get(key);
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const pngPath = path.join(TMP_DIR, `dem_${z}_${tx}_${ty}.png`);
  if (!fs.existsSync(pngPath)) {
    const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${tx}/${ty}.png`;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`Terrarium tile ${key} HTTP ${r.status}`);
    fs.writeFileSync(pngPath, Buffer.from(await r.arrayBuffer()));
  }
  // Decode 256x256 PNG to raw RGB24 via ffmpeg
  const rgb = execFileSync('ffmpeg', [
    '-v', 'error', '-i', pngPath, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'
  ], { maxBuffer: 2 * 1024 * 1024 });
  tileCache.set(key, rgb);
  return rgb;
}

async function sampleElevationM(lat, lon, z = 12) {
  const { x, y } = latLonToTileFloat(lat, lon, z);
  const tx = Math.floor(x);
  const ty = Math.floor(y);
  const px = Math.min(255, Math.max(0, Math.floor((x - tx) * 256)));
  const py = Math.min(255, Math.max(0, Math.floor((y - ty) * 256)));
  const rgb = await getTerrariumTile(z, tx, ty);
  const idx = (py * 256 + px) * 3;
  const R = rgb[idx], G = rgb[idx + 1], B = rgb[idx + 2];
  return (R * 256 + G + B / 256) - 32768;
}

const coordStr = WAYPOINTS.map(([lon, lat]) => `${lon},${lat}`).join(';');
const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=geojson&steps=false`;
console.log('Fetching live OSM CA-84 route via OSRM...');
const res = await fetch(osrmUrl, { headers: { 'User-Agent': 'TuckNRoll-MotoSim/1.0' } });
if (!res.ok) throw new Error('OSRM HTTP ' + res.status);
const json = await res.json();
const route = json.routes?.[0];
if (!route?.geometry?.coordinates?.length) throw new Error('No OSRM route returned');

const coords = route.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
let totalM = 0;
for (let i = 1; i < coords.length; i++) {
  totalM += haversineM(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
}
console.log(`Real OSM CA-84 centerline: ${coords.length} vertices, ${(totalM / 1000).toFixed(2)} km (${(totalM / 1609.34).toFixed(2)} miles)`);

// Resample evenly every 45 meters along the road (~1018 clean control points!)
const STEP_M = 45;
const resampled = [{ lat: coords[0][0], lon: coords[0][1], s: 0 }];
let acc = 0;
let nextS = STEP_M;
for (let i = 1; i < coords.length; i++) {
  const [la1, lo1] = coords[i - 1];
  const [la2, lo2] = coords[i];
  const seg = haversineM(la1, lo1, la2, lo2);
  while (acc + seg >= nextS) {
    const t = (nextS - acc) / Math.max(seg, 1e-6);
    resampled.push({ lat: la1 + (la2 - la1) * t, lon: lo1 + (lo2 - lo1) * t, s: nextS });
    nextS += STEP_M;
  }
  acc += seg;
}
const last = coords[coords.length - 1];
resampled.push({ lat: last[0], lon: last[1], s: totalM });

console.log(`Sampling real Terrarium DEM elevation for ${resampled.length} points + left/right Santa Cruz hillsides...`);
const M_PER_LAT = 111132;
const M_PER_LON = 111320 * Math.cos((37.38 * Math.PI) / 180);

const elevs = [];
const leftDeltas = [];
const rightDeltas = [];
for (let i = 0; i < resampled.length; i++) {
  const p = resampled[i];
  const e = await sampleElevationM(p.lat, p.lon, 12);
  elevs.push(e);

  const prev = resampled[Math.max(0, i - 1)];
  const next = resampled[Math.min(resampled.length - 1, i + 1)];
  const dx = (next.lon - prev.lon) * M_PER_LON;
  const dz = (next.lat - prev.lat) * M_PER_LAT;
  const len = Math.hypot(dx, dz) || 1;
  const rx = dz / len;
  const ry = -dx / len;
  const offsetM = 55;
  const eL = await sampleElevationM(p.lat - (ry * offsetM) / M_PER_LAT, p.lon - (rx * offsetM) / M_PER_LON, 12);
  const eR = await sampleElevationM(p.lat + (ry * offsetM) / M_PER_LAT, p.lon + (rx * offsetM) / M_PER_LON, 12);
  leftDeltas.push(eL - e);
  rightDeltas.push(eR - e);
}
console.log(`Downloaded & decoded ${tileCache.size} Terrarium DEM tiles!`);

// Smooth centerline elevation gently (2 passes) so grades feel like paved California asphalt, not pixelated DEM steps
let smoothElev = [...elevs];
for (let pass = 0; pass < 2; pass++) {
  smoothElev = smoothElev.map((e, i) => {
    const a = smoothElev[Math.max(0, i - 1)];
    const b = smoothElev[Math.min(smoothElev.length - 1, i + 1)];
    return Number(((a + e * 2 + b) / 4).toFixed(2));
  });
}

const minE = Math.min(...smoothElev);
const maxE = Math.max(...smoothElev);

const landmarkTargets = [
  { name: 'PALO ALTO / WOODSIDE RD', lat: 37.4508, lon: -122.2285 },
  { name: 'WOODSIDE VILLAGE', lat: 37.4299, lon: -122.2539 },
  { name: "SKYLINE BLVD · ALICE'S", lat: 37.3865, lon: -122.2654 },
  { name: 'LA HONDA REDWOODS', lat: 37.3191, lon: -122.2742 },
  { name: 'SAN GREGORIO', lat: 37.3266, lon: -122.3865 },
  { name: 'PACIFIC OCEAN · HWY 1', lat: 37.3243, lon: -122.3995 }
];
const landmarks = landmarkTargets.map((lm) => {
  let bestI = 0, bestD = Infinity;
  for (let i = 0; i < resampled.length; i++) {
    const d = haversineM(resampled[i].lat, resampled[i].lon, lm.lat, lm.lon);
    if (d < bestD) { bestD = d; bestI = i; }
  }
  return { name: lm.name, s: Math.round(resampled[bestI].s), elevM: Math.round(smoothElev[bestI]) };
});

console.log(`Real elevation profile: ${minE.toFixed(1)}m -> ${maxE.toFixed(1)}m (${Math.round(maxE * 3.28084)} ft peak at Skyline!)`);
console.log('Landmarks:', landmarks);

const originLat = resampled[0].lat;
const originLon = resampled[0].lon;
const originElev = smoothElev[0];

const out = {
  name: 'CA-84: Palo Alto to Pacific Ocean',
  originLat: Number(originLat.toFixed(6)),
  originLon: Number(originLon.toFixed(6)),
  originElevM: Number(originElev.toFixed(2)),
  totalMeters: Math.round(totalM),
  stepMeters: STEP_M,
  minElevM: Number(minE.toFixed(1)),
  maxElevM: Number(maxE.toFixed(1)),
  landmarks,
  // Compact tuple: [xEastM, yUpM, zSouthM, leftHillDeltaM, rightHillDeltaM]
  enuPoints: resampled.map((p, i) => [
    Number(((p.lon - originLon) * M_PER_LON).toFixed(1)),
    Number((smoothElev[i] - originElev).toFixed(1)),
    Number((-(p.lat - originLat) * M_PER_LAT).toFixed(1)),
    Number(leftDeltas[i].toFixed(1)),
    Number(rightDeltas[i].toFixed(1))
  ])
};

fs.mkdirSync(path.dirname(OUT_RAW), { recursive: true });
fs.writeFileSync(OUT_RAW, JSON.stringify(out), 'utf8');
fs.rmSync(TMP_DIR, { recursive: true, force: true });
console.log('Wrote:', OUT_RAW, `(${Math.round(fs.statSync(OUT_RAW).size / 1024)} KB)`);
