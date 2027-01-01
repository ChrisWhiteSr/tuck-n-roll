import fs from 'node:fs';
import path from 'node:path';

export const ENGINE_SOUNDS_DIR = path.resolve(process.cwd(), 'Engine sounds');
const BIKES_TS = path.resolve(process.cwd(), 'src/data/bikes.generated.ts');

const AUDIO_EXT = /\.(mp3|wav|ogg|m4a|flac|opus|webm)$/i;

// Explicit aliases for natural filenames dropped by an audio-hunting agent
const ALIAS_RULES = [
  { test: /turbo.*hayabusa|hayabusa.*turbo/i, ids: ['suzuki-hayabusa-turbo', 'big-cc-racing'] },
  { test: /big\s*cc/i, ids: ['big-cc-racing'] },
  { test: /hayabusa|gsx\s*1300/i, ids: ['suzuki-hayabusa'] },
  { test: /griso\s*1100|v11/i, ids: ['moto-guzzi-v11-sport'] },
  { test: /xr\s*100/i, ids: ['honda-xr100r'] },
  { test: /cbr\s*1100|blackbird/i, ids: ['honda-cbr1100xx'] },
  { test: /cbr\s*900|fireblade/i, ids: ['honda-cbr900rr'] },
  { test: /cbr\s*600/i, ids: ['honda-cbr600rr'] },
  { test: /vfr\s*750/i, ids: ['honda-vfr750f'] },
  { test: /cb\s*500/i, ids: ['honda-cb500f'] },
  { test: /ninja\s*h2|\bh2r?\b/i, ids: ['kawasaki-ninja-h2'] },
  { test: /eliminator\s*450/i, ids: ['kawasaki-eliminator-450'] },
  { test: /z\s*400/i, ids: ['kawasaki-z400'] },
  { test: /ducati.*748|\b748\b/i, ids: ['ducati-748'] },
  { test: /ducati.*916|\b916\b/i, ids: ['ducati-916'] },
  { test: /ducati.*st4|\bst4\b/i, ids: ['ducati-st4'] },
  { test: /ducati.*900\s*ss|\b900ss\b/i, ids: ['ducati-900ss'] },
  { test: /ducati.*scrambler.*cafe/i, ids: ['ducati-scrambler-cafe-racer'] },
  { test: /ducati.*scrambler/i, ids: ['ducati-scrambler-icon', 'ducati-scrambler-cafe-racer'] },
  { test: /rs\s*660/i, ids: ['aprilia-rs660'] },
  { test: /svartpilen\s*801/i, ids: ['husqvarna-svartpilen-801'] },
  { test: /svartpilen\s*401/i, ids: ['husqvarna-svartpilen-401'] },
  { test: /vitpilen\s*701/i, ids: ['husqvarna-vitpilen-701'] },
  { test: /v7.*stone.*corsa|v7.*850/i, ids: ['moto-guzzi-v7-stone-corsa'] },
  { test: /v7.*iii.*racer/i, ids: ['moto-guzzi-v7-iii-racer'] },
  { test: /v7.*iii.*stone/i, ids: ['moto-guzzi-v7-iii-stone'] },
  { test: /v7.*racer|moto\s*guzzi.*v7/i, ids: ['moto-guzzi-v7-racer'] },
  { test: /continental\s*gt|gt\s*650|royal\s*enfield/i, ids: ['royal-enfield-continental-gt-650'] },
  { test: /sprint\s*st/i, ids: ['triumph-sprint-st'] },
  { test: /speed\s*triple/i, ids: ['triumph-speed-triple-2001'] },
  { test: /thruxton\s*rs|thruxton\s*1200/i, ids: ['triumph-thruxton-rs'] },
  { test: /thruxton\s*400/i, ids: ['triumph-thruxton-400'] },
  { test: /thruxton/i, ids: ['triumph-thruxton'] },
  { test: /street\s*cup/i, ids: ['triumph-street-cup'] },
  { test: /street\s*twin/i, ids: ['triumph-street-twin'] },
  { test: /speed\s*400/i, ids: ['triumph-speed-400'] },
  { test: /scrambler\s*400/i, ids: ['triumph-scrambler-400-x'] },
  { test: /bonneville/i, ids: ['triumph-bonneville'] },
  { test: /xsr\s*900/i, ids: ['yamaha-xsr900'] },
  { test: /xsr\s*700/i, ids: ['yamaha-xsr700'] },
  { test: /yzf[\s-]*r1|yamaha\s*r1|\br1\b/i, ids: ['yamaha-yzf-r1'] },
  { test: /yzf[\s-]*r6|yamaha\s*r6|\br6\b/i, ids: ['yamaha-yzf-r6'] },
  { test: /yzf[\s-]*r3|yamaha\s*r3|\br3\b/i, ids: ['yamaha-yzf-r3'] },
  { test: /ktm.*250|250\s*sx|250r/i, ids: ['ktm-250-sx'] },
  { test: /yz\s*490/i, ids: ['yamaha-yz490-1989'] },
  { test: /cr\s*80/i, ids: ['honda-cr80r-90s'] },
  { test: /cr\s*500/i, ids: ['honda-cr500r'] }
];

// Same-engine-family fallbacks (ONLY used if the bike doesn't have its own exact audio file yet!)
const SIBLING_FALLBACKS = {
  'ducati-916': ['ducati-748', 'ducati-st4'],
  'ducati-st4': ['ducati-916', 'ducati-748'],
  'ducati-900ss': ['ducati-scrambler-icon', 'ducati-748'],
  'ducati-scrambler-cafe-racer': ['ducati-scrambler-icon'],
  'moto-guzzi-v7-racer': ['moto-guzzi-v7-iii-stone', 'moto-guzzi-v11-sport'],
  'moto-guzzi-v7-iii-racer': ['moto-guzzi-v7-racer', 'moto-guzzi-v11-sport'],
  'moto-guzzi-v7-iii-stone': ['moto-guzzi-v7-racer', 'moto-guzzi-v11-sport'],
  'moto-guzzi-v7-stone-corsa': ['moto-guzzi-v7-racer', 'moto-guzzi-v11-sport'],
  'honda-cbr900rr': ['honda-cbr1100xx', 'honda-cbr600rr'],
  'yamaha-yzf-r6': ['honda-cbr600rr'],
  'big-cc-racing': ['suzuki-hayabusa-turbo', 'suzuki-hayabusa'],
  'triumph-street-cup': ['triumph-street-twin', 'triumph-thruxton-rs'],
  'triumph-thruxton-400': ['triumph-speed-400', 'triumph-scrambler-400-x'],
  'triumph-scrambler-400-x': ['triumph-speed-400']
};

function readBikeIds() {
  try {
    const src = fs.readFileSync(BIKES_TS, 'utf8');
    const marker = 'export const BIKES: BikeSpec[] = ';
    const arrStart = src.indexOf(marker) + marker.length;
    const arrEnd = src.indexOf('\n];', arrStart) + 2;
    return JSON.parse(src.slice(arrStart, arrEnd));
  } catch {
    return [];
  }
}

function norm(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function scanEngineSoundsManifest() {
  const manifest = {};
  const filesFound = [];

  // 1. Scan Engine sounds/ folder (ignoring in-progress _tmp_* / *.part downloads!)
  if (fs.existsSync(ENGINE_SOUNDS_DIR)) {
    const entries = fs.readdirSync(ENGINE_SOUNDS_DIR, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const name = ent.name;
      if (name.startsWith('_tmp') || name.startsWith('.') || /\.part$/i.test(name)) continue;
      if (!AUDIO_EXT.test(name)) continue;
      const fullPath = path.join(ENGINE_SOUNDS_DIR, name);
      const stat = fs.statSync(fullPath);
      if (stat.size < 8192) continue;
      filesFound.push({ name, size: stat.size, mtimeMs: stat.mtimeMs });
    }
  }

  const bikes = readBikeIds();
  const bikeById = new Map(bikes.map((b) => [b.id, b]));

  // Pass 1: Match each file via explicit alias rules first, then exact normalized bike name match
  for (const f of filesFound) {
    const base = f.name.replace(AUDIO_EXT, '');
    let matchedIds = [];

    for (const rule of ALIAS_RULES) {
      if (rule.test.test(base)) {
        matchedIds = rule.ids;
        break;
      }
    }

    if (matchedIds.length === 0) {
      const nb = norm(base);
      for (const b of bikes) {
        const full = norm(`${b.make} ${b.name}`);
        if (nb === full || nb === norm(b.id) || (nb.length >= 6 && full.includes(nb))) {
          matchedIds.push(b.id);
        }
      }
    }

    for (const id of matchedIds) {
      if (!bikeById.has(id)) continue;
      const url = `/api/audio/file/${encodeURIComponent(f.name)}`;
      // Prefer exact primary match (first id in rule) over secondary
      if (!manifest[id] || manifest[id].sibling) {
        manifest[id] = {
          file: url,
          filename: f.name,
          exact: true,
          sibling: false,
          sizeBytes: f.size
        };
      }
    }
  }

  // Pass 2: Also check public/audio/bikes/manifest.json if present
  const pubManifestPath = path.resolve(process.cwd(), 'public/audio/bikes/manifest.json');
  if (fs.existsSync(pubManifestPath)) {
    try {
      const pub = JSON.parse(fs.readFileSync(pubManifestPath, 'utf8'));
      for (const [id, entry] of Object.entries(pub)) {
        if (!manifest[id] && entry && typeof entry === 'object' && entry.file) {
          manifest[id] = { ...entry, exact: true, sibling: false };
        }
      }
    } catch { /* ignore */ }
  }

  // Pass 3: Fill close engine-family siblings so related bikes immediately benefit until their exact file arrives
  for (const [id, siblings] of Object.entries(SIBLING_FALLBACKS)) {
    if (manifest[id]) continue;
    for (const sib of siblings) {
      if (manifest[sib] && manifest[sib].exact) {
        manifest[id] = {
          ...manifest[sib],
          exact: false,
          sibling: true,
          siblingOf: sib
        };
        break;
      }
    }
  }

  return {
    filesCount: filesFound.length,
    matchedBikesCount: Object.keys(manifest).length,
    exactCount: Object.values(manifest).filter((m) => m.exact).length,
    manifest
  };
}
