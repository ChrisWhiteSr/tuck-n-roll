import type { ControlInputState, InputCalibration } from '../types';
import type { TouchInputSnapshot } from './TouchControls';

const KEY = 'motofit-apex.input.v2';
const defaults: InputCalibration = {
  steeringLockDeg: 180,
  steeringDeadzone: 0.02,
  steeringGamma: 1.15,
  invertSteer: false,
  invertThrottle: false,
  invertBrake: false,
  invertClutch: false,
  steerAxis: 0,
  throttleAxis: 1, // Windows Chrome G920: AX0=wheel, AX1=gas, AX2=brake, AX5=clutch (or AX3 on 4-axis)
  brakeAxis: 2,
  clutchAxis: 5,
  steerPadId: '',
  throttlePadId: '',
  brakePadId: '',
  clutchPadId: '',
  throttleDir: 0,
  brakeDir: 0,
  clutchDir: 0,
  throttleRest: 1,
  brakeRest: 1,
  clutchRest: 1,
  shiftUpButton: 4,
  shiftDownButton: 5,
  cameraButton: 3,
  respawnButton: 1,
  autoShift: true, // Also used on touch devices unless saved calibration overrides it.
  absEnabled: true,
  tcEnabled: true,
  wheelieControl: true
};

type Pedal = 'throttle' | 'brake' | 'clutch';
type Target = Pedal | 'steer' | 'shiftUp' | 'shiftDown' | 'camera' | 'respawn';
type Device = ControlInputState['activeDevice'];

interface PadState {
  id: string;
  index: number;
  kind: Exclude<Device, 'keyboard'>;
  rest: number[];
  restLocked: boolean[];
  lastAxes: number[];
  lastValues: number[];
  buttons: boolean[];
  edges: Set<number>;
}

const driveKeys = new Set(['KeyW', 'ArrowUp', 'KeyS', 'ArrowDown', 'KeyA', 'ArrowLeft', 'KeyD', 'ArrowRight', 'Space']);
const hotKeys = new Set(['ShiftLeft', 'KeyT', 'ControlLeft', 'ControlRight', 'KeyZ', 'KeyE', 'KeyQ', 'KeyC', 'KeyR', 'KeyH', 'KeyB', 'Escape', 'KeyP']);
const priority: Record<Device, number> = { keyboard: 0, gamepad: 1, wheel: 2, g920: 3 };
const clamp = (v: number, min = 0, max = 1) => Math.min(max, Math.max(min, v));
const smooth = (a: number, b: number, rate: number, dt: number) => b + (a - b) * Math.exp(-rate * dt);
const down = (b?: GamepadButton) => !!b && (b.pressed || b.value > 0.5);

function kindOf(id: string): PadState['kind'] {
  if (/g920|g29|g923|046d|c262|c24f|c266|driving force|logitech.*wheel/i.test(id)) return 'g920';
  if (/wheel|pedal|thrustmaster|fanatec|moza|simagic|heusinkveld|t300|t150|csl|simucube/i.test(id)) return 'wheel';
  return 'gamepad';
}

export interface LivePadDebug {
  index: number;
  id: string;
  kind: Exclude<Device, 'keyboard'>;
  axes: number[];
  pressedButtons: number[];
}

export class InputManager {
  private cal: InputCalibration = { ...defaults };
  private bindings = new Set<string>();
  private keys = new Set<string>();
  private pressed = new Set<string>();
  private pads = new Map<number, PadState>();
  private active: Device = 'keyboard';
  private capture: Target | null = null;
  private baseline = new Map<number, number[]>();
  private steer = 0;
  private touchSteerSmoothed = 0;
  private gas = 0;
  private brake = 0;
  private touchSnapshot: TouchInputSnapshot | null = null;

  constructor() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (saved) {
        this.apply(saved);
        if (Array.isArray(saved.bindings)) this.bindings = new Set(saved.bindings);
      }
    } catch { /* Storage is optional. */ }
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onDown);
      window.addEventListener('keyup', this.onUp);
      window.addEventListener('blur', this.clearKeys);
      window.addEventListener('gamepadconnected', this.connect);
      window.addEventListener('gamepaddisconnected', this.disconnect);
    }
    for (const p of this.readPads()) this.register(p);
  }

  private onDown = (e: KeyboardEvent) => {
    if (!driveKeys.has(e.code) && !hotKeys.has(e.code)) return;
    const target = e.target as HTMLElement | null;
    if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? '')) return;
    if (e.metaKey || e.altKey || (e.ctrlKey && !this.keys.has('ControlLeft') && !this.keys.has('ControlRight') && !e.code.startsWith('Control'))) return;
    e.preventDefault();
    if (e.repeat || this.keys.has(e.code)) return;
    this.keys.add(e.code);
    this.pressed.add(e.code);
  };

  private onUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private clearKeys = () => {
    this.keys.clear();
    this.pressed.clear();
    this.steer = this.touchSteerSmoothed = this.gas = this.brake = 0;
    this.touchSnapshot = null;
  };

  private connect = (e: GamepadEvent) => {
    this.register(e.gamepad);
  };

  private disconnect = (e: GamepadEvent) => {
    this.remove(e.gamepad.index);
  };

  private remove(index: number) {
    this.pads.delete(index);
    this.baseline.delete(index);
    if (this.pads.size === 0) this.active = 'keyboard';
  }

  private readPads(): Gamepad[] {
    try {
      return Array.from(navigator.getGamepads()).filter((p): p is Gamepad => !!p && p.connected !== false);
    } catch {
      return [];
    }
  }

  private register(p: Gamepad): PadState {
    const old = this.pads.get(p.index);
    if (old?.id === p.id) return old;
    const kind = kindOf(p.id);
    // Windows DirectInput wheels often boot pedal axes at 0.000 until first physical touch, then snap to +1.0 at rest!
    const rest = [...p.axes];
    const restLocked = p.axes.map((v, i) => i === 0 || Math.abs(v) > 0.5);
    const state: PadState = {
      id: p.id,
      index: p.index,
      kind,
      rest,
      restLocked,
      lastAxes: [...p.axes],
      lastValues: p.buttons.map((b) => b.value),
      buttons: p.buttons.map(down),
      edges: new Set()
    };
    this.pads.set(p.index, state);
    if (this.capture) this.baseline.set(p.index, [...p.axes]);
    if (priority[kind] > priority[this.active]) {
      this.active = kind;
    }
    return state;
  }

  getCalibration(): InputCalibration {
    return { ...this.cal };
  }

  private apply(partial: Partial<InputCalibration>) {
    for (const key of Object.keys(defaults) as (keyof InputCalibration)[]) {
      const value = partial[key];
      if (value === undefined) continue;
      const defVal = defaults[key];
      if (typeof value !== typeof defVal) continue;
      if (typeof value === 'boolean' || typeof value === 'string') {
        Object.assign(this.cal, { [key]: value });
      } else if (typeof value === 'number' && Number.isFinite(value)) {
        const v =
          key === 'steeringLockDeg'
            ? clamp(value, 90, 540)
            : key === 'steeringDeadzone'
            ? clamp(value, 0, 0.4)
            : key === 'steeringGamma'
            ? clamp(value, 0.2, 4)
            : key.endsWith('Rest')
            ? clamp(value, -1, 1)
            : Math.trunc(value);
        if (v !== defVal && (key.endsWith('Axis') || key.endsWith('Button'))) {
          this.bindings.add(key);
        }
        Object.assign(this.cal, { [key]: v });
      }
    }
  }

  private save() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ ...this.cal, bindings: [...this.bindings] }));
    } catch { /* Keep using session calibration. */ }
  }

  setCalibration(partial: Partial<InputCalibration>): void {
    this.apply(partial);
    this.save();
  }

  resetCalibration(): void {
    this.cal = { ...defaults };
    this.bindings.clear();
    this.cancelCapture();
    this.save();
  }

  /** Capture current untouched resting state of all axes across all connected controllers. */
  calibrateNeutral(): void {
    for (const pad of this.readPads()) {
      const st = this.register(pad);
      st.rest = [...pad.axes];
      st.restLocked = pad.axes.map(() => true);
    }
    const throttlePad = this.resolvePad(this.readPads(), 'throttle');
    const brakePad = this.resolvePad(this.readPads(), 'brake');
    const clutchPad = this.resolvePad(this.readPads(), 'clutch');
    const next: Partial<InputCalibration> = {};
    if (throttlePad && this.cal.throttleAxis >= 0 && Number.isFinite(throttlePad.axes[this.cal.throttleAxis])) {
      next.throttleRest = throttlePad.axes[this.cal.throttleAxis];
    }
    if (brakePad && this.cal.brakeAxis >= 0 && Number.isFinite(brakePad.axes[this.cal.brakeAxis])) {
      next.brakeRest = brakePad.axes[this.cal.brakeAxis];
    }
    if (clutchPad && this.cal.clutchAxis >= 0 && Number.isFinite(clutchPad.axes[this.cal.clutchAxis])) {
      next.clutchRest = clutchPad.axes[this.cal.clutchAxis];
    }
    this.setCalibration(next);
  }

  getLiveRawSnapshot(): {
    connected: boolean;
    id: string;
    axes: number[];
    buttons: boolean[];
    activeDevice: Device;
    allPads: LivePadDebug[];
  } {
    const pads = this.readPads();
    const primary = this.findPrimaryWheelOrPad(pads);
    const allPads: LivePadDebug[] = pads.map((p) => ({
      index: p.index,
      id: p.id,
      kind: kindOf(p.id),
      axes: Array.from(p.axes),
      pressedButtons: p.buttons
        .map((b, i) => (down(b) ? i : -1))
        .filter((i) => i >= 0)
    }));
    return {
      connected: pads.length > 0,
      id: primary?.id ?? '',
      axes: primary ? [...primary.axes] : [],
      buttons: primary?.buttons.map(down) ?? [],
      activeDevice: this.active,
      allPads
    };
  }

  startCapture(target: Target): void {
    this.cancelCapture();
    this.capture = target;
    for (const p of this.readPads()) {
      const state = this.register(p);
      state.buttons = p.buttons.map(down);
      this.baseline.set(p.index, [...p.axes]);
    }
  }

  getCaptureState(): string | null {
    return this.capture;
  }

  cancelCapture(): void {
    this.capture = null;
    this.baseline.clear();
  }

  private tryCapture(p: Gamepad, state: PadState): boolean {
    const t = this.capture;
    if (!t) return false;
    const button = state.edges.values().next().value;
    const axisTarget = t === 'steer' || t === 'throttle' || t === 'brake' || t === 'clutch';
    const key = axisTarget ? `${t}Axis` : `${t}Button`;

    if (axisTarget) {
      const base = this.baseline.get(p.index);
      if (!base) return false;
      const threshold = t === 'steer' ? 0.1 : 0.25;
      let bestIdx = -1;
      let bestDelta = threshold;
      for (let i = 0; i < p.axes.length; i++) {
        const d = Math.abs(p.axes[i] - (base[i] ?? 0));
        if (d > bestDelta) {
          bestDelta = d;
          bestIdx = i;
        }
      }

      if (bestIdx >= 0) {
        const restVal = base[bestIdx] ?? 0;
        const dir = p.axes[bestIdx] < restVal ? -1 : 1;
        state.rest[bestIdx] = restVal;
        state.restLocked[bestIdx] = true;
        this.bindings.add(key);

        const patch: Partial<InputCalibration> = {
          [key]: bestIdx,
          [`${t}PadId`]: p.id
        };
        if (t !== 'steer') {
          Object.assign(patch, {
            [`${t}Rest`]: restVal,
            [`${t}Dir`]: dir
          });
        }
        this.setCalibration(patch);
        this.cancelCapture();
        return true;
      }

      // Analog trigger button fallback (negative encoding: -(btn + 1))
      if (button !== undefined && t !== 'steer') {
        this.bindings.add(key);
        this.setCalibration({
          [key]: -button - 1,
          [`${t}PadId`]: p.id
        });
        this.cancelCapture();
        return true;
      }
      return false;
    }

    if (button === undefined) return false;
    this.bindings.add(key);
    this.setCalibration({ [key]: button });
    this.cancelCapture();
    return true;
  }

  private findPrimaryWheelOrPad(pads: Gamepad[]): Gamepad | undefined {
    if (pads.length === 0) return undefined;
    let best = pads[0];
    let bestRank = priority[kindOf(best.id)];
    for (const p of pads) {
      const r = priority[kindOf(p.id)];
      if (r > bestRank) {
        bestRank = r;
        best = p;
      }
    }
    return best;
  }

  /**
   * Resolves which Gamepad owns a given control (supports simultaneous multi-USB wheel + pedals!).
   */
  private resolvePad(pads: Gamepad[], role: 'steer' | Pedal): Gamepad | undefined {
    if (pads.length === 0) return undefined;
    const savedId =
      role === 'steer'
        ? this.cal.steerPadId
        : role === 'throttle'
        ? this.cal.throttlePadId
        : role === 'brake'
        ? this.cal.brakePadId
        : this.cal.clutchPadId;

    if (savedId) {
      const exact = pads.find((p) => p.id === savedId);
      if (exact) return exact;
    }

    // If user has separate USB pedals device alongside a wheel, match pedal roles to it automatically!
    if (role !== 'steer' && pads.length > 1) {
      const pedalDev = pads.find((p) => /pedal|heusinkveld|tlcm|csl.*pedal/i.test(p.id));
      if (pedalDev) return pedalDev;
    }
    if (role === 'steer' && pads.length > 1) {
      const wheelDev = pads.find((p) => /wheel|g920|g29|g923|driving force|t300|moza|fanatec|simucube/i.test(p.id));
      if (wheelDev) return wheelDev;
    }

    return this.findPrimaryWheelOrPad(pads);
  }

  private readPedal(pads: Gamepad[], name: Pedal): number {
    const pad = this.resolvePad(pads, name);
    if (!pad) return 0;
    const state = this.pads.get(pad.index);
    if (!state) return 0;

    const axisKey = `${name}Axis` as const;
    const isBound = this.bindings.has(axisKey);
    const buttonFallback = name === 'throttle' ? 7 : 6;
    let axis = this.cal[axisKey];

    // Standard Xbox/PlayStation gamepad auto-mapping (NEVER override G920 / racing wheels!)
    if (!isBound && state.kind === 'gamepad') {
      if (name === 'clutch') return 0;
      const fallbackAxis = name === 'throttle' ? 2 : 3;
      const useButtons =
        pad.mapping === 'standard' ||
        (pad.buttons[buttonFallback] && (pad.buttons[buttonFallback].value > 0.01 || pad.axes.length <= 4));
      axis = pad.buttons[buttonFallback] && useButtons ? -buttonFallback - 1 : fallbackAxis;
    } else if (!isBound && state.kind !== 'gamepad') {
      // Smart fallback for 4-axis wheels if clutchAxis=5 is out of bounds
      if (name === 'clutch' && axis >= pad.axes.length && pad.axes.length >= 4) {
        axis = 3;
      }
      // Some Logitech G920 setups expose Gas on AX2 & Brake on AX5 when AX1 is unused (stays 0) or vice versa
      if (axis >= pad.axes.length) return 0;
    }

    let v = 0;
    if (axis < 0) {
      const b = pad.buttons[-axis - 1];
      if (!b) return 0;
      v = b.value ?? Number(b.pressed);
    } else {
      const raw = pad.axes[axis];
      if (!Number.isFinite(raw)) return 0;

      // Saved rest & direction from calibration, OR auto-detected DirectInput rest!
      const savedRest =
        name === 'throttle' ? this.cal.throttleRest : name === 'brake' ? this.cal.brakeRest : this.cal.clutchRest;
      const savedDir =
        name === 'throttle' ? this.cal.throttleDir : name === 'brake' ? this.cal.brakeDir : this.cal.clutchDir;

      // Detect DirectInput pedal wake-up: if axis booted at 0.000 and jumped to ~+1.0 (unpressed!), lock rest = +1.0!
      if (!state.restLocked[axis] && Math.abs(raw) > 0.75) {
        state.rest[axis] = raw > 0 ? 1 : -1;
        state.restLocked[axis] = true;
      }

      const rest = isBound && typeof savedRest === 'number' ? savedRest : state.rest[axis] ?? 1;
      const dir = isBound && typeof savedDir === 'number' ? savedDir : 0;

      if (rest > 0.5) {
        // Inverted DirectInput pedal: +1.0 released -> -1.0 floored
        v = (rest - raw) / (rest + 1);
      } else if (rest < -0.5) {
        // Standard pedal: -1.0 released -> +1.0 floored
        v = (raw - rest) / (1 - rest);
      } else {
        // Center-resting axis (e.g. Logitech G HUB Combined Pedals: 0 rest, -1 gas, +1 brake)
        if (dir < 0 || (!dir && name === 'throttle')) {
          v = Math.max(0, rest - raw) / Math.max(0.2, 1 + rest);
        } else if (dir > 0 || (!dir && name === 'brake')) {
          v = Math.max(0, raw - rest) / Math.max(0.2, 1 - rest);
        } else {
          v = Math.abs(raw - rest);
        }
      }
    }

    // Small pedal deadzone (2%) so resting foot/noise never drags brake or creeps throttle
    v = v < 0.02 ? 0 : (v - 0.02) / 0.98;
    const invert =
      name === 'throttle'
        ? this.cal.invertThrottle
        : name === 'brake'
        ? this.cal.invertBrake
        : this.cal.invertClutch;
    return clamp(invert ? 1 - v : v);
  }

  private readSteer(pads: Gamepad[]): { steer: number; rawWheelDeg: number; isWheel: boolean; pad?: Gamepad } {
    const pad = this.resolvePad(pads, 'steer');
    if (!pad) return { steer: 0, rawWheelDeg: 0, isWheel: false };
    const state = this.pads.get(pad.index);
    if (!state) return { steer: 0, rawWheelDeg: 0, isWheel: false };

    const raw = pad.axes[this.cal.steerAxis];
    if (!Number.isFinite(raw)) return { steer: 0, rawWheelDeg: 0, isWheel: false };

    const isWheel = state.kind !== 'gamepad';
    const scaled = clamp(raw * (isWheel ? 900 / this.cal.steeringLockDeg : 1), -1, 1);
    const dz = this.cal.steeringDeadzone;
    const mag = Math.abs(scaled) <= dz ? 0 : (Math.abs(scaled) - dz) / Math.max(0.01, 1 - dz);
    const steer = (this.cal.invertSteer ? -1 : 1) * Math.sign(scaled) * clamp(mag) ** this.cal.steeringGamma;
    return { steer, rawWheelDeg: isWheel ? raw * 450 : 0, isWheel, pad };
  }

  public setTouchSnapshot(snap: TouchInputSnapshot | null): void {
    this.touchSnapshot = snap;
  }

  poll(dt: number, speedMs = 0): ControlInputState {
    const pads = this.readPads();
    for (const index of this.pads.keys()) {
      if (!pads.some((p) => p.index === index)) this.remove(index);
    }

    const capturing = this.capture !== null;
    for (const pad of pads) {
      const state = this.register(pad);
      state.edges.clear();
      let moved = false;

      for (let i = 0; i < pad.buttons.length; i++) {
        const b = pad.buttons[i];
        const held = down(b);
        if (held && !state.buttons[i]) state.edges.add(i);
        state.buttons[i] = held;
        if (Math.abs(state.lastValues[i] - b.value) > 0.045) {
          state.lastValues[i] = b.value;
          moved = true;
        }
      }
      for (let i = 0; i < pad.axes.length; i++) {
        const v = pad.axes[i];
        if (!state.restLocked[i] && i !== 0 && Math.abs(v) > 0.75) {
          state.rest[i] = v > 0 ? 1 : -1;
          state.restLocked[i] = true;
        }
        if (Math.abs(v - state.lastAxes[i]) > (state.kind === 'gamepad' ? 0.065 : 0.014)) {
          moved = true;
          state.lastAxes[i] = v;
        }
      }

      if (capturing) {
        this.tryCapture(pad, state);
      } else if (moved || state.edges.size > 0) {
        if (priority[state.kind] >= priority[this.active] || this.active === 'keyboard') {
          this.active = state.kind;
        }
      }
    }

    // Keyboard smooth channels
    const held = (a: string, b = '') => this.keys.has(a) || this.keys.has(b);
    const keySteerTarget = Number(held('KeyD', 'ArrowRight')) - Number(held('KeyA', 'ArrowLeft'));
    const speed = clamp(speedMs / 55);
    const safeDt = clamp(dt, 0, 0.15);
    this.steer = smooth(this.steer, keySteerTarget, keySteerTarget ? 11 - 6 * speed : 16 - 5 * speed, safeDt);
    this.gas = smooth(this.gas, Number(held('KeyW', 'ArrowUp')), held('KeyW', 'ArrowUp') ? 6 : 14, safeDt);
    this.brake = smooth(this.brake, Number(held('KeyS', 'ArrowDown')), 15, safeDt);

    // Hardware channels (read ALL bound devices simultaneously — wheel + separate pedals + keyboard!)
    const steerInfo = !capturing ? this.readSteer(pads) : { steer: 0, rawWheelDeg: 0, isWheel: false, pad: undefined };
    const padThrottle = !capturing ? this.readPedal(pads, 'throttle') : 0;
    const padBrake = !capturing ? this.readPedal(pads, 'brake') : 0;
    const padClutch = !capturing ? this.readPedal(pads, 'clutch') : 0;

    // Blend seamlessly: wheel/pedals, keyboard, and smooth progressive touch steering!
    const hardwareOrKeyboardSteer = Math.abs(this.steer) > Math.abs(steerInfo.steer) ? this.steer : steerInfo.steer;
    const touch = this.touchSnapshot?.active ? this.touchSnapshot : null;
    const rawTouchSteer = touch?.steer ?? 0;
    const touchRate = rawTouchSteer ? 3.6 - 1.6 * speed : 7.5 - 2.0 * speed;
    this.touchSteerSmoothed = smooth(this.touchSteerSmoothed, rawTouchSteer, touchRate, safeDt);
    const touchSteer = Math.sign(this.touchSteerSmoothed) * Math.pow(Math.abs(this.touchSteerSmoothed), 1.35);
    const finalSteer = Math.abs(touchSteer) > Math.abs(hardwareOrKeyboardSteer) ? touchSteer : hardwareOrKeyboardSteer;
    const finalThrottle = Math.max(this.gas, padThrottle, touch?.throttle ?? 0);
    const finalBrake = Math.max(this.brake, padBrake, touch?.brake ?? 0);

    // Listen for button presses across ALL connected controllers simultaneously!
    const c = this.cal;
    const anyEdge = (btnIndex: number, stdOverride?: number) => {
      if (capturing) return false;
      for (const pad of pads) {
        const st = this.pads.get(pad.index);
        if (!st) continue;
        const idx = st.kind === 'gamepad' && stdOverride !== undefined && !this.bindings.has('shiftUpButton') && !this.bindings.has('shiftDownButton')
          ? stdOverride
          : btnIndex;
        if (st.edges.has(idx)) return true;
      }
      return false;
    };
    const anyGamepadButton0 = !capturing && pads.some((p) => {
      const st = this.pads.get(p.index);
      return st?.kind === 'gamepad' && st.buttons[0];
    });

    const primaryPad = steerInfo.pad ?? this.findPrimaryWheelOrPad(pads);
    const detectedDevice: Device = primaryPad ? kindOf(primaryPad.id) : 'keyboard';
    if (pads.length > 0 && (Math.abs(steerInfo.steer) > 0.02 || padThrottle > 0.03 || padBrake > 0.03)) {
      this.active = detectedDevice;
    }

    const result: ControlInputState = {
      steer: finalSteer,
      throttle: finalThrottle,
      brake: finalBrake,
      clutch: padClutch,
      rearBrake: Number(held('Space')),
      tuck: held('ShiftLeft', 'KeyT') || anyGamepadButton0 || (touch?.tuck ?? false),
      wheeliePull: held('ControlLeft', 'ControlRight') || held('KeyZ'),
      lookBack: held('KeyB'),
      shiftUpPressed: this.pressed.has('KeyE') || anyEdge(c.shiftUpButton, 5),
      shiftDownPressed: this.pressed.has('KeyQ') || anyEdge(c.shiftDownButton, 4),
      cameraPressed: this.pressed.has('KeyC') || anyEdge(c.cameraButton) || (touch?.cameraPressed ?? false),
      respawnPressed: this.pressed.has('KeyR') || anyEdge(c.respawnButton) || (touch?.respawnPressed ?? false),
      headlightPressed: this.pressed.has('KeyH') || anyEdge(2),
      pausePressed: this.pressed.has('Escape') || this.pressed.has('KeyP') || anyEdge(9) || (touch?.pausePressed ?? false),
      activeDevice: pads.length > 0 ? detectedDevice : 'keyboard',
      deviceName: primaryPad ? primaryPad.id : 'Keyboard',
      rawWheelAngleDeg: steerInfo.rawWheelDeg,
      connectedGamepadCount: pads.length
    };

    this.pressed.clear();
    if (touch && (touch.cameraPressed || touch.respawnPressed || touch.pausePressed)) {
      this.touchSnapshot = { ...touch, cameraPressed: false, respawnPressed: false, pausePressed: false };
    }
    return result;
  }

  dispose(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onDown);
      window.removeEventListener('keyup', this.onUp);
      window.removeEventListener('blur', this.clearKeys);
      window.removeEventListener('gamepadconnected', this.connect);
      window.removeEventListener('gamepaddisconnected', this.disconnect);
    }
    this.clearKeys();
    this.cancelCapture();
    this.pads.clear();
  }
}
