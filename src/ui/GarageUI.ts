import type {
  BikeClass,
  BikeSpec,
  ControlInputState,
  EngineWorkshopConfig,
  FfbConfig,
  FfbStatus,
  GameMode,
  HelmetCamConfig,
  InputCalibration,
  QualityPreset,
  RiderDimensions,
  TimeOfDay,
  TrackId,
  UnitSystem,
  WeatherMode
} from '../types';
import { assessComfort, DEFAULT_RIDER } from '../ergonomics/motofit';
import type { ShowroomPreset } from '../game/CameraController';
import type { GoogleTilesConfig } from '../world/GoogleTilesOverlay';
import { formatLapTime } from './RaceHUD';

export interface TrackCardInfo {
  id: TrackId;
  name: string;
  subtitle: string;
  location: string;
  defaultTimeOfDay: TimeOfDay;
  lengthLabel: string;
  difficulty: string;
  previewImage: string;
}

export interface GarageUICallbacks {
  onSelectBike: (bikeId: string) => void;
  onSelectTrack: (trackId: TrackId) => void;
  onSelectMode: (mode: GameMode) => void;
  onSelectTimeOfDay: (tod: TimeOfDay) => void;
  onSelectWeather: (weather: WeatherMode) => void;
  onSetUnits: (units: UnitSystem) => void;
  onSetQuality: (q: QualityPreset) => void;
  onSetAdaptive120Hz: (enabled: boolean) => void;
  onSetRider: (rider: RiderDimensions) => void;
  onSetShowroomPreset: (preset: ShowroomPreset) => void;
  onUpdateCalibration: (partial: Partial<InputCalibration>) => void;
  onResetCalibration: () => void;
  onCalibrateNeutral: () => void;
  onUpdateFfb: (partial: Partial<FfbConfig>) => void;
  onPairWebHidFfb: () => Promise<void>;
  onUpdateHelmetCam: (partial: Partial<HelmetCamConfig>) => void;
  onUpdateGoogleTiles?: (partial: Partial<GoogleTilesConfig>) => void;
  onUpdateWorkshop: (partial: Partial<EngineWorkshopConfig>) => void;
  onResetWorkshop: () => void;
  onHoldRev: (active: boolean) => void;
  onLoadAudioClip: (file: File, baseRpm: number) => Promise<void>;
  onClearAudioClip: () => void;
  onRescanAudioFolder: () => Promise<void>;
  hasCustomAudioClip: (bikeId: string) => boolean;
  getAudioSourceLabel: (bikeId: string) => string | null;
  onStartCapture: (target: 'throttle' | 'brake' | 'clutch' | 'steer' | 'shiftUp' | 'shiftDown' | 'camera' | 'respawn') => void;
  onCancelCapture: () => void;
  getRawPadSummary: () => string;
  onSetVolume: (vol: number) => void;
  onLaunchRide: () => void;
  onLookupBike: (query: string) => Promise<{ bike: BikeSpec; matchedTitle: string; sourceUrl: string; summary: string; foundOnline: boolean }>;
  onSaveCustomBike: (bike: BikeSpec) => Promise<void>;
  onDeleteCustomBike: (bikeId: string) => Promise<void>;
  getPersonalBest: (trackId: TrackId, bikeId: string) => number | null;
}

export interface GarageStateView {
  bikes: BikeSpec[];
  tracks: TrackCardInfo[];
  selectedBike: BikeSpec;
  selectedTrackId: TrackId;
  mode: GameMode;
  timeOfDay: TimeOfDay;
  weather: WeatherMode;
  units: UnitSystem;
  quality: QualityPreset;
  adaptive120Hz: boolean;
  rider: RiderDimensions;
  calibration: InputCalibration;
  ffbConfig: FfbConfig;
  ffbStatus: FfbStatus;
  helmetCam: HelmetCamConfig;
  workshop: EngineWorkshopConfig;
  googleTiles?: GoogleTilesConfig;
  volume: number;
  gpuName: string;
  captureTarget: string | null;
}

const CLASS_FILTERS: Array<{ id: 'all' | BikeClass; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'sport', label: 'Sport' },
  { id: 'cafe', label: 'Cafe' },
  { id: 'naked', label: 'Naked' },
  { id: 'scrambler', label: 'Scrambler' },
  { id: 'electric', label: 'Electric' },
  { id: 'supermoto', label: 'Supermoto' },
  { id: 'cruiser', label: 'Cruiser' }
];

const fmtIn = (cm: number) => {
  const t = Math.round(cm / 2.54);
  return `${Math.floor(t / 12)}'${t % 12}"`;
};
const toIn = (cm: number) => Math.round(cm / 2.54);

export class GarageUI {
  private container: HTMLDivElement;
  private callbacks: GarageUICallbacks;
  private searchQuery = '';
  private classFilter: 'all' | BikeClass = 'all';
  private activeTab: 'fit' | 'hardware' | 'workshop' = 'fit';
  private activeCamPreset: ShowroomPreset = 'hero';
  private lastState!: GarageStateView;
  private addModalEl: HTMLDivElement | null = null;
  private draftBike: BikeSpec | null = null;
  private draftMeta: { matchedTitle: string; sourceUrl: string; summary: string; foundOnline: boolean } | null = null;

  // Live hardware bars updated at 60Hz when Garage is visible
  private elHwBadge: HTMLElement | null = null;
  private elLiveSteer: HTMLElement | null = null;
  private elLiveSteerVal: HTMLElement | null = null;
  private elLiveThr: HTMLElement | null = null;
  private elLiveThrVal: HTMLElement | null = null;
  private elLiveBrk: HTMLElement | null = null;
  private elLiveBrkVal: HTMLElement | null = null;
  private elLiveClt: HTMLElement | null = null;
  private elLiveCltVal: HTMLElement | null = null;
  private elLiveDevName: HTMLElement | null = null;
  private elLiveRawDebug: HTMLElement | null = null;
  private elFfbStatus: HTMLElement | null = null;

  constructor(root: HTMLElement, callbacks: GarageUICallbacks) {
    this.callbacks = callbacks;
    this.container = document.createElement('div');
    this.container.className = 'garage-shell';
    root.appendChild(this.container);
  }

  public setVisible(visible: boolean): void {
    this.container.style.display = visible ? 'grid' : 'none';
  }

  public render(state: GarageStateView): void {
    this.lastState = state;
    const b = state.selectedBike;
    const imp = state.units === 'imperial';
    const pb = this.callbacks.getPersonalBest(state.selectedTrackId, b.id);

    this.container.innerHTML = `
      <header class="topbar">
        <div class="brand">TUCK <em>'N</em> ROLL</div>
        <a href="./trailer.html" target="_blank" rel="noopener" class="tiny-btn" style="margin-left:12px;text-decoration:none;display:inline-flex;align-items:center;gap:5px">▶ TRAILER</a>
        <div class="grow"></div>
        <div class="hw-badge" id="garage-hw-badge"><i class="dot"></i><span>SCANNING INPUT...</span></div>
        <div class="seg" role="group" aria-label="Units">
          <button type="button" data-unit="imperial" class="${imp ? 'on' : ''}">MPH / IN</button>
          <button type="button" data-unit="metric" class="${!imp ? 'on' : ''}">KM/H / MM</button>
        </div>
      </header>

      <div class="garage-body">
        <aside class="roster-rail" id="roster-rail">
          <div class="roster-head">
            <div class="roster-search-row">
              <input type="search" id="bike-search" class="roster-search" placeholder="Search ${state.bikes.length} bikes..." value="${this.escapeAttr(this.searchQuery)}" />
              ${import.meta.env.DEV ? '<button type="button" id="btn-open-add-bike" class="add-bike-btn" title="Look up and add any motorcycle by name">+ ADD</button>' : ''}
            </div>
            <div class="class-pills">
              ${CLASS_FILTERS.map((c) => `<button type="button" class="class-pill ${this.classFilter === c.id ? 'on' : ''}" data-cls="${c.id}">${c.label}</button>`).join('')}
            </div>
          </div>
          <div class="roster-list" id="roster-list">${this.renderBikeRows(state)}</div>
        </aside>

        <section class="center-stage">
          <div class="stage-top">
            <div class="hero-title">
              <div class="hero-make">${b.make} · ${b.cls.toUpperCase()} · ${b.perf.tier} CLASS</div>
              <div class="hero-name">${b.name}</div>
              <div class="hero-sub">${b.yr} · ${b.eng} · ${b.perf.hp} HP · ${imp ? Math.round(b.kg * 2.2046) + ' lb' : b.kg + ' kg'}${pb ? ' · PB ' + formatLapTime(pb) : ''}</div>
              <div class="mobile-bike-bar">
                <button type="button" class="cam-btn" id="btn-prev-bike" aria-label="Previous bike">‹ PREV</button>
                <button type="button" class="cam-btn on" id="btn-browse-bikes">BIKES (${state.bikes.length})</button>
                <button type="button" class="cam-btn" id="btn-next-bike" aria-label="Next bike">NEXT ›</button>
              </div>
            </div>
            <div class="cam-presets">
              ${(['hero', 'side', 'cockpit', 'rear'] as ShowroomPreset[])
                .map((p) => `<button type="button" class="cam-btn ${this.activeCamPreset === p ? 'on' : ''}" data-cam="${p}">${p === 'hero' ? '3/4' : p}</button>`)
                .join('')}
            </div>
          </div>

          <div class="orbit-hint">DRAG TO ORBIT 360° · SCROLL TO ZOOM · RIDER IK SYNCED LIVE</div>

          <div class="launch-dock">
            <div class="track-cards">
              ${state.tracks
                .map(
                  (t) => `
                  <button type="button" class="track-card ${state.selectedTrackId === t.id ? 'sel' : ''}" data-track="${t.id}">
                    <img src="${t.previewImage}" alt="${t.name}" />
                    <div class="track-card-shade"></div>
                    <div class="track-card-body">
                      <div class="track-card-loc">${t.location}</div>
                      <div class="track-card-name">${t.name}</div>
                      <div class="track-card-meta">${t.lengthLabel} · ${t.difficulty}</div>
                    </div>
                  </button>`
                )
                .join('')}
            </div>

            <div class="launch-actions">
              <div class="launch-row">
                <div class="seg" role="group" aria-label="Game Mode">
                  <button type="button" data-mode="race" class="${state.mode === 'race' ? 'on' : ''}">GP RACE</button>
                  <button type="button" data-mode="time-attack" class="${state.mode === 'time-attack' ? 'on' : ''}">TIME ATK</button>
                  <button type="button" data-mode="free-ride" class="${state.mode === 'free-ride' ? 'on' : ''}">FREE</button>
                </div>
              </div>
              <div class="launch-row">
                <div class="seg" role="group" aria-label="Time of Day">
                  <button type="button" data-tod="golden" class="${state.timeOfDay === 'golden' ? 'on' : ''}">GOLDEN</button>
                  <button type="button" data-tod="morning" class="${state.timeOfDay === 'morning' ? 'on' : ''}">ALPINE</button>
                  <button type="button" data-tod="midnight" class="${state.timeOfDay === 'midnight' ? 'on' : ''}">NEON</button>
                </div>
              </div>
              <div class="launch-row">
                <div class="seg" role="group" aria-label="Weather">
                  <button type="button" data-wx="clear" class="${state.weather === 'clear' ? 'on' : ''}">DRY</button>
                  <button type="button" data-wx="damp" class="${state.weather === 'damp' ? 'on' : ''}">DAMP</button>
                  <button type="button" data-wx="rain" class="${state.weather === 'rain' ? 'on' : ''}">RAIN</button>
                  <button type="button" data-wx="storm" class="${state.weather === 'storm' ? 'on' : ''}">STORM</button>
                  <button type="button" data-wx="dynamic" class="${state.weather === 'dynamic' ? 'on' : ''}">DYN</button>
                </div>
              </div>
              <button type="button" class="ride-btn" id="btn-launch">RIDE NOW</button>
            </div>
          </div>
        </section>

        <aside class="right-panel">
          <div class="panel-tabs">
            <button type="button" class="panel-tab ${this.activeTab === 'fit' ? 'on' : ''}" data-tab="fit">FIT</button>
            <button type="button" class="panel-tab ${this.activeTab === 'hardware' ? 'on' : ''}" data-tab="hardware">G920 + CAM</button>
            <button type="button" class="panel-tab ${this.activeTab === 'workshop' ? 'on' : ''}" data-tab="workshop">WORKSHOP</button>
          </div>
          <div class="panel-scroll" id="right-panel-scroll">
            ${this.activeTab === 'fit' ? this.renderFitTab(state) : this.activeTab === 'hardware' ? this.renderHardwareTab(state) : this.renderWorkshopTab(state)}
          </div>
        </aside>
      </div>
    `;

    this.cacheLiveRefs();
    this.bindEvents();
  }

  private renderBikeRows(state: GarageStateView): string {
    const q = this.searchQuery.toLowerCase().trim();
    const imp = state.units === 'imperial';
    const filtered = state.bikes.filter((b) => {
      if (this.classFilter !== 'all' && b.cls !== this.classFilter) return false;
      if (!q) return true;
      return `${b.make} ${b.name} ${b.cls} ${b.eng}`.toLowerCase().includes(q);
    });

    const groups: Record<string, BikeSpec[]> = {};
    for (const b of filtered) {
      (groups[b.make] = groups[b.make] || []).push(b);
    }

    const makes = Object.keys(groups).sort();
    if (!makes.length) {
      return `<div class="make-group-lbl">No motorcycles match "${this.escapeAttr(this.searchQuery)}"</div>`;
    }

    return makes
      .map((mk) => {
        const rows = groups[mk]
          .map((b) => {
            const sel = b.id === state.selectedBike.id;
            const wt = imp ? `${Math.round(b.kg * 2.2046)} lb` : `${b.kg} kg`;
            return `
              <div class="bike-row ${sel ? 'sel' : ''}" data-bike="${b.id}">
                <div class="bike-swatch" style="background:${b.hue}"></div>
                <div class="bike-row-info">
                  <div class="bike-row-name"><i class="conf-dot ${b.conf}" title="MotoFit ${b.conf} data"></i><span>${b.name}</span></div>
                  <div class="bike-row-meta">${b.perf.hp} hp · ${wt} · ${b.cls}${this.callbacks.hasCustomAudioClip(b.id) ? ' · <span style="color:var(--good)">REAL AUDIO</span>' : ''}</div>
                </div>
                <div style="display:flex;align-items:center">
                  <span class="bike-row-tier">${b.perf.tier}</span>
                  ${import.meta.env.DEV && b.custom ? `<button type="button" class="bike-del-btn" data-del-bike="${b.id}" title="Remove custom bike">×</button>` : ''}
                </div>
              </div>`;
          })
          .join('');
        return `<div class="make-group-lbl"><span>${mk}</span><span>${groups[mk].length}</span></div>${rows}`;
      })
      .join('');
  }

  private renderFitTab(state: GarageStateView): string {
    const b = state.selectedBike;
    const imp = state.units === 'imperial';
    const assess = assessComfort(b, state.rider);
    const p = assess.pose;

    const topSpd = imp ? `${Math.round(b.perf.topSpeedKmh * 0.621371)} mph` : `${b.perf.topSpeedKmh} km/h`;
    const topPct = Math.min(100, Math.round((b.perf.topSpeedKmh / 270) * 100));
    const pwrPct = Math.min(100, Math.round((b.perf.hp / 140) * 100));
    const trqPct = Math.min(100, Math.round((Math.min(b.perf.effectiveNm, 220) / 220) * 100));

    const hVal = imp ? fmtIn(state.rider.h) : `${Math.round(state.rider.h)} cm`;
    const iVal = imp ? `${toIn(state.rider.inseam)}"` : `${Math.round(state.rider.inseam)} cm`;

    const groundLabel: Record<string, string> = {
      flat: 'Flat foot',
      ball: 'Ball of foot',
      toe: 'Tip-toe',
      none: 'Tall'
    };

    return `
      <div class="sec-h"><span>PERFORMANCE TELEMETRY</span><span>${b.perf.pwrToWeight} HP/100kg</span></div>
      <div class="stat-bars">
        <div class="stat-row"><span class="stat-lbl">Top Speed</span><div class="stat-track"><div class="stat-fill" style="width:${topPct}%"></div></div><span class="stat-val">${topSpd}</span></div>
        <div class="stat-row"><span class="stat-lbl">Power</span><div class="stat-track"><div class="stat-fill" style="width:${pwrPct}%"></div></div><span class="stat-val">${b.perf.hp} hp</span></div>
        <div class="stat-row"><span class="stat-lbl">Torque</span><div class="stat-track"><div class="stat-fill" style="width:${trqPct}%"></div></div><span class="stat-val">${b.nm ?? b.perf.nm} Nm</span></div>
        <div class="stat-row"><span class="stat-lbl">Agility</span><div class="stat-track"><div class="stat-fill" style="width:${b.perf.agility}%"></div></div><span class="stat-val">${b.perf.agility} / 100</span></div>
        <div class="stat-row"><span class="stat-lbl">Braking</span><div class="stat-track"><div class="stat-fill" style="width:${b.perf.braking}%"></div></div><span class="stat-val">${b.perf.braking} / 100</span></div>
      </div>

      <div class="sec-h"><span>ERGONOMICS VERDICT</span><span style="color:${assess.bandColor}">${assess.band.toUpperCase()}</span></div>
      <div class="fit-band-row">
        <span class="fit-band" style="color:${assess.bandColor}">${assess.band}</span>
        <span class="fit-score">${assess.score.toFixed(1)}<small> / 10</small></span>
      </div>
      <div class="fit-meter"><i style="width:${assess.score * 10}%;background:${assess.bandColor}"></i></div>
      <p class="fit-sentence">${assess.sentence}</p>

      <div class="ergo-chips">
        <div class="ergo-chip"><div class="k">Lean</div><div class="v">${Math.round(p.lean)}°</div></div>
        <div class="ergo-chip"><div class="k">Hip</div><div class="v">${Math.round(p.hipAngle)}°</div></div>
        <div class="ergo-chip"><div class="k">Knee</div><div class="v">${Math.round(p.kneeAngle)}°</div></div>
        <div class="ergo-chip"><div class="k">Ground</div><div class="v" style="font-size:11px">${groundLabel[p.ground]}</div></div>
      </div>

      <div class="sec-h">
        <span>3D RIDER PROPORTIONS</span>
        <button type="button" class="tiny-btn" id="btn-reset-rider">Reset 6'0" / 32"</button>
      </div>
      <div class="slider-group">
        <div class="slider-row">
          <div class="shead"><label for="sl-h">Rider Height</label><output id="out-h">${hVal}</output></div>
          <input id="sl-h" type="range" min="152" max="201" step="1" value="${Math.round(state.rider.h)}" />
        </div>
        <div class="slider-row">
          <div class="shead"><label for="sl-i">Inseam</label><output id="out-i">${iVal}</output></div>
          <input id="sl-i" type="range" min="66" max="96" step="1" value="${Math.round(state.rider.inseam)}" />
        </div>
        <div class="slider-row">
          <div class="shead"><label for="sl-a">Arm Straightness</label><output id="out-a">${state.rider.arm}%</output></div>
          <input id="sl-a" type="range" min="60" max="100" step="5" value="${state.rider.arm}" />
        </div>
      </div>

      <div class="sec-h"><span>CHASSIS SPECS</span><span>${b.conf.toUpperCase()} DATA</span></div>
      <div class="specs-grid">
        <div class="spec-item"><div class="k">Seat Height</div><div class="v">${imp ? (b.seat / 25.4).toFixed(1) + ' in' : b.seat + ' mm'}</div></div>
        <div class="spec-item"><div class="k">Wheelbase</div><div class="v">${imp ? (b.wb / 25.4).toFixed(1) + ' in' : b.wb + ' mm'}</div></div>
        <div class="spec-item"><div class="k">Suspension F / R</div><div class="v">${b.sf} / ${b.sr} mm</div></div>
        <div class="spec-item"><div class="k">Max Lean Angle</div><div class="v">${b.perf.maxLeanDeg}°</div></div>
        <div class="spec-item"><div class="k">Wind Protection</div><div class="v">${b.wind}</div></div>
        <div class="spec-item"><div class="k">Drivetrain</div><div class="v">${b.perf.isElectric ? 'Direct EV' : '6-Speed Seq'}</div></div>
      </div>
    `;
  }

  private renderHardwareTab(state: GarageStateView): string {
    const cal = state.calibration;
    const cap = state.captureTarget;
    const rebind = (id: string, label: string, current: string) => `
      <button type="button" class="rebind-btn ${cap === id ? 'listening' : ''}" data-rebind="${id}">
        <span>${label}</span>
        <span>${cap === id ? 'PRESS...' : current}</span>
      </button>`;

    return `
      <div class="sec-h"><span>LIVE G920 / INPUT TELEMETRY</span><span id="live-dev-name">READY</span></div>
      <div class="live-bars">
        <div class="live-bar-row">
          <span>STEER</span>
          <div class="live-bar-track"><div class="live-bar-center"></div><div class="live-bar-fill" id="live-steer" style="left:50%;width:0%"></div></div>
          <span id="live-steer-val">0°</span>
        </div>
        <div class="live-bar-row">
          <span>GAS</span>
          <div class="live-bar-track"><div class="live-bar-fill" id="live-thr" style="background:var(--good);width:0%"></div></div>
          <span id="live-thr-val">0%</span>
        </div>
        <div class="live-bar-row">
          <span>BRAKE</span>
          <div class="live-bar-track"><div class="live-bar-fill" id="live-brk" style="background:var(--bad);width:0%"></div></div>
          <span id="live-brk-val">0%</span>
        </div>
        <div class="live-bar-row">
          <span>CLUTCH</span>
          <div class="live-bar-track"><div class="live-bar-fill" id="live-clt" style="background:var(--cyan);width:0%"></div></div>
          <span id="live-clt-val">0%</span>
        </div>
        <div id="live-raw-debug" style="font-family:var(--mono);font-size:10px;color:var(--muted);line-height:1.45;margin-top:4px;border-top:1px solid var(--line);padding-top:5px;white-space:pre-wrap">Press any pedal or turn wheel to inspect live raw USB axes...</div>
      </div>

      <div class="sec-h">
        <span>LOGITECH G920 WHEEL TUNING</span>
        <div style="display:flex;gap:4px">
          <button type="button" class="tiny-btn" id="btn-cal-neutral" title="Release all pedals and click to zero resting values">Zero Pedals</button>
          <button type="button" class="tiny-btn" id="btn-reset-cal">Reset</button>
        </div>
      </div>
      <div class="slider-group">
        <div class="slider-row">
          <div class="shead"><label for="cal-lock">Steering Lock Range</label><output id="out-lock">${cal.steeringLockDeg}°</output></div>
          <input id="cal-lock" type="range" min="90" max="540" step="10" value="${cal.steeringLockDeg}" />
        </div>
        <div class="slider-row">
          <div class="shead"><label for="cal-dz">Center Deadzone</label><output id="out-dz">${Math.round(cal.steeringDeadzone * 100)}%</output></div>
          <input id="cal-dz" type="range" min="0" max="12" step="1" value="${Math.round(cal.steeringDeadzone * 100)}" />
        </div>
        <div class="slider-row">
          <div class="shead"><label for="cal-gamma">Steering Linearity</label><output id="out-gamma">${cal.steeringGamma.toFixed(2)}</output></div>
          <input id="cal-gamma" type="range" min="80" max="200" step="5" value="${Math.round(cal.steeringGamma * 100)}" />
        </div>
      </div>

      <div class="sec-h">
        <span>1-CLICK AXIS & PADDLE MAPPER</span>
        ${cap ? `<button type="button" class="tiny-btn" id="btn-cancel-cap">Cancel</button>` : ''}
      </div>
      <div class="rebind-grid">
        ${rebind('steer', 'Wheel', `AX ${cal.steerAxis}`)}
        ${rebind('throttle', 'Gas Pedal', `AX ${cal.throttleAxis}`)}
        ${rebind('brake', 'Brake Pedal', `AX ${cal.brakeAxis}`)}
        ${rebind('clutch', 'Clutch', `AX ${cal.clutchAxis}`)}
        ${rebind('shiftUp', 'Shift Up', `BTN ${cal.shiftUpButton}`)}
        ${rebind('shiftDown', 'Shift Dn', `BTN ${cal.shiftDownButton}`)}
        ${rebind('camera', 'Camera', `BTN ${cal.cameraButton}`)}
        ${rebind('respawn', 'Respawn', `BTN ${cal.respawnButton}`)}
      </div>

      <div class="sec-h"><span>RIDER ASSISTS & PEDAL INVERT</span></div>
      <div class="toggle-list">
        <div class="toggle-row"><span>Auto-Shift Transmission</span><button type="button" class="toggle-btn ${cal.autoShift ? 'on' : ''}" data-cal-toggle="autoShift">${cal.autoShift ? 'AUTO' : 'MANUAL'}</button></div>
        <div class="toggle-row"><span>ABS Brakes</span><button type="button" class="toggle-btn ${cal.absEnabled ? 'on' : ''}" data-cal-toggle="absEnabled">${cal.absEnabled ? 'ON' : 'OFF'}</button></div>
        <div class="toggle-row"><span>Traction Control (TC)</span><button type="button" class="toggle-btn ${cal.tcEnabled ? 'on' : ''}" data-cal-toggle="tcEnabled">${cal.tcEnabled ? 'ON' : 'OFF'}</button></div>
        <div class="toggle-row"><span>Wheelie Control</span><button type="button" class="toggle-btn ${cal.wheelieControl ? 'on' : ''}" data-cal-toggle="wheelieControl">${cal.wheelieControl ? 'ON' : 'OFF'}</button></div>
        <div class="toggle-row"><span>Invert Steering</span><button type="button" class="toggle-btn ${cal.invertSteer ? 'on' : ''}" data-cal-toggle="invertSteer">${cal.invertSteer ? 'INV' : 'NORM'}</button></div>
        <div class="toggle-row"><span>Invert Gas Pedal</span><button type="button" class="toggle-btn ${cal.invertThrottle ? 'on' : ''}" data-cal-toggle="invertThrottle">${cal.invertThrottle ? 'INV' : 'NORM'}</button></div>
        <div class="toggle-row"><span>Invert Brake Pedal</span><button type="button" class="toggle-btn ${cal.invertBrake ? 'on' : ''}" data-cal-toggle="invertBrake">${cal.invertBrake ? 'INV' : 'NORM'}</button></div>
      </div>

      <div class="sec-h">
        <span>G920 FORCE FEEDBACK</span>
        <button type="button" class="tiny-btn" id="btn-webhid-ffb">Pair WebHID</button>
      </div>
      <div id="ffb-status-line" style="font-family:var(--mono);font-size:10.5px;color:${state.ffbStatus.connected ? 'var(--good)' : 'var(--muted)'};margin-bottom:8px">
        ${state.ffbStatus.connected ? `CONNECTED (${state.ffbStatus.mode.toUpperCase()}): ${state.ffbStatus.deviceName}` : (state.ffbStatus.lastError || 'Bridge scanning ws://127.0.0.1:5174 (or click Pair WebHID)')}
      </div>
      <div class="toggle-list" style="margin-bottom:6px">
        <div class="toggle-row"><span>Force Feedback Enabled</span><button type="button" class="toggle-btn ${state.ffbConfig.enabled ? 'on' : ''}" data-ffb-toggle="enabled">${state.ffbConfig.enabled ? 'ON' : 'OFF'}</button></div>
        <div class="toggle-row"><span>Invert Wheel Force</span><button type="button" class="toggle-btn ${state.ffbConfig.invertForce ? 'on' : ''}" data-ffb-toggle="invertForce">${state.ffbConfig.invertForce ? 'INV' : 'NORM'}</button></div>
      </div>
      <div class="slider-group">
        <div class="slider-row">
          <div class="shead"><label for="ffb-str">FFB Strength</label><output id="out-ffb-str">${Math.round(state.ffbConfig.strength * 100)}%</output></div>
          <input id="ffb-str" type="range" min="0" max="100" step="5" value="${Math.round(state.ffbConfig.strength * 100)}" />
        </div>
        <div class="slider-row">
          <div class="shead"><label for="ffb-road">Curb & Road Feel</label><output id="out-ffb-road">${Math.round(state.ffbConfig.roadFeel * 100)}%</output></div>
          <input id="ffb-road" type="range" min="0" max="100" step="5" value="${Math.round(state.ffbConfig.roadFeel * 100)}" />
        </div>
        <div class="slider-row">
          <div class="shead"><label for="ffb-dmp">Steering Damper</label><output id="out-ffb-dmp">${Math.round(state.ffbConfig.damper * 100)}%</output></div>
          <input id="ffb-dmp" type="range" min="0" max="100" step="5" value="${Math.round(state.ffbConfig.damper * 100)}" />
        </div>
      </div>

      <div class="sec-h"><span>ULTRAWIDE HELMET CAM & COCKPIT</span></div>
      <div class="toggle-list" style="margin-bottom:6px">
        <div class="toggle-row"><span>Live Rearview Mirrors (30Hz)</span><button type="button" class="toggle-btn ${state.helmetCam.mirrorsEnabled ? 'on' : ''}" data-hcam-toggle="mirrorsEnabled">${state.helmetCam.mirrorsEnabled ? 'ON' : 'OFF'}</button></div>
        <div class="toggle-row"><span>Visor Raindrops</span><button type="button" class="toggle-btn ${state.helmetCam.visorRainEnabled ? 'on' : ''}" data-hcam-toggle="visorRainEnabled">${state.helmetCam.visorRainEnabled ? 'ON' : 'OFF'}</button></div>
      </div>
      <div class="slider-group">
        <div class="slider-row">
          <div class="shead"><label for="hcam-apex">Look-To-Apex</label><output id="out-hcam-apex">${Math.round(state.helmetCam.lookToApex * 100)}%</output></div>
          <input id="hcam-apex" type="range" min="0" max="100" step="5" value="${Math.round(state.helmetCam.lookToApex * 100)}" />
        </div>
        <div class="slider-row">
          <div class="shead"><label for="hcam-hor">Horizon Stabilization</label><output id="out-hcam-hor">${Math.round(state.helmetCam.horizonLock * 100)}%</output></div>
          <input id="hcam-hor" type="range" min="0" max="100" step="5" value="${Math.round(state.helmetCam.horizonLock * 100)}" />
        </div>
        <div class="slider-row">
          <div class="shead"><label for="hcam-fov">Helmet FOV Offset</label><output id="out-hcam-fov">${state.helmetCam.fovOffset >= 0 ? '+' : ''}${state.helmetCam.fovOffset}°</output></div>
          <input id="hcam-fov" type="range" min="-8" max="14" step="1" value="${state.helmetCam.fovOffset}" />
        </div>
      </div>

      <div class="sec-h"><span>GRAPHICS (RTX 3060 · 120HZ) & AUDIO</span></div>
      <div class="toggle-list" style="margin-bottom:8px">
        <div class="toggle-row"><span>Adaptive 120Hz Frame Pacer</span><button type="button" class="toggle-btn ${state.adaptive120Hz ? 'on' : ''}" id="btn-adaptive-120">${state.adaptive120Hz ? 'ON' : 'OFF'}</button></div>
      </div>
      <div class="launch-row" style="margin-bottom:10px">
        <div class="seg" style="width:100%">
          <button type="button" data-qual="ultra" class="${state.quality === 'ultra' ? 'on' : ''}">ULTRA</button>
          <button type="button" data-qual="high" class="${state.quality === 'high' ? 'on' : ''}">HIGH</button>
          <button type="button" data-qual="performance" class="${state.quality === 'performance' ? 'on' : ''}">120+ PERF</button>
        </div>
      </div>
      <div class="slider-row">
        <div class="shead"><label for="sl-vol">Master Engine & FX Volume</label><output id="out-vol">${Math.round(state.volume * 100)}%</output></div>
        <input id="sl-vol" type="range" min="0" max="100" step="5" value="${Math.round(state.volume * 100)}" />
      </div>

      <div class="sec-h" style="margin-top:14px"><span>GOOGLE 3D EARTH (CA-84 OVERLAY)</span></div>
      <div class="toggle-list" style="margin-bottom:8px">
        <div class="toggle-row">
          <span>Photorealistic 3D Tiles</span>
          <button type="button" class="toggle-btn ${state.googleTiles?.enabled ? 'on' : ''}" id="btn-google-3d">${state.googleTiles?.enabled ? 'ON' : 'OFF'}</button>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:8px">
        <input
          type="password"
          id="inp-google-key"
          class="roster-search"
          placeholder="Google Map Tiles API key (optional)..."
          value="${this.escapeAttr(state.googleTiles?.apiKey || '')}"
        />
        <div class="slider-row">
          <div class="shead"><label for="sl-google-h">3D Ground Height Offset</label><output id="out-google-h">${(state.googleTiles?.heightOffsetM ?? 0) >= 0 ? '+' : ''}${state.googleTiles?.heightOffsetM ?? 0} m</output></div>
          <input id="sl-google-h" type="range" min="-25" max="25" step="1" value="${state.googleTiles?.heightOffsetM ?? 0}" />
        </div>
        <div style="font-size:11px;color:var(--muted);line-height:1.35">
          Leave OFF or blank to ride CA-84 on the 100% free <b style="color:var(--ink)">OpenStreetMap + USGS</b> Santa Cruz Mountains terrain.
        </div>
      </div>
    `;
  }

  private renderWorkshopTab(state: GarageStateView): string {
    const w = state.workshop;
    const b = state.selectedBike;
    return `
      <div class="sec-h">
        <span>1D WAVEGUIDE ACOUSTIC WORKSHOP</span>
        <button type="button" class="tiny-btn" id="btn-reset-ws">Stock</button>
      </div>
      <div style="font-size:12px;color:var(--muted);line-height:1.45;margin-bottom:10px">
        Real-time 48kHz cylinder thermodynamics & bidirectional header waveguide model for <b style="color:var(--ink)">${b.make} ${b.name}</b> (${b.perf.engineType.toUpperCase()}). Hold REV below or press your gas pedal / <b style="color:var(--accent)">W</b> to audition live changes & watch the 3D exhaust headers glow.
      </div>
      <button type="button" class="ride-btn" id="btn-hold-rev" style="margin-bottom:14px;font-size:15px;padding:9px 12px">HOLD TO REV ENGINE</button>

      <div class="slider-group">
        <div class="slider-row">
          <div class="shead"><label for="ws-hdr">Header & Pipe Length</label><output id="out-ws-hdr">${Math.round(w.headerLengthScale * 100)}%</output></div>
          <input id="ws-hdr" type="range" min="65" max="145" step="5" value="${Math.round(w.headerLengthScale * 100)}" />
        </div>
        <div class="slider-row">
          <div class="shead"><label for="ws-muf">Muffler Openness (Stock → Race Pipe)</label><output id="out-ws-muf">${Math.round(w.mufflerOpen * 100)}%</output></div>
          <input id="ws-muf" type="range" min="15" max="100" step="5" value="${Math.round(w.mufflerOpen * 100)}" />
        </div>
        <div class="slider-row">
          <div class="shead"><label for="ws-cam">Cam Overlap Timing</label><output id="out-ws-cam">${Math.round(w.camOverlap * 100)}%</output></div>
          <input id="ws-cam" type="range" min="50" max="160" step="5" value="${Math.round(w.camOverlap * 100)}" />
        </div>
        <div class="slider-row">
          <div class="shead"><label for="ws-mix">Fuel Mixture (Lean → Rich)</label><output id="out-ws-mix">${w.fuelMixture.toFixed(2)}</output></div>
          <input id="ws-mix" type="range" min="80" max="125" step="2" value="${Math.round(w.fuelMixture * 100)}" />
        </div>
        <div class="slider-row">
          <div class="shead"><label for="ws-ovr">Overrun Fuel & Lift-Off Pops</label><output id="out-ws-ovr">${Math.round(w.overrunFuel * 100)}%</output></div>
          <input id="ws-ovr" type="range" min="0" max="100" step="5" value="${Math.round(w.overrunFuel * 100)}" />
        </div>
      </div>

      <div class="sec-h"><span>REV LIMITER & REAL AUDIO SAMPLE</span></div>
      <div class="toggle-list" style="margin-bottom:10px">
        <div class="toggle-row">
          <span>Limiter Type</span>
          <button type="button" class="toggle-btn ${w.sparkCutLimiter ? 'on' : ''}" id="btn-ws-limiter">${w.sparkCutLimiter ? 'SPARK CUT' : 'FUEL CUT'}</button>
        </div>
      </div>
      <div style="background:rgba(255,255,255,0.03);border:1px solid var(--line);border-radius:2px;padding:9px 10px;display:flex;flex-direction:column;gap:7px">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
          <span style="font-family:var(--cond);font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:${this.callbacks.hasCustomAudioClip(b.id) ? 'var(--good)' : 'var(--muted)'}">
            ${this.callbacks.hasCustomAudioClip(b.id) ? `REAL AUDIO: ${this.escapeAttr(this.callbacks.getAudioSourceLabel(b.id) || 'LOADED')}` : 'REAL BIKE RECORDING (AUTO-SYNCED FROM ENGINE SOUNDS/)'}
          </span>
          <div style="display:flex;gap:4px">
            <button type="button" class="tiny-btn" id="btn-rescan-audio" title="Rescan Engine sounds/ folder for newly downloaded MP3s">Rescan</button>
            ${this.callbacks.hasCustomAudioClip(b.id) ? '<button type="button" class="tiny-btn" id="btn-clear-clip">Use Synth</button>' : ''}
          </div>
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          <input type="file" id="inp-audio-clip" accept="audio/*" style="flex:1;font-size:11px;color:var(--muted)" />
        </div>
        <div style="font-size:11px;color:var(--muted);line-height:1.35">
          Automatically extracts click-free low-RPM &amp; high-RPM steady loops from every MP3 dropped into <b style="color:var(--ink)">Engine sounds/</b>.
        </div>
      </div>
    `;
  }

  private cacheLiveRefs(): void {
    this.elHwBadge = this.container.querySelector('#garage-hw-badge');
    this.elLiveSteer = this.container.querySelector('#live-steer');
    this.elLiveSteerVal = this.container.querySelector('#live-steer-val');
    this.elLiveThr = this.container.querySelector('#live-thr');
    this.elLiveThrVal = this.container.querySelector('#live-thr-val');
    this.elLiveBrk = this.container.querySelector('#live-brk');
    this.elLiveBrkVal = this.container.querySelector('#live-brk-val');
    this.elLiveClt = this.container.querySelector('#live-clt');
    this.elLiveCltVal = this.container.querySelector('#live-clt-val');
    this.elLiveDevName = this.container.querySelector('#live-dev-name');
    this.elLiveRawDebug = this.container.querySelector('#live-raw-debug');
    this.elFfbStatus = this.container.querySelector('#ffb-status-line');
  }

  public updateLiveHardware(input: ControlInputState, cal: InputCalibration, ffb?: FfbStatus): void {
    if (this.elHwBadge) {
      const hasPad = input.connectedGamepadCount > 0;
      const isWheel = input.activeDevice === 'g920' || input.activeDevice === 'wheel' || /g920|logitech|wheel/i.test(input.deviceName);
      this.elHwBadge.className = 'hw-badge ' + (hasPad || ffb?.connected ? 'connected' : '');
      const ffbTag = ffb?.connected ? ' · FFB ON' : '';
      const label = isWheel
        ? `LOGITECH G920 (${cal.steeringLockDeg}°${ffbTag})`
        : hasPad
        ? `${input.deviceName.slice(0, 22).toUpperCase()}${ffbTag}`
        : ffb?.connected
        ? `G920 FFB READY (${ffb.mode.toUpperCase()})`
        : 'KEYBOARD · PLUG G920 / PRESS PEDAL';
      this.elHwBadge.innerHTML = `<i class="dot"></i><span>${label}</span>`;
    }
    if (this.elFfbStatus && ffb) {
      this.elFfbStatus.style.color = ffb.connected ? 'var(--good)' : 'var(--muted)';
      this.elFfbStatus.textContent = ffb.connected
        ? `CONNECTED (${ffb.mode.toUpperCase()}): ${ffb.deviceName}`
        : ffb.lastError || 'Bridge scanning ws://127.0.0.1:5174 (or click Pair WebHID)';
    }

    if (this.elLiveDevName) {
      this.elLiveDevName.textContent = input.activeDevice.toUpperCase();
    }
    if (this.elLiveSteer && this.elLiveSteerVal) {
      const pct = Math.abs(input.steer) * 50;
      this.elLiveSteer.style.left = input.steer >= 0 ? '50%' : `${50 - pct}%`;
      this.elLiveSteer.style.width = `${pct}%`;
      this.elLiveSteerVal.textContent = `${Math.round(input.rawWheelAngleDeg)}°`;
    }
    if (this.elLiveThr && this.elLiveThrVal) {
      this.elLiveThr.style.width = `${Math.round(input.throttle * 100)}%`;
      this.elLiveThrVal.textContent = `${Math.round(input.throttle * 100)}%`;
    }
    if (this.elLiveBrk && this.elLiveBrkVal) {
      this.elLiveBrk.style.width = `${Math.round(input.brake * 100)}%`;
      this.elLiveBrkVal.textContent = `${Math.round(input.brake * 100)}%`;
    }
    if (this.elLiveClt && this.elLiveCltVal) {
      this.elLiveClt.style.width = `${Math.round(input.clutch * 100)}%`;
      this.elLiveCltVal.textContent = `${Math.round(input.clutch * 100)}%`;
    }
    if (this.elLiveRawDebug) {
      this.elLiveRawDebug.textContent = this.callbacks.getRawPadSummary();
    }
  }

  private bindEvents(): void {
    // Search & class filters
    const search = this.container.querySelector('#bike-search') as HTMLInputElement | null;
    if (search) {
      search.addEventListener('input', () => {
        this.searchQuery = search.value;
        const list = this.container.querySelector('#roster-list');
        if (list) {
          list.innerHTML = this.renderBikeRows(this.lastState);
          this.bindBikeRows();

    // "+ ADD" Motorcycle modal trigger
    this.container.querySelector('#btn-open-add-bike')?.addEventListener('click', () => {
      this.openAddBikeModal();
    });
        }
      });
    }

    this.container.querySelectorAll('[data-cls]').forEach((el) => {
      el.addEventListener('click', () => {
        this.classFilter = (el as HTMLElement).dataset.cls as 'all' | BikeClass;
        this.render(this.lastState);
      });
    });

    this.bindBikeRows();

    // "+ ADD" Motorcycle modal trigger
    this.container.querySelector('#btn-open-add-bike')?.addEventListener('click', () => {
      this.openAddBikeModal();
    });

    // Units
    this.container.querySelectorAll('[data-unit]').forEach((el) => {
      el.addEventListener('click', () => {
        this.callbacks.onSetUnits((el as HTMLElement).dataset.unit as UnitSystem);
      });
    });

    // Mobile quick bike switcher (Prev / All Bikes / Next)
    const stepBike = (delta: number) => {
      const list = this.lastState.bikes;
      if (!list.length) return;
      const idx = list.findIndex((x) => x.id === this.lastState.selectedBike.id);
      const next = list[(idx + delta + list.length) % list.length];
      if (next) this.callbacks.onSelectBike(next.id);
    };
    this.container.querySelector('#btn-prev-bike')?.addEventListener('click', () => stepBike(-1));
    this.container.querySelector('#btn-next-bike')?.addEventListener('click', () => stepBike(1));
    this.container.querySelector('#btn-browse-bikes')?.addEventListener('click', () => {
      this.container.querySelector('#roster-rail')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    // Camera presets
    this.container.querySelectorAll('[data-cam]').forEach((el) => {
      el.addEventListener('click', () => {
        this.activeCamPreset = (el as HTMLElement).dataset.cam as ShowroomPreset;
        this.callbacks.onSetShowroomPreset(this.activeCamPreset);
        this.container.querySelectorAll('[data-cam]').forEach((b) => b.classList.toggle('on', b === el));
      });
    });

    // Track cards
    this.container.querySelectorAll('[data-track]').forEach((el) => {
      el.addEventListener('click', () => {
        this.callbacks.onSelectTrack((el as HTMLElement).dataset.track as TrackId);
      });
    });

    // Mode & Time of day
    this.container.querySelectorAll('[data-mode]').forEach((el) => {
      el.addEventListener('click', () => {
        this.callbacks.onSelectMode((el as HTMLElement).dataset.mode as GameMode);
      });
    });
    this.container.querySelectorAll('[data-tod]').forEach((el) => {
      el.addEventListener('click', () => {
        this.callbacks.onSelectTimeOfDay((el as HTMLElement).dataset.tod as TimeOfDay);
      });
    });
    this.container.querySelectorAll('[data-wx]').forEach((el) => {
      el.addEventListener('click', () => {
        this.callbacks.onSelectWeather((el as HTMLElement).dataset.wx as WeatherMode);
      });
    });

    // Launch button
    this.container.querySelector('#btn-launch')?.addEventListener('click', () => this.callbacks.onLaunchRide());

    // Tabs
    this.container.querySelectorAll('[data-tab]').forEach((el) => {
      el.addEventListener('click', () => {
        this.activeTab = (el as HTMLElement).dataset.tab as 'fit' | 'hardware' | 'workshop';
        this.render(this.lastState);
      });
    });

    // Rider sliders (live update without destroying active range DOM element mid-drag!)
    const updateRiderLive = (next: RiderDimensions) => {
      this.lastState = { ...this.lastState, rider: next };
      this.callbacks.onSetRider(next);
      const imp = this.lastState.units === 'imperial';
      const outH = this.container.querySelector('#out-h');
      const outI = this.container.querySelector('#out-i');
      const outA = this.container.querySelector('#out-a');
      if (outH) outH.textContent = imp ? fmtIn(next.h) : `${Math.round(next.h)} cm`;
      if (outI) outI.textContent = imp ? `${toIn(next.inseam)}"` : `${Math.round(next.inseam)} cm`;
      if (outA) outA.textContent = `${next.arm}%`;
      const a = assessComfort(this.lastState.selectedBike, next);
      const bandEl = this.container.querySelector('.fit-band') as HTMLElement | null;
      const scoreEl = this.container.querySelector('.fit-score');
      const meterEl = this.container.querySelector('.fit-meter i') as HTMLElement | null;
      const sentEl = this.container.querySelector('.fit-sentence');
      if (bandEl) { bandEl.textContent = a.band; bandEl.style.color = a.bandColor; }
      if (scoreEl) scoreEl.innerHTML = `${a.score.toFixed(1)}<small> / 10</small>`;
      if (meterEl) { meterEl.style.width = `${a.score * 10}%`; meterEl.style.background = a.bandColor; }
      if (sentEl) sentEl.textContent = a.sentence;
      const chips = this.container.querySelectorAll('.ergo-chip .v');
      const gLbl: Record<string, string> = { flat: 'Flat foot', ball: 'Ball of foot', toe: 'Tip-toe', none: 'Tall' };
      if (chips.length >= 4) {
        chips[0].textContent = `${Math.round(a.pose.lean)}°`;
        chips[1].textContent = `${Math.round(a.pose.hipAngle)}°`;
        chips[2].textContent = `${Math.round(a.pose.kneeAngle)}°`;
        chips[3].textContent = gLbl[a.pose.ground];
      }
    };

    const bindSlider = (id: string, fn: (val: number) => void) => {
      const inp = this.container.querySelector(id) as HTMLInputElement | null;
      if (inp) inp.addEventListener('input', () => fn(parseFloat(inp.value)));
    };

    bindSlider('#sl-h', (v) => updateRiderLive({ ...this.lastState.rider, h: v }));
    bindSlider('#sl-i', (v) => updateRiderLive({ ...this.lastState.rider, inseam: v }));
    bindSlider('#sl-a', (v) => updateRiderLive({ ...this.lastState.rider, arm: v }));
    this.container.querySelector('#btn-reset-rider')?.addEventListener('click', () => {
      this.callbacks.onSetRider({ ...DEFAULT_RIDER });
      this.render({ ...this.lastState, rider: { ...DEFAULT_RIDER } });
    });

    // Calibration sliders
    bindSlider('#cal-lock', (v) => {
      const o = this.container.querySelector('#out-lock');
      if (o) o.textContent = `${v}°`;
      this.callbacks.onUpdateCalibration({ steeringLockDeg: v });
    });
    bindSlider('#cal-dz', (v) => {
      const o = this.container.querySelector('#out-dz');
      if (o) o.textContent = `${v}%`;
      this.callbacks.onUpdateCalibration({ steeringDeadzone: v / 100 });
    });
    bindSlider('#cal-gamma', (v) => {
      const o = this.container.querySelector('#out-gamma');
      if (o) o.textContent = (v / 100).toFixed(2);
      this.callbacks.onUpdateCalibration({ steeringGamma: v / 100 });
    });
    bindSlider('#sl-vol', (v) => {
      const o = this.container.querySelector('#out-vol');
      if (o) o.textContent = `${v}%`;
      this.callbacks.onSetVolume(v / 100);
    });

    this.container.querySelector('#btn-cal-neutral')?.addEventListener('click', () => this.callbacks.onCalibrateNeutral());
    this.container.querySelector('#btn-reset-cal')?.addEventListener('click', () => this.callbacks.onResetCalibration());
    this.container.querySelector('#btn-cancel-cap')?.addEventListener('click', () => this.callbacks.onCancelCapture());

    this.container.querySelectorAll('[data-rebind]').forEach((el) => {
      el.addEventListener('click', () => {
        const target = (el as HTMLElement).dataset.rebind as
          | 'throttle' | 'brake' | 'clutch' | 'steer' | 'shiftUp' | 'shiftDown' | 'camera' | 'respawn';
        this.callbacks.onStartCapture(target);
      });
    });

    this.container.querySelectorAll('[data-cal-toggle]').forEach((el) => {
      el.addEventListener('click', () => {
        const key = (el as HTMLElement).dataset.calToggle as keyof InputCalibration;
        const curr = Boolean(this.lastState.calibration[key]);
        this.callbacks.onUpdateCalibration({ [key]: !curr } as Partial<InputCalibration>);
      });
    });

    this.container.querySelectorAll('[data-qual]').forEach((el) => {
      el.addEventListener('click', () => {
        this.callbacks.onSetQuality((el as HTMLElement).dataset.qual as QualityPreset);
      });
    });

    // FFB controls
    this.container.querySelector('#btn-webhid-ffb')?.addEventListener('click', () => {
      void this.callbacks.onPairWebHidFfb();
    });
    this.container.querySelectorAll('[data-ffb-toggle]').forEach((el) => {
      el.addEventListener('click', () => {
        const key = (el as HTMLElement).dataset.ffbToggle as 'enabled' | 'invertForce';
        this.callbacks.onUpdateFfb({ [key]: !this.lastState.ffbConfig[key] });
      });
    });
    bindSlider('#ffb-str', (v) => {
      const o = this.container.querySelector('#out-ffb-str'); if (o) o.textContent = `${v}%`;
      this.callbacks.onUpdateFfb({ strength: v / 100 });
    });
    bindSlider('#ffb-road', (v) => {
      const o = this.container.querySelector('#out-ffb-road'); if (o) o.textContent = `${v}%`;
      this.callbacks.onUpdateFfb({ roadFeel: v / 100 });
    });
    bindSlider('#ffb-dmp', (v) => {
      const o = this.container.querySelector('#out-ffb-dmp'); if (o) o.textContent = `${v}%`;
      this.callbacks.onUpdateFfb({ damper: v / 100 });
    });

    // Helmet Cam controls
    this.container.querySelectorAll('[data-hcam-toggle]').forEach((el) => {
      el.addEventListener('click', () => {
        const key = (el as HTMLElement).dataset.hcamToggle as 'mirrorsEnabled' | 'visorRainEnabled';
        this.callbacks.onUpdateHelmetCam({ [key]: !this.lastState.helmetCam[key] });
      });
    });
    bindSlider('#hcam-apex', (v) => {
      const o = this.container.querySelector('#out-hcam-apex'); if (o) o.textContent = `${v}%`;
      this.callbacks.onUpdateHelmetCam({ lookToApex: v / 100 });
    });
    bindSlider('#hcam-hor', (v) => {
      const o = this.container.querySelector('#out-hcam-hor'); if (o) o.textContent = `${v}%`;
      this.callbacks.onUpdateHelmetCam({ horizonLock: v / 100 });
    });
    bindSlider('#hcam-fov', (v) => {
      const o = this.container.querySelector('#out-hcam-fov'); if (o) o.textContent = `${v >= 0 ? '+' : ''}${v}°`;
      this.callbacks.onUpdateHelmetCam({ fovOffset: v });
    });

    // Adaptive 120Hz toggle
    this.container.querySelector('#btn-adaptive-120')?.addEventListener('click', () => {
      this.callbacks.onSetAdaptive120Hz(!this.lastState.adaptive120Hz);
    });

    // Google 3D Earth (CA-84) settings
    this.container.querySelector('#btn-google-3d')?.addEventListener('click', () => {
      this.callbacks.onUpdateGoogleTiles?.({ enabled: !this.lastState.googleTiles?.enabled });
    });
    this.container.querySelector('#inp-google-key')?.addEventListener('input', (e) => {
      const apiKey = (e.target as HTMLInputElement).value.trim();
      this.callbacks.onUpdateGoogleTiles?.({ apiKey });
    });
    bindSlider('#sl-google-h', (v) => {
      const o = this.container.querySelector('#out-google-h');
      if (o) o.textContent = `${v >= 0 ? '+' : ''}${v} m`;
      this.callbacks.onUpdateGoogleTiles?.({ heightOffsetM: v });
    });

    // EngineSynth Acoustic Workshop controls
    bindSlider('#ws-hdr', (v) => {
      const o = this.container.querySelector('#out-ws-hdr'); if (o) o.textContent = `${v}%`;
      this.callbacks.onUpdateWorkshop({ headerLengthScale: v / 100 });
    });
    bindSlider('#ws-muf', (v) => {
      const o = this.container.querySelector('#out-ws-muf'); if (o) o.textContent = `${v}%`;
      this.callbacks.onUpdateWorkshop({ mufflerOpen: v / 100 });
    });
    bindSlider('#ws-cam', (v) => {
      const o = this.container.querySelector('#out-ws-cam'); if (o) o.textContent = `${v}%`;
      this.callbacks.onUpdateWorkshop({ camOverlap: v / 100 });
    });
    bindSlider('#ws-mix', (v) => {
      const o = this.container.querySelector('#out-ws-mix'); if (o) o.textContent = (v / 100).toFixed(2);
      this.callbacks.onUpdateWorkshop({ fuelMixture: v / 100 });
    });
    bindSlider('#ws-ovr', (v) => {
      const o = this.container.querySelector('#out-ws-ovr'); if (o) o.textContent = `${v}%`;
      this.callbacks.onUpdateWorkshop({ overrunFuel: v / 100 });
    });
    this.container.querySelector('#btn-ws-limiter')?.addEventListener('click', () => {
      this.callbacks.onUpdateWorkshop({ sparkCutLimiter: !this.lastState.workshop.sparkCutLimiter });
    });
    this.container.querySelector('#btn-reset-ws')?.addEventListener('click', () => {
      this.callbacks.onResetWorkshop();
    });
    const revBtn = this.container.querySelector('#btn-hold-rev');
    if (revBtn) {
      revBtn.addEventListener('pointerdown', () => this.callbacks.onHoldRev(true));
      revBtn.addEventListener('pointerup', () => this.callbacks.onHoldRev(false));
      revBtn.addEventListener('pointerleave', () => this.callbacks.onHoldRev(false));
    }
    const clipInp = this.container.querySelector('#inp-audio-clip') as HTMLInputElement | null;
    if (clipInp) {
      clipInp.addEventListener('change', () => {
        const f = clipInp.files?.[0];
        if (f) void this.callbacks.onLoadAudioClip(f, 4500);
      });
    }
    this.container.querySelector('#btn-rescan-audio')?.addEventListener('click', () => {
      void this.callbacks.onRescanAudioFolder();
    });
    this.container.querySelector('#btn-clear-clip')?.addEventListener('click', () => {
      this.callbacks.onClearAudioClip();
    });
  }

  private bindBikeRows(): void {
    this.container.querySelectorAll('[data-del-bike]').forEach((el) => {
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const id = (el as HTMLElement).dataset.delBike!;
        void this.callbacks.onDeleteCustomBike(id);
      });
    });
    this.container.querySelectorAll('[data-bike]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = (el as HTMLElement).dataset.bike!;
        this.callbacks.onSelectBike(id);
      });
    });
  }

  private openAddBikeModal(): void {
    this.closeAddBikeModal();
    this.draftBike = null;
    this.draftMeta = null;

    const modal = document.createElement('div');
    modal.className = 'modal-backdrop';
    modal.innerHTML = `
      <div class="modal-card" style="width:660px">
        <h2 class="modal-title">ADD ANY MOTORCYCLE</h2>
        <div class="modal-sub">Type any bike name — we pull live specs, ergonomics, 3D architecture, physics & AudioWorklet sound.</div>
        <div class="lookup-bar">
          <input id="add-query" class="lookup-input" type="text" placeholder="e.g. Ducati Panigale V4, Yamaha YZF-R1, BMW R nineT, Suzuki Hayabusa, KTM 890 Duke R..." autofocus />
          <button type="button" id="btn-do-lookup" class="btn-primary">LOOKUP</button>
        </div>
        <div id="add-status" class="lookup-status">Ready — try any sportbike, naked, cafe racer, cruiser, boxer, V4, inline-4, or electric bike.</div>
        <div id="add-draft-host"></div>
        <div class="modal-actions">
          <button type="button" id="btn-close-add" class="btn-secondary">Cancel</button>
          <button type="button" id="btn-confirm-add" class="btn-primary" style="display:none">BUILD & ADD TO GARAGE</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    this.addModalEl = modal;

    const queryInp = modal.querySelector('#add-query') as HTMLInputElement;
    const statusEl = modal.querySelector('#add-status') as HTMLElement;
    const draftHost = modal.querySelector('#add-draft-host') as HTMLElement;
    const lookupBtn = modal.querySelector('#btn-do-lookup') as HTMLButtonElement;
    const confirmBtn = modal.querySelector('#btn-confirm-add') as HTMLButtonElement;

    const renderDraft = () => {
      if (!this.draftBike || !this.draftMeta) {
        draftHost.innerHTML = '';
        confirmBtn.style.display = 'none';
        return;
      }
      const b = this.draftBike;
      const m = this.draftMeta;
      confirmBtn.style.display = 'inline-block';
      draftHost.innerHTML = `
        <div class="lookup-summary">
          <strong style="color:var(--ink)">${this.escapeAttr(m.matchedTitle)}</strong>${m.sourceUrl ? ` · <a href="${this.escapeAttr(m.sourceUrl)}" target="_blank" rel="noopener" style="color:var(--accent)">Wikipedia Source</a>` : ''}<br/>
          ${this.escapeAttr(m.summary)}
        </div>
        <div class="derived-strip">
          <span>AUDIO: <b>${b.perf.engineType.toUpperCase()}</b></span>
          <span>REDLINE: <b>${b.perf.redlineRpm.toLocaleString()} RPM</b></span>
          <span>EST TOP SPEED: <b>${Math.round(b.perf.topSpeedKmh * 0.621371)} MPH</b></span>
          <span>TIER: <b>${b.perf.tier}</b></span>
        </div>
        <div class="spec-form-grid">
          <div class="spec-field"><label>Make</label><input id="f-make" value="${this.escapeAttr(b.make)}" /></div>
          <div class="spec-field"><label>Model Name</label><input id="f-name" value="${this.escapeAttr(b.name)}" /></div>
          <div class="spec-field"><label>Years</label><input id="f-yr" value="${this.escapeAttr(b.yr)}" /></div>

          <div class="spec-field wide"><label>Engine (drives 3D block + AudioWorklet synth)</label><input id="f-eng" value="${this.escapeAttr(b.eng)}" /></div>
          <div class="spec-field"><label>Class</label>
            <select id="f-cls">
              ${(['sport', 'cafe', 'naked', 'scrambler', 'cruiser', 'supermoto', 'electric'] as BikeClass[])
                .map((c) => `<option value="${c}" ${b.cls === c ? 'selected' : ''}>${c}</option>`)
                .join('')}
            </select>
          </div>

          <div class="spec-field"><label>Power (HP)</label><input id="f-hp" type="number" value="${b.hp ?? b.perf.hp}" /></div>
          <div class="spec-field"><label>Torque (Nm)</label><input id="f-nm" type="number" value="${b.nm ?? b.perf.nm}" /></div>
          <div class="spec-field"><label>Wet Weight (kg)</label><input id="f-kg" type="number" value="${b.kg}" /></div>

          <div class="spec-field"><label>Seat Height (mm)</label><input id="f-seat" type="number" value="${b.seat}" /></div>
          <div class="spec-field"><label>Wheelbase (mm)</label><input id="f-wb" type="number" value="${b.wb}" /></div>
          <div class="spec-field"><label>Wind / Fairing</label>
            <select id="f-wind">
              <option value="fairing" ${b.wind === 'fairing' ? 'selected' : ''}>fairing</option>
              <option value="small" ${b.wind === 'small' ? 'selected' : ''}>small</option>
              <option value="none" ${b.wind === 'none' ? 'selected' : ''}>none</option>
            </select>
          </div>

          <div class="spec-field"><label>Front Fork Travel (mm)</label><input id="f-sf" type="number" value="${b.sf}" /></div>
          <div class="spec-field"><label>Rear Shock Travel (mm)</label><input id="f-sr" type="number" value="${b.sr}" /></div>
          <div class="spec-field"><label>Paint Color</label><input id="f-hue" type="color" value="${b.hue}" /></div>
        </div>
      `;
    };

    const runLookup = async () => {
      const q = queryInp.value.trim();
      if (!q) return;
      lookupBtn.disabled = true;
      statusEl.className = 'lookup-status';
      statusEl.textContent = `Searching live specs for "${q}" (Wikipedia + Cycle Ergo DB)...`;
      try {
        const res = await this.callbacks.onLookupBike(q);
        this.draftBike = res.bike;
        this.draftMeta = {
          matchedTitle: res.matchedTitle,
          sourceUrl: res.sourceUrl,
          summary: res.summary,
          foundOnline: res.foundOnline
        };
        statusEl.className = 'lookup-status ok';
        statusEl.textContent = res.foundOnline
          ? `Found "${res.matchedTitle}" — review or edit any spec below, then click BUILD & ADD TO GARAGE.`
          : `No exact Wikipedia sheet found — generated smart class baseline you can customize below.`;
        renderDraft();
      } catch (err) {
        statusEl.className = 'lookup-status err';
        statusEl.textContent = `Lookup failed: ${err instanceof Error ? err.message : String(err)}`;
      } finally {
        lookupBtn.disabled = false;
      }
    };

    lookupBtn.addEventListener('click', () => void runLookup());
    queryInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void runLookup();
      } else if (e.key === 'Escape') {
        this.closeAddBikeModal();
      }
    });

    modal.querySelector('#btn-close-add')?.addEventListener('click', () => this.closeAddBikeModal());
    modal.addEventListener('click', (e) => {
      if (e.target === modal) this.closeAddBikeModal();
    });

    confirmBtn.addEventListener('click', async () => {
      if (!this.draftBike) return;
      confirmBtn.disabled = true;
      statusEl.className = 'lookup-status';
      statusEl.textContent = 'Saving motorcycle, syncing physics & building 3D model...';
      const val = (id: string) => (modal.querySelector(id) as HTMLInputElement | HTMLSelectElement)?.value ?? '';
      const updated: BikeSpec = {
        ...this.draftBike,
        make: val('#f-make').trim() || this.draftBike.make,
        name: val('#f-name').trim() || this.draftBike.name,
        yr: val('#f-yr').trim() || this.draftBike.yr,
        eng: val('#f-eng').trim() || this.draftBike.eng,
        cls: (val('#f-cls') as BikeClass) || this.draftBike.cls,
        hp: Number(val('#f-hp')) || this.draftBike.perf.hp,
        nm: Number(val('#f-nm')) || this.draftBike.perf.nm,
        kg: Number(val('#f-kg')) || this.draftBike.kg,
        seat: Number(val('#f-seat')) || this.draftBike.seat,
        wb: Number(val('#f-wb')) || this.draftBike.wb,
        wind: (val('#f-wind') as BikeSpec['wind']) || this.draftBike.wind,
        sf: Number(val('#f-sf')) || this.draftBike.sf,
        sr: Number(val('#f-sr')) || this.draftBike.sr,
        hue: val('#f-hue') || this.draftBike.hue
      };
      try {
        await this.callbacks.onSaveCustomBike(updated);
        this.closeAddBikeModal();
      } catch (err) {
        statusEl.className = 'lookup-status err';
        statusEl.textContent = `Save failed: ${err instanceof Error ? err.message : String(err)}`;
        confirmBtn.disabled = false;
      }
    });

    setTimeout(() => queryInp.focus(), 30);
  }

  private closeAddBikeModal(): void {
    if (this.addModalEl) {
      this.addModalEl.remove();
      this.addModalEl = null;
    }
  }

  private escapeAttr(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  }

  public dispose(): void {
    this.closeAddBikeModal();
    this.container.remove();
  }
}
