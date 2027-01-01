import type { TrackRuntime } from '../interfaces';
import type { AIRacerState, BikePhysicsState, BikeSpec, GameMode, GhostSample, RaceTelemetry, TrackId } from '../types';

const KEY = 'motofit-apex.pb.v1';
const SAMPLE_MS = 50;
interface RecordData { ms: number; splits: number[]; ghost?: number[][] }
interface RivalTiming { progress: number; lapStart: number; best: number | null }
const initial = (): RaceTelemetry => ({
  mode: 'race', trackId: 'pacific-canyon', state: 'garage', countdownVal: 3,
  lap: 1, totalLaps: 3, position: 1, totalRacers: 1, raceTimeMs: 0, currentLapMs: 0, bestLapMs: null,
  lastLapMs: null, sectorDeltaMs: null, personalBestMs: null, newRecord: false, standings: []
});
function sample(b: BikePhysicsState, tMs: number): GhostSample {
  return { tMs, x: b.x, y: b.y, z: b.z, heading: b.heading, pitch: b.pitch, leanAngle: b.leanAngle };
}
function between(a: GhostSample, b: GhostSample, tMs: number): GhostSample {
  const f = Math.min(1, Math.max(0, (tMs - a.tMs) / (b.tMs - a.tMs || 1)));
  const delta = b.heading - a.heading;
  return {
    tMs, x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f,
    heading: a.heading + Math.atan2(Math.sin(delta), Math.cos(delta)) * f,
    leanAngle: a.leanAngle + (b.leanAngle - a.leanAngle) * f, pitch: a.pitch + (b.pitch - a.pitch) * f
  };
}
function pack(g: GhostSample) {
  return [g.tMs, Math.round(g.x * 100), Math.round(g.y * 100), Math.round(g.z * 100),
  Math.round(g.heading * 10000), Math.round(g.leanAngle * 10000), Math.round(g.pitch * 10000)];
}
function unpack(v: number[]): GhostSample {
  return { tMs: v[0], x: v[1] / 100, y: v[2] / 100, z: v[3] / 100, heading: v[4] / 10000, leanAngle: v[5] / 10000, pitch: v[6] / 10000 };
}

export class RaceManager {
  telemetry = initial();
  playerProgress = 0;
  onCountdownTick?: (val: number) => void;
  onLapComplete?: (lapMs: number, isBest: boolean) => void;
  private records: Record<string, RecordData> = {};
  private key = '';
  private bikeName = '';
  private length = 0;
  private racers: AIRacerState[] = [];
  private rivalTiming = new Map<string, RivalTiming>();
  private resumeState: 'countdown' | 'racing' = 'racing';
  private countdownMs = 0;
  private prevS = 0;
  private lapOrigin = 0;
  private lapStart = 0;
  private splits: number[] = [];
  private recording: GhostSample[] = [];
  private ghost: GhostSample[] = [];
  private previous: GhostSample | null = null;
  private leaderHistory: { meters: number; time: number }[] = [];
  private nextStandings = 0;

  constructor() {
    try {
      const stored = JSON.parse(localStorage.getItem(KEY) ?? '{}');
      if (!stored || typeof stored !== 'object') return;
      for (const [id, entry] of Object.entries(stored as Record<string, RecordData>)) {
        if (!entry || !Number.isFinite(entry.ms) || entry.ms <= 0) continue;
        const ghost = Array.isArray(entry.ghost) && entry.ghost.every((row, i) =>
          Array.isArray(row) && row.length === 7 && row.every(Number.isFinite) &&
          (row[0] === i * SAMPLE_MS || (i === entry.ghost!.length - 1 && row[0] === entry.ms))) ? entry.ghost : undefined;
        const splits = Array.isArray(entry.splits) && entry.splits.every(Number.isFinite) ? entry.splits : [];
        this.records[id] = { ms: entry.ms, splits, ghost };
      }
    } catch { /* Private mode or a damaged save should never prevent racing. */ }
  }

  getPersonalBest(trackId: TrackId, bikeId: string): number | null {
    return this.records[trackId + '/' + bikeId]?.ms ?? null;
  }

  start(mode: GameMode, track: TrackRuntime, bike: BikeSpec, racers: AIRacerState[] = [], startS = mode === 'race' ? -27 : 0): RaceTelemetry {
    const t = this.telemetry = initial();
    this.key = track.id + '/' + bike.id;
    this.bikeName = bike.make + ' ' + bike.name;
    this.length = track.totalLength;
    this.racers = racers;
    this.prevS = (startS % this.length + this.length) % this.length;
    this.playerProgress = this.prevS > this.length * .5 ? this.prevS - this.length : this.prevS;
    this.lapOrigin = this.playerProgress;
    this.rivalTiming.clear();
    for (const a of racers) this.rivalTiming.set(a.id, { progress: a.totalProgress, lapStart: 0, best: null });
    this.ghost = this.records[this.key]?.ghost?.map(unpack) ?? [];
    this.splits = [];
    this.recording = [];
    this.previous = null;
    this.lapStart = this.nextStandings = 0;
    this.leaderHistory = [];
    t.mode = mode;
    t.trackId = track.id;
    t.totalLaps = mode === 'race' ? 3 : 0;
    t.personalBestMs = this.getPersonalBest(track.id, bike.id);
    t.state = mode === 'free-ride' ? 'racing' : 'countdown';
    this.countdownMs = t.state === 'countdown' ? 3000 : 0;
    t.countdownVal = this.countdownMs / 1000;
    this.standings(racers, 0);
    if (t.state === 'countdown') this.onCountdownTick?.(3);
    return t;
  }

  togglePause(): void {
    const t = this.telemetry;
    if (t.state === 'paused') t.state = this.resumeState;
    else if (t.state === 'countdown' || t.state === 'racing') {
      this.resumeState = t.state;
      t.state = 'paused';
    }
  }
  returnToGarage(): void {
    this.telemetry.state = 'garage';
    this.ghost = [];
    this.recording = [];
    this.racers = [];
    this.previous = null;
  }

  getGhostSample(elapsedMs: number): GhostSample | null {
    if (this.telemetry.mode !== 'time-attack' || !this.ghost.length || !Number.isFinite(elapsedMs) ||
      elapsedMs < 0 || elapsedMs > this.ghost[this.ghost.length - 1].tMs) return null;
    const i = Math.min(Math.floor(elapsedMs / SAMPLE_MS), this.ghost.length - 1);
    const a = this.ghost[i], b = this.ghost[i + 1];
    return b ? between(a, b, elapsedMs) : { ...a };
  }

  private recordTo(a: GhostSample, b: GhostSample) {
    // Once a lap is slower than the record it no longer needs more replay samples.
    if (b.tMs > (this.telemetry.personalBestMs ?? Infinity)) return;
    while (this.recording.length * SAMPLE_MS <= b.tMs) {
      this.recording.push(between(a, b, this.recording.length * SAMPLE_MS));
    }
  }

  private finishLap(ms: number, end: GhostSample) {
    const t = this.telemetry;
    t.lastLapMs = ms;
    t.bestLapMs = Math.min(t.bestLapMs ?? Infinity, ms);
    const best = ms < (t.personalBestMs ?? Infinity) - 1e-6;
    if (best) {
      t.newRecord = true;
      t.personalBestMs = ms;
      if (this.recording.at(-1)?.tMs !== ms) this.recording.push(end);
      this.ghost = this.recording;
      this.records[this.key] = { ms, splits: [...this.splits], ghost: this.ghost.map(pack) };
      try { localStorage.setItem(KEY, JSON.stringify(this.records)); }
      catch {
        // Preserve other saved laps when there isn't room for this replay.
        try { localStorage.setItem(KEY, JSON.stringify({ ...this.records, [this.key]: { ms, splits: this.splits } })); }
        catch { /* Session record remains available. */ }
      }
    }
    if (t.mode === 'race' && t.lap >= t.totalLaps) {
      t.state = 'finished';
      t.raceTimeMs = this.lapStart + ms;
      t.currentLapMs = ms;
    } else {
      this.lapOrigin = t.lap * this.length;
      t.lap++;
      this.lapStart += ms;
      this.splits = [];
      this.recording = [];
    }
    this.onLapComplete?.(ms, best);
  }

  update(dt: number, player: BikePhysicsState, racers = this.racers): RaceTelemetry {
    const t = this.telemetry;
    if (!Number.isFinite(dt) || dt < 0) return t;
    let ms = dt * 1000;
    if (t.state === 'countdown') {
      this.previous = sample(player, 0);
      this.countdownMs -= ms;
      const val = Math.max(0, Math.ceil((this.countdownMs - 1e-7) / 1000));
      while (t.countdownVal > val) {
        t.countdownVal--;
        this.onCountdownTick?.(t.countdownVal);
      }
      if (val > 0) return t;
      t.state = 'racing';
      ms = Math.max(0, -this.countdownMs);
    }
    if (t.state !== 'racing') return t;
    const length = this.length;
    const before = this.playerProgress;
    let delta = player.trackS - this.prevS;
    this.prevS = player.trackS;
    const crossed = delta < -length * .5;
    if (crossed) delta += length;
    else if (delta > length * .5) delta -= length;
    this.playerProgress += delta;
    const prevTime = t.raceTimeMs - this.lapStart;
    const a = this.previous ?? sample(player, prevTime);
    t.raceTimeMs += ms;
    t.currentLapMs = t.raceTimeMs - this.lapStart;
    let b = sample(player, t.currentLapMs);
    const origin = (t.lap - 1) * length;
    const progress = this.playerProgress - this.lapOrigin;
    // Signed progress makes repeated forward/reverse trips across the stripe cancel out.
    const valid = crossed && delta > 0 && progress > .65 * length && this.playerProgress >= origin + length - .001;
    while (delta > 0 && this.splits.length < 3) {
      const sector = this.splits.length;
      const marker = origin + length * (sector + 1) / 3;
      if (this.playerProgress < marker - .001 || (sector === 2 && !valid)) break;
      const time = prevTime + ms * Math.min(1, Math.max(0, (marker - before) / delta));
      const reference = this.records[this.key]?.splits[sector];
      if (reference !== undefined) t.sectorDeltaMs = time - reference;
      this.splits.push(time);
    }
    if (valid && this.splits[2] > 0) {
      const lap = this.splits[2];
      const end = between(a, b, lap);
      this.recordTo(a, end);
      this.finishLap(lap, end);
      if (this.telemetry.state !== 'finished') {
        t.currentLapMs = Math.max(0, t.raceTimeMs - this.lapStart);
        b = sample(player, t.currentLapMs);
        this.recordTo({ ...end, tMs: 0 }, b);
      }
    } else this.recordTo(a, b);
    this.previous = b;
    this.timeRivals(racers, ms);
    if (t.raceTimeMs >= this.nextStandings || this.telemetry.state === 'finished' || valid) {
      this.standings(racers, player.speedMs);
      this.nextStandings = t.raceTimeMs + 80;
    }
    return t;
  }

  private timeRivals(racers: AIRacerState[], ms: number) {
    if (this.telemetry.mode !== 'race') return;
    for (const a of racers) {
      let r = this.rivalTiming.get(a.id);
      if (!r) {
        r = { progress: 0, lapStart: 0, best: null };
        this.rivalTiming.set(a.id, r);
      }
      const lap = Math.floor(a.totalProgress / this.length);
      const marker = lap * this.length;
      if (lap >= 1 && lap <= 3 && r.progress < marker) {
        const time = this.telemetry.raceTimeMs - ms * (a.totalProgress - marker) / (a.totalProgress - r.progress);
        r.best = Math.min(r.best ?? Infinity, time - r.lapStart);
        r.lapStart = time;
        if (lap === 3) { a.finished = true; a.finishTimeMs ??= time; }
      }
      r.progress = a.totalProgress;
    }
  }

  private standings(racers: AIRacerState[], speed: number) {
    const t = this.telemetry;
    const rows = [{
      id: 'player', name: 'You', bikeName: this.bikeName, isPlayer: true, meters: this.playerProgress,
      finish: t.state === 'finished' ? t.raceTimeMs : null, bestLapMs: t.bestLapMs, speed
    }];
    if (t.mode === 'race') {
      for (const a of racers) rows.push({
        id: a.id, name: a.name, bikeName: a.bike.make + ' ' + a.bike.name, isPlayer: false,
        meters: a.totalProgress, finish: a.finishTimeMs, bestLapMs: this.rivalTiming.get(a.id)?.best ?? null, speed: a.speedMs
      });
    }
    rows.sort((a, b) => (a.finish ?? Infinity) - (b.finish ?? Infinity) || b.meters - a.meters);
    const leader = rows[0], history = this.leaderHistory;
    if (t.mode === 'race' && leader.meters > (history.at(-1)?.meters ?? -Infinity)) {
      history.push({ meters: leader.meters, time: leader.finish ?? t.raceTimeMs });
    }
    t.totalRacers = rows.length;
    t.standings = rows.map((r, i) => {
      if (r.isPlayer) t.position = i + 1;
      let gap = 0;
      if (i && r.finish !== null && leader.finish !== null) gap = (r.finish - leader.finish) / 1000;
      else if (i) {
        // Estimate from speed only until the leader has passed this point.
        let lo = 0, hi = history.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (history[mid].meters < r.meters) lo = mid + 1;
          else hi = mid;
        }
        if (lo === 0) gap = t.raceTimeMs / 1000 + (history[0].meters - r.meters) / Math.max(8, leader.speed);
        else {
          const prev = history[lo - 1], next = history[lo];
          const f = (r.meters - prev.meters) / (next.meters - prev.meters);
          gap = (t.raceTimeMs - prev.time - f * (next.time - prev.time)) / 1000;
        }
      }
      return {
        id: r.id, name: r.name, bikeName: r.bikeName, isPlayer: r.isPlayer, position: i + 1,
        gapSeconds: Math.max(0, gap), bestLapMs: r.bestLapMs, finished: r.finish !== null
      };
    });
  }
}
