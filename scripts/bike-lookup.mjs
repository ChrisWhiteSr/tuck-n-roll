import fs from 'node:fs';
import path from 'node:path';

export const CUSTOM_BIKES_PATH = path.resolve(process.cwd(), 'data/custom-bikes.json');
const CYCLE_ERGO_MODELS_PATH = 'C:\\Users\\varmi\\Desktop\\Cycle Ergo\\data\\cycle_ergo_models.json';

const BRAND_COLORS = {
  ducati: '#cc2222',
  aprilia: '#d62d26',
  kawasaki: '#2eb840',
  yamaha: '#1f5fd6',
  honda: '#cc2a28',
  suzuki: '#2166d6',
  bmw: '#dce2ea',
  ktm: '#f06a1a',
  triumph: '#8e98a4',
  husqvarna: '#d7b23a',
  'moto guzzi': '#2f9e5a',
  'royal enfield': '#b23a3a',
  'harley-davidson': '#2b2f36',
  harley: '#2b2f36',
  indian: '#8f2228',
  'mv agusta': '#c4232b',
  zero: '#c9a227',
  livewire: '#e2712a',
  energica: '#28a6b8',
  stark: '#d9dde2',
  benelli: '#3d994e',
  cfmoto: '#2998b8',
  norton: '#adb5bf',
  bimota: '#c92e2e',
  buell: '#2c5fb8',
  vespa: '#3fa796'
};

export function classifyEngine(eng, make = '', name = '') {
  const s = `${eng || ''} ${make} ${name}`.toLowerCase();
  if (s.includes('electric') || s.includes('kwh') || s.includes('pmsm')) return 'electric';
  if (/2[- ]?stroke|two[- ]?stroke|cr500|cr80|yz490|250\s*sx|ktm\s*250r/i.test(s)) return 'two-stroke';
  if (/\bv[- ]?4\b|v4/.test(s)) return 'v4';
  if (s.includes('crossplane') || (s.includes('yamaha') && /\b(yzf-?r1|r1m|mt-?10|fz-?10)\b/.test(s))) {
    return 'crossplane-i4';
  }
  if (/\b(inline[- ]?four|inline[- ]?4|straight[- ]?4|straight[- ]?four|i4|four[- ]?cylinder|4[- ]?cylinder)\b/.test(s)) {
    return 'inline-four';
  }
  if (/\b(boxer|flat[- ]?twin|horizontally opposed)\b/.test(s)) return 'boxer';
  if (/\b(triple|inline[- ]?three|inline[- ]?3|three[- ]?cylinder|3[- ]?cylinder)\b/.test(s)) return 'triple';
  if (s.includes('l-twin') || (s.includes('ducati') && /\b(twin|v-twin|2-cylinder|desmo)\b/.test(s) && !s.includes('v4'))) {
    return 'l-twin';
  }
  if (s.includes('v-twin') || s.includes('v twin') || s.includes('v2')) {
    return make.toLowerCase().includes('guzzi') ? 'transverse-v-twin' : 'v-twin';
  }
  if (s.includes('parallel twin') || s.includes('parallel-twin') || s.includes('inline-twin') || s.includes('inline twin') || s.includes('two-cylinder') || s.includes('2-cylinder')) {
    return 'parallel-twin';
  }
  if (/\b(single[- ]?cylinder|1[- ]?cylinder|thumper|monocylinder|single\s*overhead)\b/.test(s) || /\b\d+\s*cc\s+(?:air-cooled\s+|liquid-cooled\s+)?single\b/.test(s) || s.trim() === 'single') {
    return 'single';
  }
  return 'parallel-twin';
}

export function parseDisplacementCc(eng) {
  const m = /(\d[\d,.]*)\s*cc/i.exec(eng || '');
  if (!m) return 0;
  return Math.round(parseFloat(m[1].replace(/,/g, '')));
}

export function derivePerformance(b) {
  const engineType = classifyEngine(b.eng, b.make, b.name);
  const cc = parseDisplacementCc(b.eng);
  const isElectric = engineType === 'electric';

  let hp = b.hp;
  let nm = b.nm;
  if (hp == null || !Number.isFinite(hp)) {
    if (b.id === 'real-motors-ares') hp = 95;
    else if (cc >= 950 && b.cls === 'sport') hp = 195;
    else if (cc >= 580 && b.cls === 'sport') hp = 115;
    else hp = b.cls === 'sport' ? 110 : b.cls === 'cafe' ? 85 : 68;
  }
  if (nm == null || !Number.isFinite(nm)) {
    if (b.id === 'arc-vector') nm = 148;
    else if (b.id === 'real-motors-ares') nm = 160;
    else nm = isElectric ? Math.round(hp * 1.45) : Math.round(hp * 0.78);
  }

  const effectiveNm = b.id === 'stark-varg-sm' ? 195 : b.id === 'maeving-rm2' ? 92 : nm;

  let redlineRpm = 9500;
  let idleRpm = 1250;
  let peakHpRpm = 8500;
  let peakNmRpm = 6500;
  let gears = 6;

  switch (engineType) {
    case 'electric':
      redlineRpm = 14000;
      idleRpm = 0;
      peakHpRpm = 9000;
      peakNmRpm = 1500;
      gears = 1;
      break;
    case 'inline-four':
      redlineRpm = cc > 0 && cc <= 680 ? 15800 : cc >= 1250 ? 11500 : 14200;
      idleRpm = 1300;
      peakHpRpm = Math.round(redlineRpm * 0.91);
      peakNmRpm = Math.round(redlineRpm * 0.76);
      gears = 6;
      break;
    case 'crossplane-i4':
      redlineRpm = 14000;
      idleRpm = 1250;
      peakHpRpm = 13000;
      peakNmRpm = 10800;
      gears = 6;
      break;
    case 'v4':
      redlineRpm = cc >= 990 ? 14500 : 11500;
      idleRpm = 1250;
      peakHpRpm = Math.round(redlineRpm * 0.90);
      peakNmRpm = Math.round(redlineRpm * 0.74);
      gears = 6;
      break;
    case 'triple':
      redlineRpm = cc <= 800 ? 12600 : 11200;
      idleRpm = 1250;
      peakHpRpm = Math.round(redlineRpm * 0.90);
      peakNmRpm = Math.round(redlineRpm * 0.76);
      gears = 6;
      break;
    case 'l-twin':
      redlineRpm = cc >= 1000 && b.cls === 'sport' ? 11000 : 9500;
      idleRpm = 1150;
      peakHpRpm = Math.round(redlineRpm * 0.87);
      peakNmRpm = Math.round(redlineRpm * 0.68);
      gears = 6;
      break;
    case 'transverse-v-twin':
    case 'boxer':
      redlineRpm = engineType === 'boxer' ? 8800 : 7800;
      idleRpm = 1100;
      peakHpRpm = Math.round(redlineRpm * 0.86);
      peakNmRpm = Math.round(redlineRpm * 0.66);
      gears = 6;
      break;
    case 'v-twin':
      redlineRpm = b.cls === 'cruiser' ? 6800 : 9800;
      idleRpm = b.cls === 'cruiser' ? 950 : 1200;
      peakHpRpm = Math.round(redlineRpm * 0.85);
      peakNmRpm = Math.round(redlineRpm * 0.64);
      gears = 6;
      break;
    case 'two-stroke':
      redlineRpm = cc <= 125 ? 13200 : cc <= 280 ? 10400 : 8200;
      idleRpm = 1750;
      peakHpRpm = Math.round(redlineRpm * 0.87);
      peakNmRpm = Math.round(redlineRpm * 0.76);
      gears = 5;
      break;
    case 'single':
      redlineRpm = cc >= 600 ? 8800 : 9500;
      idleRpm = 1450;
      peakHpRpm = cc >= 600 ? 8000 : 8500;
      peakNmRpm = cc >= 600 ? 6500 : 7000;
      gears = 6;
      break;
    case 'parallel-twin':
    default:
      redlineRpm = b.id === 'aprilia-rs660' ? 11500 : cc >= 1000 ? 8400 : cc >= 750 ? 9800 : 10200;
      idleRpm = 1250;
      peakHpRpm = Math.round(redlineRpm * 0.88);
      peakNmRpm = Math.round(redlineRpm * 0.68);
      gears = 6;
      break;
  }

  const baseCdA = b.wind === 'fairing' ? 0.33 : b.wind === 'small' ? 0.42 : 0.49;
  const leanBonus = Math.min(0.055, Math.max(0, (b.ang[0] - 10) * 0.0017));
  const cdA = +(baseCdA - leanBonus).toFixed(3);

  const maxLeanDeg =
    b.cls === 'sport' ? 56 :
    b.cls === 'supermoto' ? 57 :
    b.cls === 'cafe' ? 51 :
    b.cls === 'naked' ? 52 :
    b.cls === 'electric' ? 51 :
    b.cls === 'scrambler' ? 47 :
    42;

  const rawTopSpeed = Math.round(Math.pow((hp * 745.7) / (0.5 * 1.225 * cdA), 1 / 3) * 3.6);
  const topSpeedKmh = b.id === 'maeving-rm2'
    ? 112
    : b.id === 'stark-varg-sm'
    ? 168
    : b.id === 'honda-xr100r'
    ? 88
    : Math.max(85, Math.min(hp >= 280 ? 375 : 322, rawTopSpeed));

  const pwrToWeight = +(hp / (b.kg / 100)).toFixed(1);
  const agility = Math.max(
    45,
    Math.min(
      99,
      Math.round(92 - (b.kg - 140) * 0.32 - (b.wb - 1370) * 0.08 + (b.cls === 'supermoto' ? 8 : b.cls === 'sport' ? 5 : 0))
    )
  );
  const braking = Math.max(
    55,
    Math.min(
      98,
      Math.round(88 - (b.kg - 160) * 0.22 + (b.cls === 'sport' || b.cls === 'supermoto' ? 7 : b.cls === 'cafe' ? 4 : 0))
    )
  );

  const tier = hp >= 95 || pwrToWeight >= 48 ? 'APEX' : hp >= 65 || pwrToWeight >= 35 ? 'SPORT' : 'STREET';

  return {
    engineType,
    isElectric,
    cc,
    hp: Math.round(hp),
    nm: Math.round(nm),
    effectiveNm: Math.round(effectiveNm),
    redlineRpm,
    idleRpm,
    peakHpRpm,
    peakNmRpm,
    gears,
    cdA,
    maxLeanDeg,
    topSpeedKmh,
    pwrToWeight,
    agility,
    braking,
    tier
  };
}

function cleanWikiVal(raw) {
  if (!raw) return '';
  let s = raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '')
    .replace(/<ref[^/]*\/>/gi, '')
    .replace(/<br\s*\/?>/gi, ', ')
    .replace(/<[^>]+>/g, '');

  // Expand {{convert|val|unit|...}} or {{cvt|...}} cleanly
  s = s.replace(/\{\{(?:convert|cvt)\|([^}]+)\}\}/gi, (_, inner) => {
    const parts = inner.split('|').map((x) => x.trim());
    if (parts[1] === '-' || parts[1] === 'to') return `${parts[0]}-${parts[2]} ${parts[3] || ''}`;
    return `${parts[0]} ${parts[1] || ''}`;
  });
  s = s.replace(/\{\{(?:ubl|plainlist|unbulleted list|flatlist)\|([^}]+)\}\}/gi, (_, inner) => inner.replace(/\|/g, ', '));
  s = s.replace(/\[\[(?:[^|\]]+\|)?([^\]]+)\]\]/g, '$1');
  s = s.replace(/\{\{[^}]+\}\}/g, ' ');
  s = s.replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  return s;
}

function parseInfobox(wikitext) {
  const merged = {};
  const re = /\{\{\s*Infobox\s+motorcycle/gi;
  let match;
  while ((match = re.exec(wikitext)) !== null) {
    const idx = match.index;
    let depth = 0;
    let end = idx;
    for (let i = idx; i < wikitext.length; i++) {
      if (wikitext[i] === '{' && wikitext[i + 1] === '{') { depth++; i++; }
      else if (wikitext[i] === '}' && wikitext[i + 1] === '}') {
        depth--;
        i++;
        if (depth <= 0) { end = i + 1; break; }
      }
    }
    const block = wikitext.slice(idx, end);
    const lines = block.split(/\r?\n/);
    const local = {};
    let curKey = null;
    for (const line of lines) {
      const m = /^\s*\|\s*([a-zA-Z0-9_ -]+?)\s*=\s*(.*)$/.exec(line);
      if (m) {
        curKey = m[1].trim().toLowerCase().replace(/\s+/g, '_');
        local[curKey] = m[2].trim();
      } else if (curKey && !line.trim().startsWith('}}')) {
        local[curKey] += ' ' + line.trim();
      }
    }
    // Later infoboxes (newer generations) override earlier ones when non-empty!
    for (const [k, rawVal] of Object.entries(local)) {
      const cleaned = cleanWikiVal(rawVal);
      if (cleaned) merged[k] = cleaned;
    }
    re.lastIndex = Math.max(re.lastIndex, end);
  }
  return merged;
}

function extractHp(text) {
  if (!text) return null;
  const mHp = /(\d+(?:\.\d+)?)\s*(?:hp|bhp|ps|cv)\b/i.exec(text);
  if (mHp) {
    const v = parseFloat(mHp[1]);
    if (v >= 8 && v <= 420) return Math.round(v);
  }
  const mKw = /(\d+(?:\.\d+)?)\s*kw\b/i.exec(text);
  if (mKw) {
    const v = parseFloat(mKw[1]) * 1.34102;
    if (v >= 8 && v <= 420) return Math.round(v);
  }
  return null;
}

function extractNm(text) {
  if (!text) return null;
  const mNm = /(\d+(?:\.\d+)?)\s*(?:n[·\-\s]?m|nm)\b/i.exec(text);
  if (mNm) {
    const v = parseFloat(mNm[1]);
    if (v >= 10 && v <= 1000) return Math.round(v);
  }
  const mLb = /(\d+(?:\.\d+)?)\s*(?:lb[·\-\s]?ft|ft[·\-\s]?lb|lbf[·\-\s]?ft)\b/i.exec(text);
  if (mLb) {
    const v = parseFloat(mLb[1]) * 1.35582;
    if (v >= 10 && v <= 1000) return Math.round(v);
  }
  return null;
}

function extractMm(text, minMm, maxMm) {
  if (!text) return null;
  const mMm = /(\d[\d,]*(?:\.\d+)?)\s*mm\b/i.exec(text);
  if (mMm) {
    const v = parseFloat(mMm[1].replace(/,/g, ''));
    if (v >= minMm && v <= maxMm) return Math.round(v);
  }
  const mIn = /(\d+(?:\.\d+)?)\s*(?:in|inch|inches|")\b/i.exec(text);
  if (mIn) {
    const v = parseFloat(mIn[1]) * 25.4;
    if (v >= minMm && v <= maxMm) return Math.round(v);
  }
  return null;
}

function extractKg(text, isDry = false) {
  if (!text) return null;
  const mKg = /(\d+(?:\.\d+)?)\s*kg\b/i.exec(text);
  if (mKg) {
    const v = parseFloat(mKg[1]) + (isDry ? 16 : 0);
    if (v >= 85 && v <= 460) return Math.round(v);
  }
  const mLb = /(\d+(?:\.\d+)?)\s*(?:lb|lbs)\b/i.exec(text);
  if (mLb) {
    const v = parseFloat(mLb[1]) * 0.453592 + (isDry ? 16 : 0);
    if (v >= 85 && v <= 460) return Math.round(v);
  }
  return null;
}

function inferClass(clsRaw, title, eng) {
  const s = `${clsRaw || ''} ${title} ${eng || ''}`.toLowerCase();
  if (s.includes('supermoto') || s.includes('motard')) return 'supermoto';
  if (s.includes('scrambler') || s.includes('dual-sport') || s.includes('dual sport') || s.includes('adventure') || s.includes('enduro') || /\bgs\b|tenere|africa twin|multistrada/.test(s)) return 'scrambler';
  if (s.includes('cafe') || s.includes('café') || s.includes('thruxton') || s.includes('r ninet')) return 'cafe';
  if (s.includes('cruiser') || s.includes('chopper') || s.includes('bobber') || s.includes('bagger') || s.includes('harley') || s.includes('indian scout') || s.includes('diavel')) return 'cruiser';
  if (s.includes('sport') || s.includes('superbike') || s.includes('supersport') || s.includes('panigale') || s.includes('ninja') || /\b(cbr|yzf-?r|gsx-?r|s1000rr|rsv4|hayabusa|daytona)\b/.test(s)) return 'sport';
  if (s.includes('electric') && !s.includes('sport')) return 'electric';
  return 'naked';
}

function inferWind(cls, text) {
  const s = (text || '').toLowerCase();
  if (cls === 'sport' || s.includes('full fairing') || s.includes('fairing') || s.includes('sport touring')) return 'fairing';
  if (cls === 'cafe' || s.includes('half fairing') || s.includes('bikini') || s.includes('windscreen')) return 'small';
  return 'none';
}

function defaultAnglesForClass(cls) {
  switch (cls) {
    case 'sport': return [35, 61, 69];
    case 'cafe': return [24, 71, 77];
    case 'supermoto': return [1, 88, 80];
    case 'scrambler': return [4, 84, 80];
    case 'cruiser': return [4, 85, 96];
    case 'electric': return [14, 76, 78];
    case 'naked':
    default: return [12, 80, 78];
  }
}

function defaultSuspensionForClass(cls) {
  switch (cls) {
    case 'supermoto': return [260, 270];
    case 'scrambler': return [170, 170];
    case 'cruiser': return [120, 95];
    case 'sport': return [120, 130];
    default: return [130, 130];
  }
}

function lookupCycleErgoMatch(make, name) {
  try {
    if (!fs.existsSync(CYCLE_ERGO_MODELS_PATH)) return null;
    const db = JSON.parse(fs.readFileSync(CYCLE_ERGO_MODELS_PATH, 'utf8'));
    const mkKey = Object.keys(db).find((k) => k.toLowerCase() === (make || '').toLowerCase());
    if (!mkKey) return null;
    const target = (name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    for (const [id, entry] of Object.entries(db[mkKey])) {
      const nm = String(entry.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      if (nm && (nm === target || nm.includes(target) || target.includes(nm))) {
        return { make: mkKey, ...entry, refId: id };
      }
    }
  } catch {
    // optional local enrichment
  }
  return null;
}

function pickHue(make, cls) {
  const mk = (make || '').toLowerCase().trim();
  for (const [k, hex] of Object.entries(BRAND_COLORS)) {
    if (mk.includes(k)) return hex;
  }
  if (cls === 'sport') return '#cc2a28';
  if (cls === 'electric') return '#48c9e8';
  if (cls === 'scrambler') return '#7a8a4f';
  return '#8e98a4';
}

function slugify(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
}

function summarizeEngineText(rawEng, fallbackText) {
  const src = `${rawEng || ''} ${fallbackText || ''}`;
  const cc = parseDisplacementCc(src);
  const type = classifyEngine(src);
  const labels = {
    electric: 'electric drive',
    'inline-four': 'inline-four',
    'crossplane-i4': 'crossplane inline-four',
    v4: 'V4',
    triple: 'inline triple',
    'l-twin': 'L-twin',
    'transverse-v-twin': 'transverse V-twin',
    boxer: 'boxer flat-twin',
    'v-twin': 'V-twin',
    'parallel-twin': 'parallel twin',
    single: 'single'
  };
  if (type === 'electric') {
    const kwh = /(\d+(?:\.\d+)?)\s*kwh/i.exec(src);
    return kwh ? `electric ${kwh[1]} kWh` : 'electric';
  }
  return cc > 0 ? `${cc}cc ${labels[type]}` : labels[type];
}

async function fetchJson(url, retries = 1) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'MotoFitApex/1.0 (https://localhost/motofit-apex; desktop motorcycle simulator)' }
  });
  if (res.status === 429 && retries > 0) {
    await new Promise((r) => setTimeout(r, 400));
    return fetchJson(url, retries - 1);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function lookupMotorcycleByName(rawQuery) {
  const query = String(rawQuery || '').trim();
  if (!query || query.length < 2) {
    throw new Error('Enter a motorcycle name (e.g., "Ducati Panigale V4", "BMW S1000RR", "Yamaha YZF-R1").');
  }

  // 1. Search Wikipedia for the exact motorcycle page
  const searchUrls = [
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query + ' motorcycle')}&srlimit=6&format=json`,
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=6&format=json`
  ];

  let hits = [];
  for (const u of searchUrls) {
    try {
      const data = await fetchJson(u);
      const list = data?.query?.search || [];
      if (list.length) {
        hits = list;
        break;
      }
    } catch {
      // try next
    }
  }

  let bestTitle = null;
  let wikitext = '';
  let extract = '';
  let sourceUrl = '';
  let infobox = {};

  for (const hit of hits.slice(0, 4)) {
    try {
      const pageData = await fetchJson(
        `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(hit.title)}&prop=revisions|extracts|info&rvprop=content&rvslots=main&exintro=1&explaintext=1&inprop=url&format=json`
      );
      const pages = pageData?.query?.pages || {};
      const page = Object.values(pages)[0];
      const wt = page?.revisions?.[0]?.slots?.main?.['*'] || '';
      const hasMotoBox = /\{\{\s*Infobox\s+motorcycle/i.test(wt);
      const isMotoText = /motorcycle|motorbike|superbike|sportbike|scooter|cafe racer|cruiser/i.test(
        (page?.extract || '') + ' ' + hit.snippet
      );
      if (hasMotoBox || (!bestTitle && isMotoText)) {
        bestTitle = page.title;
        wikitext = wt;
        extract = page.extract || '';
        sourceUrl = page.fullurl || `https://en.wikipedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, '_'))}`;
        infobox = parseInfobox(wt);
        if (hasMotoBox) break;
      }
    } catch {
      // try next hit
    }
  }

  // Determine Make & Name cleanly
  const knownMakes = [
    'Harley-Davidson', 'Royal Enfield', 'Moto Guzzi', 'MV Agusta', 'CFMoto',
    'Ducati', 'Aprilia', 'Kawasaki', 'Yamaha', 'Honda', 'Suzuki', 'BMW', 'KTM',
    'Triumph', 'Husqvarna', 'Indian', 'Zero', 'LiveWire', 'Energica', 'Stark',
    'Benelli', 'Norton', 'Bimota', 'Buell', 'Vespa', 'Arc', 'Maeving'
  ];
  const fullText = `${bestTitle || query} ${infobox.manufacturer || ''} ${infobox.name || ''}`;
  let make = infobox.manufacturer ? infobox.manufacturer.split(',')[0].replace(/\s*\(.*?\)/g, '').trim() : '';
  for (const km of knownMakes) {
    if (fullText.toLowerCase().includes(km.toLowerCase())) {
      make = km;
      break;
    }
  }
  if (!make) {
    const tokens = (bestTitle || query).split(/\s+/);
    make = tokens[0] || 'Custom';
  }

  let name = (bestTitle || query)
    .replace(/\s*\(motorcycle\)/i, '')
    .replace(new RegExp('^' + make.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*', 'i'), '')
    .trim();
  if (!name) name = query;

  // Extract specs from Infobox first, falling back to article body text
  const combinedSpecText = `${infobox.engine || ''} ${infobox.power || ''} ${infobox.torque || ''} ${extract} ${wikitext.slice(0, 6000)}`;
  const cls = inferClass(infobox.class, `${make} ${name}`, `${infobox.engine || ''} ${extract}`);
  const wind = inferWind(cls, `${infobox.class || ''} ${extract}`);

  const eng = summarizeEngineText(infobox.engine, `${make} ${name} ${extract} ${wikitext.slice(0, 6000)}`);
  const hp = extractHp(infobox.power) ?? extractHp(extract) ?? extractHp(wikitext.slice(0, 8000));
  const nm = extractNm(infobox.torque) ?? extractNm(extract) ?? extractNm(wikitext.slice(0, 8000));

  const wetKg = extractKg(infobox.weight, false) ?? extractKg(infobox.curb_weight, false) ?? extractKg(infobox.wet_weight, false);
  const dryKg = extractKg(infobox.dry_weight, true);
  const bodyKg = extractKg(extract, false);
  const kg = wetKg ?? dryKg ?? bodyKg ?? (cls === 'cruiser' ? 245 : cls === 'supermoto' ? 145 : cls === 'sport' ? 198 : 192);

  const seat = extractMm(infobox.seat_height, 640, 990) ?? extractMm(extract, 640, 990) ?? (cls === 'cruiser' ? 715 : cls === 'supermoto' ? 910 : cls === 'sport' ? 825 : 805);
  const wb = extractMm(infobox.wheelbase, 1250, 1750) ?? extractMm(extract, 1250, 1750) ?? (cls === 'cruiser' ? 1560 : cls === 'sport' ? 1425 : 1435);

  const [defSf, defSr] = defaultSuspensionForClass(cls);
  const sf = extractMm(infobox.suspension, 80, 320) ?? defSf;
  const sr = defSr;

  let yr = (infobox.production || '').replace(/–/g, '-').match(/\d{4}(?:\s*-\s*(?:\d{4}|present))?/i)?.[0] || '2024-2026';
  const ergoMatch = lookupCycleErgoMatch(make, name);
  if (ergoMatch && !infobox.production) {
    yr = ergoMatch.min === ergoMatch.max ? String(ergoMatch.min) : `${ergoMatch.min}-${ergoMatch.max}`;
  }

  const unv = [];
  if (hp == null) unv.push('hp');
  if (nm == null) unv.push('nm');
  if (!wetKg && !dryKg && !bodyKg) unv.push('kg');
  if (!extractMm(infobox.seat_height, 640, 990)) unv.push('seat');
  if (!extractMm(infobox.wheelbase, 1250, 1750)) unv.push('wb');
  if (!extractMm(infobox.suspension, 80, 320)) unv.push('sf', 'sr');

  const rawBike = {
    id: slugify(`${make}-${name}`),
    name,
    make,
    yr,
    cls,
    conf: ergoMatch ? 'proxy' : 'derived',
    note: bestTitle
      ? `Specs fetched live from Wikipedia (${bestTitle})${ergoMatch ? ' + Cycle Ergo catalog match' : ''}.`
      : 'Specs estimated from class profile (edit any field before saving).',
    seat,
    kg,
    hp,
    nm,
    eng,
    sf,
    sr,
    wind,
    wb,
    hue: pickHue(make, cls),
    unv,
    src: sourceUrl,
    ang: defaultAnglesForClass(cls),
    custom: true
  };

  const bike = {
    ...rawBike,
    perf: derivePerformance(rawBike)
  };

  return {
    bike,
    matchedTitle: bestTitle || `${make} ${name} (Estimated)`,
    sourceUrl,
    summary: extract ? extract.split(/(?<=[.!?])\s+/).slice(0, 2).join(' ') : rawBike.note,
    foundOnline: Boolean(bestTitle)
  };
}

export function loadCustomBikes() {
  try {
    if (!fs.existsSync(CUSTOM_BIKES_PATH)) return [];
    const arr = JSON.parse(fs.readFileSync(CUSTOM_BIKES_PATH, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function saveCustomBike(rawBike) {
  const existing = loadCustomBikes();
  const clean = {
    id: rawBike.id || slugify(`${rawBike.make}-${rawBike.name}`),
    name: String(rawBike.name || 'Custom').trim(),
    make: String(rawBike.make || 'Custom').trim(),
    yr: String(rawBike.yr || '2025').trim(),
    cls: rawBike.cls || 'naked',
    conf: rawBike.conf || 'derived',
    note: String(rawBike.note || 'Custom motorcycle added via MOTOFIT // APEX.').trim(),
    seat: Number(rawBike.seat) || 810,
    kg: Number(rawBike.kg) || 195,
    hp: rawBike.hp != null && Number.isFinite(Number(rawBike.hp)) ? Number(rawBike.hp) : null,
    nm: rawBike.nm != null && Number.isFinite(Number(rawBike.nm)) ? Number(rawBike.nm) : null,
    eng: String(rawBike.eng || '650cc parallel twin').trim(),
    sf: Number(rawBike.sf) || 130,
    sr: Number(rawBike.sr) || 130,
    wind: rawBike.wind || 'none',
    wb: Number(rawBike.wb) || 1425,
    hue: /^#[0-9a-f]{6}$/i.test(rawBike.hue || '') ? rawBike.hue : pickHue(rawBike.make, rawBike.cls),
    unv: Array.isArray(rawBike.unv) ? rawBike.unv : [],
    src: String(rawBike.src || ''),
    ang: Array.isArray(rawBike.ang) && rawBike.ang.length === 3 ? rawBike.ang.map(Number) : defaultAnglesForClass(rawBike.cls),
    custom: true
  };

  const idx = existing.findIndex((b) => b.id === clean.id);
  if (idx >= 0) existing[idx] = clean;
  else existing.push(clean);

  fs.mkdirSync(path.dirname(CUSTOM_BIKES_PATH), { recursive: true });
  fs.writeFileSync(CUSTOM_BIKES_PATH, JSON.stringify(existing, null, 2), 'utf8');

  return { ...clean, perf: derivePerformance(clean) };
}

export function deleteCustomBike(id) {
  const existing = loadCustomBikes();
  const next = existing.filter((b) => b.id !== id);
  fs.mkdirSync(path.dirname(CUSTOM_BIKES_PATH), { recursive: true });
  fs.writeFileSync(CUSTOM_BIKES_PATH, JSON.stringify(next, null, 2), 'utf8');
  return existing.length !== next.length;
}
