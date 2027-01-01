import * as THREE from 'three';
import type { BikePhysicsState, CameraMode, HelmetCamConfig } from '../types';
import type { MotorcycleRig, TrackRuntime } from '../interfaces';
import { TUCK_IN_RATE, TUCK_OUT_RATE } from '../scene/RiderModelBuilder';

export type ShowroomPreset = 'hero' | 'side' | 'cockpit' | 'rear';

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();

/** Furthest the helmet turns away from the direction of travel, radians. */
const MAX_GAZE_YAW = 0.5;
const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export class CameraController {
  public mode: CameraMode = 'chase';
  public helmetConfig: HelmetCamConfig = {
    lookToApex: 0.72,
    horizonLock: 0.65,
    fovOffset: 0,
    mirrorsEnabled: true,
    visorRainEnabled: true
  };

  // Showroom orbit state
  private orbitYaw = 0.62;
  private orbitPitch = 0.20;
  private orbitDist = 3.25;
  private targetOrbitYaw = 0.62;
  private targetOrbitPitch = 0.20;
  private targetOrbitDist = 3.25;
  private showroomTarget = new THREE.Vector3(0, 0.72, 0.05);
  private targetShowroomTarget = new THREE.Vector3(0, 0.72, 0.05);
  private autoRotate = true;
  private idleTimer = 0;

  // Racing smooth camera state
  private camPos = new THREE.Vector3(0, 2, -4);
  private lookAtPos = new THREE.Vector3(0, 1, 5);
  private currentFov = 58;
  private currentRoll = 0;
  private initializedRace = false;

  // Helmet cam head motion
  private helmetActive = false;
  private gazeYaw = 0;    // radians, heading sense (positive = rider's left)
  private gazeSlope = 0;  // vertical gaze, rise / run
  private headG = 0;      // smoothed longitudinal g (+ = accelerating)
  private lastSpeedMs: number | null = null;
  private tuckSmooth = 0; // 0 = sitting up, 1 = chin on the tank

  // Pointer drag state for showroom & orbit cam
  private dragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private canvasEl: HTMLElement | null = null;

  private onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    this.dragging = true;
    this.autoRotate = false;
    this.idleTimer = 0;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.canvasEl?.classList.add('dragging');
  };

  private onPointerMove = (e: PointerEvent) => {
    if (!this.dragging) return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.targetOrbitYaw -= dx * 0.0065;
    this.targetOrbitPitch = THREE.MathUtils.clamp(this.targetOrbitPitch + dy * 0.005, 0.04, 1.12);
    this.idleTimer = 0;
  };

  private onPointerUp = () => {
    this.dragging = false;
    this.canvasEl?.classList.remove('dragging');
  };

  private onWheel = (e: WheelEvent) => {
    this.targetOrbitDist = THREE.MathUtils.clamp(this.targetOrbitDist + e.deltaY * 0.0022, 1.55, 6.2);
    this.idleTimer = 0;
  };

  public attach(canvasEl: HTMLElement): void {
    this.canvasEl = canvasEl;
    canvasEl.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    canvasEl.addEventListener('wheel', this.onWheel, { passive: true });
  }

  public detach(): void {
    if (this.canvasEl) {
      this.canvasEl.removeEventListener('pointerdown', this.onPointerDown);
      this.canvasEl.removeEventListener('wheel', this.onWheel);
    }
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
  }

  public setShowroomPreset(preset: ShowroomPreset): void {
    this.autoRotate = preset === 'hero';
    this.idleTimer = 0;
    switch (preset) {
      case 'hero':
        this.targetOrbitYaw = 0.65;
        this.targetOrbitPitch = 0.19;
        this.targetOrbitDist = 3.25;
        this.targetShowroomTarget.set(0, 0.72, 0.05);
        break;
      case 'side':
        this.targetOrbitYaw = Math.PI * 0.5;
        this.targetOrbitPitch = 0.06;
        this.targetOrbitDist = 3.1;
        this.targetShowroomTarget.set(0, 0.74, 0.05);
        break;
      case 'cockpit':
        this.targetOrbitYaw = Math.PI + 0.16;
        this.targetOrbitPitch = 0.28;
        this.targetOrbitDist = 1.65;
        this.targetShowroomTarget.set(0, 0.96, 0.35);
        break;
      case 'rear':
        this.targetOrbitYaw = -2.65;
        this.targetOrbitPitch = 0.18;
        this.targetOrbitDist = 2.95;
        this.targetShowroomTarget.set(0, 0.7, -0.05);
        break;
    }
  }

  public cycleRaceCamera(): CameraMode {
    const order: CameraMode[] = ['chase', 'helmet', 'dynamic', 'orbit'];
    const next = order[(order.indexOf(this.mode) + 1) % order.length];
    this.mode = next;
    return next;
  }

  public resetRaceCamera(): void {
    this.initializedRace = false;
    this.helmetActive = false;
    this.headG = 0;
    this.lastSpeedMs = null;
    this.tuckSmooth = 0;
  }

  public setHelmetConfig(partial: Partial<HelmetCamConfig>): void {
    const c = this.helmetConfig;
    const num = (v: number | undefined, prev: number, lo: number, hi: number): number =>
      v !== undefined && Number.isFinite(v) ? THREE.MathUtils.clamp(v, lo, hi) : prev;
    this.helmetConfig = {
      lookToApex: num(partial.lookToApex, c.lookToApex, 0, 1),
      horizonLock: num(partial.horizonLock, c.horizonLock, 0, 1),
      fovOffset: num(partial.fovOffset, c.fovOffset, -8, 14),
      mirrorsEnabled: partial.mirrorsEnabled ?? c.mirrorsEnabled,
      visorRainEnabled: partial.visorRainEnabled ?? c.visorRainEnabled
    };
  }

  /** Smoothed longitudinal g-force. Runs in every camera mode so switching to the helmet never jolts. */
  private trackGForce(speedMs: number, dt: number): void {
    if (dt < 1e-4) return; // paused
    const dv = this.lastSpeedMs === null ? 0 : speedMs - this.lastSpeedMs;
    this.lastSpeedMs = speedMs;
    // Respawns and crashes are teleports, not g-force.
    const g = Math.abs(dv) > 6 ? 0 : THREE.MathUtils.clamp(dv / dt / 9.81, -1.3, 1);
    this.headG = THREE.MathUtils.lerp(this.headG, g, 1 - Math.exp(-Math.min(dt, 0.1) * 5.5));
  }

  /** Body inertia of the tuck: a weighty drop behind the screen, a slightly quicker sit-up. Runs in every mode. */
  private trackTuck(tuckAmount: number, dt: number): void {
    const target = THREE.MathUtils.clamp(tuckAmount, 0, 1);
    const rate = target > this.tuckSmooth ? TUCK_IN_RATE : TUCK_OUT_RATE;
    this.tuckSmooth = THREE.MathUtils.lerp(this.tuckSmooth, target, 1 - Math.exp(-dt * rate));
  }

  private updateHelmet(
    camera: THREE.PerspectiveCamera,
    state: BikePhysicsState,
    rig: MotorcycleRig,
    lookBack: boolean,
    dt: number,
    speedRatio: number,
    ultrawideAdjust: number,
    track?: TrackRuntime
  ): void {
    const cfg = this.helmetConfig;
    const tuck = this.tuckSmooth;
    const snap = !this.helmetActive;
    const ease = (rate: number): number => (snap ? 1 : 1 - Math.exp(-dt * rate));
    const eye = rig.helmetCameraAnchor.getWorldPosition(_v1);

    // --- Gaze: through the corner, not at the kerb in front of the wheel -------------------------
    // Leaning alone already turns the head into the bend (this is all there is without track data).
    let yaw = -state.leanAngle * cfg.lookToApex * (track ? 0.14 : 0.5);
    let slope = Math.sin(state.pitch) * 0.37 - 0.003;
    if (track && !lookBack) {
      const ahead = track.sampleAtS(state.trackS + THREE.MathUtils.clamp(state.speedMs * 1.15, 18, 75));
      const dx = ahead.x - state.x;
      const dz = ahead.z - state.z;
      const turn = wrapPi(Math.atan2(dx, dz) - state.heading);
      // Spun round or facing the wrong way: let go of the apex instead of craning backwards.
      const facing = 1 - THREE.MathUtils.smoothstep(Math.abs(turn), 1.1, 1.7);
      // The further the bike is leaned, the harder the rider commits to the exit.
      const commit = 0.7 + 0.3 * Math.min(1, Math.abs(state.leanAngle) / 0.6);
      yaw += turn * facing * commit * cfg.lookToApex;
      const roadSlope = THREE.MathUtils.clamp((ahead.y - state.y) / Math.max(8, Math.hypot(dx, dz)), -0.25, 0.25);
      slope = THREE.MathUtils.lerp(slope, roadSlope, 0.6 * cfg.lookToApex * facing);
    }
    if (lookBack) yaw = 0;
    this.gazeYaw = THREE.MathUtils.lerp(this.gazeYaw, THREE.MathUtils.clamp(yaw, -MAX_GAZE_YAW, MAX_GAZE_YAW), ease(6.5));
    this.gazeSlope = THREE.MathUtils.lerp(this.gazeSlope, slope, ease(10));

    // --- Body: braking throws the head at the screen, acceleration sinks it back -----------------
    const braking = Math.max(0, -this.headG);
    const driving = Math.max(0, this.headG);
    // Tucked, the chest lies on the tank and the chin on the filler cap: far less is left to be thrown about.
    const loose = 1 - 0.7 * tuck;
    const surge = (braking * 0.045 - driving * 0.035) * loose;
    // The anchor already rides down to the gauges; the last centimetre is the helmet settling under the lip.
    const dip = (braking * 0.028 + driving * 0.006) * loose + 0.01 * tuck;
    const nod = (braking * 0.03 - driving * 0.012) * loose;
    const fwdX = Math.sin(state.heading);
    const fwdZ = Math.cos(state.heading);

    // Very subtle high-speed road micro-feel (calm & readable on the cockpit dash, zero harsh jitter)
    const speedGate = Math.min(1, state.speedMs / 10);
    // Behind the bubble the buffeting dies away, leaving only a slow, sub-millimetre rush of air over the shell.
    const buffet = speedGate * (0.00025 + speedRatio * speedRatio * 0.00075) * (1 - 0.65 * tuck);
    const vibe = buffet + (state.onCurb ? 0.0028 : 0) * (1 - 0.35 * tuck);
    const t = performance.now() * 0.022;
    const rush = Math.sin(t * 0.31) * Math.sin(t * 0.083) * 0.0006 * tuck * speedRatio * speedRatio;
    eye.x += fwdX * surge + Math.cos(t * 1.3) * vibe * 0.4;
    eye.y += Math.sin(t * 1.7) * vibe + rush - dip;
    eye.z += fwdZ * surge;

    // --- Horizon: 0 = bolted to the bike, 1 = always level -----------------------------------------
    const horizonLock = Math.min(1, cfg.horizonLock + 0.12 * tuck);
    this.currentRoll = THREE.MathUtils.lerp(this.currentRoll, state.leanAngle * (1 - horizonLock), ease(14));
    // Levelling the view against a leaned bike swings its lower corner towards the tank. A tucked rider cranes
    // the head up out of the screen to look through the bend, which keeps that corner clear.
    const crane = 0.14 * tuck * Math.abs(Math.sin(state.leanAngle - this.currentRoll));
    const sinL = Math.sin(state.leanAngle);
    eye.x -= fwdZ * sinL * crane;
    eye.y += Math.cos(state.leanAngle) * crane;
    eye.z += fwdX * sinL * crane;
    camera.position.copy(eye);

    const sinR = Math.sin(this.currentRoll);
    // Same "up" the bike has when leaned: towards the rider's right for positive lean, whichever way we look.
    camera.up.set(-fwdZ * sinR, Math.cos(this.currentRoll), fwdX * sinR);

    const gaze = state.heading + this.gazeYaw + (lookBack ? Math.PI : 0);
    const reach = 38;
    _v2.set(
      eye.x + Math.sin(gaze) * reach,
      eye.y + ((lookBack ? -this.gazeSlope : this.gazeSlope) - nod) * reach,
      eye.z + Math.cos(gaze) * reach
    );
    camera.lookAt(_v2);

    // Speed tunnel: the world stretches past the screen the faster a tucked rider goes.
    const targetFov = 66 + speedRatio * (16 + 5 * tuck) + ultrawideAdjust + cfg.fovOffset;
    this.currentFov = THREE.MathUtils.lerp(this.currentFov, targetFov, ease(8));
    camera.fov = this.currentFov;
    camera.updateProjectionMatrix();
    this.helmetActive = true;
    this.initializedRace = true;
  }

  public updateShowroom(camera: THREE.PerspectiveCamera, dt: number): void {
    const safeDt = Math.min(dt, 0.05);
    if (!this.dragging) {
      this.idleTimer += safeDt;
      if (this.idleTimer > 4.5) this.autoRotate = true;
      if (this.autoRotate) {
        this.targetOrbitYaw += safeDt * 0.18;
      }
    }

    const alpha = 1 - Math.exp(-safeDt * 7.5);
    this.orbitYaw = THREE.MathUtils.lerp(this.orbitYaw, this.targetOrbitYaw, alpha);
    this.orbitPitch = THREE.MathUtils.lerp(this.orbitPitch, this.targetOrbitPitch, alpha);
    this.orbitDist = THREE.MathUtils.lerp(this.orbitDist, this.targetOrbitDist, alpha);
    this.showroomTarget.lerp(this.targetShowroomTarget, alpha);

    // Wide-aspect-aware FOV so 3440x1440 ultrawide frames the motorcycle heroically
    const aspect = camera.aspect || 16 / 9;
    const idealFov = aspect > 2.0 ? 36 : 42;
    this.currentFov = THREE.MathUtils.lerp(this.currentFov, idealFov, alpha);
    if (Math.abs(camera.fov - this.currentFov) > 0.05) {
      camera.fov = this.currentFov;
      camera.updateProjectionMatrix();
    }

    const cosP = Math.cos(this.orbitPitch);
    const x = this.showroomTarget.x + Math.sin(this.orbitYaw) * cosP * this.orbitDist;
    const y = this.showroomTarget.y + Math.sin(this.orbitPitch) * this.orbitDist;
    const z = this.showroomTarget.z + Math.cos(this.orbitYaw) * cosP * this.orbitDist;

    camera.position.set(x, Math.max(0.2, y), z);
    camera.up.set(0, 1, 0);
    camera.lookAt(this.showroomTarget);
  }

  public updateRace(
    camera: THREE.PerspectiveCamera,
    state: BikePhysicsState,
    rig: MotorcycleRig,
    lookBack: boolean,
    dt: number,
    track?: TrackRuntime
  ): void {
    const safeDt = Math.min(dt, 0.05);
    const speedRatio = THREE.MathUtils.clamp(state.speedKmh / 240, 0, 1);
    const aspect = camera.aspect || 16 / 9;
    const ultrawideAdjust = aspect > 2.0 ? -4 : 0;

    this.trackGForce(state.speedMs, dt);
    this.trackTuck(state.tuckAmount, safeDt);

    // Show/hide rider helmet cleanly in first-person helmet cam
    rig.setRiderVisible(this.mode !== 'helmet');

    const fwdX = Math.sin(state.heading);
    const fwdZ = Math.cos(state.heading);
    const rightX = -Math.cos(state.heading);
    const rightZ = Math.sin(state.heading);
    const dirSign = lookBack ? -1 : 1;

    if (this.mode === 'helmet') {
      this.updateHelmet(camera, state, rig, lookBack, safeDt, speedRatio, ultrawideAdjust, track);
      return;
    }
    if (this.helmetActive) {
      // Cut straight to the outside camera rather than flying out of the helmet.
      this.helmetActive = false;
      this.initializedRace = false;
    }

    if (this.mode === 'orbit') {
      const targetFov = 50 + ultrawideAdjust;
      this.currentFov = THREE.MathUtils.lerp(this.currentFov, targetFov, 1 - Math.exp(-safeDt * 6));
      camera.fov = this.currentFov;
      camera.updateProjectionMatrix();

      const cosP = Math.cos(this.orbitPitch);
      const yaw = state.heading + Math.PI + this.orbitYaw;
      const dist = THREE.MathUtils.clamp(this.orbitDist, 2.4, 7.0);
      _v1.set(
        state.x + Math.sin(yaw) * cosP * dist,
        state.y + 0.85 + Math.sin(this.orbitPitch) * dist,
        state.z + Math.cos(yaw) * cosP * dist
      );
      camera.position.lerp(_v1, this.initializedRace ? 1 - Math.exp(-safeDt * 10) : 1);
      camera.up.set(0, 1, 0);
      camera.lookAt(state.x, state.y + 0.82, state.z);
      this.initializedRace = true;
      return;
    }

    // Chase & Dynamic Low Cinematic cameras
    const isDynamic = this.mode === 'dynamic';
    const distBack = (isDynamic ? 3.25 : 4.15) + speedRatio * (isDynamic ? 0.55 : 0.75);
    const height = (isDynamic ? 1.22 : 1.65) - state.tuckAmount * 0.14;
    const lateralSwing = state.leanAngle * (isDynamic ? 1.35 : 0.85);

    _v1.set(
      state.x - fwdX * distBack * dirSign + rightX * lateralSwing,
      state.y + height,
      state.z - fwdZ * distBack * dirSign + rightZ * lateralSwing
    );

    _v2.set(
      state.x + fwdX * (isDynamic ? 9.5 : 12.0) * dirSign + rightX * state.leanAngle * 2.2,
      state.y + 0.92 + Math.sin(state.pitch) * 1.1,
      state.z + fwdZ * (isDynamic ? 9.5 : 12.0) * dirSign + rightZ * state.leanAngle * 2.2
    );

    if (!this.initializedRace) {
      this.camPos.copy(_v1);
      this.lookAtPos.copy(_v2);
      this.initializedRace = true;
    } else {
      const posSmooth = 1 - Math.exp(-safeDt * (isDynamic ? 11.5 : 9.5));
      const lookSmooth = 1 - Math.exp(-safeDt * 15);
      this.camPos.lerp(_v1, posSmooth);
      this.lookAtPos.lerp(_v2, lookSmooth);
    }

    // Subtle speed & curb feel (reduced for smooth ultrawide readability)
    const shake = (state.onCurb ? 0.008 : 0) + (state.scrapingPeg ? 0.004 : 0) + speedRatio * speedRatio * 0.0022;
    if (shake > 0.0005) {
      const t = performance.now() * 0.032;
      _v3.set(Math.sin(t * 2.1) * shake, Math.cos(t * 2.9) * shake, 0);
    } else {
      _v3.set(0, 0, 0);
    }

    camera.position.copy(this.camPos).add(_v3);

    // Subtle camera Dutch tilt on dynamic cam
    const targetRoll = isDynamic ? state.leanAngle * 0.16 * dirSign : state.leanAngle * 0.05 * dirSign;
    this.currentRoll = THREE.MathUtils.lerp(this.currentRoll, targetRoll, 1 - Math.exp(-safeDt * 10));
    camera.up.set(
      -rightX * Math.sin(this.currentRoll),
      Math.cos(this.currentRoll),
      -rightZ * Math.sin(this.currentRoll)
    );
    camera.lookAt(this.lookAtPos);

    const targetFov = (isDynamic ? 62 : 56) + speedRatio * 18 + ultrawideAdjust;
    this.currentFov = THREE.MathUtils.lerp(this.currentFov, targetFov, 1 - Math.exp(-safeDt * 7));
    if (Math.abs(camera.fov - this.currentFov) > 0.04) {
      camera.fov = this.currentFov;
      camera.updateProjectionMatrix();
    }
  }
}

