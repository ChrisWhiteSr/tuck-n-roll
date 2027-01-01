import type { PhysicsStepContext, TrackRuntime } from '../interfaces';
import type { BikePhysicsState, BikeSpec, InputCalibration, TrackPointSample } from '../types';

const G = 9.81;
const RAD = Math.PI / 180;
const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const ease = (x: number) => { const t = clamp(x); return t * t * (3 - 2 * t); };
const follow = (v: number, t: number, k: number, dt: number) => v + (t - v) * (-Math.expm1(-k * dt));
const grip = { asphalt: 1, curb: .88, shoulder: .72, offtrack: .55 };
const streetGears = [.38, .535, .67, .79, .9, 1];
const mxGears = [.32, .475, .64, .815, 1];

// Fraction of top speed at redline. Keep the final gear at 1 for every gearbox.
function gearFraction(gear: number, gears: number) {
  if (gear >= gears) return 1;
  if (gears === 6) return streetGears[gear - 1];
  if (gears === 5) return mxGears[gear - 1];
  return .38 + .62 * (gear - 1) / (gears - 1);
}

function torqueFraction(bike: BikeSpec, rpm: number) {
  const p = bike.perf;
  if (p.engineType === 'two-stroke') {
    const rev = rpm / p.redlineRpm;
    // Off the pipe, then a steep resonance hit and a short over-rev tail.
    return .38 + .06 * ease((rev - .48) / .07)
      + .46 * ease((rev - .55) / .19) + .10 * ease((rev - .74) / .18)
      - .16 * ease((rev - .92) / .08);
  }
  const peak = p.peakNmRpm;
  if (rpm >= peak) {
    const hpTorque = p.hp * 7121 / p.peakHpRpm;
    const atPeakHp = clamp(hpTorque / p.effectiveNm, .72, 1);
    return 1 - (1 - atPeakHp) * ease((rpm - peak) / (p.peakHpRpm - peak))
      - .12 * ease((rpm - p.peakHpRpm) / (p.redlineRpm - p.peakHpRpm));
  }
  const highRev =
    p.engineType === 'v4' ||
    p.engineType === 'triple' ||
    p.engineType === 'inline-four' ||
    p.engineType === 'crossplane-i4' ||
    bike.id === 'aprilia-rs660';
  const low = highRev
    ? p.engineType === 'inline-four' ? .36 : .42
    : p.engineType === 'single' || p.engineType === 'boxer' ? .74
    : p.engineType === 'parallel-twin' ? .55 : .67;
  return 1 - (1 - low) * (1 - rpm / peak) ** (highRev ? 1.35 : 2.15);
}

function surfaceHeight(p: TrackPointSample, offset: number) {
  return p.y + p.ry * offset;
}

export class MotorcyclePhysics {
  state!: BikePhysicsState;
  private bike!: BikeSpec;
  private rollRate = 0;
  private overrideTime = 0;
  private prevClutch = 0;
  private kick = 0;
  private limiter = 0;
  private tractionScale = 1;
  private popCooldown = 0;
  private bumpPhase = 0;
  private wheeliePeak = 0;
  private wheelSpeed = 0; // tire circumference speed in m/s
  private pitchRate = 0;

  constructor(bike: BikeSpec, track: TrackRuntime) { this.resetOnTrack(bike, track); }

  resetOnTrack(bike: BikeSpec, track: TrackRuntime, s = 0, lateralOffset = 0): void {
    this.bike = bike;
    const trackS = ((s % track.totalLength) + track.totalLength) % track.totalLength;
    const p = track.sampleAtS(trackS);
    this.rollRate = this.overrideTime = this.prevClutch = this.kick = this.limiter = this.popCooldown = this.bumpPhase = 0;
    this.tractionScale = 1;
    this.wheeliePeak = 0;
    this.wheelSpeed = this.pitchRate = 0;
    this.state = {
      x: p.x + p.rx * lateralOffset, y: surfaceHeight(p, lateralOffset), z: p.z + p.rz * lateralOffset,
      heading: Math.atan2(p.tx, p.tz), pitch: Math.asin(clamp(p.ty, -1, 1)), leanAngle: 0, steerVisualAngle: 0,
      vx: 0, vy: 0, vz: 0, speedMs: 0, speedKmh: 0, speedMph: 0,
      rpm: bike.perf.idleRpm, gear: 1, throttleApplied: 0, brakeApplied: 0, tcActive: false, absActive: false,
      shiftCutTimer: 0, decelPopTrigger: false, frontCompression: .29, rearCompression: .31, wheelSpinRad: 0,
      rearSlip: 0, frontSlip: 0, wheelieAngle: 0, scrapingPeg: false, airborne: false, tuckAmount: 0, riderHangOff: 0,
      trackS, lateralOffset, surface: 'asphalt', onCurb: false, wrongWay: false, draftingFactor: 0,
      maxLeanLeftDeg: 0, maxLeanRightDeg: 0, topSpeedReachedKmh: 0,
      frontTireLoad: 1, frontAligningTorque: 0, frontTouchdownImpulse: 0, surfaceWetness: 0
    };
  }
  respawnAtCurrentS(track: TrackRuntime): void {
    const old = this.state;
    this.resetOnTrack(this.bike, track, old.trackS);
    this.state.maxLeanLeftDeg = old.maxLeanLeftDeg;
    this.state.maxLeanRightDeg = old.maxLeanRightDeg;
    this.state.topSpeedReachedKmh = old.topSpeedReachedKmh;
  }

  step(ctx: PhysicsStepContext, cal: InputCalibration): BikePhysicsState {
    const wetness = clamp(ctx.surfaceWetness ?? 0, 0, 1);
    this.state.surfaceWetness = wetness;
    this.state.decelPopTrigger = false;
    const elapsed = clamp(ctx.dt, 0, .25);
    const n = Math.ceil(elapsed * 120);
    for (let i = 0; i < n; i++) this.integrate(ctx, cal, elapsed / n, i === 0);
    return this.state;
  }

  /** Returns wheel force at full throttle in newtons, before clutch, cuts or TC. */
  private drivetrain({ input, bike }: PhysicsStepContext, cal: InputCalibration, dt: number, first: boolean) {
    const s = this.state, p = bike.perf;
    const speed = s.airborne ? this.wheelSpeed : s.speedMs, top = p.topSpeedKmh / 3.6;
    const power = p.hp * 745.7 * .93;
    // Overall transmission ratio / tire radius, from road speed at redline.
    const ratio = p.redlineRpm * Math.PI / (30 * top);
    const revs = speed / top * p.redlineRpm;
    this.limiter += dt;
    if (p.isElectric) {
      s.gear = 1;
      s.rpm = Math.min(revs, p.redlineRpm);
      const stall = p.effectiveNm * ratio * .94;
      const baseSpeed = power / stall;
      return stall / (1 + (speed / baseSpeed) ** 6) ** (1 / 6) * (1 - ease((speed / top - .97) / .03));
    }

    this.popCooldown -= dt;
    this.overrideTime -= dt;
    s.shiftCutTimer = Math.max(0, s.shiftCutTimer - dt);
    const manual = first && (input.shiftUpPressed || input.shiftDownPressed);
    if (manual) this.overrideTime = 1.6;
    let target = s.gear;
    const rpm = revs / gearFraction(s.gear, p.gears);
    if (manual) target += Number(input.shiftUpPressed) - Number(input.shiftDownPressed);
    else if (!s.airborne && cal.autoShift && this.overrideTime <= 0 && !s.shiftCutTimer && input.clutch < .35) {
      if (rpm > (input.throttle > .75 ? .96 : .83) * p.redlineRpm && input.throttle > .1) target++;
      else if (rpm < .49 * p.redlineRpm && s.gear > 1 && revs / gearFraction(s.gear - 1, p.gears) < .81 * p.redlineRpm) target--;
    }
    target = clamp(target, 1, p.gears);
    const down = target < s.gear;
    if (target !== s.gear) {
      s.shiftCutTimer = down ? .095 : .072;
      s.gear = target;
    }
    if (input.throttle < .15 && (down || (this.popCooldown <= 0 && s.throttleApplied > .45 && rpm > .55 * p.redlineRpm))) {
      s.decelPopTrigger = true;
      this.popCooldown = .22;
    }
    const fraction = gearFraction(s.gear, p.gears);
    const roadRpm = revs / fraction;
    const launch = s.airborne ? 0 : input.throttle * p.redlineRpm * .43 * (1 - ease((speed - 4) / 10));
    const neutral = p.idleRpm + input.throttle * (p.redlineRpm - p.idleRpm);
    const engaged = Math.max(p.idleRpm, roadRpm, launch);
    const limit = 1 - .035 * (.5 + .5 * Math.sin(this.limiter * 76));
    s.rpm = follow(s.rpm, Math.min(engaged + (neutral - engaged) * input.clutch, p.redlineRpm * limit), 25, dt);
    if (this.prevClutch - input.clutch > .18 && input.throttle > .5) this.kick = 1;
    this.prevClutch = input.clutch;
    this.kick = Math.max(0, this.kick - dt * 3.7);
    if (s.shiftCutTimer > 0 || roadRpm >= p.redlineRpm * limit) return 0;
    const torque = p.effectiveNm * torqueFraction(bike, s.rpm);
    const tractive = torque * ratio * .93 / fraction;
    return Math.min(tractive, power / Math.max(1, speed)) * (1 - input.clutch) * (1 + this.kick * .28);
  }

  private integrate(ctx: PhysicsStepContext, cal: InputCalibration, dt: number, first: boolean) {
    const { input, track, aiPositions } = ctx;
    const s = this.state;
    const fx = Math.sin(s.heading), fz = Math.cos(s.heading);
    const road = track.sampleAtS(s.trackS);
    let wake = 0;
    for (const ai of aiPositions) {
      if (ai.speedMs < 7 || Math.abs(ai.y - s.y) > 4) continue;
      const dx = ai.x - s.x, dz = ai.z - s.z;
      const ahead = dx * fx + dz * fz;
      if (ahead <= 0 || ahead > 38) continue;
      const side = Math.abs(-dx * fz + dz * fx);
      wake = Math.max(wake, (1 - ease((ahead - 3) / 35)) * (1 - ease(side / (1.55 + ahead * .04))));
    }
    s.draftingFactor = follow(s.draftingFactor, wake, 5, dt);
    s.tuckAmount = follow(s.tuckAmount, Number(input.tuck), 5, dt);
    s.frontTouchdownImpulse = (s.frontTouchdownImpulse ?? 0) * Math.exp(-dt / .045);
    if (!s.airborne && s.y > surfaceHeight(road, s.lateralOffset) + .08) this.takeOff();
    const fullDrive = this.drivetrain(ctx, cal, dt, first);
    if (s.airborne) this.fly(ctx, fullDrive, dt);
    else this.ride(ctx, cal, road, fullDrive, dt);
    this.advance(ctx, dt);
  }

  private ride(ctx: PhysicsStepContext, cal: InputCalibration, road: TrackPointSample, fullDrive: number, dt: number) {
    const { bike, input, track } = ctx;
    const s = this.state, p = bike.perf;
    const v = s.speedMs, m = bike.kg + 78, wb = bike.wb / 1000;
    const alignment = (road.tx * Math.sin(s.heading) + road.tz * Math.cos(s.heading)) / (Math.hypot(road.tx, road.tz) || 1);
    const grade = road.ty * alignment;
    const dirt = track.isDirt === true;
    const knobby = bike.cls === 'supermoto' || bike.cls === 'scrambler';
    const tireGrip = dirt ? (knobby ? .84 : .68) : 1;
    // Keep surface drag separate from the tire compound and wet grip.
    const dryGrip = grip[s.surface];
    const mu = tireGrip * (dryGrip - (s.surface === 'curb' ? .40 : dryGrip * .38) * (s.surfaceWetness ?? 0));

    const maxLean = p.maxLeanDeg * RAD;
    const leanScale = ease(v / (25 / 3.6));
    const brake = clamp(input.brake);
    const steer = clamp(input.steer, -1, 1);
    const standUp = .13 * ease((brake - .4) / .6) * Math.abs(steer) * (cal.absEnabled ? .6 : 1);
    const target = steer * maxLean * leanScale * (1 - standUp);
    const agility = (195 / bike.kg) ** .55 * (1.42 / wb) * (bike.cls === 'supermoto' ? 1.13 : bike.cls === 'cruiser' ? .86 : 1);
    const omega = (13.8 - 3.3 * ease(v / 57)) * agility;
    this.rollRate += ((target - s.leanAngle) * omega * omega - 1.84 * omega * this.rollRate) * dt;
    s.leanAngle = clamp(s.leanAngle + this.rollRate * dt, -maxLean, maxLean);
    s.riderHangOff = follow(s.riderHangOff, s.leanAngle / maxLean, 8, dt);
    // A downhill right edge supports a positive (right) lean.
    const bank = (road.ry !== 0 ? -Math.sign(road.ry) * Math.abs(road.bankRad) : road.bankRad) * alignment;
    const effective = clamp(s.leanAngle + bank * leanScale, -1.23, 1.23);
    const lateral = Math.tan(effective);
    const berm = dirt && Math.abs(road.bankRad) > .14 ? 1.22 : 1;
    const lateralLimit = mu * berm * (Math.tan(maxLean) + .055 + Math.abs(bank) * 2);
    const load = clamp(Math.abs(lateral) / lateralLimit);
    const reserve = Math.sqrt(Math.max(.028, 1 - load * load));
    const available = mu * G * reserve;
    const driveLimit = available * 1.13;
    const request = clamp(input.throttle) * fullDrive / m;
    const excess = clamp((request - driveLimit) / G);
    const trim = request > driveLimit ? driveLimit / request : 1;
    this.tractionScale = cal.tcEnabled ? follow(this.tractionScale, trim, trim < this.tractionScale ? 48 : 12, dt) : 1;
    s.tcActive = cal.tcEnabled && request > 0 && this.tractionScale < .995;
    s.throttleApplied = fullDrive > 0 ? clamp(input.throttle) * this.tractionScale : 0;
    const brakeDemand = brake * G * (1.02 + p.braking * .003);
    const frontLimit = available * (.94 + p.braking * .0018);
    const lock = clamp((brakeDemand - frontLimit) / G) * ease(v / 4);
    s.absActive = cal.absEnabled && lock > .01;
    s.brakeApplied = s.absActive ? brake * frontLimit / brakeDemand : brake;
    const skid = clamp(input.rearBrake) * ease(v / 5);
    // Loose soil shears before the tire saturates, even with traction control.
    const dirtSlip = (.22 * ease(request / Math.max(1, driveLimit)) * load
      + (s.tcActive ? .24 : .95) * excess) * ease(v / 6);
    const powerSlip = dirt ? Math.min(.62, dirtSlip) : (s.tcActive ? .06 : 1.65) * excess;
    s.rearSlip = follow(s.rearSlip, clamp(powerSlip + skid * .87), dirt ? 8 : 14, dt);
    s.frontSlip = follow(s.frontSlip, clamp(lock * (s.absActive ? .08 : 1.65)), 18, dt);
    const drive = Math.min(request * this.tractionScale, driveLimit) * (1 - .23 * s.rearSlip);
    const stopping = Math.min(brakeDemand, frontLimit) * (1 - .42 * s.frontSlip) + input.rearBrake * available * .35;
    const tuckReduction = knobby ? .14 : .22;
    const drag = .5 * 1.225 * p.cdA * (1 - tuckReduction * s.tuckAmount) * (1 - .18 * s.draftingFactor) * v * v;
    const rolling = .016 * G + (1 - dryGrip) * (.55 + v * .26);
    const engineBrake = (1 - clamp(input.throttle)) * (1 - input.clutch) * (p.isElectric ? 1.16 : .27 + 1.45 * s.rpm / p.redlineRpm) * ease(v / 3);
    const accel = drive - stopping - engineBrake - drag / m - rolling - G * grade;
    const speed = clamp(v + accel * dt, 0, p.topSpeedKmh / 3.6 * 1.035);
    const transfer = clamp(accel / G, -1.4, 1.3) * 1.42 / wb;
    const powerLift = ease((p.pwrToWeight - 27) / 23);
    const liftAssist = input.wheeliePull ? .47 : this.kick * .45;
    const lift = ease((transfer - .78 + liftAssist) / .37) * Math.max(powerLift, ease(liftAssist / .35));
    const pitchTarget = lift * ease(v / 5) * (1 - load ** 2) * (cal.wheelieControl ? 27 : 48) * RAD;
    this.wheeliePeak = Math.max(this.wheeliePeak, s.wheelieAngle);
    s.wheelieAngle = follow(s.wheelieAngle, pitchTarget, brake > .2 ? 11 : 4.7, dt);
    // The pitch filter approaches zero asymptotically. Snap at tire contact.
    if (pitchTarget === 0 && s.wheelieAngle < .012) {
      s.wheelieAngle = 0;
      if (this.wheeliePeak > .08) s.frontTouchdownImpulse = clamp(.24 + this.wheeliePeak);
      this.wheeliePeak = 0;
    }
    const contact = 1 - ease(s.wheelieAngle / .08);
    s.frontTireLoad = contact * clamp(1 - .63 * transfer + .38 * (s.frontTouchdownImpulse ?? 0), 0, 2);
    // Combined cornering and braking consume pneumatic trail near the grip limit.
    const brakeLoad = Math.min(brakeDemand, frontLimit) / (mu * G * (.94 + p.braking * .0018));
    const utilization = Math.hypot(load, brakeLoad);
    const trailRemaining = (1 - .95 * ease((utilization - .75) / .25)) * (1 - ease(s.frontSlip));
    const lateralForce = clamp(lateral / (lateralLimit * .75), -1, 1);
    s.frontAligningTorque = clamp(-lateralForce * mu * s.frontTireLoad
      * (1 - Math.exp(-speed / 13)) * trailRemaining, -1, 1);
    const stoppie = ease((-transfer - 1.02) / .23) * ease(v / 8) * brake;
    s.pitch = follow(s.pitch, Math.asin(clamp(grade, -1, 1)) + s.wheelieAngle + transfer * .041 - stoppie * .075, 14, dt);
    this.bumpPhase += speed * dt * 4.2;
    const bump = (Math.sin(this.bumpPhase) + .5 * Math.sin(2.27 * this.bumpPhase)) * ease(v / 4)
      * (s.onCurb ? .087 : (1 - dryGrip) * .12);
    s.frontCompression = follow(s.frontCompression, clamp(.29 - (transfer > 0 ? .25 : .56) * transfer * 120 / bike.sf + bump - s.wheelieAngle), 18, dt);
    s.rearCompression = follow(s.rearCompression, clamp(.31 + .3 * transfer * 130 / bike.sr - bump), 15, dt);

    const bars = steer * .51;
    const slow = speed * Math.tan(bars) / wb;
    const trail = 1 + .09 * Math.sin(brake * Math.PI);
    const fast = G * clamp(lateral, -lateralLimit, lateralLimit) / Math.max(speed, 4.5) * trail;
    const blend = ease((speed - 1.6) / 3.4);
    const yaw = (slow + (fast - slow) * blend) * (1 - .7 * s.frontSlip + .31 * s.rearSlip) * (1 - .57 * s.wheelieAngle);
    s.heading -= yaw * dt;
    s.steerVisualAngle = follow(s.steerVisualAngle, bars * (1 - blend) + blend * (Math.atan(wb * yaw / Math.max(speed, 1)) - .023 * this.rollRate), 21, dt);
    const course = s.heading + (dirt ? .34 : .19) * s.rearSlip * s.leanAngle;
    const horizontal = speed * Math.sqrt(Math.max(0, 1 - grade * grade));
    s.vx = Math.sin(course) * horizontal;
    s.vz = Math.cos(course) * horizontal;
    s.speedMs = speed;
    this.wheelSpeed = speed * (1 + s.rearSlip * (skid ? -1 : .75));
  }

  private takeOff() {
    const s = this.state;
    s.airborne = true;
    s.frontTireLoad = s.frontAligningTorque = s.frontTouchdownImpulse = 0;
    s.tcActive = s.absActive = s.onCurb = false;
    s.wheelieAngle = this.wheeliePeak = 0;
    this.pitchRate = this.rollRate = 0;
    this.tractionScale = 1;
  }

  private fly({ input }: PhysicsStepContext, fullDrive: number, dt: number) {
    const s = this.state;
    s.throttleApplied = s.shiftCutTimer > 0 ? 0 : clamp(input.throttle);
    s.brakeApplied = clamp(input.brake);
    s.frontSlip = follow(s.frontSlip, 0, 10, dt);
    s.rearSlip = follow(s.rearSlip, 0, 10, dt);
    s.frontCompression = follow(s.frontCompression, .02, 17, dt);
    s.rearCompression = follow(s.rearCompression, .02, 17, dt);

    // The unloaded wheel can trade angular momentum with the chassis, but
    // neither steering nor wheel torque can change the flight path.
    const previous = this.wheelSpeed;
    const rearBrake = clamp(input.rearBrake);
    const spinUp = fullDrive * s.throttleApplied * (1 - rearBrake) / 14;
    const brake = 58 * rearBrake + 40 * s.brakeApplied;
    const drag = previous * (.06 + .45 * (1 - s.throttleApplied) * (1 - input.clutch));
    this.wheelSpeed = Math.max(0, previous + (spinUp - brake - drag) * dt);
    const flightAngle = Math.atan2(s.vy, Math.max(4, Math.hypot(s.vx, s.vz)));
    this.pitchRate += .047 * (this.wheelSpeed - previous);
    this.pitchRate *= Math.exp(-1.8 * dt);
    s.pitch = clamp(follow(s.pitch, flightAngle, 1.7, dt) + this.pitchRate * dt, -.85, .95);
  }

  private advance({ track, bike }: PhysicsStepContext, dt: number) {
    const s = this.state;
    s.x += s.vx * dt;
    s.z += s.vz * dt;
    const q = track.queryPosition(s.x, s.z, s.trackS);
    const r = q.sample;
    const limit = r.roadWidth * .5 + 3.2;
    const side = Math.sign(q.lateralOffset);
    const offset = clamp(q.lateralOffset, -limit, limit);
    const proximity = ease((Math.abs(offset) - limit + 1.35) / 1.35);
    const outward = side * (Math.sin(s.heading) * r.rx + Math.cos(s.heading) * r.rz);
    if (!s.airborne && proximity > 0 && outward > -.05) {
      // Turn towards the nearer rail tangent. Preserve momentum on glancing contact.
      let tangent = Math.atan2(r.tx, r.tz);
      const along = Math.sin(s.heading) * r.tx + Math.cos(s.heading) * r.tz;
      if (along < 0) tangent += Math.PI;
      tangent += side * Math.sign(along || 1) * .115;
      const d = tangent - s.heading;
      s.heading += Math.atan2(Math.sin(d), Math.cos(d)) * (-Math.expm1(-10 * proximity * dt));
      const retention = Math.exp(-dt * proximity * (.6 + 3 * Math.max(0, outward)));
      s.speedMs *= retention;
      s.vx *= retention;
      s.vz *= retention;
    }
    if (offset !== q.lateralOffset) {
      s.x = r.x + r.rx * offset;
      s.z = r.z + r.rz * offset;
    }
    const groundY = surfaceHeight(r, offset);
    const along = Math.sin(s.heading) * r.tx + Math.cos(s.heading) * r.tz;
    const vGroundY = s.speedMs * r.ty * along / (Math.hypot(r.tx, r.tz) || 1);
    if (!s.airborne) {
      const downwardAccel = (s.vy - vGroundY) / dt;
      const crest = s.speedMs > 11 && downwardAccel > G * .92;
      // Compare heights at the same instant, so fast descents don't trigger a jump.
      if (crest || s.y + s.vy * dt > groundY + .08) {
        // Allow the suspension to unload even on a rounded, near-1g crest.
        const rebound = crest ? .1 + .5 * ease((downwardAccel - G * .92) / (3 * G)) : 0;
        // A piecewise-linear ramp can still rise above the tangent at its lip.
        if (s.y + (s.vy + rebound - G * dt) * dt > groundY) {
          s.vy += rebound;
          this.takeOff();
        }
      }
    }
    if (s.airborne) {
      s.vy -= G * dt;
      s.y += s.vy * dt;
      if (s.y <= groundY) {
        const impactVy = Math.max(0, vGroundY - s.vy);
        s.airborne = false;
        // Convert 22 ms of relative approach into the fraction of travel used.
        s.frontCompression = clamp(.29 + .022 * impactVy / (bike.sf / 1000));
        s.rearCompression = clamp(.31 + .022 * impactVy / (bike.sr / 1000));
        s.frontTouchdownImpulse = clamp(impactVy / 6.5, .25, 1);
        s.frontTireLoad = 1 + s.frontTouchdownImpulse;
      }
    }
    if (!s.airborne) {
      s.y = groundY;
      s.vy = vGroundY;
    }
    s.trackS = q.s;
    s.lateralOffset = offset;
    s.surface = q.surface;
    s.onCurb = !s.airborne && q.surface === 'curb';
    s.wrongWay = s.speedMs > 1.5 && along < -.2;
    s.speedKmh = s.speedMs * 3.6;
    s.speedMph = s.speedMs * 2.236936;
    s.wheelSpinRad += this.wheelSpeed * dt / .31;
    const deg = s.leanAngle / RAD;
    s.scrapingPeg = !s.airborne && Math.abs(deg) > bike.perf.maxLeanDeg - 3.5 && s.speedKmh > 45;
    s.maxLeanLeftDeg = Math.max(s.maxLeanLeftDeg, -deg);
    s.maxLeanRightDeg = Math.max(s.maxLeanRightDeg, deg);
    s.topSpeedReachedKmh = Math.max(s.topSpeedReachedKmh, s.speedKmh);
  }
}
