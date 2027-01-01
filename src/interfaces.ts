import type * as THREE from 'three';
import type {
  BikePhysicsState,
  BikeSpec,
  ControlInputState,
  EngineWorkshopConfig,
  QualityPreset,
  RiderDimensions,
  TimeOfDay,
  TrackId,
  TrackPointSample,
  TrackQueryResult,
  WeatherMode
} from './types';

export interface BikeVisualUpdate {
  speedMs: number;
  rpm: number;
  redlineRpm: number;
  gear: number;
  isElectric: boolean;
  wheelSpinRad: number;
  steerVisualAngle: number;
  leanAngle: number;
  pitch: number;
  frontCompression: number; // 0..1
  rearCompression: number;  // 0..1
  braking: number;          // 0..1
  throttle: number;         // 0..1
  clutch?: number;          // 0..1 animated clutch lever
  exhaustTemp?: number;     // 0..1 thermal glow on exhaust headers
  tuckAmount: number;       // 0..1
  riderHangOff: number;     // -1..1
  scrapingPeg: boolean;
  headlightOn: boolean;
}

export interface MotorcycleRig {
  root: THREE.Group;
  bikeGroup: THREE.Group;
  helmetCameraAnchor: THREE.Object3D;
  chaseCameraTarget: THREE.Object3D;
  exhaustTipWorldPos(out: THREE.Vector3): THREE.Vector3;
  rearContactWorldPos(out: THREE.Vector3): THREE.Vector3;
  leftPegWorldPos(out: THREE.Vector3): THREE.Vector3;
  rightPegWorldPos(out: THREE.Vector3): THREE.Vector3;
  update(visual: BikeVisualUpdate, dt: number): void;
  updateMirrors?(renderer: THREE.WebGLRenderer, scene: THREE.Scene, enabled: boolean): void;
  setRiderDimensions(rider: RiderDimensions): void;
  setRiderVisible(visible: boolean): void;
  setHeadlight(on: boolean): void;
  dispose(): void;
}

export interface TrackRuntime {
  id: TrackId;
  name: string;
  subtitle: string;
  location: string;
  defaultTimeOfDay: TimeOfDay;
  totalLength: number;
  roadWidth: number;
  isDirt?: boolean;
  isPointToPoint?: boolean;
  geoOrigin?: { lat: number; lon: number; elevM: number };
  group: THREE.Group;
  sampleAtS(s: number): TrackPointSample;
  queryPosition(x: number, z: number, hintS?: number): TrackQueryResult;
  getMinimapPoints(): Array<{ x: number; z: number }>;
  getRecommendedSpeedMs(s: number): number;
  setWetness?(wetness: number, envMap?: THREE.Texture | null): void;
  setProceduralSceneryVisible?(visible: boolean): void;
  dispose(): void;
}

export interface EnvironmentController {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  setTimeOfDay(tod: TimeOfDay): void;
  setWeather?(mode: WeatherMode): void;
  setQuality(preset: QualityPreset): void;
  setAdaptive120Hz?(enabled: boolean): void;
  setShowroomMode(active: boolean): void;
  getWetness?(): number;
  getRainIntensity?(): number;
  getEnvMap?(): THREE.Texture | null;
  getFrameStats?(): { fps: number; frameMs: number; renderScale: number };
  update(playerPos: THREE.Vector3, speedMs: number, dt: number): void;
  render(): void;
  resize(width: number, height: number): void;
  getGpuName(): string;
  dispose(): void;
}

export interface EffectsController {
  update(
    state: BikePhysicsState,
    bike: BikeSpec,
    rig: MotorcycleRig,
    timeOfDay: TimeOfDay,
    dt: number,
    weather?: { wetness: number; rainIntensity: number; helmetCam: boolean; visorRainEnabled: boolean; isDirt?: boolean }
  ): void;
  triggerExhaustPop(worldPos: THREE.Vector3, forwardDir: THREE.Vector3): void;
  reset(): void;
  dispose(): void;
}

export interface AudioController {
  unlock(): void;
  setBike(bike: BikeSpec): void;
  setWorkshopConfig?(cfg: Partial<EngineWorkshopConfig>): void;
  getWorkshopConfig?(): EngineWorkshopConfig;
  getExhaustTemp?(): number;
  setHelmetMuffle?(inHelmet: boolean): void;
  setWeatherAudio?(wetness: number, rainIntensity: number): void;
  setMuted(muted: boolean): void;
  setMasterVolume(vol: number): void;
  update(state: BikePhysicsState, bike: BikeSpec, inGarage: boolean, dt: number): void;
  playUiClick(): void;
  playCountdownBeep(go: boolean): void;
  playShiftClick(): void;
  dispose(): void;
}

export interface PhysicsStepContext {
  bike: BikeSpec;
  input: ControlInputState;
  track: TrackRuntime;
  aiPositions: Array<{ x: number; y: number; z: number; trackS: number; speedMs: number }>;
  dt: number;
  surfaceWetness?: number; // 0..1
}
