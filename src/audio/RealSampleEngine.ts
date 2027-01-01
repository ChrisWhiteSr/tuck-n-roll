/**
 * Work in crank angle rather than wall time. One revolution of a table is
 * 720 degrees, even when a more frequent firing order dominates the mic.
 */
export interface EngineRecording {
  pcm: Float32Array;
  right?: Float32Array;
  angles: number[];
  idle: number;
  redline: number;
  label: string;
}

export interface EngineSlice {
  rpm: number;
  firingHz: number;
  time: number;
  clarity: number;
  wave: Float32Array;
  detail: Float32Array;
}

interface Frame {
  center: number;
  period: number;
  rpm: number;
  clarity: number;
  slope: number;
  score: number;
}

export const RECORDING_RATE = 12000;
const RATE = RECORDING_RATE / 3;
const SIZE = 2048;
const TAU = 2 * Math.PI;

// Matched by duration too, so a replacement recording needn't share the edit.
// Speech is periodic and can easily beat an engine in a pitch detector.
function engineRegion(label: string, duration: number): [number, number] {
  if (label === 'Yamaha R6.mp3' && Math.abs(duration - 204.22) < .1) return [0, 169.8]; // music outro
  if (label === 'Honda CBR600RR.mp3' && Math.abs(duration - 28.37) < .1) return [21.3, 23.12]; // receding pass
  if (label === 'Ducati 916.mp3' && Math.abs(duration - 23.1) < .1) return [5.7, duration];
  if (label === 'Yamaha R1.mp3' && Math.abs(duration - 51.08) < .1) return [16.9, 50.45];
  return [0, duration];
}

// A short triangular lowpass for the pitch detector only. Discard DC,
// handling noise and most of the high-frequency mechanical clatter.
function decimate(pcm: Float32Array) {
  const y = new Float32Array(Math.floor(pcm.length / 3));
  let dc = 0;
  for (let i = 1; i < y.length - 1; i++) {
    const j = i * 3;
    const x = (pcm[j - 2] + pcm[j + 2] + 2 * (pcm[j - 1] + pcm[j + 1]) + 3 * pcm[j]) / 9;
    dc += .045 * (x - dc);
    y[i] = x - dc;
  }
  return y;
}

// Energy-normalized autocorrelation of equal-length windows about
// the same center. No preference for long lags due to shrinking overlap.
function correlation(y: Float32Array, center: number, length: number, lag: number, step = 1) {
  const start = center - ((length + lag) >> 1);
  let xy = 0, power = 0;
  for (let i = start; i < start + length; i += step) {
    const a = y[i], b = y[i + lag];
    xy += a * b;
    power += a * a + b * b;
  }
  return 2 * xy / (power + 1e-12);
}

function vertex(left: number, mid: number, right: number) {
  return .5 * (left - right) / (left + right - 2 * mid || 1);
}

function localPeriod(y: Float32Array, center: number, length: number, period: number) {
  // Refine over multiple firings for sub-sample precision on high notes.
  const repeats = Math.max(1, Math.round(48 / period));
  const lag = period * repeats;
  const span = Math.min(period * .23, lag * .065);
  let best = -1, peak = 0;
  for (let i = Math.round(lag - span); i <= Math.round(lag + span); i++) {
    const v = correlation(y, center, length, i);
    if (v > best) { best = v; peak = i; }
  }
  const a = correlation(y, center, length, peak - 1);
  const b = correlation(y, center, length, peak + 1);
  if (a > best || b > best || best < .2) return 0;
  return (peak + vertex(a, best, b)) / repeats;
}

// Relative power in a particular engine order (Goertzel).
function line(y: Float32Array, start: number, length: number, hz: number) {
  const c = 2 * Math.cos(TAU * hz / RATE);
  let a = 0, b = 0;
  for (let i = start; i < start + length; i++) {
    const v = y[i] + c * a - b;
    b = a;
    a = v;
  }
  return Math.max(0, a * a + b * b - c * a * b);
}

function track(y: Float32Array, from: number, to: number, repeats: number, idle: number, redline: number, uneven: boolean, blip = false) {
  const low = Math.max(6, idle * .78 * repeats / 120);
  const high = redline * 1.035 * repeats / 120;
  const max = Math.ceil(RATE / low);
  const min = Math.max(2, Math.floor(RATE / high));
  const ac = new Float32Array(max + 2);
  const length = blip ? 200 : repeats === 1 ? 360 : 224;
  const margin = Math.max(to - from > RATE * .3 ? 440 : 190, Math.ceil((length + max * 1.1) / 2 + 4));
  const hop = blip ? 32 : Math.max(88, Math.ceil((to - from) / (repeats === 1 ? 600 : 1250)));
  const frames: Frame[] = [];
  for (let center = from + margin; center < to - margin; center += hop) {
    const start = center - length / 2;
    let power = 0;
    for (let i = start; i < start + length; i++) power += y[i] * y[i];
    const rms = Math.sqrt(power / length);
    if (rms < .001) continue;
    for (let lag = min - 1; lag <= max + 1; lag++) ac[lag] = correlation(y, center, length, lag, repeats === 1 ? 4 : 2);
    let peak = 0, clarity = .42;
    for (let lag = min; lag <= max; lag++) {
      if (ac[lag] < ac[lag - 1] || ac[lag] < ac[lag + 1]) continue;
      const offset = vertex(ac[lag - 1], ac[lag], ac[lag + 1]);
      const value = ac[lag] + .25 * offset * (ac[lag + 1] - ac[lag - 1]);
      // Prefer the shortest supported period. A longer lag needs materially
      // stronger correlation to displace it (octave/subharmonic rejection).
      if (value > clarity + (peak ? .16 : 0)) {
        clarity = value;
        peak = lag + offset;
      }
    }
    clarity = Math.min(1, clarity);
    if (!peak || clarity < .62) continue;
    // A high NCC peak at a multiple of the true period can be caused by
    // weaker cam/gear orders. A valid even firing order needs energy at
    // the candidate itself or in both the second and third harmonics.
    const f = RATE / peak;
    const one = line(y, start, length, f);
    const two = line(y, start, length, f * 2);
    const three = line(y, start, length, f * 3);
    if (repeats > 1) {
      if (Math.max(one, Math.min(two, three)) < .028 * power * length &&
          (f > 85 || Math.min(line(y, start, length, f * 4), line(y, start, length, f * 5)) < .03 * power * length)) continue;
      // Strong half-orders on some close-mic exhausts can masquerade
      // as a double-speed sample when the second harmonic dominates.
      if (f > high * .7 && line(y, start, length, f * .5) > one * .018 &&
          line(y, start, length, f * 1.5) > two * .25) continue;
      if (two > one * 6 && two > three * 6 && f * 2 < high && ac[Math.round(peak / 2)] > .48) continue;
    } else if (f > 22 && uneven) {
      // An uneven exhaust's harmonics must support the full crank cycle.
      // A lone loud line is especially prone to false upper-register peaks.
      const five = line(y, start, length, f * 5);
      if (two > 2 * Math.max(three, five)) continue;
      if (Math.max(three, five) < .025 * power * length ||
          Math.min(Math.max(one, two), Math.max(three, five)) + Math.min(three, five) < .012 * power * length) continue;
    }
    const half = length / 2;
    const early = localPeriod(y, center - half / 2, half, peak);
    const late = localPeriod(y, center + half / 2, half, peak);
    if (!early || !late) continue;
    const period = (early + late) * .5;
    const drift = (late - early) / period;
    const rpm = RATE * 120 / (period * repeats);
    if (Math.abs(drift) > (blip ? .11 : .065) || rpm < idle * .78 || rpm > redline * 1.035) continue;
    const score = clarity * Math.pow(rms, .2) / (1 + (blip ? 2 : 8) * Math.abs(drift));
    frames.push({center, period, rpm, clarity, score, slope: drift / (half * 3)});
  }
  return frames;
}

function select(frames: Frame[]) {
  const ranked = frames.sort((a, b) => b.score - a.score);
  if (!ranked.length) return [];
  const floor = ranked[0].score * .39;
  const supported = ranked.filter(f => f.score >= floor && ranked.some(g =>
    Math.abs(g.center - f.center) >= RATE * .02 && Math.abs(g.rpm - f.rpm) < f.rpm * .06 && Math.abs(g.center - f.center) < RATE * .4
  ));
  if (!supported.length) return ranked.length <= 3 && ranked[0].clarity > .85 ? ranked.slice(0, 1) : [];
  const selected: Frame[] = [];
  const top = Math.max(...supported.map(f => f.rpm));
  // Greedy coverage in octaves, with a minimum separation to avoid flickering
  // between adjacent takes of the same note.
  while (selected.length < 8) {
    let best = 0, pick: Frame | undefined;
    for (const frame of supported) {
      let distance = 1;
      for (const s of selected) distance = Math.min(distance, Math.abs(Math.log2(frame.rpm / s.rpm)));
      const weight = frame.score * distance ** .8 * (frame.rpm > top * .96 ? 1.45 : 1);
      if (distance > .19 && weight > best) { best = weight; pick = frame; }
    }
    if (!pick) break;
    selected.push(pick);
  }
  return selected.sort((a, b) => a.rpm - b.rpm);
}

// Hann overlap-add in the angle domain. Project two overlapping windows
// onto the SAME 720° grid. The difference retains cycle-to-cycle texture
// without replaying the original acceleration or its amplitude envelope.
function grain(pcm: Float32Array, frame: Frame, repeats: number, side: number) {
  const cycle = frame.period * 3 * repeats;
  const span = Math.max(cycle * 1.05, Math.min(560, cycle * 2.25));
  const slope = frame.slope;
  const wave = new Float32Array(SIZE);
  const count = Math.ceil(1.5 * span / cycle);
  let mean = 0;
  for (let i = 0; i < SIZE; i++) {
    let sum = 0, weight = 0;
    for (let k = -count; k <= count; k++) {
      const t = (i / SIZE + k) * cycle;
      const x = t / span - side * .28;
      if (Math.abs(x) >= 1) continue;
      const pos = frame.center * 3 + t * (1 + .5 * slope * t);
      const j = Math.floor(pos);
      if (j < 0 || j + 1 >= pcm.length) continue;
      const w = 1 + Math.cos(Math.PI * x);
      sum += w * (pcm[j] + (pos - j) * (pcm[j + 1] - pcm[j]));
      weight += w;
    }
    wave[i] = sum / Math.max(1e-9, weight);
    mean += wave[i] / SIZE;
  }
  let energy = 0;
  for (let i = 0; i < SIZE; i++) {
    wave[i] -= mean;
    energy += wave[i] * wave[i];
  }
  const scale = Math.sqrt(SIZE / Math.max(energy, 1e-9));
  for (let i = 0; i < SIZE; i++) wave[i] *= scale;
  return wave;
}

function crankReference(angles: number[]) {
  const ref = new Float32Array(SIZE);
  for (let i = 0; i < SIZE; i++) {
    for (const angle of angles) {
      for (let k = 1; k <= 18; k++) ref[i] += Math.sin(TAU * k * (i / SIZE - angle / 720)) / k;
    }
  }
  return ref;
}

function align(wave: Float32Array, ref: Float32Array) {
  let best = -Infinity, shift = 0;
  for (let offset = 0; offset < SIZE; offset += 4) {
    let dot = 0;
    for (let i = 0; i < SIZE; i += 8) dot += wave[(i + offset) % SIZE] * ref[i];
    if (dot > best) { best = dot; shift = offset; }
  }
  return shift;
}

export function analyzeRecording({pcm, right, angles, idle, redline, label}: EngineRecording): EngineSlice[] {
  // Transferred channels are owned by the worker. Sum in place so that
  // stereo ambience tends to cancel while centered exhaust stays present.
  if (right) {
    for (let i = 0; i < pcm.length; i++) pcm[i] = (pcm[i] + right[i]) * .5;
  }
  // Uneven firing (e.g. 270° twin or crossplane) repeats only every 720°.
  // Its mean firing rate is NOT its lowest spectral line.
  const repeats = angles.every((a, i) => a === i * 720 / angles.length) ? angles.length : 1;
  const [start, end] = engineRegion(label, pcm.length / RECORDING_RATE);
  const y = decimate(pcm);
  const frames = track(y, Math.floor(start * RATE), Math.floor(end * RATE), repeats, idle, redline, angles.length > 1)
    .filter(f => {
      // Exclude false multiples of the idle rumble in the known startup takes.
      if (label === 'Yamaha R1.mp3' && start > 0) {
        if (f.center < 25 * RATE || f.center > 45.5 * RATE) return f.rpm < 1800;
        // A sustained 200/320 Hz pair here is the fifth and eighth crank order.
        const seconds = f.center / RATE;
        if ((seconds > 28.8 && seconds < 30.6) || (seconds > 41.8 && seconds < 42.6)) return f.rpm > 4000;
      }
      if (label === 'Ducati 916.mp3' && start > 0 && (f.center < 18.5 * RATE || f.center > 19.6 * RATE)) {
        return f.rpm < 2200 && f.clarity > .8;
      }
      return true;
    });
  if (label === 'Ducati 916.mp3' && start > 0) {
    // Short clutch blip. Refine the descending note on a 50 ms window.
    const transient = track(y, 19 * RATE, 19.6 * RATE, repeats, 2400, redline, true, true);
    frames.push(...transient.filter(f => f.rpm > 2400));
  }
  if (label === 'Yamaha R1.mp3' && start > 0) {
    // The highest R1 blips last only a few dozen milliseconds.
    const transient = track(y, 32.6 * RATE, 36.2 * RATE, repeats, 7500, redline, true, true);
    frames.push(...transient.filter(f => f.rpm > 8000));
  }
  const ref = crankReference(angles);
  let previous = ref;
  return select(frames).map(frame => {
    const a = grain(pcm, frame, repeats, -1);
    const b = grain(pcm, frame, repeats, 1);
    const wave = new Float32Array(SIZE), detail = new Float32Array(SIZE);
    for (let i = 0; i < SIZE; i++) wave[i] = .5 * (a[i] + b[i]);
    const shift = align(wave, previous);
    let energy = 0;
    for (let i = 0; i < SIZE; i++) {
      const j = (i + shift) % SIZE;
      wave[i] = .5 * (a[j] + b[j]);
      detail[i] = .5 * (a[j] - b[j]);
      energy += wave[i] * wave[i];
    }
    const scale = Math.sqrt(SIZE / Math.max(1, energy));
    previous = new Float32Array(SIZE);
    for (let i = 0; i < SIZE; i++) {
      wave[i] *= scale;
      previous[i] = wave[i] + (frame.rpm < 2000 ? 1.2 : .45) * ref[i];
    }
    return { rpm: frame.rpm, firingHz: frame.rpm * angles.length / 120,
      time: frame.center / RATE, clarity: frame.clarity, wave, detail };
  });
}
