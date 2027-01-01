import fs from 'node:fs';
import path from 'node:path';

const BIKES_TS = path.resolve(process.cwd(), 'src/data/bikes.generated.ts');
const OUT_DIR = path.resolve(process.cwd(), 'public/dashes');
const MANIFEST_PATH = path.join(OUT_DIR, 'manifest.json');

const DASH_KEYWORDS = /dash|cockpit|instrument|speedo|tacho|taki|gauge|meter|cluster|display|tacho|compteur|cruscotto|armaturen|tacho|odometer|dial/i;
const BAD_KEYWORDS = /logo|emblem|badge|diagram|drawing|map|flag|helmet|engine|wheel|tire|seat|exhaust|tail|rear|side|profile|fairing|headlight|mirror|brake|fork|rider|crash|race/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readBikes() {
  const src = fs.readFileSync(BIKES_TS, 'utf8');
  const marker = 'export const BIKES: BikeSpec[] = ';
  const arrStart = src.indexOf(marker) + marker.length;
  const arrEnd = src.indexOf('\n];', arrStart) + 2;
  return JSON.parse(src.slice(arrStart, arrEnd));
}

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'MotoFitApex/1.0 (https://localhost/motofit-apex; motorcycle simulator)' }
  });
  if (res.status === 429) {
    await sleep(600);
    const res2 = await fetch(url, {
      headers: { 'User-Agent': 'MotoFitApex/1.0 (https://localhost/motofit-apex; motorcycle simulator)' }
    });
    if (!res2.ok) return null;
    return res2.json();
  }
  if (!res.ok) return null;
  return res.json();
}

async function searchCommonsDash(queries) {
  for (const q of queries) {
    const url =
      'https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6' +
      `&gsrsearch=${encodeURIComponent(q)}&gsrlimit=8&prop=imageinfo&iiprop=url|size|mime&iiurlwidth=1024&format=json`;
    const data = await fetchJson(url);
    const pages = Object.values(data?.query?.pages || {});
    const scored = [];
    for (const p of pages) {
      const title = String(p.title || '');
      const info = p.imageinfo?.[0];
      if (!info || !info.thumburl) continue;
      if (!/^image\/(jpeg|png|webp)$/i.test(info.mime || '')) continue;
      if ((info.width || 0) < 400 || (info.height || 0) < 220) continue;
      const aspect = info.width / info.height;
      if (aspect < 0.85 || aspect > 3.2) continue;
      if (!DASH_KEYWORDS.test(title)) continue;
      if (BAD_KEYWORDS.test(title)) continue;
      let score = 10;
      if (/dashboard|instrument|cockpit|cluster|speedometer|tachometer|cruscotto|tacho/i.test(title)) score += 10;
      if (aspect >= 1.2 && aspect <= 2.2) score += 5;
      scored.push({ title, url: info.thumburl, origUrl: info.url, width: info.width, height: info.height, score });
    }
    scored.sort((a, b) => b.score - a.score);
    if (scored.length > 0) return scored[0];
    await sleep(160);
  }
  return null;
}

// Curated search queries for every bike in our 43-bike roster (exact model first, then family instrument cluster)
function queriesFor(bike) {
  const mk = bike.make;
  const nm = bike.name.replace(/\s*\(2001\)/, '').replace(/\s*Turbo$/i, '').replace(/\s*1100$/, '');
  const list = [
    `${mk} ${nm} dashboard`,
    `${mk} ${nm} cockpit`,
    `${mk} ${nm} instrument`,
    `${mk} ${nm} speedometer`,
    `${mk} ${nm} tachometer`,
    `${mk} ${nm} tacho`
  ];
  if (bike.id === 'ducati-748' || bike.id === 'ducati-916') {
    list.push('Ducati 916 instrument', 'Ducati 996 dashboard', 'Ducati 748 cockpit');
  } else if (bike.id === 'ducati-900ss' || bike.id === 'ducati-st4') {
    list.push('Ducati Supersport instrument', 'Ducati Monster instrument', 'Ducati tachometer');
  } else if (bike.id.includes('scrambler')) {
    list.push(`${mk} Scrambler speedometer`, `${mk} Scrambler instrument`);
  } else if (bike.id === 'honda-cbr900rr') {
    list.push('Honda Fireblade instrument', 'Honda CBR900RR tachometer', 'Honda CBR dashboard');
  } else if (bike.id === 'honda-cbr1100xx') {
    list.push('CBR1100XX speedometer', 'Honda Blackbird dashboard', 'CBR1100XX instrument');
  } else if (bike.id === 'honda-vfr750f') {
    list.push('Honda VFR750 instrument', 'Honda VFR dashboard', 'Honda VFR800 instrument');
  } else if (bike.id === 'honda-cbr600rr') {
    list.push('CBR600RR tachometer', 'CBR600RR cockpit', 'CBR600RR instrument');
  } else if (bike.id === 'suzuki-hayabusa' || bike.id === 'suzuki-hayabusa-turbo' || bike.id === 'big-cc-racing') {
    list.push('GSX1300R speedometer', 'Suzuki Hayabusa instrument', 'Hayabusa tachometer', 'Hayabusa cockpit');
  } else if (bike.id === 'kawasaki-ninja-h2') {
    list.push('Kawasaki H2 instrument', 'Kawasaki H2 cockpit', 'Kawasaki Ninja H2 dashboard');
  } else if (bike.id.startsWith('moto-guzzi')) {
    list.push('Moto Guzzi V7 speedometer', 'Moto Guzzi instrument', 'Moto Guzzi tachometer');
  } else if (bike.id.startsWith('triumph-')) {
    list.push(`Triumph ${nm} speedometer`, 'Triumph Bonneville speedometer', 'Triumph Speed Triple instrument', 'Triumph Thruxton instrument');
  } else if (bike.id.startsWith('yamaha-yzf-')) {
    list.push(`${nm} tachometer`, `${nm} instrument`, 'Yamaha R1 tachometer', 'Yamaha R6 tachometer');
  }
  return list;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const bikes = readBikes();
  const manifest = {};
  const urlCache = new Map(); // reuse file if exact same Wikimedia URL already downloaded
  let foundCount = 0;

  for (const bike of bikes) {
    const outFile = path.join(OUT_DIR, `${bike.id}.jpg`);
    const hit = await searchCommonsDash(queriesFor(bike));
    if (!hit) {
      console.log(`[miss] ${bike.id}`);
      continue;
    }
    try {
      let buf = urlCache.get(hit.url);
      if (!buf) {
        const res = await fetch(hit.url, {
          headers: { 'User-Agent': 'MotoFitApex/1.0 (https://localhost/motofit-apex; motorcycle simulator)' }
        });
        if (!res.ok) continue;
        buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < 4000) continue;
        urlCache.set(hit.url, buf);
      }
      fs.writeFileSync(outFile, buf);
      manifest[bike.id] = {
        file: `/dashes/${bike.id}.jpg`,
        title: hit.title,
        source: hit.origUrl
      };
      foundCount++;
      console.log(`[ok]   ${bike.id.padEnd(30)} <- ${hit.title}`);
    } catch (err) {
      console.log(`[err]  ${bike.id}: ${err.message}`);
    }
    await sleep(180);
  }

  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2), 'utf8');
  console.log(`\nDone! Downloaded real Wikimedia Commons dashboard photos for ${foundCount} / ${bikes.length} bikes.`);
}

main();
