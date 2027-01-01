import type {
  AIRacerState,
  BikePhysicsState,
  BikeSpec,
  CameraMode,
  ControlInputState,
  GhostSample,
  InputCalibration,
  RaceTelemetry,
  UnitSystem
} from '../types';
import type { TrackRuntime } from '../interfaces';

export function formatLapTime(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '--:--.---';
  const totalSec = ms / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = Math.floor(totalSec % 60);
  const millis = Math.floor(ms % 1000);
  return `${mins}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

export interface RaceHUDCallbacks {
  onResume: () => void;
  onRestart: () => void;
  onReturnGarage: () => void;
  onToggleAssist: (key: 'autoShift' | 'absEnabled' | 'tcEnabled' | 'wheelieControl') => void;
}

export class RaceHUD {
  private root: HTMLElement;
  private container: HTMLDivElement;
  private minimapCanvas: HTMLCanvasElement;
  private minimapCtx: CanvasRenderingContext2D;
  private minimapBounds = { minX: -100, maxX: 100, minZ: -100, maxZ: 100 };
  private minimapPts: Array<{ x: number; z: number }> = [];
  private minimapPointToPoint = false;

  // Cached DOM refs for zero-GC 120Hz updates
  private elPos!: HTMLElement;
  private elLap!: HTMLElement;
  private elTime!: HTMLElement;
  private elBest!: HTMLElement;
  private elDelta!: HTMLElement;
  private elMeta!: HTMLElement;
  private elSpeed!: SVGTextElement;
  private elSpeedUnit!: SVGTextElement;
  private elGear!: SVGTextElement;
  private elRpmText!: SVGTextElement;
  private elRpmArc!: SVGPathElement;
  private elShiftLeds: SVGRectElement[] = [];
  private elLeanNeedle!: SVGLineElement;
  private elLeanDeg!: HTMLElement;
  private elLeanL!: HTMLElement;
  private elLeanR!: HTMLElement;
  private elBarThr!: HTMLElement;
  private elBarBrk!: HTMLElement;
  private elBarClt!: HTMLElement;
  private elLedTc!: HTMLElement;
  private elLedAbs!: HTMLElement;
  private elLedWc!: HTMLElement;
  private elLedShift!: HTMLElement;
  private elBikeTag!: HTMLElement;
  private elCenterBanner!: HTMLElement;
  private elModalHost!: HTMLElement;

  private lastModalKey = '';
  private pbFlashTimer = 0;
  private callbacks: RaceHUDCallbacks;

  constructor(root: HTMLElement, callbacks: RaceHUDCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    this.container = document.createElement('div');
    this.container.className = 'race-hud';
    this.container.style.display = 'none';
    this.container.innerHTML = this.buildTemplate();
    this.root.appendChild(this.container);

    this.minimapCanvas = this.container.querySelector('#hud-minimap') as HTMLCanvasElement;
    this.minimapCtx = this.minimapCanvas.getContext('2d')!;

    this.elPos = this.container.querySelector('#hud-pos')!;
    this.elLap = this.container.querySelector('#hud-lap')!;
    this.elTime = this.container.querySelector('#hud-time')!;
    this.elBest = this.container.querySelector('#hud-best')!;
    this.elDelta = this.container.querySelector('#hud-delta')!;
    this.elMeta = this.container.querySelector('#hud-meta')!;
    this.elSpeed = this.container.querySelector('#tacho-speed') as unknown as SVGTextElement;
    this.elSpeedUnit = this.container.querySelector('#tacho-unit') as unknown as SVGTextElement;
    this.elGear = this.container.querySelector('#tacho-gear') as unknown as SVGTextElement;
    this.elRpmText = this.container.querySelector('#tacho-rpm-txt') as unknown as SVGTextElement;
    this.elRpmArc = this.container.querySelector('#tacho-arc-fill') as unknown as SVGPathElement;
    for (let i = 0; i < 8; i++) {
      this.elShiftLeds.push(this.container.querySelector(`#shift-led-${i}`) as unknown as SVGRectElement);
    }
    this.elLeanNeedle = this.container.querySelector('#lean-needle') as unknown as SVGLineElement;
    this.elLeanDeg = this.container.querySelector('#lean-deg')!;
    this.elLeanL = this.container.querySelector('#lean-max-l')!;
    this.elLeanR = this.container.querySelector('#lean-max-r')!;
    this.elBarThr = this.container.querySelector('#bar-thr')!;
    this.elBarBrk = this.container.querySelector('#bar-brk')!;
    this.elBarClt = this.container.querySelector('#bar-clt')!;
    this.elLedTc = this.container.querySelector('#led-tc')!;
    this.elLedAbs = this.container.querySelector('#led-abs')!;
    this.elLedWc = this.container.querySelector('#led-wc')!;
    this.elLedShift = this.container.querySelector('#led-shift')!;
    this.elBikeTag = this.container.querySelector('#hud-bike-tag')!;
    this.elCenterBanner = this.container.querySelector('#hud-center-banner')!;
    this.elModalHost = this.container.querySelector('#hud-modal-host')!;
  }

  private buildTemplate(): string {
    const leds = Array.from({ length: 8 }, (_, i) => {
      const x = 18 + i * 24;
      return `<rect id="shift-led-${i}" x="${x}" y="6" width="18" height="5" rx="1" fill="rgba(255,255,255,0.12)" />`;
    }).join('');

    return `
      <div class="hud-top">
        <div class="hud-card race-strip">
          <div class="strip-cell"><div class="k">Position</div><div class="v amber" id="hud-pos">P1 <small>/ 8</small></div></div>
          <div class="strip-cell"><div class="k">Lap</div><div class="v" id="hud-lap">1 <small>/ 3</small></div></div>
          <div class="strip-cell"><div class="k">Current</div><div class="v" id="hud-time">0:00.000</div></div>
          <div class="strip-cell"><div class="k">Best</div><div class="v" id="hud-best">--:--.---</div></div>
          <div class="strip-cell"><div class="k">Delta</div><div class="v" id="hud-delta">--</div></div>
        </div>

        <div class="hud-top-right">
          <div class="hud-card minimap-wrap">
            <canvas id="hud-minimap" width="160" height="130"></canvas>
          </div>
          <div class="hud-meta-pill" id="hud-meta">KEYBOARD · CHASE · 120 FPS</div>
        </div>
      </div>

      <div class="center-banner" id="hud-center-banner"></div>

      <div class="hud-bottom">
        <div class="hud-controls-hint">
          <b>WASD / G920</b> Steer & Pedals · <b>E/Q</b> or <b>Paddles</b> Shift · <b>SHIFT</b> Tuck · <b>Z</b> Wheelie · <b>C</b> Camera · <b>R</b> Reset · <b>ESC</b> Pause
        </div>

        <div class="cluster-wrap">
          <div class="pedal-stack">
            <div class="pedal-col"><div class="pedal-bar clt"><i id="bar-clt"></i></div><span>C</span></div>
            <div class="pedal-col"><div class="pedal-bar brk"><i id="bar-brk"></i></div><span>B</span></div>
            <div class="pedal-col"><div class="pedal-bar thr"><i id="bar-thr"></i></div><span>T</span></div>
          </div>

          <div class="lean-widget">
            <svg viewBox="0 0 112 68">
              <path d="M 12 60 A 44 44 0 0 1 100 60" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="5" stroke-linecap="round"/>
              <path d="M 24 27 A 44 44 0 0 1 88 27" fill="none" stroke="rgba(240,168,58,0.22)" stroke-width="5"/>
              <line x1="56" y1="60" x2="56" y2="12" stroke="rgba(255,255,255,0.18)" stroke-width="1" stroke-dasharray="2 2"/>
              <line id="lean-needle" x1="56" y1="60" x2="56" y2="18" stroke="#f0a83a" stroke-width="3" stroke-linecap="round"/>
              <circle cx="56" cy="60" r="3.5" fill="#f3f5f8"/>
            </svg>
            <div class="lean-readout" id="lean-deg">0°</div>
            <div class="lean-peaks"><span id="lean-max-l">L 0°</span><span id="lean-max-r">R 0°</span></div>
          </div>

          <div class="tacho-widget">
            <svg class="tacho-svg" viewBox="0 0 224 118">
              ${leds}
              <path d="M 16 106 A 92 84 0 0 1 200 106" fill="none" stroke="rgba(255,255,255,0.10)" stroke-width="8" stroke-linecap="butt"/>
              <path id="tacho-arc-fill" d="M 16 106 A 92 84 0 0 1 200 106" fill="none" stroke="#f0a83a" stroke-width="8" stroke-linecap="butt" stroke-dasharray="279" stroke-dashoffset="279"/>
              <text id="tacho-speed" x="114" y="84" text-anchor="end" font-family="IBM Plex Mono, monospace" font-size="40" font-weight="600" fill="#f3f5f8">0</text>
              <text id="tacho-unit" x="119" y="82" text-anchor="start" font-family="Barlow Condensed, sans-serif" font-size="13" font-weight="700" letter-spacing="1.5" fill="#929ba8">MPH</text>
              <text id="tacho-rpm-txt" x="108" y="106" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="11" fill="#929ba8">1,250 RPM</text>
              <rect x="158" y="56" width="34" height="40" rx="2" fill="rgba(240,168,58,0.14)" stroke="rgba(240,168,58,0.55)" stroke-width="1"/>
              <text x="175" y="66" text-anchor="middle" font-family="Barlow Condensed, sans-serif" font-size="8.5" font-weight="700" letter-spacing="1.1" fill="#f0a83a">GEAR</text>
              <text id="tacho-gear" x="175" y="90" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="24" font-weight="600" fill="#f0a83a">1</text>
            </svg>
            <div class="assist-leds">
              <div class="led-row">
                <span class="led armed" id="led-tc">TC</span>
                <span class="led armed" id="led-abs">ABS</span>
                <span class="led armed" id="led-wc">WC</span>
                <span class="led armed" id="led-shift">AUTO</span>
              </div>
              <span style="font-family:var(--mono);font-size:10px;color:var(--muted)" id="hud-bike-tag">RS660</span>
            </div>
          </div>
        </div>
      </div>

      <div id="hud-modal-host"></div>
    `;
  }

  public setVisible(visible: boolean): void {
    this.container.style.display = visible ? 'flex' : 'none';
    if (!visible) {
      this.elModalHost.innerHTML = '';
      this.lastModalKey = '';
    }
  }

  public setTrack(track: TrackRuntime): void {
    this.minimapPts = track.getMinimapPoints();
    this.minimapPointToPoint = Boolean(track.isPointToPoint);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of this.minimapPts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }
    this.minimapBounds = { minX, maxX, minZ, maxZ };
  }

  public triggerPersonalBestFlash(): void {
    this.pbFlashTimer = 3.5;
  }

  public update(
    state: BikePhysicsState,
    bike: BikeSpec,
    input: ControlInputState,
    cal: InputCalibration,
    telemetry: RaceTelemetry,
    aiRacers: AIRacerState[],
    ghostSample: GhostSample | null,
    cameraMode: CameraMode,
    units: UnitSystem,
    fps: number,
    dt: number
  ): void {
    if (this.pbFlashTimer > 0) this.pbFlashTimer = Math.max(0, this.pbFlashTimer - dt);

    // Top-left Race Strip
    if (telemetry.mode === 'race') {
      this.elPos.innerHTML = `P${telemetry.position} <small>/ ${telemetry.totalRacers}</small>`;
      this.elLap.innerHTML = `${Math.min(telemetry.lap, telemetry.totalLaps)} <small>/ ${telemetry.totalLaps}</small>`;
    } else if (telemetry.mode === 'time-attack') {
      this.elPos.innerHTML = `TIME <small>ATK</small>`;
      this.elLap.innerHTML = `L${telemetry.lap}`;
    } else {
      this.elPos.innerHTML = `FREE <small>RIDE</small>`;
      this.elLap.innerHTML = `L${telemetry.lap}`;
    }

    this.elTime.textContent = formatLapTime(telemetry.currentLapMs);
    this.elBest.textContent = formatLapTime(telemetry.bestLapMs ?? telemetry.personalBestMs);

    if (telemetry.sectorDeltaMs != null) {
      const sign = telemetry.sectorDeltaMs <= 0 ? '' : '+';
      this.elDelta.textContent = `${sign}${(telemetry.sectorDeltaMs / 1000).toFixed(2)}s`;
      this.elDelta.className = 'v ' + (telemetry.sectorDeltaMs <= 0 ? 'good' : 'bad');
    } else {
      this.elDelta.textContent = '--';
      this.elDelta.className = 'v';
    }

    // Hardware + Camera + Weather + FPS Pill
    const devLabel =
      input.activeDevice === 'g920'
        ? `G920 ${cal.steeringLockDeg}°`
        : input.activeDevice === 'wheel'
        ? `WHEEL ${cal.steeringLockDeg}°`
        : input.activeDevice === 'gamepad'
        ? 'GAMEPAD'
        : 'KEYBOARD';
    const wetPct = Math.round((state.surfaceWetness ?? 0) * 100);
    const wetTag = wetPct > 8 ? `<span>WET <b>${wetPct}%</b></span>` : '';
    this.elMeta.innerHTML = `<span><b>${devLabel}</b></span><span>${cameraMode.toUpperCase()}</span>${wetTag}<span><b>${Math.round(fps)}</b> FPS</span>`;

    // Speed & Gear & RPM
    const dispSpeed = units === 'imperial' ? Math.round(state.speedMph) : Math.round(state.speedKmh);
    this.elSpeed.textContent = String(dispSpeed);
    this.elSpeedUnit.textContent = units === 'imperial' ? 'MPH' : 'KM/H';
    this.elGear.textContent = bike.perf.isElectric ? 'E' : String(state.gear);
    this.elRpmText.textContent = bike.perf.isElectric
      ? `${Math.round((state.rpm / Math.max(1, bike.perf.redlineRpm)) * 100)}% PWR`
      : `${Math.round(state.rpm).toLocaleString()} RPM`;

    const rpmFrac = Math.max(0, Math.min(1, state.rpm / Math.max(1, bike.perf.redlineRpm)));
    const arcLen = 279;
    this.elRpmArc.setAttribute('stroke-dashoffset', (arcLen * (1 - rpmFrac)).toFixed(1));
    this.elRpmArc.setAttribute('stroke', rpmFrac > 0.88 ? '#e6584c' : bike.perf.isElectric ? '#48c9e8' : '#f0a83a');

    // Shift LEDs
    for (let i = 0; i < 8; i++) {
      const thresh = 0.62 + (i / 7) * 0.34;
      const lit = rpmFrac >= thresh;
      const col = !lit
        ? 'rgba(255,255,255,0.10)'
        : i >= 6
        ? '#e6584c'
        : i >= 4
        ? '#f0a83a'
        : '#4cd695';
      this.elShiftLeds[i].setAttribute('fill', col);
    }

    // Lean Clinometer
    const leanDeg = (state.leanAngle * 180) / Math.PI;
    const clampedRad = Math.max(-1.05, Math.min(1.05, state.leanAngle));
    const nx = 56 + Math.sin(clampedRad) * 42;
    const ny = 60 - Math.cos(clampedRad) * 42;
    this.elLeanNeedle.setAttribute('x2', nx.toFixed(1));
    this.elLeanNeedle.setAttribute('y2', ny.toFixed(1));
    this.elLeanNeedle.setAttribute('stroke', state.scrapingPeg ? '#e6584c' : '#f0a83a');
    this.elLeanDeg.textContent = `${Math.round(Math.abs(leanDeg))}°`;
    this.elLeanL.textContent = `L ${Math.round(state.maxLeanLeftDeg)}°`;
    this.elLeanR.textContent = `R ${Math.round(state.maxLeanRightDeg)}°`;

    // Pedal Bars
    this.elBarThr.style.height = `${Math.round(input.throttle * 100)}%`;
    this.elBarBrk.style.height = `${Math.round(Math.max(input.brake, input.rearBrake * 0.8) * 100)}%`;
    this.elBarClt.style.height = `${Math.round(input.clutch * 100)}%`;

    // Assist LEDs
    this.elLedTc.className = 'led ' + (state.tcActive ? 'active' : cal.tcEnabled ? 'armed' : '');
    this.elLedAbs.className = 'led ' + (state.absActive ? 'warn' : cal.absEnabled ? 'armed' : '');
    this.elLedWc.className = 'led ' + (state.wheelieAngle > 0.12 ? 'active' : cal.wheelieControl ? 'armed' : '');
    this.elLedShift.textContent = bike.perf.isElectric ? 'EV' : cal.autoShift ? 'AUTO' : 'MAN';
    this.elLedShift.className = 'led ' + (bike.perf.isElectric ? 'armed' : cal.autoShift ? 'armed' : 'active');
    this.elBikeTag.textContent = `${bike.make.toUpperCase()} ${bike.name.toUpperCase()}`;

    // Center Countdown / Wrong Way / Slipstream / PB Banner
    let bannerHtml = '';
    if (telemetry.state === 'countdown') {
      const n = telemetry.countdownVal;
      const lights = [3, 2, 1]
        .map((v) => `<span class="start-light ${n <= v && n > 0 ? 'red' : n === 0 ? 'green' : ''}"></span>`)
        .join('');
      bannerHtml = `
        <div class="start-lights">${lights}</div>
        <div class="countdown-num ${n === 0 ? 'go' : ''}">${n > 0 ? n : 'GO!'}</div>
      `;
    } else if (state.wrongWay) {
      bannerHtml = `<div class="alert-pill wrong">WRONG WAY</div>`;
    } else {
      if (this.pbFlashTimer > 0) {
        bannerHtml += `<div class="alert-pill pb">NEW PERSONAL BEST</div>`;
      }
      if (state.draftingFactor > 0.2) {
        bannerHtml += `<div><span class="alert-pill draft">SLIPSTREAM +${Math.round(state.draftingFactor * 18)}%</span></div>`;
      }
    }
    this.elCenterBanner.innerHTML = bannerHtml;

    // Minimap draw
    this.drawMinimap(state, aiRacers, ghostSample);

    // Pause / Finish Modal
    this.updateModal(telemetry, state, bike, cal, units);
  }

  private drawMinimap(state: BikePhysicsState, aiRacers: AIRacerState[], ghost: GhostSample | null): void {
    const ctx = this.minimapCtx;
    const w = this.minimapCanvas.width;
    const h = this.minimapCanvas.height;
    ctx.clearRect(0, 0, w, h);

    if (this.minimapPts.length < 2) return;
    const { minX, maxX, minZ, maxZ } = this.minimapBounds;
    const spanX = Math.max(1, maxX - minX);
    const spanZ = Math.max(1, maxZ - minZ);
    const pad = 12;
    const scale = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanZ);
    const ox = (w - spanX * scale) * 0.5;
    const oz = (h - spanZ * scale) * 0.5;
    const mx = (x: number) => ox + (x - minX) * scale;
    const mz = (z: number) => oz + (z - minZ) * scale;

    // Track outline
    ctx.beginPath();
    for (let i = 0; i < this.minimapPts.length; i++) {
      const p = this.minimapPts[i];
      const px = mx(p.x);
      const pz = mz(p.z);
      if (i === 0) ctx.moveTo(px, pz);
      else ctx.lineTo(px, pz);
    }
    if (!this.minimapPointToPoint) ctx.closePath();
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.52)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Start/finish dot
    const s0 = this.minimapPts[0];
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(mx(s0.x) - 2.5, mz(s0.z) - 2.5, 5, 5);

    // Ghost dot
    if (ghost) {
      ctx.beginPath();
      ctx.arc(mx(ghost.x), mz(ghost.z), 3.5, 0, Math.PI * 2);
      ctx.fillStyle = '#48c9e8';
      ctx.fill();
    }

    // AI dots
    for (const r of aiRacers) {
      ctx.beginPath();
      ctx.arc(mx(r.x), mz(r.z), 3, 0, Math.PI * 2);
      ctx.fillStyle = r.bike.hue || '#929ba8';
      ctx.fill();
    }

    // Player arrow
    ctx.beginPath();
    ctx.arc(mx(state.x), mz(state.z), 4.5, 0, Math.PI * 2);
    ctx.fillStyle = '#f0a83a';
    ctx.fill();
    ctx.strokeStyle = '#121519';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  private updateModal(
    telemetry: RaceTelemetry,
    state: BikePhysicsState,
    bike: BikeSpec,
    cal: InputCalibration,
    units: UnitSystem
  ): void {
    const key =
      telemetry.state === 'paused'
        ? `paused:${cal.autoShift}:${cal.absEnabled}:${cal.tcEnabled}:${cal.wheelieControl}`
        : telemetry.state === 'finished'
        ? `finished:${telemetry.raceTimeMs}`
        : '';

    if (key === this.lastModalKey) return;
    this.lastModalKey = key;

    if (!key) {
      this.elModalHost.innerHTML = '';
      return;
    }

    if (telemetry.state === 'paused') {
      this.elModalHost.innerHTML = `
        <div class="modal-backdrop">
          <div class="modal-card">
            <h2 class="modal-title">PAUSED</h2>
            <div class="modal-sub">${bike.make} ${bike.name} · Quick Rider Assists</div>
            <div class="toggle-list">
              <div class="toggle-row"><span>Transmission Shift</span><button class="toggle-btn ${cal.autoShift ? 'on' : ''}" data-assist="autoShift">${cal.autoShift ? 'AUTO' : 'MANUAL'}</button></div>
              <div class="toggle-row"><span>ABS (Anti-Lock Brakes)</span><button class="toggle-btn ${cal.absEnabled ? 'on' : ''}" data-assist="absEnabled">${cal.absEnabled ? 'ON' : 'OFF'}</button></div>
              <div class="toggle-row"><span>Traction Control (TC)</span><button class="toggle-btn ${cal.tcEnabled ? 'on' : ''}" data-assist="tcEnabled">${cal.tcEnabled ? 'ON' : 'OFF'}</button></div>
              <div class="toggle-row"><span>Wheelie Control</span><button class="toggle-btn ${cal.wheelieControl ? 'on' : ''}" data-assist="wheelieControl">${cal.wheelieControl ? 'ON' : 'OFF'}</button></div>
            </div>
            <div class="modal-actions">
              <button class="btn-secondary" data-act="garage">Garage</button>
              <button class="btn-secondary" data-act="restart">Restart</button>
              <button class="btn-primary" data-act="resume">Resume</button>
            </div>
          </div>
        </div>
      `;
    } else if (telemetry.state === 'finished') {
      const topSpd =
        units === 'imperial'
          ? `${Math.round(state.topSpeedReachedKmh * 0.621371)} MPH`
          : `${Math.round(state.topSpeedReachedKmh)} KM/H`;
      const rows = telemetry.standings
        .slice(0, 8)
        .map(
          (s) => `
          <tr class="${s.isPlayer ? 'me' : ''}">
            <td class="mono">P${s.position}</td>
            <td>${s.name}</td>
            <td>${s.bikeName}</td>
            <td class="mono">${s.position === 1 ? 'LEADER' : `+${s.gapSeconds.toFixed(2)}s`}</td>
          </tr>`
        )
        .join('');

      this.elModalHost.innerHTML = `
        <div class="modal-backdrop">
          <div class="modal-card">
            <h2 class="modal-title">${telemetry.position === 1 ? 'CHECKERED FLAG · VICTORY!' : `CHECKERED FLAG · P${telemetry.position}`}</h2>
            <div class="modal-sub">
              ${bike.make} ${bike.name} · Best Lap ${formatLapTime(telemetry.bestLapMs)} · Top Speed ${topSpd} · Max Lean L${Math.round(state.maxLeanLeftDeg)}° / R${Math.round(state.maxLeanRightDeg)}°
            </div>
            <table class="results-table">
              <thead><tr><th>Pos</th><th>Rider</th><th>Motorcycle</th><th>Gap</th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
            <div class="modal-actions">
              <button class="btn-secondary" data-act="garage">Return to Garage</button>
              <button class="btn-primary" data-act="restart">Race Again</button>
            </div>
          </div>
        </div>
      `;
    }

    this.elModalHost.querySelectorAll('[data-assist]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = (btn as HTMLElement).dataset.assist as 'autoShift' | 'absEnabled' | 'tcEnabled' | 'wheelieControl';
        this.callbacks.onToggleAssist(k);
      });
    });
    this.elModalHost.querySelector('[data-act="resume"]')?.addEventListener('click', () => this.callbacks.onResume());
    this.elModalHost.querySelector('[data-act="restart"]')?.addEventListener('click', () => this.callbacks.onRestart());
    this.elModalHost.querySelector('[data-act="garage"]')?.addEventListener('click', () => this.callbacks.onReturnGarage());
  }

  public dispose(): void {
    this.container.remove();
  }
}
