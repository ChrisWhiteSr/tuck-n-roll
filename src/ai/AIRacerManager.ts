import type { TrackRuntime } from '../interfaces';
import type { AIRacerState, BikeSpec, BikePhysicsState, GameMode } from '../types';

const riders = ['M. Rossi', 'K. Takahashi', 'E. Vance', 'L. Moretti', 'S. Lindqvist', 'J. Navarro', 'A. Sterling',
  'T. Costa', 'R. Becker', 'C. Martin', 'N. Yoshida', 'I. Ricci', 'D. Kim', 'O. Silva', 'P. Garcia', 'M. Ward'];
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const wrap = (s: number, length: number) => (s % length + length) % length;
const angle = (v: number) => Math.atan2(Math.sin(v), Math.cos(v));
const rad = Math.PI / 180;
const gravity = 9.81;

interface Driver {
  skill: number;
  desiredSpeed: number;
  preferredLane: number;
  lane: number;
  passUntil: number;
  planAt: number;
  vy: number;
}

export class AIRacerManager {
  racers: AIRacerState[] = [];
  private drivers: Driver[] = [];
  private elapsed = 0;
  private draft: Array<{ x: number; y: number; z: number; trackS: number; speedMs: number }> = [];

  setupGrid(track: TrackRuntime, playerBike: BikeSpec, allBikes: BikeSpec[], count: number, mode: GameMode): AIRacerState[] {
    this.elapsed = 0;
    this.drivers = [];
    this.draft = [];
    const candidates = [...new Map(allBikes.map(b => [b.id, b])).values()].filter(b => b.id !== playerBike.id);
    const distance = (b: BikeSpec) => (b.perf.tier === playerBike.perf.tier ? 0 : 1000)
      + Math.abs(b.perf.pwrToWeight - playerBike.perf.pwrToWeight)
      + Math.abs(b.perf.topSpeedKmh - playerBike.perf.topSpeedKmh) * .18;
    const dirtPriority = (b: BikeSpec) => track.isDirt && (b.cls === 'supermoto' || b.cls === 'scrambler') ? 1 : 0;
    candidates.sort((a, b) => dirtPriority(b) - dirtPriority(a) || distance(a) - distance(b));
    const n = mode === 'time-attack' ? 0 : Math.max(0, Math.floor(count));
    this.racers = candidates.slice(0, n).map((bike, i) => {
      // P6 belongs to the player, 27 m before the stripe in the right column.
      const slot = i < 5 ? i : i + 1;
      const totalProgress = mode === 'race' ? -2 - slot * 5 : (i + .45) * track.totalLength / n;
      const trackS = wrap(totalProgress, track.totalLength);
      const p = track.sampleAtS(trackS);
      const lateralOffset = (slot % 2 ? 1 : -1) * Math.min(1.8, p.roadWidth * .28);
      const speedMs = mode === 'race' ? 0 : Math.min(17, track.getRecommendedSpeedMs(trackS) * .6);
      this.drivers.push({
        skill: .92 + ((i * 13 + 4) % 9) * .009, desiredSpeed: 0, preferredLane: lateralOffset * .66,
        lane: lateralOffset, passUntil: 0, planAt: 0, vy: speedMs * p.ty
      });
      const x = p.x + p.rx * lateralOffset, y = p.y + p.ry * lateralOffset, z = p.z + p.rz * lateralOffset;
      this.draft.push({ x, y, z, trackS, speedMs });
      return {
        id: 'ai-' + i, name: riders[i] ?? 'Rider ' + (i + 1), bike, x, y, z,
        heading: Math.atan2(p.tx, p.tz), leanAngle: 0, pitch: Math.asin(p.ty), speedMs,
        wheelSpinRad: 0, trackS, lateralOffset, lap: 1, totalProgress, finished: false, finishTimeMs: null
      };
    });
    return this.racers;
  }

  private plan(track: TrackRuntime, a: AIRacerState, driver: Driver, playerProgress: number, race: boolean, cornerPace: number) {
    const p = a.bike.perf;
    const pace = race ? driver.skill * clamp(1 + (playerProgress - a.totalProgress) * .00036, .935, 1.055) : driver.skill * .6;
    const turnScale = Math.sqrt(Math.tan(p.maxLeanDeg * rad) / Math.tan(52 * rad));
    const brake = 7.8 * p.braking / 85;
    let limit = p.topSpeedKmh / 3.6 * (race ? .955 : .58) * pace;
    // Work backwards from upcoming corners to find the latest safe braking point.
    const horizon = Math.max(42, a.speedMs * .5 + a.speedMs * a.speedMs / (2 * brake));
    for (let j = 0; j <= 7; j++) {
      const ahead = horizon * (j / 7) ** 1.55;
      const recommended = track.getRecommendedSpeedMs(wrap(a.trackS + ahead, track.totalLength));
      const target = recommended * clamp(turnScale, .85, 1.06) * pace * cornerPace;
      limit = Math.min(limit, Math.sqrt(target * target + 2 * brake * Math.max(0, ahead - a.speedMs * .24)));
    }
    driver.desiredSpeed = limit;
    driver.planAt = this.elapsed + .085;
  }

  update(track: TrackRuntime, playerState: BikePhysicsState, playerProgress: number, mode: GameMode,
    raceActive: boolean, dt: number, surfaceWetness = 0): void {
    if (!raceActive || dt <= 0) return;
    const race = mode === 'race', length = track.totalLength;
    const cornerPace = 1 - clamp(surfaceWetness, 0, 1) * .20;
    this.elapsed += dt;
    for (let i = 0; i < this.racers.length; i++) {
      const a = this.racers[i], d = this.drivers[i], perf = a.bike.perf;
      if (this.elapsed >= d.planAt) this.plan(track, a, d, playerProgress, race, cornerPace);
      const p = track.sampleAtS(a.trackS);
      const laneLimit = Math.max(.5, p.roadWidth * .5 - 1.05);
      if (this.elapsed >= d.passUntil) d.lane = d.preferredLane + Math.sin(this.elapsed * .41 + i) * .42;
      let target = a.finished ? 16 : d.desiredSpeed;
      let nearest = Infinity;
      for (let j = -1; j < this.racers.length; j++) {
        if (j === i) continue;
        const b = j < 0 ? playerState : this.racers[j];
        const distance = wrap(b.trackS - a.trackS + length * .5, length) - length * .5;
        if (distance < -1 || distance > 10 + a.speedMs * .55 || distance >= nearest) continue;
        const separation = Math.abs(b.lateralOffset - a.lateralOffset);
        if (separation > 1.65 && Math.abs(b.lateralOffset - d.lane) > 1.65) continue;
        if (distance > 6 && target < b.speedMs + .3) continue;
        nearest = distance;
        const side = b.lateralOffset > .45 ? -1 : b.lateralOffset < -.45 ? 1 : Math.sign(a.lateralOffset) || 1;
        d.lane = clamp(b.lateralOffset + side * 2.55, -laneLimit, laneLimit);
        d.passUntil = this.elapsed + 1.35;
        if (separation < 1.45 && distance > 0) {
          const safe = Math.sqrt(b.speedMs ** 2 + 15 * Math.max(0, distance - 3.6));
          target = Math.min(target, safe);
        }
      }
      const oldOffset = a.lateralOffset;
      const laneRate = clamp((clamp(d.lane, -laneLimit, laneLimit) - oldOffset) * 1.9, -2.95, 2.95)
        * clamp(a.speedMs / 7, 0, 1);
      a.lateralOffset += laneRate * dt;
      const power = perf.hp * 670 / ((a.bike.kg + 78) * Math.max(6, a.speedMs));
      const accel = Math.min(power, 4.45 + perf.pwrToWeight * .102) * d.skill;
      a.speedMs += clamp(target - a.speedMs, -dt * 9.9 * perf.braking / 85, dt * accel);
      const travel = a.speedMs * dt;
      a.totalProgress += travel;
      a.trackS = wrap(a.totalProgress, length);
      a.lap = Math.max(1, 1 + Math.floor(a.totalProgress / length));
      if (race && a.totalProgress >= 3 * length && !a.finished) {
        a.finished = true;
        a.finishTimeMs = (this.elapsed - (a.totalProgress - 3 * length) / Math.max(.1, a.speedMs)) * 1000;
      }
      if (race) a.lap = Math.min(3, a.lap);

      const r = track.sampleAtS(a.trackS);
      const next = track.sampleAtS(wrap(a.trackS + 4, length));
      const heading = Math.atan2(r.tx, r.tz);
      // Signed tangent difference is positive in a right turn, even on tracks
      // whose curvature field stores only an unsigned magnitude.
      const turn = angle(heading - Math.atan2(next.tx, next.tz)) / 4;
      const curvature = Math.sign(turn) * (Math.abs(r.curvature) || Math.abs(turn));
      const maxLean = perf.maxLeanDeg * rad;
      const lean = Math.atan(a.speedMs ** 2 * curvature / 9.81) + laneRate * .035;
      const targetHeading = heading - Math.atan2(laneRate, Math.max(3, a.speedMs));
      a.heading += angle(targetHeading - a.heading) * (-Math.expm1(-14 * dt));
      a.leanAngle += (clamp(lean, -maxLean, maxLean) - a.leanAngle) * (-Math.expm1(-7 * dt));
      a.wheelSpinRad += travel / .31;
      a.x = r.x + r.rx * a.lateralOffset;
      a.z = r.z + r.rz * a.lateralOffset;
      const ground = r.y + r.ry * a.lateralOffset;
      const slope = Math.asin(r.ty);
      if (track.isDirt) {
        // Keep the lane planner in track space, but carry takeoff velocity over gaps.
        const flying = a.y > p.y + p.ry * oldOffset;
        const groundVy = a.speedMs * r.ty;
        const crest = a.speedMs > 11 && d.vy - groundVy > gravity * .92 * dt;
        if (!flying && crest) d.vy += .1;
        d.vy -= gravity * dt;
        a.y = flying || crest ? Math.max(ground, a.y + d.vy * dt) : ground;
        if (a.y === ground) d.vy = groundVy;
        const pitch = a.y > ground ? Math.atan2(d.vy, a.speedMs) : slope;
        a.pitch += (pitch - a.pitch) * (-Math.expm1(-12 * dt));
      } else {
        a.y = ground;
        a.pitch = slope;
      }
      const out = this.draft[i];
      out.x = a.x; out.y = a.y; out.z = a.z;
      out.trackS = a.trackS; out.speedMs = a.speedMs;
    }
  }

  getPositionsForDrafting() { return this.draft; }
}
