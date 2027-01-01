import * as THREE from 'three';
import './styles.css';
import { BIKES, BIKE_BY_ID } from './data/bikes.generated';
import { DEFAULT_RIDER } from './ergonomics/motofit';
import type {
  BikeSpec,
  GameMode,
  HelmetCamConfig,
  QualityPreset,
  RiderDimensions,
  TimeOfDay,
  TrackId,
  UnitSystem,
  WeatherMode
} from './types';
import type { TrackRuntime } from './interfaces';
import { TRACK_CATALOG } from './world/TrackData';
import { buildTrack } from './world/TrackBuilder';
import {
  GoogleTilesOverlay,
  loadGoogleTilesConfig,
  saveGoogleTilesConfig,
  type GoogleTilesConfig
} from './world/GoogleTilesOverlay';
import { createEnvironment } from './world/EnvironmentManager';
import { createEffectsManager } from './scene/EffectsManager';
import { createEngineAudio, DEFAULT_WORKSHOP } from './audio/EngineAudio';
import { buildMotorcycle3D, type MotorcycleRig3D } from './scene/BikeModelBuilder';
import { disposeSharedBikeTextures, setBikeEnvMap, setBikeReflections } from './scene/BikeMaterials';
import { InputManager } from './input/InputManager';
import { TouchControls, isMobileTouchDevice } from './input/TouchControls';
import { ForceFeedbackManager } from './input/ForceFeedbackManager';
import { MotorcyclePhysics } from './physics/MotorcyclePhysics';
import { AIRacerManager } from './ai/AIRacerManager';
import { RaceManager } from './game/RaceManager';
import { CameraController, type ShowroomPreset } from './game/CameraController';
import { GarageUI } from './ui/GarageUI';
import { RaceHUD } from './ui/RaceHUD';

const PREFS_KEY = 'motofit-apex.prefs.v1';
const FIXED_DT = 1 / 120;

interface SavedPrefs {
  bikeId: string;
  trackId: TrackId;
  mode: GameMode;
  timeOfDay: TimeOfDay;
  weather: WeatherMode;
  units: UnitSystem;
  quality: QualityPreset;
  adaptive120Hz: boolean;
  rider: RiderDimensions;
  helmetCam: HelmetCamConfig;
  volume: number;
}

function loadPrefs(): SavedPrefs {
  const mobile = isMobileTouchDevice();
  const defaults: SavedPrefs = {
    bikeId: 'aprilia-rs660',
    trackId: 'pacific-canyon',
    mode: 'race',
    timeOfDay: 'golden',
    weather: 'clear',
    units: 'imperial',
    quality: mobile ? 'performance' : 'ultra',
    adaptive120Hz: true,
    rider: { ...DEFAULT_RIDER },
    helmetCam: {
      lookToApex: 0.72,
      horizonLock: 0.65,
      fovOffset: 0,
      mirrorsEnabled: !mobile,
      visorRainEnabled: true
    },
    volume: 0.78
  };
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return defaults;
    if (typeof raw.bikeId === 'string' && BIKE_BY_ID[raw.bikeId]) defaults.bikeId = raw.bikeId;
    if (raw.trackId === 'pacific-canyon' || raw.trackId === 'alpenpass-gp' || raw.trackId === 'neo-tokyo' || raw.trackId === 'redwood-mx' || raw.trackId === 'ca-84') {
      defaults.trackId = raw.trackId;
    }
    if (raw.mode === 'race' || raw.mode === 'time-attack' || raw.mode === 'free-ride') defaults.mode = raw.mode;
    if (raw.timeOfDay === 'golden' || raw.timeOfDay === 'morning' || raw.timeOfDay === 'midnight') {
      defaults.timeOfDay = raw.timeOfDay;
    }
    if (raw.weather === 'clear' || raw.weather === 'damp' || raw.weather === 'rain' || raw.weather === 'storm' || raw.weather === 'dynamic') {
      defaults.weather = raw.weather;
    }
    if (raw.units === 'imperial' || raw.units === 'metric') defaults.units = raw.units;
    if (raw.quality === 'ultra' || raw.quality === 'high' || raw.quality === 'performance') {
      defaults.quality = raw.quality;
    }
    if (typeof raw.adaptive120Hz === 'boolean') defaults.adaptive120Hz = raw.adaptive120Hz;
    if (raw.helmetCam && typeof raw.helmetCam === 'object') {
      defaults.helmetCam = { ...defaults.helmetCam, ...raw.helmetCam };
    }
    if (raw.rider && typeof raw.rider.h === 'number' && typeof raw.rider.inseam === 'number') {
      defaults.rider = {
        h: Math.max(150, Math.min(205, raw.rider.h)),
        inseam: Math.max(65, Math.min(98, raw.rider.inseam)),
        arm: typeof raw.rider.arm === 'number' ? Math.max(60, Math.min(100, raw.rider.arm)) : 80
      };
    }
    if (typeof raw.volume === 'number' && Number.isFinite(raw.volume)) {
      defaults.volume = Math.max(0, Math.min(1, raw.volume));
    }
  } catch {
    // Ignore storage issues
  }
  return defaults;
}

class MotoFitApexApp {
  private canvasRoot: HTMLElement;
  private uiRoot: HTMLElement;

  private env: ReturnType<typeof createEnvironment>;
  private effects: ReturnType<typeof createEffectsManager>;
  private audio: ReturnType<typeof createEngineAudio>;
  private input: InputManager;
  private touchControls: TouchControls;
  private ffb: ForceFeedbackManager;
  private ai: AIRacerManager;
  private race: RaceManager;
  private cam: CameraController;
  private garageUI: GarageUI;
  private raceHUD: RaceHUD;

  private prefs: SavedPrefs;
  private screen: 'garage' | 'race' = 'garage';
  private headlightOn = true;
  private holdingRevBtn = false;

  private activeTrack: TrackRuntime | null = null;
  private googleTiles: GoogleTilesOverlay;
  private googleTilesCfg: GoogleTilesConfig;
  private playerRig: MotorcycleRig3D | null = null;
  private aiRigs: MotorcycleRig3D[] = [];
  private ghostRig: MotorcycleRig3D | null = null;
  private physics: MotorcyclePhysics | null = null;

  private rafId = 0;
  private lastTime = 0;
  private accumulator = 0;
  private fpsSmoothed = 120;
  private lastCaptureState: string | null = null;
  private prevGear = 1;

  // Garage audition state so you can rev any of the 37 bikes right on the turntable!
  private garageRevRpm = 1250;
  private readonly garageAudioState = {
    x: 0, y: 0, z: 0, heading: 0, pitch: 0, leanAngle: 0, steerVisualAngle: 0,
    vx: 0, vy: 0, vz: 0, speedMs: 0, speedKmh: 0, speedMph: 0,
    rpm: 1250, gear: 1, throttleApplied: 0, brakeApplied: 0,
    tcActive: false, absActive: false, shiftCutTimer: 0, decelPopTrigger: false,
    frontCompression: 0.14, rearCompression: 0.16, wheelSpinRad: 0,
    rearSlip: 0, frontSlip: 0, wheelieAngle: 0, scrapingPeg: false,
    airborne: false, tuckAmount: 0, riderHangOff: 0, trackS: 0,
    lateralOffset: 0, surface: 'asphalt' as const, onCurb: false, wrongWay: false,
    draftingFactor: 0, maxLeanLeftDeg: 0, maxLeanRightDeg: 0, topSpeedReachedKmh: 0
  };

  // Scratch vectors to prevent GC in render loop
  private readonly _vPos = new THREE.Vector3();
  private readonly _vFwd = new THREE.Vector3();
  private readonly _vExh = new THREE.Vector3();

  constructor() {
    this.canvasRoot = document.getElementById('canvas-root')!;
    this.uiRoot = document.getElementById('ui-root')!;
    this.prefs = loadPrefs();

    this.env = createEnvironment(this.canvasRoot);
    this.googleTiles = new GoogleTilesOverlay(this.env.scene);
    this.googleTilesCfg = loadGoogleTilesConfig();
    this.env.setQuality(this.prefs.quality);
    this.env.setAdaptive120Hz?.(this.prefs.adaptive120Hz);
    this.effects = createEffectsManager(this.env.scene);
    this.audio = createEngineAudio();
    this.audio.setMasterVolume(this.prefs.volume);
    this.input = new InputManager();
    this.touchControls = new TouchControls(this.uiRoot);
    this.ffb = new ForceFeedbackManager();
    this.ffb.connectBridge();
    this.ai = new AIRacerManager();
    this.race = new RaceManager();
    this.cam = new CameraController();
    this.cam.setHelmetConfig(this.prefs.helmetCam);
    this.cam.attach(this.canvasRoot);

    this.race.onCountdownTick = (val) => {
      this.audio.playCountdownBeep(val === 0);
    };
    this.race.onLapComplete = (_lapMs, isBest) => {
      if (isBest) this.raceHUD.triggerPersonalBestFlash();
    };

    this.garageUI = new GarageUI(this.uiRoot, {
      onSelectBike: (id) => this.selectBike(id),
      onSelectTrack: (id) => this.selectTrack(id),
      onSelectMode: (mode) => {
        this.prefs.mode = mode;
        this.savePrefs();
        this.audio.playUiClick();
        this.renderGarageUI();
      },
      onSelectTimeOfDay: (tod) => {
        this.prefs.timeOfDay = tod;
        this.savePrefs();
        this.audio.playUiClick();
        this.renderGarageUI();
      },
      onSelectWeather: (weather) => {
        this.prefs.weather = weather;
        this.savePrefs();
        this.audio.playUiClick();
        this.renderGarageUI();
      },
      onSetUnits: (units) => {
        this.prefs.units = units;
        this.savePrefs();
        this.audio.playUiClick();
        this.renderGarageUI();
      },
      onSetQuality: (q) => {
        this.prefs.quality = q;
        this.env.setQuality(q);
        this.savePrefs();
        this.audio.playUiClick();
        this.renderGarageUI();
      },
      onSetAdaptive120Hz: (enabled) => {
        this.prefs.adaptive120Hz = enabled;
        this.env.setAdaptive120Hz?.(enabled);
        this.savePrefs();
        this.audio.playUiClick();
        this.renderGarageUI();
      },
      onSetRider: (rider) => {
        this.prefs.rider = rider;
        this.savePrefs();
        if (this.playerRig) this.playerRig.setRiderDimensions(rider);
      },
      onSetShowroomPreset: (preset: ShowroomPreset) => {
        this.audio.playUiClick();
        this.cam.setShowroomPreset(preset);
      },
      onUpdateCalibration: (partial) => {
        this.input.setCalibration(partial);
        this.renderGarageUI();
      },
      onResetCalibration: () => {
        this.input.resetCalibration();
        this.audio.playUiClick();
        this.renderGarageUI();
      },
      onCalibrateNeutral: () => {
        this.input.calibrateNeutral();
        this.audio.playUiClick();
        this.renderGarageUI();
      },
      onUpdateFfb: (partial) => {
        this.ffb.setConfig(partial);
        if ('enabled' in partial || 'invertForce' in partial) this.renderGarageUI();
      },
      onPairWebHidFfb: async () => {
        await this.ffb.requestWebHidDevice();
        this.renderGarageUI();
      },
      onUpdateHelmetCam: (partial) => {
        this.prefs.helmetCam = { ...this.prefs.helmetCam, ...partial };
        this.cam.setHelmetConfig(this.prefs.helmetCam);
        this.savePrefs();
        if ('mirrorsEnabled' in partial || 'visorRainEnabled' in partial) this.renderGarageUI();
      },
      onUpdateGoogleTiles: (partial) => {
        this.googleTilesCfg = { ...this.googleTilesCfg, ...partial };
        saveGoogleTilesConfig(this.googleTilesCfg);
        if ('enabled' in partial) this.renderGarageUI();
      },
      onUpdateWorkshop: (partial) => {
        this.audio.setWorkshopConfig?.(partial);
        if ('sparkCutLimiter' in partial) this.renderGarageUI();
      },
      onResetWorkshop: () => {
        this.audio.setWorkshopConfig?.({ ...DEFAULT_WORKSHOP });
        this.audio.playUiClick();
        this.renderGarageUI();
      },
      onHoldRev: (active) => {
        this.audio.unlock();
        this.holdingRevBtn = active;
      },
      onLoadAudioClip: async (file, baseRpm) => {
        const buf = await file.arrayBuffer();
        await this.audio.loadCustomAudioClip(this.selectedBike.id, buf, baseRpm);
        this.renderGarageUI();
      },
      onClearAudioClip: () => {
        this.audio.clearCustomAudioClip(this.selectedBike.id);
        this.renderGarageUI();
      },
      onRescanAudioFolder: async () => {
        await this.audio.refreshAudioManifest();
        this.audio.setBike(this.selectedBike);
        this.renderGarageUI();
      },
      hasCustomAudioClip: (bikeId) => this.audio.hasCustomAudioClip(bikeId),
      getAudioSourceLabel: (bikeId) => this.audio.getAudioSourceLabel(bikeId),
      onStartCapture: (target) => {
        this.input.startCapture(target);
        this.renderGarageUI();
      },
      onCancelCapture: () => {
        this.input.cancelCapture();
        this.renderGarageUI();
      },
      getRawPadSummary: () => {
        const snap = this.input.getLiveRawSnapshot();
        if (!snap.allPads.length) return 'No USB wheel/pedals active yet — press any pedal or turn wheel.';
        return snap.allPads
          .map((p) => {
            const axes = p.axes.map((v, i) => `AX${i}:${v >= 0 ? '+' : ''}${v.toFixed(2)}`).join(' ');
            const btns = p.pressedButtons.length ? ` BTN[${p.pressedButtons.join(',')}]` : '';
            return `[${p.index}] ${p.id.slice(0, 34)}\n  ${axes}${btns}`;
          })
          .join('\n');
      },
      onSetVolume: (vol) => {
        this.prefs.volume = vol;
        this.audio.setMasterVolume(vol);
        this.savePrefs();
      },
      onLaunchRide: () => this.startSession(),
      onLookupBike: async (query) => {
        const res = await fetch('/api/bikes/lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        return data;
      },
      onSaveCustomBike: async (draft) => {
        // Save desired bikeId first so even if Vite HMR reloads bikes.generated.ts, it lands straight on the new bike!
        this.prefs.bikeId = draft.id;
        this.savePrefs();
        const res = await fetch('/api/bikes/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bike: draft })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        const saved: BikeSpec = data.bike;
        const idx = BIKES.findIndex((x) => x.id === saved.id);
        if (idx >= 0) BIKES[idx] = saved;
        else BIKES.push(saved);
        BIKE_BY_ID[saved.id] = saved;
        this.selectBike(saved.id);
      },
      onDeleteCustomBike: async (bikeId) => {
        const res = await fetch('/api/bikes/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: bikeId })
        });
        if (!res.ok) return;
        const idx = BIKES.findIndex((x) => x.id === bikeId);
        if (idx >= 0) BIKES.splice(idx, 1);
        delete BIKE_BY_ID[bikeId];
        if (this.prefs.bikeId === bikeId) {
          this.prefs.bikeId = BIKES[0].id;
          this.savePrefs();
        }
        this.buildShowroomBike();
        this.renderGarageUI();
      },
      getPersonalBest: (trackId, bikeId) => this.race.getPersonalBest(trackId, bikeId)
    });

    this.raceHUD = new RaceHUD(this.uiRoot, {
      onResume: () => {
        this.race.togglePause();
        this.canvasRoot.classList.add('racing');
        this.touchControls.setVisible(isMobileTouchDevice());
      },
      onRestart: () => this.startSession(),
      onReturnGarage: () => this.enterGarage(),
      onToggleAssist: (key) => {
        const cal = this.input.getCalibration();
        this.input.setCalibration({ [key]: !cal[key] });
        this.audio.playUiClick();
      }
    });

    // Unlock Web Audio on first user interaction anywhere (including strict iOS Safari touchstart/touchend)
    const unlockOnce = () => {
      this.audio.unlock();
      window.removeEventListener('pointerdown', unlockOnce);
      window.removeEventListener('touchstart', unlockOnce);
      window.removeEventListener('touchend', unlockOnce);
      window.removeEventListener('keydown', unlockOnce);
    };
    window.addEventListener('pointerdown', unlockOnce);
    window.addEventListener('touchstart', unlockOnce, { passive: true });
    window.addEventListener('touchend', unlockOnce, { passive: true });
    window.addEventListener('keydown', unlockOnce);
    window.addEventListener('resize', this.onResize);
    window.addEventListener('beforeunload', this.dispose);

    this.enterGarage();
    void this.audio.refreshAudioManifest().then(() => {
      if (this.screen === 'garage') this.renderGarageUI();
    });
    // Periodically check Engine sounds/ while in Garage so newly downloaded MP3s appear automatically!
    window.setInterval(() => {
      if (this.screen === 'garage') {
        void this.audio.refreshAudioManifest().then((n) => {
          if (n > 0 && this.screen === 'garage') this.renderGarageUI();
        });
      }
    }, 10000);
    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame(this.loop);

    // Expose clean test/debug hook on window
    (window as unknown as Record<string, unknown>).__MOTOFIT_APP__ = {
      selectBike: (id: string) => this.selectBike(id),
      selectTrack: (id: TrackId) => this.selectTrack(id),
      setTimeOfDay: (tod: TimeOfDay) => {
        this.prefs.timeOfDay = tod;
        if (this.screen === 'race') {
          this.env.setTimeOfDay(tod);
          setBikeReflections(tod === 'midnight' ? 0.28 : 0.75, false);
        }
      },
      setWeather: (w: WeatherMode) => {
        this.prefs.weather = w;
        this.env.setWeather?.(w);
      },
      startSession: () => this.startSession(),
      enterGarage: () => this.enterGarage(),
      setCamera: (mode: 'chase' | 'helmet' | 'dynamic' | 'orbit') => {
        this.cam.mode = mode;
      },
      getStats: () => ({
        screen: this.screen,
        bikeCount: BIKES.length,
        selectedBike: this.selectedBike.id,
        track: this.prefs.trackId,
        fps: Math.round(this.fpsSmoothed),
        gpu: this.env.getGpuName(),
        physics: this.physics?.state ?? null,
        telemetry: this.race.telemetry
      })
    };
  }

  private get selectedBike(): BikeSpec {
    return BIKE_BY_ID[this.prefs.bikeId] ?? BIKES[0];
  }

  private savePrefs(): void {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(this.prefs));
    } catch {
      // Ignore quota errors
    }
  }

  private onResize = (): void => {
    this.env.resize(window.innerWidth, window.innerHeight);
  };

  private clearRaceObjects(): void {
    this.googleTiles.disable();
    if (this.activeTrack) {
      this.env.scene.remove(this.activeTrack.group);
      this.activeTrack.dispose();
      this.activeTrack = null;
    }
    for (const r of this.aiRigs) {
      this.env.scene.remove(r.root);
      r.dispose();
    }
    this.aiRigs = [];
    if (this.ghostRig) {
      this.env.scene.remove(this.ghostRig.root);
      this.ghostRig.dispose();
      this.ghostRig = null;
    }
    this.effects.reset();
  }

  private buildShowroomBike(): void {
    if (this.playerRig) {
      this.env.scene.remove(this.playerRig.root);
      this.playerRig.dispose();
      this.playerRig = null;
    }
    const bike = this.selectedBike;
    this.playerRig = buildMotorcycle3D(bike, {
      rider: this.prefs.rider,
      showRider: true
    });
    this.playerRig.root.position.set(0, 0, 0);
    this.playerRig.root.rotation.set(0, 0, 0);
    this.playerRig.setHeadlight(true);
    this.playerRig.setRiderVisible(true);
    this.env.scene.add(this.playerRig.root);
    this.audio.setBike(bike);
  }

  public selectBike(id: string): void {
    if (!BIKE_BY_ID[id]) return;
    this.prefs.bikeId = id;
    this.savePrefs();
    this.audio.playUiClick();
    if (this.screen === 'garage') {
      this.buildShowroomBike();
      this.renderGarageUI();
    }
  }

  public selectTrack(id: TrackId): void {
    const entry = TRACK_CATALOG.find((t) => t.id === id);
    if (!entry) return;
    this.prefs.trackId = id;
    this.prefs.timeOfDay = entry.defaultTimeOfDay;
    if (id === 'neo-tokyo' && this.prefs.weather === 'clear') this.prefs.weather = 'rain';
    else if (id !== 'neo-tokyo' && this.prefs.weather === 'rain') this.prefs.weather = 'clear';
    this.savePrefs();
    this.audio.playUiClick();
    this.renderGarageUI();
  }

  private renderGarageUI(): void {
    this.garageUI.render({
      bikes: BIKES,
      tracks: TRACK_CATALOG,
      selectedBike: this.selectedBike,
      selectedTrackId: this.prefs.trackId,
      mode: this.prefs.mode,
      timeOfDay: this.prefs.timeOfDay,
      weather: this.prefs.weather,
      units: this.prefs.units,
      quality: this.prefs.quality,
      adaptive120Hz: this.prefs.adaptive120Hz,
      rider: this.prefs.rider,
      calibration: this.input.getCalibration(),
      ffbConfig: this.ffb.getConfig(),
      ffbStatus: this.ffb.getStatus(),
      helmetCam: this.prefs.helmetCam,
      workshop: this.audio.getWorkshopConfig?.() ?? { ...DEFAULT_WORKSHOP },
      googleTiles: this.googleTilesCfg,
      volume: this.prefs.volume,
      gpuName: this.env.getGpuName(),
      captureTarget: this.input.getCaptureState()
    });
  }

  public enterGarage(): void {
    this.screen = 'garage';
    this.holdingRevBtn = false;
    this.ffb.stopAll();
    this.audio.setHelmetMuffle?.(false);
    this.audio.setWeatherAudio?.(0, 0);
    if (this.physics) {
      this.audio.update(this.physics.state, this.selectedBike, true, 0.05);
    }
    this.race.returnToGarage();
    this.clearRaceObjects();
    this.physics = null;

    this.env.setShowroomMode(true);
    setBikeEnvMap(null);
    setBikeReflections(0.95, true);
    this.buildShowroomBike();
    this.cam.setShowroomPreset('hero');

    this.canvasRoot.classList.remove('racing');
    this.touchControls.setVisible(false);
    this.raceHUD.setVisible(false);
    this.garageUI.setVisible(true);
    this.renderGarageUI();
  }

  public startSession(): void {
    this.audio.unlock();
    this.audio.playUiClick();

    this.screen = 'race';
    this.garageUI.setVisible(false);
    this.raceHUD.setVisible(true);
    this.touchControls.setVisible(isMobileTouchDevice());
    this.canvasRoot.classList.add('racing');

    this.clearRaceObjects();

    const bike = this.selectedBike;
    const tod = this.prefs.timeOfDay;
    this.headlightOn = tod === 'midnight' || tod === 'golden';

    // Build 3D track & environment
    this.env.setShowroomMode(false);
    this.env.setTimeOfDay(tod);
    this.env.setWeather?.(this.prefs.weather);
    setBikeReflections(tod === 'midnight' ? 0.42 : 0.85, false);
    setBikeEnvMap(this.env.getEnvMap?.() ?? null, tod === 'midnight' ? 0.65 : 0.92);

    this.activeTrack = buildTrack(this.prefs.trackId);
    this.activeTrack.setWetness?.(this.env.getWetness?.() ?? 0, this.env.getEnvMap?.() ?? null);
    this.env.scene.add(this.activeTrack.group);
    this.raceHUD.setTrack(this.activeTrack);

    // Optional live Google Photorealistic 3D Tiles overlay on real-world GPS tracks (e.g. CA-84)
    if (this.activeTrack.geoOrigin && this.googleTilesCfg.enabled && this.googleTilesCfg.apiKey.trim()) {
      this.googleTiles.enable(
        this.googleTilesCfg.apiKey.trim(),
        this.activeTrack.geoOrigin,
        this.env.camera,
        this.env.renderer
      );
      this.googleTiles.setVerticalOffset(this.googleTilesCfg.heightOffsetM);
      this.activeTrack.setProceduralSceneryVisible?.(false);
    } else {
      this.googleTiles.disable();
      this.activeTrack.setProceduralSceneryVisible?.(true);
    }

    // Ensure player bike rig exists cleanly for racing
    this.buildShowroomBike();
    this.playerRig!.setHeadlight(this.headlightOn);

    // Physics setup (P6 grid slot in race mode, start line in time-attack/free-ride)
    this.physics = new MotorcyclePhysics(bike, this.activeTrack);
    const startS = this.activeTrack.isPointToPoint ? 30 : this.prefs.mode === 'race' ? -27 : 0;
    const startLat = this.prefs.mode === 'race' ? 1.8 : 0;
    this.physics.resetOnTrack(bike, this.activeTrack, startS, startLat);
    this.prevGear = this.physics.state.gear;

    // AI grid setup
    const aiCount = this.prefs.mode === 'race' ? 7 : this.prefs.mode === 'free-ride' ? 4 : 0;
    const aiRacers = this.ai.setupGrid(this.activeTrack, bike, BIKES, aiCount, this.prefs.mode);
    for (const r of aiRacers) {
      const rig = buildMotorcycle3D(r.bike, { isAI: true, showRider: true });
      rig.setHeadlight(this.headlightOn);
      rig.root.position.set(r.x, r.y, r.z);
      rig.root.rotation.y = r.heading;
      this.env.scene.add(rig.root);
      this.aiRigs.push(rig);
    }

    // Start RaceManager
    this.race.start(this.prefs.mode, this.activeTrack, bike, aiRacers, this.physics.state.trackS);

    // Ghost bike for Time Attack if a PB ghost exists
    if (this.prefs.mode === 'time-attack' && this.race.getGhostSample(0)) {
      this.ghostRig = buildMotorcycle3D(bike, {
        isGhost: true,
        ghostColor: 'cyan',
        isAI: true,
        showRider: true
      });
      this.ghostRig.root.visible = false;
      this.env.scene.add(this.ghostRig.root);
    }

    this.cam.mode = 'chase';
    this.cam.resetRaceCamera();
    this.accumulator = 0;

    // Position player rig immediately for first frame
    const st = this.physics.state;
    this.playerRig!.root.position.set(st.x, st.y, st.z);
    this.playerRig!.root.rotation.y = st.heading;
  }

  private loop = (now: number): void => {
    this.rafId = requestAnimationFrame(this.loop);
    const rawDt = (now - this.lastTime) / 1000;
    this.lastTime = now;
    const dt = Math.min(Math.max(rawDt, 0.0005), 0.05);

    const instFps = 1 / Math.max(rawDt, 0.001);
    this.fpsSmoothed = this.fpsSmoothed * 0.92 + instFps * 0.08;

    const speedForInput = this.physics ? this.physics.state.speedMs : 0;
    this.input.setTouchSnapshot(this.touchControls.consumeSnapshot());
    const input = this.input.poll(dt, speedForInput);
    const cal = this.input.getCalibration();

    if (this.screen === 'garage') {
      this.tickGarage(input, cal, dt, now);
    } else {
      this.tickRace(input, cal, dt);
    }

    this.env.render();
  };

  private tickGarage(
    input: ReturnType<InputManager['poll']>,
    cal: ReturnType<InputManager['getCalibration']>,
    dt: number,
    now: number
  ): void {
    // Re-render hardware tab if capture just completed
    const cap = this.input.getCaptureState();
    if (cap !== this.lastCaptureState) {
      this.lastCaptureState = cap;
      this.renderGarageUI();
    }

    this.garageUI.updateLiveHardware(input, cal, this.ffb.getStatus());
    this.ffb.update(null, this.selectedBike, false, dt);

    const bike = this.selectedBike;
    const revInput = Math.max(input.throttle, this.holdingRevBtn ? 0.92 : 0);
    const idleRpm = bike.perf.isElectric ? 0 : bike.perf.idleRpm;
    const targetRev = idleRpm + revInput * (bike.perf.redlineRpm * 0.94 - idleRpm);
    const revRate = revInput > 0.05 ? 9.5 : 4.2;
    this.garageRevRpm += (targetRev - this.garageRevRpm) * (1 - Math.exp(-dt * revRate));

    if (this.playerRig) {
      this.playerRig.update(
        {
          speedMs: 0,
          rpm: this.garageRevRpm,
          redlineRpm: bike.perf.redlineRpm,
          gear: 1,
          isElectric: bike.perf.isElectric,
          wheelSpinRad: 0,
          steerVisualAngle: input.steer * 0.25,
          leanAngle: Math.sin(now * 0.0007) * 0.012,
          pitch: 0,
          frontCompression: 0.14,
          rearCompression: 0.16,
          braking: input.brake,
          throttle: revInput,
          clutch: input.clutch,
          exhaustTemp: this.audio.getExhaustTemp?.() ?? 0,
          tuckAmount: 0,
          riderHangOff: 0,
          scrapingPeg: false,
          headlightOn: true
        },
        dt
      );
    }

    this.cam.updateShowroom(this.env.camera, dt);
    this._vPos.set(0, 0, 0);
    this.env.update(this._vPos, 0, dt);

    // Live engine audition in Garage whenever you hold REV, press Gas Pedal, or W!
    this.garageAudioState.rpm = this.garageRevRpm;
    this.garageAudioState.throttleApplied = revInput;
    this.garageAudioState.brakeApplied = input.brake;
    this.garageAudioState.speedMs = bike.perf.isElectric ? revInput * 28 : 0;
    this.audio.update(this.garageAudioState, bike, true, dt);
  }

  private tickRace(
    input: ReturnType<InputManager['poll']>,
    cal: ReturnType<InputManager['getCalibration']>,
    dt: number
  ): void {
    if (!this.activeTrack || !this.physics || !this.playerRig) return;
    const bike = this.selectedBike;

    // Handle edge-triggered controls
    if (input.pausePressed && (this.race.telemetry.state === 'racing' || this.race.telemetry.state === 'countdown' || this.race.telemetry.state === 'paused')) {
      this.race.togglePause();
      const paused = this.race.telemetry.state === 'paused';
      this.canvasRoot.classList.toggle('racing', !paused);
      this.touchControls.setVisible(!paused && isMobileTouchDevice());
    }

    if (input.cameraPressed && this.race.telemetry.state !== 'paused') {
      this.cam.cycleRaceCamera();
      this.audio.playUiClick();
    }

    if (input.headlightPressed) {
      this.headlightOn = !this.headlightOn;
      this.playerRig.setHeadlight(this.headlightOn);
      this.audio.playUiClick();
    }

    if (input.respawnPressed && this.race.telemetry.state === 'racing') {
      this.physics.respawnAtCurrentS(this.activeTrack);
    }

    const paused = this.race.telemetry.state === 'paused';
    const racing = this.race.telemetry.state === 'racing';
    const countdown = this.race.telemetry.state === 'countdown';
    const finished = this.race.telemetry.state === 'finished';
    const wetness = this.env.getWetness?.() ?? 0;
    const rainIntensity = this.env.getRainIntensity?.() ?? 0;

    if (!paused) {
      // Fixed 120Hz physics loop
      this.accumulator += dt;
      const maxSteps = 6;
      let steps = 0;
      let firedExhaustPop = false;

      while (this.accumulator >= FIXED_DT && steps < maxSteps) {
        this.accumulator -= FIXED_DT;
        steps++;

        if (racing) {
          const st = this.physics.step(
            {
              bike,
              input,
              track: this.activeTrack,
              aiPositions: this.ai.getPositionsForDrafting(),
              dt: FIXED_DT,
              surfaceWetness: wetness
            },
            cal
          );
          if (st.decelPopTrigger) firedExhaustPop = true;
          if (st.gear !== this.prevGear) {
            this.prevGear = st.gear;
            this.audio.playShiftClick();
          }
          // 120Hz Logitech G920 Physics-Driven Force Feedback!
          this.ffb.update(st, bike, true, FIXED_DT);
        } else if (countdown) {
          // Hold on grid, allow revving the motor dramatically!
          const st = this.physics.state;
          const targetRpm = bike.perf.isElectric
            ? input.throttle * bike.perf.redlineRpm * 0.25
            : bike.perf.idleRpm + input.throttle * (bike.perf.redlineRpm * 0.72 - bike.perf.idleRpm);
          st.rpm += (targetRpm - st.rpm) * (1 - Math.exp(-FIXED_DT * 14));
          st.throttleApplied = input.throttle;
          st.brakeApplied = input.brake;
          this.ffb.update(st, bike, false, FIXED_DT);
        } else if (finished) {
          // Gentle coast-down after checkered flag
          const coastInput = { ...input, throttle: 0, brake: 0.35, steer: 0 };
          this.physics.step(
            {
              bike,
              input: coastInput,
              track: this.activeTrack,
              aiPositions: [],
              dt: FIXED_DT,
              surfaceWetness: wetness
            },
            cal
          );
          this.ffb.update(this.physics.state, bike, false, FIXED_DT);
        }

        // Advance AI & Race telemetry
        this.ai.update(
          this.activeTrack,
          this.physics.state,
          this.race.playerProgress,
          this.prefs.mode,
          racing || finished,
          FIXED_DT,
          wetness
        );
        this.race.update(FIXED_DT, this.physics.state, this.ai.racers);
      }

      if (firedExhaustPop && !bike.perf.isElectric) {
        this.playerRig.exhaustTipWorldPos(this._vExh);
        this._vFwd.set(Math.sin(this.physics.state.heading), 0, Math.cos(this.physics.state.heading));
        this.effects.triggerExhaustPop(this._vExh, this._vFwd);
      }
    } else {
      this.ffb.update(null, bike, false, dt);
    }

    const st = this.physics.state;

    // Sync player 3D rig (including live levers, throttle twist, and glowing exhaust headers!)
    this.playerRig.root.position.set(st.x, st.y, st.z);
    this.playerRig.root.rotation.y = st.heading;
    this.playerRig.update(
      {
        speedMs: st.speedMs,
        rpm: st.rpm,
        redlineRpm: bike.perf.redlineRpm,
        gear: st.gear,
        isElectric: bike.perf.isElectric,
        wheelSpinRad: st.wheelSpinRad,
        steerVisualAngle: st.steerVisualAngle,
        leanAngle: st.leanAngle,
        pitch: st.pitch,
        frontCompression: st.frontCompression,
        rearCompression: st.rearCompression,
        braking: st.brakeApplied,
        throttle: st.throttleApplied,
        clutch: input.clutch,
        exhaustTemp: this.audio.getExhaustTemp?.() ?? 0,
        tuckAmount: st.tuckAmount,
        riderHangOff: st.riderHangOff,
        scrapingPeg: st.scrapingPeg,
        headlightOn: this.headlightOn
      },
      paused ? 0 : dt
    );

    // Sync AI 3D rigs
    for (let i = 0; i < this.ai.racers.length; i++) {
      const r = this.ai.racers[i];
      const rig = this.aiRigs[i];
      if (!rig) continue;
      rig.root.position.set(r.x, r.y, r.z);
      rig.root.rotation.y = r.heading;
      rig.update(
        {
          speedMs: r.speedMs,
          rpm: r.bike.perf.idleRpm + Math.min(1, r.speedMs / 65) * (r.bike.perf.redlineRpm * 0.7),
          redlineRpm: r.bike.perf.redlineRpm,
          gear: Math.max(1, Math.min(6, Math.ceil(r.speedMs / 11))),
          isElectric: r.bike.perf.isElectric,
          wheelSpinRad: r.wheelSpinRad,
          steerVisualAngle: r.leanAngle * 0.14,
          leanAngle: r.leanAngle,
          pitch: r.pitch,
          frontCompression: 0.18,
          rearCompression: 0.2,
          braking: 0,
          throttle: r.speedMs > 1 ? 0.7 : 0,
          tuckAmount: Math.min(1, Math.max(0, (r.speedMs - 30) / 30)),
          riderHangOff: Math.max(-1, Math.min(1, r.leanAngle / 0.85)),
          scrapingPeg: false,
          headlightOn: this.headlightOn
        },
        paused ? 0 : dt
      );
    }

    // Sync Ghost bike in Time Attack
    const ghostSample =
      this.prefs.mode === 'time-attack' && racing
        ? this.race.getGhostSample(this.race.telemetry.currentLapMs)
        : null;
    if (this.ghostRig) {
      if (ghostSample) {
        this.ghostRig.root.visible = true;
        this.ghostRig.root.position.set(ghostSample.x, ghostSample.y, ghostSample.z);
        this.ghostRig.root.rotation.y = ghostSample.heading;
        this.ghostRig.update(
          {
            speedMs: 35,
            rpm: 7000,
            redlineRpm: bike.perf.redlineRpm,
            gear: 3,
            isElectric: bike.perf.isElectric,
            wheelSpinRad: performance.now() * 0.04,
            steerVisualAngle: 0,
            leanAngle: ghostSample.leanAngle,
            pitch: ghostSample.pitch,
            frontCompression: 0.18,
            rearCompression: 0.2,
            braking: 0,
            throttle: 0.7,
            tuckAmount: 0.4,
            riderHangOff: ghostSample.leanAngle * 0.8,
            scrapingPeg: false,
            headlightOn: false
          },
          paused ? 0 : dt
        );
      } else {
        this.ghostRig.root.visible = false;
      }
    }

    // Camera (with track apex look-ahead!), World IBL, Wet Road, Live Rearview Mirrors, FX, Audio, HUD
    const inHelmet = this.cam.mode === 'helmet';
    this.cam.updateRace(this.env.camera, st, this.playerRig, input.lookBack, paused ? 0 : dt, this.activeTrack);
    this.googleTiles.update(this.env.camera, this.env.renderer);
    this._vPos.set(st.x, st.y, st.z);
    this.env.update(this._vPos, st.speedMs, paused ? 0 : dt);

    const worldEnv = this.env.getEnvMap?.() ?? null;
    setBikeEnvMap(worldEnv, this.prefs.timeOfDay === 'midnight' ? 0.65 : 0.92);
    this.activeTrack.setWetness?.(wetness, worldEnv);

    if (!paused) {
      this.effects.update(st, bike, this.playerRig, this.prefs.timeOfDay, dt, {
        wetness,
        rainIntensity,
        helmetCam: inHelmet,
        visorRainEnabled: this.cam.helmetConfig.visorRainEnabled,
        isDirt: Boolean(this.activeTrack.isDirt)
      } as { wetness: number; rainIntensity: number; helmetCam: boolean; visorRainEnabled: boolean });
    }

    this.audio.setHelmetMuffle?.(inHelmet);
    this.audio.setWeatherAudio?.(wetness, rainIntensity);
    this.audio.update(st, bike, paused, dt);

    // 30Hz Live Rearview Mirrors (renders only when in Helmet Cam + mirrors enabled!)
    this.playerRig.updateMirrors?.(this.env.renderer, this.env.scene, inHelmet && this.cam.helmetConfig.mirrorsEnabled);

    this.raceHUD.update(
      st,
      bike,
      input,
      cal,
      this.race.telemetry,
      this.ai.racers,
      ghostSample,
      this.cam.mode,
      this.prefs.units,
      this.fpsSmoothed,
      dt
    );
  }

  private dispose = (): void => {
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResize);
    this.cam.detach();
    this.clearRaceObjects();
    if (this.playerRig) {
      this.playerRig.dispose();
      this.playerRig = null;
    }
    this.ffb.dispose();
    this.effects.dispose();
    this.audio.dispose();
    this.input.dispose();
    this.garageUI.dispose();
    this.raceHUD.dispose();
    this.env.dispose();
    disposeSharedBikeTextures();
  };
}

new MotoFitApexApp();
