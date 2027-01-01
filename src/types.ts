export type BikeClass =
  | 'sport'
  | 'cafe'
  | 'scrambler'
  | 'naked'
  | 'cruiser'
  | 'electric'
  | 'supermoto';

export type EngineType =
  | 'single'
  | 'two-stroke'
  | 'parallel-twin'
  | 'v-twin'
  | 'l-twin'
  | 'transverse-v-twin'
  | 'boxer'
  | 'triple'
  | 'v4'
  | 'inline-four'
  | 'crossplane-i4'
  | 'electric';

export type WindProtection = 'none' | 'small' | 'fairing';
export type ConfidenceLevel = 'direct' | 'proxy' | 'derived';
export type BikeTier = 'STREET' | 'SPORT' | 'APEX';

export interface BikePerf {
  engineType: EngineType;
  isElectric: boolean;
  cc: number;
  hp: number;
  nm: number;
  effectiveNm: number;
  redlineRpm: number;
  idleRpm: number;
  peakHpRpm: number;
  peakNmRpm: number;
  gears: number;
  cdA: number;
  maxLeanDeg: number;
  topSpeedKmh: number;
  pwrToWeight: number;
  agility: number;
  braking: number;
  tier: BikeTier;
}

export interface BikeSpec {
  id: string;
  name: string;
  make: string;
  yr: string;
  cls: BikeClass;
  conf: ConfidenceLevel;
  note: string;
  seat: number;       // mm
  kg: number;         // wet weight kg
  hp: number | null;  // published hp (null if unpublished)
  nm: number | null;  // published Nm (null if unpublished)
  eng: string;
  sf: number;         // front suspension travel mm
  sr: number;         // rear suspension travel mm
  wind: WindProtection;
  wb: number;         // wheelbase mm
  hue: string;        // signature hex color
  unv: string[];      // unverified fields
  src: string;
  ang: [number, number, number]; // [torsoLean, hipAngle, kneeAngle] at 6'0" / 32" inseam
  perf: BikePerf;
  custom?: boolean;
}

export interface RiderDimensions {
  h: number;       // height in cm (default 182.88 = 6'0")
  inseam: number;  // inseam in cm (default 81.28 = 32")
  arm: number;     // arm straightness % (default 80)
}

export interface Vec2 {
  x: number;
  y: number;
}

export interface RiderPose2D {
  hip: Vec2;
  sh: Vec2;
  elbow: Vec2;
  wrist: Vec2;
  knee: Vec2;
  ankle: Vec2;
  toe: Vec2;
  head: Vec2;
  peg: Vec2;
  grip: Vec2;
  lean: number;
  reachPct: number;
  hipAngle: number;
  kneeAngle: number;
  elbowAngle: number;
  ground: 'flat' | 'ball' | 'toe' | 'none';
}

export interface ComfortAssessment {
  pose: RiderPose2D;
  score: number;
  band: 'Comfortable' | 'Manageable' | 'Compromised' | 'Uncomfortable';
  bandColor: string;
  sentence: string;
  reasons: string[];
  works: string[];
  suggestion: string;
}

export type TrackId = 'pacific-canyon' | 'alpenpass-gp' | 'neo-tokyo' | 'redwood-mx' | 'ca-84';
export type TimeOfDay = 'golden' | 'morning' | 'midnight';
export type WeatherMode = 'clear' | 'damp' | 'rain' | 'storm' | 'dynamic';
export type GameMode = 'race' | 'time-attack' | 'free-ride';
export type CameraMode = 'chase' | 'helmet' | 'dynamic' | 'orbit';
export type QualityPreset = 'ultra' | 'high' | 'performance';
export type UnitSystem = 'imperial' | 'metric';

export interface FfbConfig {
  enabled: boolean;
  strength: number;        // 0..1 overall torque scale
  roadFeel: number;        // 0..1 curb + road grain
  damper: number;          // 0..1 steering damping
  maxTorqueClamp: number;  // 0.2..1.0 safety clamp
  invertForce: boolean;
}

export interface FfbStatus {
  mode: 'none' | 'bridge' | 'webhid';
  connected: boolean;
  deviceName: string;
  lastTorque: number;      // -1..1
  lastError: string;
}

export interface HelmetCamConfig {
  lookToApex: number;      // 0..1 curvature apex anticipation
  horizonLock: number;     // 0..1 horizon stabilization (0 = locked to bike, 1 = level)
  fovOffset: number;       // -8..+14 deg
  mirrorsEnabled: boolean;
  visorRainEnabled: boolean;
}

export interface EngineWorkshopConfig {
  headerLengthScale: number; // 0.65..1.45
  mufflerOpen: number;       // 0.15..1.0 (0.15 = quiet stock, 1.0 = straight pipe)
  camOverlap: number;        // 0.5..1.6
  fuelMixture: number;       // 0.8..1.25 (lean -> rich)
  overrunFuel: number;       // 0..1 (lift-off pops & burble)
  sparkCutLimiter: boolean;  // true = spark cut (pops in hot exhaust), false = fuel cut
}

export interface TrackPointSample {
  x: number;
  y: number;
  z: number;
  tx: number; // unit forward tangent
  ty: number;
  tz: number;
  rx: number; // unit right vector (lateral)
  ry: number;
  rz: number;
  nx: number; // unit up normal (includes banking)
  ny: number;
  nz: number;
  bankRad: number;
  roadWidth: number;
  curvature: number;
  s: number; // arc length from start in meters
}

export interface TrackQueryResult {
  s: number;             // meters along track [0, totalLength)
  t: number;             // normalized [0, 1)
  lateralOffset: number; // signed meters right of centerline
  sample: TrackPointSample;
  surface: 'asphalt' | 'curb' | 'shoulder' | 'offtrack';
  distFromCenter: number;
}

export interface ControlInputState {
  steer: number;          // -1 (left) to +1 (right)
  throttle: number;       // 0 to 1
  brake: number;          // 0 to 1
  rearBrake: number;      // 0 to 1 (also clutch-kick/rear)
  clutch: number;         // 0 to 1
  tuck: boolean;
  wheeliePull: boolean;
  shiftUpPressed: boolean;
  shiftDownPressed: boolean;
  cameraPressed: boolean;
  respawnPressed: boolean;
  headlightPressed: boolean;
  pausePressed: boolean;
  lookBack: boolean;
  // Hardware status
  activeDevice: 'g920' | 'wheel' | 'gamepad' | 'keyboard';
  deviceName: string;
  rawWheelAngleDeg: number;
  connectedGamepadCount: number;
}

export interface InputCalibration {
  steeringLockDeg: number;   // default 180 (90 deg left/right on G920)
  steeringDeadzone: number;  // default 0.02
  steeringGamma: number;     // default 1.15
  invertSteer: boolean;
  invertThrottle: boolean;
  invertBrake: boolean;
  invertClutch: boolean;
  throttleAxis: number;      // auto-detected for G920
  brakeAxis: number;
  clutchAxis: number;
  steerAxis: number;
  steerPadId?: string;
  throttlePadId?: string;
  brakePadId?: string;
  clutchPadId?: string;
  throttleDir?: number;      // -1 (goes negative when pressed), +1 (goes positive), 0 (auto)
  brakeDir?: number;
  clutchDir?: number;
  throttleRest?: number;
  brakeRest?: number;
  clutchRest?: number;
  shiftUpButton: number;
  shiftDownButton: number;
  cameraButton: number;
  respawnButton: number;
  autoShift: boolean;
  absEnabled: boolean;
  tcEnabled: boolean;
  wheelieControl: boolean;
}

export interface BikePhysicsState {
  // World position & orientation
  x: number;
  y: number;
  z: number;
  heading: number;          // radians yaw
  pitch: number;            // radians (positive = wheelie nose up)
  leanAngle: number;        // radians (positive = lean right, negative = lean left)
  steerVisualAngle: number; // handlebar visual angle radians

  // Velocities
  vx: number;
  vy: number;
  vz: number;
  speedMs: number;
  speedKmh: number;
  speedMph: number;

  // Drivetrain
  rpm: number;
  gear: number;             // 1..6 (or 1 for electric)
  throttleApplied: number;  // after TC
  brakeApplied: number;     // after ABS
  tcActive: boolean;
  absActive: boolean;
  shiftCutTimer: number;
  decelPopTrigger: boolean;

  // Suspension & Tire Dynamics
  frontCompression: number; // 0..1 of sf
  rearCompression: number;  // 0..1 of sr
  wheelSpinRad: number;
  rearSlip: number;         // 0..1
  frontSlip: number;        // 0..1
  wheelieAngle: number;     // radians
  scrapingPeg: boolean;
  airborne: boolean;
  tuckAmount: number;       // 0..1
  riderHangOff: number;     // -1..1

  // Track Progress
  trackS: number;
  lateralOffset: number;
  surface: 'asphalt' | 'curb' | 'shoulder' | 'offtrack';
  onCurb: boolean;
  wrongWay: boolean;
  draftingFactor: number;   // 0..1 slipstream boost

  // Telemetry stats
  maxLeanLeftDeg: number;
  maxLeanRightDeg: number;
  topSpeedReachedKmh: number;

  // Force-feedback & wet-grip telemetry (120Hz)
  frontTireLoad?: number;          // 0..2 normalized vertical load on front tire
  frontAligningTorque?: number;    // -1..1 normalized self-aligning torque (positive = pull right)
  frontTouchdownImpulse?: number;  // 0..1 wheelie landing impact impulse
  surfaceWetness?: number;         // 0..1 active road wetness
}

export interface AIRacerState {
  id: string;
  name: string;
  bike: BikeSpec;
  x: number;
  y: number;
  z: number;
  heading: number;
  leanAngle: number;
  pitch: number;
  speedMs: number;
  wheelSpinRad: number;
  trackS: number;
  lateralOffset: number;
  lap: number;
  totalProgress: number;
  finished: boolean;
  finishTimeMs: number | null;
}

export interface GhostSample {
  tMs: number;
  x: number;
  y: number;
  z: number;
  heading: number;
  leanAngle: number;
  pitch: number;
}

export interface RaceTelemetry {
  mode: GameMode;
  trackId: TrackId;
  state: 'garage' | 'countdown' | 'racing' | 'paused' | 'finished';
  countdownVal: number; // 3, 2, 1, 0
  lap: number;
  totalLaps: number;
  position: number;
  totalRacers: number;
  raceTimeMs: number;
  currentLapMs: number;
  bestLapMs: number | null;
  lastLapMs: number | null;
  sectorDeltaMs: number | null;
  personalBestMs: number | null;
  newRecord: boolean;
  standings: Array<{
    id: string;
    name: string;
    bikeName: string;
    isPlayer: boolean;
    position: number;
    gapSeconds: number;
    bestLapMs: number | null;
    finished: boolean;
  }>;
}
