export function isMobileTouchDevice(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  return (navigator.maxTouchPoints > 0 && window.matchMedia('(pointer: coarse)').matches)
    || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

export interface TouchInputSnapshot {
  active: boolean;
  steer: number;
  throttle: number;
  brake: number;
  tuck: boolean;
  cameraPressed: boolean;
  respawnPressed: boolean;
  pausePressed: boolean;
}

type TouchAction = 'cameraPressed' | 'respawnPressed' | 'pausePressed';

const signedUnit = (value: number) => Math.max(-1, Math.min(1, value));

export class TouchControls {
  private readonly overlay: HTMLDivElement;
  private readonly steeringPad: HTMLDivElement;
  private readonly leftButton: HTMLButtonElement;
  private readonly rightButton: HTMLButtonElement;
  private readonly gasButton: HTMLButtonElement;
  private readonly brakeButton: HTMLButtonElement;
  private readonly tuckButton: HTMLButtonElement;
  private readonly tiltButton: HTMLButtonElement;
  private readonly rotateHint: HTMLButtonElement;
  private readonly listeners = new AbortController();
  private readonly steeringPointers = new Map<number, number>();
  private readonly gasPointers = new Set<number>();
  private readonly brakePointers = new Set<number>();
  private readonly actions = new Set<TouchAction>();
  private steer = 0;
  private tuck = false;
  private tiltEnabled = false;
  private tiltPermissionPending = false;
  private tiltSteer = 0;
  private tiltAngle: number | undefined;
  private lastTiltSample: number | undefined;

  constructor(root: HTMLElement) {
    this.overlay = this.makeDiv('touch-controls');
    this.overlay.setAttribute('role', 'group');
    this.overlay.setAttribute('aria-label', 'Touch race controls');
    const left = this.makeDiv('touch-zone touch-left');
    const right = this.makeDiv('touch-zone touch-right');
    const leftActions = this.makeDiv('touch-actions');
    const rightActions = this.makeDiv('touch-actions');

    this.tiltButton = this.makeButton('touch-pill touch-tilt', 'TILT: OFF', 'Tilt steering');
    this.tiltButton.disabled = typeof DeviceOrientationEvent === 'undefined';
    this.tuckButton = this.makeButton('touch-pill touch-tuck', 'TUCK', 'Tuck');
    const camera = this.makeButton('touch-pill touch-camera', 'CAM', 'Change camera');
    const respawn = this.makeButton('touch-pill touch-respawn', 'RST', 'Respawn');
    const pause = this.makeButton('touch-pill touch-pause', '❚❚', 'Pause');
    leftActions.append(this.tiltButton);
    rightActions.append(this.tuckButton, camera, respawn, pause);

    this.steeringPad = this.makeDiv('touch-steer-pad');
    this.leftButton = this.makeButton('touch-pad touch-steer touch-steer-left', '◀', 'Steer left');
    this.rightButton = this.makeButton('touch-pad touch-steer touch-steer-right', '▶', 'Steer right');
    this.steeringPad.append(this.leftButton, this.rightButton);

    const pedals = this.makeDiv('touch-pedals');
    this.gasButton = this.makeButton('touch-pad touch-gas touch-gas-btn', 'GAS', 'Throttle');
    this.brakeButton = this.makeButton('touch-pad touch-brake touch-brk-btn', 'BRK', 'Brake');
    pedals.append(this.gasButton, this.brakeButton);

    this.rotateHint = this.makeButton('touch-rotate-hint', 'Rotate phone to landscape for best view');
    this.rotateHint.setAttribute('aria-label', 'Rotate phone to landscape for best view. Tap to dismiss.');
    left.append(leftActions, this.steeringPad);
    right.append(rightActions, pedals);
    this.overlay.append(left, right, this.rotateHint);
    this.setVisible(false);
    root.append(this.overlay);

    const options = { signal: this.listeners.signal };
    this.steeringPad.style.touchAction = 'none';
    this.bindPointers(this.steeringPad, this.steeringPointers, (e) => {
      const bounds = this.steeringPad.getBoundingClientRect();
      const position = bounds.width > 0 ? (e.clientX - bounds.left) / bounds.width : 0.5;
      this.steeringPointers.set(e.pointerId, signedUnit((position - 0.5) * 4));
    }, () => this.updateSteer());
    this.bindPedal(this.gasButton, this.gasPointers);
    this.bindPedal(this.brakeButton, this.brakePointers);
    this.tiltButton.addEventListener('click', this.toggleTilt, options);
    this.tuckButton.addEventListener('click', () => {
      this.tuck = !this.tuck;
      this.setToggle(this.tuckButton, this.tuck);
    }, options);
    this.setToggle(this.tiltButton, false);
    camera.addEventListener('click', () => this.actions.add('cameraPressed'), options);
    respawn.addEventListener('click', () => this.actions.add('respawnPressed'), options);
    pause.addEventListener('click', () => this.actions.add('pausePressed'), options);
    this.rotateHint.addEventListener('click', () => { this.rotateHint.hidden = true; }, options);
    window.addEventListener('deviceorientation', this.onDeviceOrientation, options);
    window.addEventListener('blur', this.reset, options);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.reset();
    }, options);
  }

  setVisible(visible: boolean): void {
    this.overlay.hidden = !visible;
    if (!visible) this.reset();
  }

  consumeSnapshot(): TouchInputSnapshot {
    const active = !this.overlay.hidden;
    const snapshot: TouchInputSnapshot = {
      active: active && (this.steeringPointers.size > 0 || this.gasPointers.size > 0
        || this.brakePointers.size > 0 || this.tuck || this.tiltEnabled || this.actions.size > 0),
      steer: active ? (this.steeringPointers.size > 0 ? this.steer : this.tiltSteer) : 0,
      throttle: Number(active && this.gasPointers.size > 0),
      brake: Number(active && this.brakePointers.size > 0),
      tuck: active && this.tuck,
      cameraPressed: active && this.actions.has('cameraPressed'),
      respawnPressed: active && this.actions.has('respawnPressed'),
      pausePressed: active && this.actions.has('pausePressed')
    };
    this.actions.clear();
    return snapshot;
  }

  dispose(): void {
    this.setVisible(false);
    this.listeners.abort();
    this.overlay.remove();
  }

  private makeDiv(className: string): HTMLDivElement {
    const element = document.createElement('div');
    element.className = className;
    return element;
  }

  private makeButton(className: string, label: string, accessibleLabel = label): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = label;
    button.setAttribute('aria-label', accessibleLabel);
    button.style.touchAction = 'none';
    return button;
  }

  private setActive(button: HTMLButtonElement, active: boolean): void {
    button.classList.toggle('active', active);
    button.classList.toggle('is-active', active);
  }

  private setToggle(button: HTMLButtonElement, active: boolean): void {
    this.setActive(button, active);
    button.setAttribute('aria-pressed', String(active));
  }

  private bindPointers(
    element: HTMLElement,
    pointers: Set<number> | Map<number, number>,
    updatePointer: (e: PointerEvent) => void,
    updateControl: () => void
  ): void {
    const options = { signal: this.listeners.signal };
    element.addEventListener('pointerdown', (e) => {
      if (this.overlay.hidden || e.button !== 0) return;
      e.preventDefault();
      element.setPointerCapture(e.pointerId);
      updatePointer(e);
      updateControl();
    }, options);
    element.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      updatePointer(e);
      updateControl();
    }, options);
    const release = (e: PointerEvent) => {
      if (pointers.delete(e.pointerId)) updateControl();
    };
    element.addEventListener('pointerup', release, options);
    element.addEventListener('pointercancel', release, options);
    element.addEventListener('lostpointercapture', release, options);
  }

  private bindPedal(button: HTMLButtonElement, pointers: Set<number>): void {
    this.bindPointers(button, pointers, (e) => pointers.add(e.pointerId), () => {
      this.setActive(button, pointers.size > 0);
    });
  }

  private updateSteer(): void {
    let total = 0;
    for (const value of this.steeringPointers.values()) total += value;
    this.steer = this.steeringPointers.size > 0 ? total / this.steeringPointers.size : 0;
    this.setActive(this.leftButton, this.steer < 0);
    this.setActive(this.rightButton, this.steer > 0);
  }

  private clearPointers(element: HTMLElement, pointers: Set<number> | Map<number, number>): void {
    const ids = [...pointers.keys()];
    pointers.clear();
    for (const id of ids) {
      if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
    }
  }

  private reset = (): void => {
    this.clearPointers(this.steeringPad, this.steeringPointers);
    this.clearPointers(this.gasButton, this.gasPointers);
    this.clearPointers(this.brakeButton, this.brakePointers);
    this.actions.clear();
    this.tuck = false;
    this.resetTilt();
    this.updateSteer();
    this.setActive(this.gasButton, false);
    this.setActive(this.brakeButton, false);
    this.setToggle(this.tuckButton, false);
  };

  private resetTilt(): void {
    this.tiltSteer = 0;
    this.tiltAngle = undefined;
    this.lastTiltSample = undefined;
  }

  private toggleTilt = async (): Promise<void> => {
    if (this.tiltPermissionPending) return;
    if (this.tiltEnabled) {
      this.tiltEnabled = false;
    } else {
      const orientation = DeviceOrientationEvent as typeof DeviceOrientationEvent & {
        requestPermission?: () => Promise<PermissionState>;
      };
      this.tiltPermissionPending = true;
      try {
        if (orientation.requestPermission && await orientation.requestPermission() !== 'granted') return;
        if (this.listeners.signal.aborted) return;
        this.tiltEnabled = true;
      } catch {
        return;
      } finally {
        this.tiltPermissionPending = false;
      }
    }
    this.resetTilt();
    this.tiltButton.textContent = `TILT: ${this.tiltEnabled ? 'ON' : 'OFF'}`;
    this.setToggle(this.tiltButton, this.tiltEnabled);
  };

  private onDeviceOrientation = (e: DeviceOrientationEvent): void => {
    if (!this.tiltEnabled || this.overlay.hidden || document.hidden) return;
    const rotation = window.screen.orientation?.angle ?? window.orientation ?? 0;
    const angle = ((rotation % 360) + 360) % 360;
    if (angle !== this.tiltAngle) {
      this.resetTilt();
      this.tiltAngle = angle;
    }

    const landscape = angle === 90 || angle === 270;
    const raw = landscape ? e.beta : e.gamma;
    if (raw === null || !Number.isFinite(raw)) return;
    // Fold beta at ±90° to keep the lateral tilt continuous through the Euler angle wrap.
    const roll = landscape ? Math.asin(Math.sin(raw * Math.PI / 180)) * 180 / Math.PI : raw;
    const direction = angle === 270 || angle === 180 ? -1 : 1;
    const mag = Math.min(1, Math.max(0, (Math.abs(roll) - 4) / 38));
    const target = direction * Math.sign(roll) * Math.pow(mag, 1.35);
    const elapsed = this.lastTiltSample === undefined ? 16 : Math.max(1, e.timeStamp - this.lastTiltSample);
    this.lastTiltSample = e.timeStamp;
    this.tiltSteer += (target - this.tiltSteer) * (1 - Math.exp(-elapsed / 110));
    if (target === 0 && Math.abs(this.tiltSteer) < 0.001) this.tiltSteer = 0;
  };
}
