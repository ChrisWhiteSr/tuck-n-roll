import { BIKE_BY_ID } from '../data/bikes.generated';
import { RECORDING_RATE, type EngineRecording, type EngineSlice } from './RealSampleEngine';
import type { AudioController } from '../interfaces';
import type { BikePhysicsState, BikeSpec, EngineWorkshopConfig, WindProtection } from '../types';

/**
 * MOTOFIT // APEX — Pure Band-Limited Crank-Order Harmonic & Acoustic Formant Motorcycle Engine Synth
 *
 * Zero-aliasing, zero-crunch architecture:
 *  - Synthesizes each engine's EXACT analytical 4-stroke Fourier crank-order spectrum from its real
 *    720° firing angles (sum_c exp(-i * k * firingAngle_c)) using pure band-limited sine partials.
 *  - Shapes partials through smooth exhaust-pipe length resonance + 3 warm acoustic body formants
 *    (chest 95–150 Hz, header throat 320–560 Hz, upper growl 850–1500 Hz) and a 24 dB/oct silk
 *    lowpass muffler rolloff so there is ZERO high-frequency fizz, static, or digital crunch.
 *  - Overrun pops/burbles default to OFF (0%) and ONLY trigger warm low-passed exhaust thumps on
 *    genuine high-RPM lift-off when the user intentionally turns the Overrun slider up.
 *  - Real recordings are analyzed off-thread and folded onto the same 720° crank clock.
 */

export const DEFAULT_WORKSHOP: EngineWorkshopConfig = {
  headerLengthScale: 1.0,
  mufflerOpen: 0.48,
  camOverlap: 1.0,
  fuelMixture: 1.0,
  overrunFuel: 0.0,       // Completely OFF by default — zero unwanted pops/bangs!
  sparkCutLimiter: false  // Smooth clean fuel-cut limiter by default
};

const WORKSHOP_KEY = 'motofit-apex.workshop.v2';

interface HarmonicOrderProfile {
  isElectric: boolean;
  /** Real 720° crank firing angles (deg) */
  firingAngles: number[];
  /** Physical primary header length (m) for warm acoustic resonance peak */
  headerLengthM: number;
  /** Warm low-end exhaust body formant Hz */
  bodyHz: number;
  /** Midrange exhaust throat/bark formant Hz */
  throatHz: number;
  /** Upper intake/exhaust character formant Hz */
  upperHz: number;
  /** Maximum harmonic rolloff ceiling Hz (keeps top end silky, never crispy!) */
  maxCutoffHz: number;
  /** Subtle mechanical idle lope depth (0..0.15) */
  idleLope: number;
  /** Optional subtle gear-driven cam whine (Honda VFR750F) */
  camGearWhine: number;
  camGearRatio: number;
  /** Electric motor tuning */
  evPitchScale: number;
  evWarmth: number;
}

function getHarmonicProfile(bike: BikeSpec): HarmonicOrderProfile {
  const id = bike.id;
  const cc = bike.perf.cc || 650;
  const type = bike.perf.engineType;
  const ccScale = clamp(Math.pow(650 / Math.max(250, cc), 0.25), 0.78, 1.22);

  if (type === 'electric') {
    const isStark = id === 'stark-varg-sm';
    const isLiveWire = id === 'livewire-s2-del-mar';
    const isMaeving = id === 'maeving-rm2';
    return {
      isElectric: true,
      firingAngles: [0],
      headerLengthM: 0.5,
      bodyHz: 180,
      throatHz: 600,
      upperHz: 1400,
      maxCutoffHz: 3400,
      idleLope: 0,
      camGearWhine: 0,
      camGearRatio: 1,
      evPitchScale: isStark ? 1.12 : isLiveWire ? 1.0 : isMaeving ? 0.65 : 0.88,
      evWarmth: isStark ? 0.55 : isLiveWire ? 0.45 : 0.25
    };
  }

  if (type === 'inline-four') {
    const ss600 = cc > 0 && cc <= 680;
    const boosted = /supercharged|turbo/i.test(bike.eng);
    return {
      isElectric: false,
      firingAngles: [0, 180, 360, 540],
      headerLengthM: ss600 ? 0.46 : 0.54,
      bodyHz: ss600 ? 155 : 132,
      throatHz: ss600 ? 540 : 450,
      upperHz: ss600 ? 1480 : 1220,
      maxCutoffHz: ss600 ? 3400 : 3000,
      idleLope: 0.03,
      camGearWhine: boosted ? 0.14 : 0.05,
      camGearRatio: /supercharged/i.test(bike.eng) ? 10.5 : /turbo/i.test(bike.eng) ? 12.5 : 6.0,
      evPitchScale: 1,
      evWarmth: 0
    };
  }

  if (type === 'crossplane-i4') {
    return {
      isElectric: false,
      firingAngles: [0, 270, 450, 540],
      headerLengthM: 0.58,
      bodyHz: 118,
      throatHz: 410,
      upperHz: 1100,
      maxCutoffHz: 2900,
      idleLope: 0.07,
      camGearWhine: 0.05,
      camGearRatio: 5.5,
      evPitchScale: 1,
      evWarmth: 0
    };
  }

  if (type === 'v4') {
    const isVfr = id === 'honda-vfr750f';
    return {
      isElectric: false,
      firingAngles: isVfr ? [0, 180, 270, 450] : [0, 90, 290, 380],
      headerLengthM: isVfr ? 0.62 : 0.52,
      bodyHz: isVfr ? 124 : 130,
      throatHz: isVfr ? 430 : 480,
      upperHz: isVfr ? 1120 : 1320,
      maxCutoffHz: isVfr ? 2850 : 3200,
      idleLope: 0.06,
      camGearWhine: isVfr ? 0.16 : 0.05,
      camGearRatio: isVfr ? 7.0 : 5.5,
      evPitchScale: 1,
      evWarmth: 0
    };
  }

  if (type === 'triple') {
    return {
      isElectric: false,
      firingAngles: [0, 240, 480],
      headerLengthM: 0.56,
      bodyHz: 122 * ccScale,
      throatHz: 445 * ccScale,
      upperHz: 1180 * ccScale,
      maxCutoffHz: 3000,
      idleLope: 0.04,
      camGearWhine: 0.06,
      camGearRatio: 5.5,
      evPitchScale: 1,
      evWarmth: 0
    };
  }

  if (type === 'l-twin') {
    return {
      isElectric: false,
      firingAngles: [0, 270],
      headerLengthM: 0.78,
      bodyHz: 96 * ccScale,
      throatHz: 345 * ccScale,
      upperHz: 880 * ccScale,
      maxCutoffHz: 2400,
      idleLope: 0.11,
      camGearWhine: 0.02,
      camGearRatio: 4.5,
      evPitchScale: 1,
      evWarmth: 0
    };
  }

  if (type === 'transverse-v-twin' || type === 'boxer' || type === 'v-twin') {
    const isBoxer = type === 'boxer';
    return {
      isElectric: false,
      firingAngles: isBoxer ? [0, 360] : [0, 270],
      headerLengthM: 0.84,
      bodyHz: 88 * ccScale,
      throatHz: 310 * ccScale,
      upperHz: 780 * ccScale,
      maxCutoffHz: 2150,
      idleLope: 0.12,
      camGearWhine: 0,
      camGearRatio: 4.0,
      evPitchScale: 1,
      evWarmth: 0
    };
  }

  // 2-Stroke Motocross Expansion-Chamber Brap (fires EVERY 360° crank revolution -> [0°, 360°]!)
  if (type === 'two-stroke') {
    const mini80 = cc > 0 && cc <= 125;
    const big500 = cc >= 400;
    return {
      isElectric: false,
      firingAngles: [0, 360], // 1 firing pulse per 360° = twice the firing rate of a 4-stroke single!
      headerLengthM: mini80 ? 0.42 : big500 ? 0.72 : 0.56,
      bodyHz: mini80 ? 185 : big500 ? 105 : 138,
      throatHz: mini80 ? 740 : big500 ? 410 : 560,
      upperHz: mini80 ? 1680 : big500 ? 1050 : 1380,
      maxCutoffHz: mini80 ? 3300 : big500 ? 2450 : 2950,
      idleLope: 0.14, // iconic ring-ding-ding irregular 2-stroke idle!
      camGearWhine: 0.03,
      camGearRatio: 4.5,
      evPitchScale: 1,
      evWarmth: 0
    };
  }

  if (type === 'single') {
    return {
      isElectric: false,
      firingAngles: [0],
      headerLengthM: cc >= 600 ? 0.86 : 0.68,
      bodyHz: 92 * ccScale,
      throatHz: 340 * ccScale,
      upperHz: 840 * ccScale,
      maxCutoffHz: 2250,
      idleLope: 0.13,
      camGearWhine: 0,
      camGearRatio: 4.0,
      evPitchScale: 1,
      evWarmth: 0
    };
  }

  // Parallel twins: 270° vs 360° British vs 180° metric
  const is180 = id === 'honda-cb500f' || id === 'kawasaki-z400' || id === 'kawasaki-eliminator-450';
  const is360 = id === 'triumph-bonneville' || id === 'triumph-thruxton';
  const isRS660 = id === 'aprilia-rs660';
  return {
    isElectric: false,
    firingAngles: is180 ? [0, 180] : is360 ? [0, 360] : [0, 270],
    headerLengthM: isRS660 ? 0.62 : 0.74,
    bodyHz: (isRS660 ? 114 : 102) * ccScale,
    throatHz: (isRS660 ? 430 : 355) * ccScale,
    upperHz: (isRS660 ? 1080 : 880) * ccScale,
    maxCutoffHz: isRS660 ? 2750 : 2350,
    idleLope: is360 ? 0.08 : is180 ? 0.07 : 0.1,
    camGearWhine: isRS660 ? 0.04 : 0,
    camGearRatio: 5.0,
    evPitchScale: 1,
    evWarmth: 0
  };
}

/**
 * Pure Band-Limited Crank-Order Harmonic & Acoustic Formant AudioWorklet.
 * Zero aliasing, zero digital crunch, zero unwanted pops.
 */
const CLEAN_HARMONIC_WORKLET = `
class CleanMotoHarmonicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate;
    this.invSr = 1 / sampleRate;
    this.rng = 48271;

    // Continuous 720-degree 4-stroke cycle phase [0, 2*PI)
    this.cyclePhase = 0;
    this.lopePhase = 0;
    this.evPhase1 = 0;
    this.evPhase2 = 0;
    this.evPhase3 = 0;
    this.camPhase = 0;
    this.limiterClock = 0;
    this.cutGain = 1;
    this.slices = [];
    this.pendingSlices = null;
    this.recordingGain = 0;
    this.texture = 0;
    this.pressure = 0;
    this.breath = 0;
    this.intake = 0;
    this.airBand = 0;
    this.airLow = 0;
    this.textureTarget = 0;
    this.textureClock = 0;
    this.pulses = 2;

    // Smoothed controls
    this.rpm = 1250;
    this.targetRpm = 1250;
    this.throttle = 0;
    this.targetThrottle = 0;
    this.gain = 0;
    this.targetGain = 0;
    this.limiterActive = 0;
    this.shiftCut = 0;
    this.speedMs = 0;
    this.regen = 0;

    // Profile & Fourier crank-order weights (orders k = 1..20 representing 0.5x..10.0x crank speed!)
    this.isElectric = false;
    this.orderCount = 18;
    this.orderMag = new Float32Array(20);
    this.orderPhase = new Float32Array(20);
    this.headerLengthM = 0.68;
    this.bodyHz = 110;
    this.throatHz = 380;
    this.upperHz = 980;
    this.maxCutoffHz = 2600;
    this.idleLope = 0.08;
    this.camGearWhine = 0;
    this.camGearRatio = 5.5;
    this.evPitchScale = 1.0;
    this.evWarmth = 0.35;

    // Workshop tuning
    this.headerLengthScale = 1.0;
    this.mufflerOpen = 0.48;
    this.camOverlap = 1.0;
    this.fuelMixture = 1.0;
    this.overrunFuel = 0.0;
    this.sparkCutLimiter = false;

    // Warm resonant filters (cascaded 2-pole lowpass = silky 24dB/oct + body/throat formants)
    this.lp1 = 0; this.lp2 = 0; this.lp3 = 0; this.lp4 = 0;
    this.bLp = 0; this.bBp = 0;
    this.tLp = 0; this.tBp = 0;
    this.uLp = 0; this.uBp = 0;
    this.inLp = 0; this.inBp = 0;
    this.dcIn = 0; this.dcOut = 0;

    // Optional warm low-passed exhaust burble (ONLY active when overrunFuel > 0.05!)
    this.burbleEnv = 0;
    this.burblePhase = 0;
    this.burbleFreq = 125;

    // Exhaust thermal state for 3D cherry header glow
    this.exhaustTemp = 0.1;
    this.telemCount = 0;

    this.computeFourierOrders([0, 270]);

    this.port.onmessage = (e) => {
      const m = e.data;
      if (!m) return;
      if (m.type === 'profile') {
        this.isElectric = !!m.isElectric;
        this.headerLengthM = m.headerLengthM || 0.68;
        this.bodyHz = m.bodyHz || 110;
        this.throatHz = m.throatHz || 380;
        this.upperHz = m.upperHz || 980;
        this.maxCutoffHz = m.maxCutoffHz || 2600;
        this.idleLope = m.idleLope || 0.08;
        this.camGearWhine = m.camGearWhine || 0;
        this.camGearRatio = m.camGearRatio || 5.5;
        this.evPitchScale = m.evPitchScale || 1.0;
        this.evWarmth = m.evWarmth || 0.35;
        this.computeFourierOrders(Array.isArray(m.firingAngles) ? m.firingAngles : [0, 270]);
      } else if (m.type === 'recording') {
        // Cross the synth on a bank change, never swap a live waveform.
        this.pendingSlices = m.slices;
      } else if (m.type === 'workshop') {
        if (typeof m.headerLengthScale === 'number') this.headerLengthScale = m.headerLengthScale;
        if (typeof m.mufflerOpen === 'number') this.mufflerOpen = m.mufflerOpen;
        if (typeof m.camOverlap === 'number') this.camOverlap = m.camOverlap;
        if (typeof m.fuelMixture === 'number') this.fuelMixture = m.fuelMixture;
        if (typeof m.overrunFuel === 'number') this.overrunFuel = m.overrunFuel;
        if (typeof m.sparkCutLimiter === 'boolean') this.sparkCutLimiter = m.sparkCutLimiter;
      } else if (m.type === 'state') {
        this.targetRpm = m.rpm;
        this.targetThrottle = m.throttle;
        this.targetGain = m.gain;
        this.limiterActive = m.limiterCut;
        this.shiftCut = m.shiftCut;
        this.speedMs = m.speedMs;
        this.regen = m.regen || 0;
      } else if (m.type === 'burble') {
        // Only trigger if user explicitly enabled overrun pops (> 5%)!
        if (this.overrunFuel > 0.05) {
          this.burbleEnv = Math.min(0.65, this.burbleEnv + 0.32 * this.overrunFuel);
          this.burbleFreq = 95 + this.rand() * 75;
        }
      }
    };
  }

  rand() {
    let x = this.rng | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rng = x;
    return ((x >>> 0) / 4294967296);
  }

  /**
   * Computes exact complex Fourier firing-order weights for a 4-stroke cycle (k = 1..18 -> 0.5x..9.0x crank speed).
   * Natural firing interference creates the true signature timbre of Singles, 270°/180°/360° Twins, Triples, V4s, I4s, Crossplanes!
   */
  computeFourierOrders(angles) {
    const nCyl = Math.max(1, angles.length);
    this.pulses = nCyl;
    const norm = 1 / Math.sqrt(nCyl);
    for (let k = 1; k <= this.orderCount; k++) {
      let re = 0;
      let im = 0;
      for (let c = 0; c < nCyl; c++) {
        // Slight realistic primary-pipe phase/amplitude asymmetry (~7%) so cancelled orders retain warm body
        const asym = 1.0 + ((c % 2 === 0 ? 1 : -1) * 0.065);
        const angRad = (angles[c] / 720) * 6.2831853 * k;
        re += asym * Math.cos(angRad);
        im -= asym * Math.sin(angRad);
      }
      const mag = Math.hypot(re, im) * norm;
      // Smooth combustion pulse spectral envelope (1 / k^1.18): rich low-mid, never harsh!
      const env = 1 / Math.pow(k, 1.18);
      this.orderMag[k - 1] = mag * env;
      this.orderPhase[k - 1] = Math.atan2(im, re);
    }
  }

  readSlice(slice, phase) {
    // d(index)/dt = size * rpm / 120. Dividing by the source index
    // velocity gives exactly rpm / slice.rpm for every active slice.
    const x = phase * slice.wave.length;
    const i = Math.floor(x);
    const j = (i + 1) % slice.wave.length;
    const a = slice.wave[i] + this.texture * slice.detail[i];
    const b = slice.wave[j] + this.texture * slice.detail[j];
    return a + (b - a) * (x - i);
  }

  coverage(ratio) {
    // Fade to the fixed-Hz formant engine before the recording would
    // transpose by more than about a fifth in either direction.
    const x = Math.max(0, Math.min(1, (1.56 - Math.max(ratio, 1 / ratio)) / .4));
    return x * x * (3 - 2 * x);
  }

  recordedCore(synth, rpm, phase) {
    const bank = this.slices;
    let hi = 0;
    while (hi < bank.length - 1 && bank[hi].rpm < rpm) hi++;
    const b = bank[hi], a = bank[Math.max(0, hi - 1)];
    const u = a === b ? 1 : Math.min(1, Math.max(0, (rpm - a.rpm) / (b.rpm - a.rpm)));
    const t = u * u * (3 - 2 * u);
    const wa = (1 - t) * this.coverage(rpm / a.rpm);
    const wb = t * this.coverage(rpm / b.rpm);
    if (wa + wb < .00001) return synth;
    if (--this.textureClock <= 0) {
      this.textureClock = this.sr * (.025 + this.rand() * .05);
      this.textureTarget = (this.rand() - .5) * 1.35;
    }
    this.texture += (this.textureTarget - this.texture) * .0016;
    const sample = (wa * this.readSlice(a, phase) + wb * this.readSlice(b, phase)) / (wa + wb);
    // At idle a short take can contain barely one complete crank cycle.
    // Keep more of the stable firing pattern beneath that recording.
    const idle = Math.min(1, Math.max(0, (2400 - rpm) / 900));
    const mix = (.78 - .22 * idle) * this.recordingGain * (wa + wb);
    const level = (.54 - .042 * this.pulses) * (.64 + .36 * this.throttle);
    return (synth * (1 - mix) + sample * level * mix) * (1 + .92 * mix * (1 - mix));
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const left = out[0];
    const right = out[1] || left;
    const n = left.length;
    const invSr = this.invSr;
    const twoPi = 6.283185307;

    for (let i = 0; i < n; i++) {
      this.rpm += (this.targetRpm - this.rpm) * 0.0024;
      this.throttle += (this.targetThrottle - this.throttle) * 0.0032;
      this.gain += (this.targetGain - this.gain) * 0.0032;

      if (this.pendingSlices) {
        this.recordingGain = Math.max(0, this.recordingGain - 60 * invSr);
        if (this.recordingGain === 0) {
          this.slices = this.pendingSlices;
          this.pendingSlices = null;
        }
      } else if (this.slices.length) {
        this.recordingGain = Math.min(1, this.recordingGain + 12 * invSr);
      }

      if (this.gain < 0.0001 && this.burbleEnv < 0.001) {
        left[i] = 0;
        if (right !== left) right[i] = 0;
        continue;
      }

      let sigL = 0;
      let sigR = 0;

      if (this.isElectric) {
        // === SILKY ELECTRIC PMSM MOTOR + HELICAL GEAR ===
        const r = Math.max(0, this.rpm);
        const speedNorm = Math.min(1, this.speedMs / 68);
        const ps = this.evPitchScale;
        const f1 = (85 + r * 0.095) * ps;
        const f2 = (155 + r * 0.215) * ps;
        const f3 = (980 + r * 0.14) * ps;

        this.evPhase1 = (this.evPhase1 + f1 * invSr) % 1;
        this.evPhase2 = (this.evPhase2 + f2 * invSr) % 1;
        this.evPhase3 = (this.evPhase3 + f3 * invSr) % 1;

        const load = 0.15 + this.throttle * 0.85 + this.regen * 0.45;
        const gate = Math.min(1, r / 450 + speedNorm * 0.85 + this.throttle * 0.3);
        const m1 = Math.sin(this.evPhase1 * twoPi) * 0.55;
        const m2 = Math.sin(this.evPhase2 * twoPi) * (0.28 + this.evWarmth * 0.24) * load;
        const m3 = Math.sin(this.evPhase3 * twoPi) * 0.045 * load * speedNorm;
        const ev = (m1 + m2 + m3) * gate * 0.72;
        sigL = ev;
        sigR = ev * 0.97 + m3 * 0.2;
        this.exhaustTemp *= 0.9998;
      } else {
        // === PURE BAND-LIMITED CRANK-ORDER HARMONIC MOTORCYCLE ENGINE ===
        const r = Math.max(550, this.rpm);
        const rpmNorm = Math.min(1, Math.max(0, (r - 1100) / 10000));
        const idleFrac = Math.max(0, 1 - (r - 1100) / 2000);

        // Smooth organic idle breathing (subtle slow pitch/amp lope — NO static noise!)
        this.lopePhase = (this.lopePhase + (1.8 + idleFrac * 2.4) * invSr) % 1;
        const lopeAmt = this.idleLope * (0.15 + idleFrac * 0.85) * (0.7 + this.camOverlap * 0.4);
        const rpmInst = r * (1 + Math.sin(this.lopePhase * twoPi) * lopeAmt * 0.14);

        // Fundamental 720-degree 4-stroke cycle frequency (Hz) = RPM / 120
        const fCycle = rpmInst / 120;
        this.cyclePhase += fCycle * twoPi * invSr;
        if (this.cyclePhase >= twoPi) this.cyclePhase -= twoPi;

        // Clean rev limiter / quickshifter ignition dip
        this.limiterClock = (this.limiterClock + invSr * 12.1) % 1;
        const limDip = this.shiftCut > 0.5
          ? 0.12
          : (this.limiterActive > 0.5 && Math.sin(this.limiterClock * twoPi) > 0.1 ? 0.14 : 1.0);

        // Header acoustic resonance center frequency (c / 2L) tuned by Workshop Header Length slider
        const pipeResHz = 275 / Math.max(0.28, this.headerLengthM * this.headerLengthScale);

        // Dynamic harmonic ceiling: mellow at closed throttle/idle, blooms cleanly under WOT, NEVER crispy!
        const dynCeiling = Math.min(
          this.maxCutoffHz,
          520 + this.throttle * 1450 + this.mufflerOpen * 780 + rpmNorm * 850
        );

        // Sum band-limited Fourier crank-order sine waves
        let harmSum = 0;
        const loadSlope = 0.28 + this.throttle * 0.72;
        for (let k = 1; k <= this.orderCount; k++) {
          const fk = fCycle * k;
          if (fk > dynCeiling * 1.45) break; // Strict Nyquist & anti-crispiness band limit!

          // Smooth rolloff approaching dynCeiling
          const roll = fk > dynCeiling ? Math.max(0, 1 - (fk - dynCeiling) / (dynCeiling * 0.45)) : 1.0;
          // Higher orders bloom smoothly with throttle load & muffler openness
          const loadWeight = k <= 3 ? (0.72 + this.throttle * 0.28) : (0.18 + loadSlope * 0.62 + this.mufflerOpen * 0.24);
          // Warm acoustic pipe standing-wave boost near pipeResHz & its 2nd harmonic
          const d1 = (fk - pipeResHz) / (pipeResHz * 0.42);
          const d2 = (fk - pipeResHz * 2.0) / (pipeResHz * 0.55);
          const pipeBoost = 1.0 + 0.55 * Math.exp(-d1 * d1) + 0.28 * Math.exp(-d2 * d2);

          const bark = 1 + this.recordingGain * this.throttle * Math.min(1.7, fk / 1000);
          const amp = this.orderMag[k - 1] * roll * loadWeight * pipeBoost * bark;
          if (amp > 0.001) {
            harmSum += amp * Math.sin(this.cyclePhase * k + this.orderPhase[k - 1]);
          }
        }

        // Recording, combustion, cuts and acoustic filters all share one
        // clock. The dry path stays unchanged when there is no recording.
        let air = 0;
        if (this.slices.length) {
          harmSum = this.recordedCore(harmSum, rpmInst, this.cyclePhase / twoPi);
          // Combustion pressure varies even at constant speed. Excite a
          // fixed-frequency intake band with the pulse envelope rather
          // than transposing microphone hiss with the crank.
          const excitation = this.rand() * 2 - 1;
          this.pressure += (excitation - this.pressure) * (280 * invSr);
          this.breath += (excitation - this.breath) * Math.min(.65, 13200 * invSr);
          this.intake += (this.breath - this.intake) * Math.min(.4, 3200 * invSr);
          const open = this.recordingGain * (.18 + .82 * this.throttle);
          // The valve noise has a wider bandwidth than the muffled
          // exhaust. Keep it centered on the bike's intake resonance.
          const freq = Math.min(.42, twoPi * this.upperHz * invSr);
          this.airBand += freq * (excitation - this.airLow - .66 * this.airBand);
          this.airLow += freq * this.airBand;
          air = open * (.26 + .74 * rpmNorm) * (.08 + .26 * Math.abs(harmSum)) * this.airBand;
          harmSum += open * (harmSum * this.pressure * 2.5 +
            (this.breath - this.intake) * (.10 + .38 * Math.abs(harmSum)));
        }
        this.cutGain += (limDip - this.cutGain) * Math.min(1, invSr * (limDip < this.cutGain ? 650 : 310));

        // Apply subtle warm fuel-mixture richness & limiter dip
        const richWarmth = 0.88 + (this.fuelMixture - 0.8) * 0.35;
        let core = harmSum * this.cutGain * richWarmth * (1.0 + Math.sin(this.lopePhase * twoPi) * lopeAmt * 0.35);

        // Gentle warm analog saturation ONLY (no hard clipping, no harsh odd harmonics!)
        const satDrive = 0.85 + this.throttle * 0.52 + this.mufflerOpen * 0.28;
        core = Math.tanh(core * satDrive) / Math.tanh(satDrive);

        // Optional warm low-passed exhaust burble (strictly 0 when overrunFuel === 0!)
        let burble = 0;
        if (this.burbleEnv > 0.002 && this.overrunFuel > 0.05) {
          this.burblePhase += this.burbleFreq * twoPi * invSr;
          burble = Math.sin(this.burblePhase) * this.burbleEnv * 0.55;
          this.burbleEnv *= Math.exp(-invSr * 24);
        }

        // Three smooth acoustic body formants (chest warmth + exhaust throat + upper induction)
        const fB = Math.min(0.32, 2 * Math.sin(Math.PI * (this.bodyHz * (0.9 + rpmNorm * 0.35)) * invSr));
        this.bBp = Math.max(-4, Math.min(4, this.bBp + fB * (core - this.bLp - 0.85 * this.bBp)));
        this.bLp = Math.max(-4, Math.min(4, this.bLp + fB * this.bBp));

        const fT = Math.min(0.42, 2 * Math.sin(Math.PI * (this.throatHz * (0.85 + rpmNorm * 0.45 + this.throttle * 0.25)) * invSr));
        this.tBp = Math.max(-4, Math.min(4, this.tBp + fT * (core - this.tLp - 0.92 * this.tBp)));
        this.tLp = Math.max(-4, Math.min(4, this.tLp + fT * this.tBp));

        const fU = Math.min(0.48, 2 * Math.sin(Math.PI * (this.upperHz * (0.85 + rpmNorm * 0.4)) * invSr));
        this.uBp = Math.max(-4, Math.min(4, this.uBp + fU * (core - this.uLp - 0.95 * this.uBp)));
        this.uLp = Math.max(-4, Math.min(4, this.uLp + fU * this.uBp));

        // Subtle clean Honda VFR750F gear-driven cam tone (pure sine, zero fizz)
        let mech = 0;
        if (this.camGearWhine > 0.005) {
          const camHz = Math.min(3400, (r / 60) * this.camGearRatio * 1.8);
          this.camPhase = (this.camPhase + camHz * invSr) % 1;
          mech = Math.sin(this.camPhase * twoPi) * this.camGearWhine * (0.03 + rpmNorm * 0.06);
        }

        // Smooth intake airbox swell under WOT (warm low-mid breath, zero white-noise static)
        const fIn = Math.min(0.35, 2 * Math.sin(Math.PI * (220 + rpmNorm * 320) * invSr));
        this.inBp = Math.max(-4, Math.min(4, this.inBp + fIn * (core - this.inLp - 0.78 * this.inBp)));
        this.inLp = Math.max(-4, Math.min(4, this.inLp + fIn * this.inBp));

        const mixed =
          this.bLp * 0.58 +
          this.bBp * 0.46 +
          this.tBp * (0.42 + this.throttle * 0.42) +
          this.uBp * (0.12 + this.throttle * 0.24 + this.mufflerOpen * 0.16) +
          this.inBp * (this.throttle * 0.32) +
          core * (0.18 + this.mufflerOpen * 0.14) +
          burble +
          mech;

        // 4-pole cascaded silky low-pass muffler filter (24 dB/oct rolloff -> ZERO crispy top-end!)
        const fc = Math.min(this.maxCutoffHz, 680 + this.throttle * 1250 + this.mufflerOpen * 950 + rpmNorm * 680);
        const alpha = Math.min(0.55, (twoPi * fc * invSr) / (1 + twoPi * fc * invSr));
        this.lp1 += alpha * (mixed - this.lp1);
        this.lp2 += alpha * (this.lp1 - this.lp2);
        this.lp3 += alpha * (this.lp2 - this.lp3);
        this.lp4 += alpha * (this.lp3 - this.lp4);

        // Clean DC blocker (~24Hz)
        // Parallel open-pipe path preserves recorded attack under load.
        const openPipe = this.recordingGain * this.throttle * (.14 + this.mufflerOpen * .32);
        const exhaust = this.lp4 + openPipe * (this.lp1 - this.lp4) + air * this.cutGain;
        const dc = exhaust - this.dcIn + 0.9965 * this.dcOut;
        this.dcIn = exhaust;
        this.dcOut = dc;

        const outSig = Math.tanh(dc * 1.15) * 0.82;
        sigL = outSig + this.inBp * 0.04;
        sigR = outSig - this.inBp * 0.04;

        // Smooth exhaust thermal model for 3D cherry header glow under sustained WOT
        const heat = (rpmNorm * (0.25 + this.throttle * 0.75)) * 0.00014;
        const cool = (0.000045 + (this.speedMs / 75) * 0.000045) * this.exhaustTemp;
        this.exhaustTemp = Math.max(0.05, Math.min(1.0, this.exhaustTemp + heat - cool));
      }

      left[i] = sigL * this.gain;
      if (right !== left) right[i] = sigR * this.gain;

      this.telemCount++;
      if (this.telemCount >= 3200) {
        this.telemCount = 0;
        this.port.postMessage({ type: 'telemetry', exhaustTemp: this.exhaustTemp });
      }
    }
    return true;
  }
}
registerProcessor('clean-moto-harmonic', CleanMotoHarmonicProcessor);
`;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function safe(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

function windScale(wind: WindProtection, tuck: number): number {
  const base = wind === 'fairing' ? 0.34 : wind === 'small' ? 0.62 : 0.95;
  return base * (1 - clamp(tuck, 0, 1) * 0.42);
}

function makeNoiseBuffer(ctx: AudioContext, seconds: number, pink: boolean): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < length; i++) {
    const white = Math.random() * 2 - 1;
    if (!pink) {
      data[i] = white * 0.5;
    } else {
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.14;
    }
  }
  return buffer;
}

export interface RealSampleAudioController extends AudioController {
  loadCustomAudioClip(bikeId: string, arrayBuffer: ArrayBuffer, baseRpm?: number): Promise<void>;
  clearCustomAudioClip(bikeId: string): void;
  hasCustomAudioClip(bikeId: string): boolean;
  getAudioSourceLabel(bikeId: string): string | null;
  refreshAudioManifest(): Promise<number>;
}

interface SampleBank {
  slices: EngineSlice[];
  label: string;
  file?: string;
}

export function createEngineAudio(): RealSampleAudioController {
  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let compressor: DynamicsCompressorNode | null = null;
  let helmetFilter: BiquadFilterNode | null = null;
  let engineBus: GainNode | null = null;
  let exhaustShelf: BiquadFilterNode | null = null;
  let exhaustTopCut: BiquadFilterNode | null = null;
  let workletNode: AudioWorkletNode | null = null;
  let workletLoading = false;
  let workletBlobUrl: string | null = null;

  const banks = new Map<string, SampleBank>();
  let activeBank: SampleBank | undefined;
  let decoder: OfflineAudioContext | undefined;
  const workers = new Map<Worker, (reason: Error) => void>();

  let windBus: GainNode | null = null;
  let windFilter: BiquadFilterNode | null = null;
  let windSrc: AudioBufferSourceNode | null = null;
  let tireBus: GainNode | null = null;
  let tireFilter: BiquadFilterNode | null = null;
  let tireSrc: AudioBufferSourceNode | null = null;
  let rainBus: GainNode | null = null;
  let rainFilter: BiquadFilterNode | null = null;
  let rainSrc: AudioBufferSourceNode | null = null;
  let curbGain: GainNode | null = null;
  let curbOsc: OscillatorNode | null = null;
  let uiBus: GainNode | null = null;

  let muted = false;
  let masterVol = 0.78;
  let unlocked = false;
  let activeBikeId = '';
  let currentBike: BikeSpec | null = null;
  let prevThrottle = 0;
  let burbleCooldown = 0;
  let helmetMuffled = false;
  let wetness = 0;
  let rainIntensity = 0;
  let latestExhaustTemp = 0;

  let workshop: EngineWorkshopConfig = { ...DEFAULT_WORKSHOP };
  try {
    const saved = JSON.parse(localStorage.getItem(WORKSHOP_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      workshop = { ...DEFAULT_WORKSHOP, ...saved };
    }
  } catch { /* optional */ }

  const syncBank = (bikeId: string) => {
    if (!workletNode) return;
    const bank = banks.get(bikeId);
    if (bank === activeBank) return;
    activeBank = bank;
    workletNode.port.postMessage({ type: 'recording', slices: bank?.slices ?? [] });
  };

  const pushProfile = (bike: BikeSpec) => {
    if (!workletNode) return;
    activeBikeId = bike.id;
    const p = getHarmonicProfile(bike);
    workletNode.port.postMessage({ type: 'profile', ...p });
    syncBank(bike.id);
    workletNode.port.postMessage({ type: 'workshop', ...workshop });
  };

  const ensure = (): AudioContext | null => {
    if (ctx) return ctx;
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;

    ctx = new Ctor();

    compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -12;
    compressor.knee.value = 18;
    compressor.ratio.value = 3.5;
    compressor.attack.value = 0.008;
    compressor.release.value = 0.18;

    helmetFilter = ctx.createBiquadFilter();
    helmetFilter.type = 'highshelf';
    helmetFilter.frequency.value = 1600;
    helmetFilter.gain.value = 0;

    master = ctx.createGain();
    master.gain.value = muted ? 0 : masterVol;
    compressor.connect(helmetFilter);
    helmetFilter.connect(master);
    master.connect(ctx.destination);

    // Warm smooth mastering chain (guaranteed zero top-end crispiness!)
    engineBus = ctx.createGain();
    engineBus.gain.value = 0.92;

    exhaustShelf = ctx.createBiquadFilter();
    exhaustShelf.type = 'lowshelf';
    exhaustShelf.frequency.value = 145;
    exhaustShelf.gain.value = 4.0;

    exhaustTopCut = ctx.createBiquadFilter();
    exhaustTopCut.type = 'lowpass';
    exhaustTopCut.frequency.value = 2800;
    exhaustTopCut.Q.value = 0.55;

    engineBus.connect(exhaustShelf);
    exhaustShelf.connect(exhaustTopCut);
    exhaustTopCut.connect(compressor);

    if (ctx.audioWorklet && !workletLoading) {
      workletLoading = true;
      const blob = new Blob([CLEAN_HARMONIC_WORKLET], { type: 'application/javascript' });
      workletBlobUrl = URL.createObjectURL(blob);
      const localCtx = ctx;
      localCtx.audioWorklet
        .addModule(workletBlobUrl)
        .then(() => {
          if (!ctx || ctx !== localCtx || !engineBus) return;
          workletNode = new AudioWorkletNode(ctx, 'clean-moto-harmonic', {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [2]
          });
          workletNode.port.onmessage = (ev) => {
            if (ev.data?.type === 'telemetry' && typeof ev.data.exhaustTemp === 'number') {
              latestExhaustTemp = ev.data.exhaustTemp;
            }
          };
          workletNode.connect(engineBus);
          if (currentBike) pushProfile(currentBike);
        })
        .catch((err) => {
          console.warn('[EngineAudio] Harmonic AudioWorklet load failed:', err);
        });
    }

    // Wind rush
    windBus = ctx.createGain();
    windBus.gain.value = 0;
    windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 520;
    windFilter.Q.value = 0.55;
    windSrc = ctx.createBufferSource();
    windSrc.buffer = makeNoiseBuffer(ctx, 2.5, true);
    windSrc.loop = true;
    windSrc.connect(windFilter);
    windFilter.connect(windBus);
    windBus.connect(compressor);
    windSrc.start();

    // Tire scrub / wet sizzle
    tireBus = ctx.createGain();
    tireBus.gain.value = 0;
    tireFilter = ctx.createBiquadFilter();
    tireFilter.type = 'bandpass';
    tireFilter.frequency.value = 1200;
    tireFilter.Q.value = 3.0;
    tireSrc = ctx.createBufferSource();
    tireSrc.buffer = makeNoiseBuffer(ctx, 1.8, false);
    tireSrc.loop = true;
    tireSrc.connect(tireFilter);
    tireFilter.connect(tireBus);
    tireBus.connect(compressor);
    tireSrc.start();

    // Rain ambience
    rainBus = ctx.createGain();
    rainBus.gain.value = 0;
    rainFilter = ctx.createBiquadFilter();
    rainFilter.type = 'bandpass';
    rainFilter.frequency.value = 2100;
    rainFilter.Q.value = 0.85;
    rainSrc = ctx.createBufferSource();
    rainSrc.buffer = makeNoiseBuffer(ctx, 2.2, true);
    rainSrc.loop = true;
    rainSrc.connect(rainFilter);
    rainFilter.connect(rainBus);
    rainBus.connect(compressor);
    rainSrc.start();

    // Curb rumble
    curbGain = ctx.createGain();
    curbGain.gain.value = 0;
    curbOsc = ctx.createOscillator();
    curbOsc.type = 'sine';
    curbOsc.frequency.value = 36;
    curbOsc.connect(curbGain);
    curbGain.connect(compressor);
    curbOsc.start();

    uiBus = ctx.createGain();
    uiBus.gain.value = 0.48;
    uiBus.connect(master);

    return ctx;
  };

  const blip = (freq: number, dur: number, type: OscillatorType, gain: number) => {
    if (!unlocked) return;
    const audio = ensure();
    if (!audio || !uiBus) return;
    const now = audio.currentTime;
    const osc = audio.createOscillator();
    const g = audio.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(gain, now + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(g);
    g.connect(uiBus);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  };

  // Live Engine sounds/ folder manifest synced from /api/audio/manifest
  let audioManifest: Record<string, { file: string; filename?: string; exact?: boolean; sibling?: boolean; siblingOf?: string }> = {};
  const cache = new Map<string, Promise<SampleBank>>();
  const requests = new Map<string, Promise<SampleBank>>();
  const failed = new Map<string, string>();

  const prepareBank = async (bike: BikeSpec, data: ArrayBuffer, label: string, file?: string): Promise<SampleBank> => {
    // Let the browser perform antialiased resampling on its decode thread.
    // Copy only the resampled channels, then downmix in the worker.
    const audio = ctx;
    decoder ??= new OfflineAudioContext(1, 1, RECORDING_RATE);
    const buffer = await decoder.decodeAudioData(data);
    if (!audio || ctx !== audio) throw new Error('Engine audio closed');
    const pcm = new Float32Array(buffer.length);
    buffer.copyFromChannel(pcm, 0);
    const right = buffer.numberOfChannels > 1 ? new Float32Array(buffer.length) : undefined;
    if (right) buffer.copyFromChannel(right, 1);
    const input: EngineRecording = {
      pcm, right, label, angles: getHarmonicProfile(bike).firingAngles,
      idle: bike.perf.idleRpm, redline: bike.perf.redlineRpm
    };
    const worker = new Worker(new URL('./RecordingWorker.ts', import.meta.url), { type: 'module' });
    try {
      const slices = await new Promise<EngineSlice[]>((resolve, reject) => {
        workers.set(worker, reject);
        worker.onmessage = event => resolve(event.data);
        worker.onerror = event => reject(new Error(event.message || 'Engine analysis failed'));
        worker.postMessage(input, right ? [pcm.buffer, right.buffer] : [pcm.buffer]);
      });
      if (!slices.length) throw new Error('No stable engine tones found in ' + label);
      return { slices, label, file };
    } finally {
      workers.delete(worker);
      worker.terminate();
    }
  };

  const install = async (id: string, task: Promise<SampleBank>) => {
    requests.set(id, task);
    try {
      const bank = await task;
      if (requests.get(id) !== task || !ctx) return;
      banks.set(id, bank);
      if (currentBike?.id === id) syncBank(id);
    } finally {
      if (requests.get(id) === task) requests.delete(id);
    }
  };

  const refreshAudioManifest = async (): Promise<number> => {
    const urls = import.meta.env.DEV
      ? [`/api/audio/manifest?t=${Date.now()}`, `./audio/bikes/manifest.json?t=${Date.now()}`]
      : ['./audio/bikes/manifest.json'];
    for (const url of urls) {
      try {
        const r = await fetch(url);
        if (!r.ok) continue;
        const data = await r.json();
        const rawManifest = data && data.manifest && typeof data.manifest === 'object' ? data.manifest : data;
        if (rawManifest && typeof rawManifest === 'object' && Object.keys(rawManifest).length > 0) {
          const normalized: typeof audioManifest = {};
          for (const [id, entry] of Object.entries(rawManifest as Record<string, { file?: string; filename?: string; exact?: boolean; sibling?: boolean; siblingOf?: string }>)) {
            if (!entry?.file) continue;
            const fileUrl = !import.meta.env.DEV && entry.file.startsWith('/') ? `.${entry.file}` : entry.file;
            normalized[id] = { ...entry, file: fileUrl };
          }
          audioManifest = normalized;
          failed.clear();
          if (currentBike) maybeAutoloadClip(currentBike.id);
          return Object.keys(audioManifest).length;
        }
      } catch {
        // try next source
      }
    }
    return Object.keys(audioManifest).length;
  };

  const maybeAutoloadClip = (bikeId: string) => {
    const entry = audioManifest[bikeId];
    const bike = currentBike;
    if (!entry?.file || !ctx || !bike || bike.id !== bikeId || bike.perf.isElectric || requests.has(bikeId)) return;
    const existing = banks.get(bikeId);
    if (existing && (!existing.file || existing.file === entry.file)) return;
    if (failed.get(bikeId) === entry.file) return;

    const key = [entry.file, getHarmonicProfile(bike).firingAngles, bike.perf.idleRpm, bike.perf.redlineRpm].join('|');
    let task = cache.get(key);
    if (!task) {
      const audio = ctx;
      task = fetch(entry.file).then(async r => {
        if (!r.ok || ctx !== audio) throw new Error('Cannot load ' + entry.file);
        return prepareBank(bike, await r.arrayBuffer(), entry.filename || entry.file, entry.file);
      });
      cache.set(key, task);
    }
    void install(bikeId, task).catch(err => {
      if (cache.get(key) === task) cache.delete(key);
      failed.set(bikeId, entry.file);
      console.warn('[EngineAudio] Using harmonic engine:', err);
    });
  };

  // Pre-fetch manifest immediately on boot so Garage roster badges know which bikes have real audio!
  void refreshAudioManifest();

  return {
    unlock: () => {
      const audio = ensure();
      if (!audio) return;
      unlocked = true;
      if (audio.state === 'suspended') void audio.resume();
      if (master) master.gain.setTargetAtTime(muted ? 0 : masterVol, audio.currentTime, 0.03);
      void refreshAudioManifest();
    },

    setBike: (bike) => {
      currentBike = bike;
      if (workletNode) pushProfile(bike);
      maybeAutoloadClip(bike.id);
    },

    loadCustomAudioClip: async (bikeId, arrayBuffer) => {
      const audio = ensure();
      if (!audio) throw new Error('AudioContext unavailable');
      unlocked = true;
      if (audio.state === 'suspended') await audio.resume();
      const bike = currentBike?.id === bikeId ? currentBike : BIKE_BY_ID[bikeId];
      if (!bike || bike.perf.isElectric) throw new Error('A combustion engine profile is required');
      await install(bikeId, prepareBank(bike, arrayBuffer.slice(0), 'Custom Uploaded Clip'));
    },

    clearCustomAudioClip: (bikeId) => {
      requests.delete(bikeId);
      banks.delete(bikeId);
      delete audioManifest[bikeId];
      if (currentBike?.id === bikeId) syncBank(bikeId);
    },

    hasCustomAudioClip: (bikeId) => banks.has(bikeId) || Boolean(audioManifest[bikeId]),

    getAudioSourceLabel: (bikeId) => {
      const loaded = banks.get(bikeId);
      if (loaded && !loaded.file) return loaded.label;
      const m = audioManifest[bikeId];
      if (m) return m.sibling ? `SIBLING (${m.filename || m.file})` : (m.filename || m.file);
      return loaded?.label ?? null;
    },

    refreshAudioManifest,

    setWorkshopConfig: (partial) => {
      workshop = { ...workshop, ...partial };
      try { localStorage.setItem(WORKSHOP_KEY, JSON.stringify(workshop)); } catch { /* ignore */ }
      if (workletNode) workletNode.port.postMessage({ type: 'workshop', ...workshop });
    },

    getWorkshopConfig: () => ({ ...workshop }),
    getExhaustTemp: () => latestExhaustTemp,

    setHelmetMuffle: (inHelmet) => {
      helmetMuffled = inHelmet;
      if (ctx && helmetFilter) {
        helmetFilter.gain.setTargetAtTime(inHelmet ? -6.5 : 0, ctx.currentTime, 0.06);
      }
    },

    setWeatherAudio: (w, rain) => {
      wetness = clamp(w, 0, 1);
      rainIntensity = clamp(rain, 0, 1);
    },

    setMuted: (next) => {
      muted = next;
      if (ctx && master) master.gain.setTargetAtTime(muted ? 0 : masterVol, ctx.currentTime, 0.04);
    },

    setMasterVolume: (vol) => {
      masterVol = clamp(safe(vol, 0.78), 0, 1);
      if (ctx && master) master.gain.setTargetAtTime(muted ? 0 : masterVol, ctx.currentTime, 0.04);
    },

    update: (state, bike, inGarage, dt) => {
      currentBike = bike;
      if (!unlocked || !ctx || !windBus || !tireBus || !rainBus || !curbGain || !exhaustTopCut) return;
      if (workletNode && activeBikeId !== bike.id) pushProfile(bike);

      if (!banks.has(bike.id) && audioManifest[bike.id]) maybeAutoloadClip(bike.id);

      const now = ctx.currentTime;
      const throttle = clamp(safe(state.throttleApplied, 0), 0, 1);
      const brake = clamp(safe(state.brakeApplied, 0), 0, 1);
      const speed = Math.max(0, safe(state.speedMs, 0));
      const redline = Math.max(bike.perf.redlineRpm, 1);
      const rpm = clamp(safe(state.rpm, bike.perf.idleRpm), 0, redline * 1.06);
      const rpmNorm = clamp((rpm - bike.perf.idleRpm) / Math.max(1, redline - bike.perf.idleRpm), 0, 1);

      const revAboveIdle = bike.perf.isElectric ? rpm > 120 : rpm > bike.perf.idleRpm + 180;
      const garageAudition = inGarage
        ? throttle > 0.03
          ? 0.56 + throttle * 0.42
          : revAboveIdle
          ? 0.48 * clamp((rpm - bike.perf.idleRpm) / 1600, 0, 1)
          : 0
        : 1.0;

      const load = bike.perf.isElectric
        ? (0.18 + throttle * 0.82 + brake * 0.35) * clamp(speed / 6 + throttle * 0.8, 0, 1)
        : 0.44 + throttle * 0.56;
      const targetGain = (bike.perf.isElectric ? 0.56 : 0.82) * load * (0.72 + rpmNorm * 0.34) * garageAudition;

      const nearLimit = !bike.perf.isElectric && throttle > .75 && rpm > redline * .978;
      const shiftCut = state.shiftCutTimer > 0 ? 1 : 0;

      const synthGain = clamp(targetGain, 0, 0.95);
      const topCutoff = bike.perf.isElectric
        ? 3000 + rpmNorm * 2000
        : 1350 + throttle * 1450 + workshop.mufflerOpen * 1050 + rpmNorm * 700;
      exhaustTopCut.frequency.setTargetAtTime(clamp(topCutoff, 900, 3800), now, 0.05);

      if (workletNode) {
        workletNode.port.postMessage({
          type: 'state',
          rpm,
          throttle,
          gain: synthGain,
          limiterCut: nearLimit ? 1 : 0,
          shiftCut,
          speedMs: speed,
          regen: bike.perf.isElectric ? brake * clamp(speed / 12, 0, 1) : 0
        });

        // Subtle warm overrun burble ONLY when user explicitly raises Overrun slider > 5%!
        burbleCooldown = Math.max(0, burbleCooldown - dt);
        const hardLiftOff = !bike.perf.isElectric && workshop.overrunFuel > 0.05 && prevThrottle > 0.55 && throttle < 0.06 && rpmNorm > 0.52;
        if (hardLiftOff && burbleCooldown <= 0) {
          workletNode.port.postMessage({ type: 'burble' });
          burbleCooldown = 0.45 + Math.random() * 0.35;
        }
      }
      prevThrottle = throttle;

      // Wind rush (smooth low-mid air, zero harsh hiss)
      const helmetWindScale = helmetMuffled ? 0.68 : 1.0;
      const wind = ((speed * speed) / (78 * 78)) * windScale(bike.wind, state.tuckAmount) * helmetWindScale * (inGarage ? 0 : 1);
      windBus.gain.setTargetAtTime(clamp(safe(wind * 0.19, 0), 0, 0.28), now, 0.08);
      if (windFilter) windFilter.frequency.setTargetAtTime((helmetMuffled ? 280 : 380) + speed * 11, now, 0.09);

      // Tire scrub / wet sizzle
      const slip = Math.max(safe(state.rearSlip, 0), safe(state.frontSlip, 0));
      const drySqueal = !inGarage && slip > 0.28 ? (slip - 0.28) * 0.38 * (1 - wetness * 0.65) : 0;
      const wetHiss = !inGarage ? wetness * clamp(speed / 45, 0, 1) * 0.13 : 0;
      tireBus.gain.setTargetAtTime(clamp(drySqueal + wetHiss, 0, 0.28), now, 0.04);
      if (tireFilter) {
        const f = wetness > 0.35 && drySqueal < 0.05 ? 1850 + speed * 20 : 950 + slip * 1200;
        tireFilter.frequency.setTargetAtTime(f, now, 0.05);
        tireFilter.Q.setTargetAtTime(wetness > 0.35 && drySqueal < 0.05 ? 0.9 : 4.2, now, 0.05);
      }

      // Rain ambience
      const rainVol = !inGarage ? rainIntensity * (helmetMuffled ? 0.12 : 0.09) : 0;
      rainBus.gain.setTargetAtTime(clamp(rainVol, 0, 0.18), now, 0.1);

      // Curb rumble
      const curb = !inGarage && state.onCurb ? 0.09 + Math.min(speed / 45, 1) * 0.07 : 0;
      curbGain.gain.setTargetAtTime(curb, now, 0.03);
      if (curbOsc) curbOsc.frequency.setTargetAtTime(28 + speed * 0.65, now, 0.05);
    },

    playUiClick: () => blip(680, 0.04, 'sine', 0.08),
    playCountdownBeep: (go) => blip(go ? 880 : 440, go ? 0.3 : 0.14, 'triangle', go ? 0.2 : 0.13),
    playShiftClick: () => blip(150, 0.035, 'sine', 0.1),

    dispose: () => {
      requests.clear();
      for (const [worker, reject] of workers) {
        worker.terminate();
        reject(new Error('Engine audio closed'));
      }
      workers.clear();
      decoder = undefined;
      activeBank = undefined;
      workletLoading = false;
      try {
        workletNode?.disconnect();
        windSrc?.stop();
        tireSrc?.stop();
        rainSrc?.stop();
        curbOsc?.stop();
      } catch { /* already stopped */ }
      if (workletBlobUrl) {
        URL.revokeObjectURL(workletBlobUrl);
        workletBlobUrl = null;
      }
      banks.clear();
      cache.clear();
      failed.clear();
      void ctx?.close();
      ctx = null;
      workletNode = null;
      unlocked = false;
    }
  };
}
