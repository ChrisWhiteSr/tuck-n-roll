import type { BikePhysicsState, BikeSpec, FfbConfig, FfbStatus } from '../types';

const STORAGE_KEY = 'motofit-apex.ffb.v1';
const DEFAULTS: FfbConfig = {
  enabled: true, strength: .72, roadFeel: .65, damper: .35, maxTorqueClamp: .85, invertForce: false
};
const STOP = { torque: 0, damper: 0, spring: 0, rumble: 0 };
const IDLE = { ...STOP, damper: .15, spring: .15 };
const clamp = (v: number, min = 0, max = 1) => Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : 0;
const wave = (cycles: number) => Math.sin(2 * Math.PI * cycles);

function settings(base: FfbConfig, patch: Partial<FfbConfig>): FfbConfig {
  const result = { ...base };
  for (const key of ['enabled', 'invertForce'] as const) {
    if (typeof patch[key] === 'boolean') result[key] = patch[key];
  }
  for (const key of ['strength', 'damper', 'roadFeel', 'maxTorqueClamp'] as const) {
    const value = patch[key];
    if (typeof value === 'number' && Number.isFinite(value)) result[key] = clamp(value, key === 'maxTorqueClamp' ? .2 : 0);
  }
  return result;
}

// WebHID isn't part of lib.dom in all TypeScript releases.
interface HidWheel extends EventTarget {
  vendorId: number;
  productId: number;
  productName: string;
  opened: boolean;
  collections: { outputReports: { reportId: number; items: { reportSize: number; reportCount: number }[] }[] }[];
  open(): Promise<void>;
  close(): Promise<void>;
  sendReport(id: number, data: Uint8Array): Promise<void>;
}
interface HidAccess extends EventTarget {
  requestDevice(options: { filters: { vendorId: number; productId?: number }[] }): Promise<HidWheel[]>;
}

class HidForce {
  private feature = 0;
  private slot = 0;
  private readonly reportId: number;
  private readonly size: number;
  private writing = false;
  private running = false;

  constructor(readonly device: HidWheel) {
    const reports = device.collections.flatMap(c => c.outputReports);
    const report = reports.find(r => r.reportId === 0x11) ?? reports.find(r => r.reportId === 0x12);
    if (!report) throw new Error('Select the G920 HID++ interface or use the Windows bridge.');
    this.reportId = report.reportId;
    this.size = report.items.reduce((bits, item) => bits + item.reportSize * item.reportCount, 0) / 8;
    if (this.size < 19 || this.size > 63) throw new Error('Unsupported G920 report size.');
  }

  // HID++ 2.0 long report, wired device, software ID 7. Discover the feature
  // index and allocate a private effect instead of assuming firmware slot IDs.
  private send(command: number, params: number[]) {
    const packet = new Uint8Array(this.size);
    packet.set([0xff, this.feature, command | 7, ...params]);
    return this.device.sendReport(this.reportId, packet);
  }

  private query(command: number, params: number[]): Promise<number> {
    return new Promise((resolve, reject) => {
      const finish = (value: number) => {
        clearTimeout(timer);
        this.device.removeEventListener('inputreport', read);
        if (value) resolve(value);
        else reject(new Error('No G920 force-feedback response. Try the Windows bridge.'));
      };
      const read = (event: Event) => {
        const { data, reportId } = event as Event & { data: DataView; reportId: number };
        if (reportId === this.reportId && data.byteLength >= 4 && data.getUint8(0) === 0xff
            && data.getUint8(1) === this.feature && data.getUint8(2) === (command | 7)) finish(data.getUint8(3));
      };
      const timer = window.setTimeout(() => finish(0), 800);
      this.device.addEventListener('inputreport', read);
      this.send(command, params).catch(() => finish(0));
    });
  }

  async open() {
    if (!this.device.opened) await this.device.open();
    this.feature = await this.query(0, [0x81, 0x23]);
    this.slot = await this.query(0x20, [0, 0, 0, 100]);
  }

  async apply(torque: number) {
    if (!torque) return this.stop();
    if (this.writing) return;
    this.writing = this.running = true;
    try {
      // DOWNLOAD_EFFECT, constant + autostart, 100 ms lifetime, signed big-endian level.
      const level = Math.round(torque * 32767);
      const slot = await this.query(0x20, [this.slot, 0x80, 0, 100, 0, 0, level >> 8, level & 255]);
      if (slot !== this.slot) throw new Error('Unexpected G920 effect slot.');
    } finally {
      this.writing = false;
    }
  }

  async stop() {
    if (!this.running) return;
    this.running = false;
    await this.send(0x30, [this.slot, 1]);
  }

  async close() {
    if (!this.device.opened) return;
    try {
      await this.stop();
      if (this.slot) await this.send(0x40, [this.slot]);
    } finally {
      await this.device.close();
    }
  }
}

export class ForceFeedbackManager {
  private config = { ...DEFAULTS };
  private socket: WebSocket | null = null;
  private probe: AbortController | null = null;
  private retry?: number;
  private bridgeName = '';
  private hid: HidForce | null = null;
  private readonly access = (navigator as Navigator & { hid?: HidAccess }).hid;
  private choosing = false;
  private disposed = false;
  private blurred = false;
  private lastTorque = 0;
  private lastError = '';
  private time = 0;
  private roadPhase = 0;
  private enginePhase = 0;

  constructor() {
    try {
      this.config = settings(DEFAULTS, JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'));
    } catch { /* Private storage or invalid saved settings. */ }
    window.addEventListener('blur', this.blur);
    window.addEventListener('focus', this.focus);
    window.addEventListener('beforeunload', this.blur);
    document.addEventListener('visibilitychange', this.visibility);
    this.access?.addEventListener('disconnect', this.disconnectHid);
  }

  getConfig(): FfbConfig { return { ...this.config }; }

  setConfig(partial: Partial<FfbConfig>): void {
    this.config = settings(this.config, partial);
    if (!this.config.enabled) this.stopAll();
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(this.config)); } catch { /* Session only. */ }
  }

  getStatus(): FfbStatus {
    const mode = this.socket?.readyState === WebSocket.OPEN ? 'bridge' : this.hid ? 'webhid' : 'none';
    return {
      mode, connected: mode !== 'none', lastTorque: this.lastTorque, lastError: this.lastError,
      deviceName: mode === 'bridge' ? this.bridgeName : this.hid?.device.productName ?? ''
    };
  }

  private reconnect = () => {
    if (this.disposed || this.retry !== undefined) return;
    this.retry = window.setTimeout(() => {
      this.retry = undefined;
      this.connectBridge();
    }, 4000);
  };

  connectBridge(): void {
    if (this.disposed || this.socket || this.probe) return;
    window.clearTimeout(this.retry);
    this.retry = undefined;
    const probe = this.probe = new AbortController();
    const timeout = window.setTimeout(() => probe.abort(), 1800);
    // Probe first so an absent bridge doesn't cause repeated WebSocket handshake errors.
    void fetch('http://127.0.0.1:5174/status', { signal: probe.signal, cache: 'no-store' })
      .then(response => response.ok ? response.json() : null)
      .then(status => {
        if (this.disposed) return;
        if (!status?.connected || status.inUse) {
          if (status && !this.hid) this.lastError = status.inUse ? 'G920 bridge in use' : status.lastError || 'Waiting for G920';
          this.reconnect();
          return;
        }
        const ws = this.socket = new WebSocket('ws://127.0.0.1:5174/ffb');
        ws.onopen = () => {
          if (this.disposed) { ws.close(); return; }
          this.bridgeName = status.deviceName || 'Logitech G920';
          this.lastTorque = 0;
          this.lastError = '';
          this.sendHid(0);
        };
        ws.onerror = () => ws.close();
        ws.onclose = () => {
          this.socket = null;
          this.lastTorque = 0;
          this.reconnect();
        };
      }).catch(this.reconnect).finally(() => {
        window.clearTimeout(timeout);
        this.probe = null;
      });
  }

  async requestWebHidDevice(): Promise<boolean> {
    if (this.disposed || this.choosing) return false;
    if (this.hid || this.socket?.readyState === WebSocket.OPEN) return true;
    if (!this.access) { this.lastError = 'WebHID is unavailable. Use the Windows bridge.'; return false; }
    this.choosing = true;
    let wheel: HidForce | undefined;
    try {
      const devices = await this.access.requestDevice({ filters: [
        { vendorId: 0x046d, productId: 0xc262 }, { vendorId: 0x046d }
      ] });
      const device = devices.find(d => d.vendorId === 0x046d && d.productId === 0xc262);
      if (!device || this.disposed) return false;
      wheel = new HidForce(device);
      await wheel.open();
      if (this.disposed) { await wheel.close(); return false; }
      this.hid = wheel;
      this.lastError = '';
      return true;
    } catch (error) {
      void wheel?.close().catch(() => {});
      this.lastError = error instanceof Error ? error.message : 'G920 unavailable';
      return false;
    } finally {
      this.choosing = false;
    }
  }

  private disconnectHid = (event: Event) => {
    if (this.hid && (event as Event & { device: HidWheel }).device === this.hid.device) {
      this.hid = null;
      if (!this.socket) this.lastTorque = 0;
    }
  };

  private sendHid(torque: number) {
    const wheel = this.hid;
    if (!wheel) return;
    void wheel.apply(torque).catch(() => {
      if (this.hid !== wheel) return;
      this.hid = null;
      this.lastTorque = 0;
      this.lastError = 'G920 HID++ output failed';
      void wheel.close().catch(() => {});
    });
  }

  private send(frame: typeof STOP) {
    const ws = this.socket;
    if (ws?.readyState === WebSocket.OPEN) {
      // Drop stale samples under backpressure. A stop always takes priority.
      if (ws.bufferedAmount && frame !== STOP && !(frame === IDLE && this.lastTorque !== 0)) return;
      ws.send(JSON.stringify(frame));
    } else if (this.hid) {
      this.sendHid(frame.torque);
    } else return;
    this.lastTorque = frame.torque;
  }

  update(state: BikePhysicsState | null, bike: BikeSpec, active: boolean, dt: number): void {
    if (this.disposed || this.blurred || document.hidden) return;
    const c = this.config;
    if (!active || !c.enabled || !state) { this.send(IDLE); return; }
    const s = state;
    const step = clamp(dt, 0, .1);
    const speed = clamp(s.speedMs / 12);
    const rpm = clamp(s.rpm / bike.perf.redlineRpm);
    this.time += step;
    this.roadPhase += step * Math.min(43, s.speedMs * 1.35);
    this.enginePhase += step * (12 + 31 * rpm);
    // Clear the active effect immediately, including queued road or wheelie forces.
    if (s.airborne) { this.send(STOP); return; }
    const contact = 1 - clamp(s.wheelieAngle / .10);
    const grip = contact * (1 - clamp(s.frontSlip)) * (1 - .32 * clamp(s.surfaceWetness ?? 0));
    const align = (s.frontAligningTorque ?? 0) * grip;
    const impulse = clamp(s.frontTouchdownImpulse ?? 0);
    const landing = impulse * .75 * (s.leanAngle > 0 ? -1 : 1);
    const grain = (s.onCurb ? .22 * wave(this.roadPhase) : 0)
      + (s.surface === 'offtrack' ? .14 * (wave(.73 * this.roadPhase) + .6 * wave(1.24 * this.roadPhase)) : 0)
      + (s.scrapingPeg ? .11 * wave(this.time * 39) : 0);
    const abs = s.absActive ? .14 * wave(22 * this.time) : 0;
    const engine = bike.perf.isElectric ? 0 : (.006 + .012 * rpm + .004 * speed) * wave(this.enginePhase);
    const force = align * (1 - impulse) + landing + (grain * speed * c.roadFeel + abs) * contact + engine;
    const torque = clamp(force * c.strength * (c.invertForce ? -1 : 1), -c.maxTorqueClamp, c.maxTorqueClamp);
    // Grain is mixed before the clamp so native and HID torque stay within the same limit.
    this.send({
      torque, rumble: 0, damper: clamp(c.damper * c.strength * grip * (.35 + .65 * speed)),
      spring: clamp(.10 * c.strength * grip * (1 - .75 * speed))
    });
  }

  private blur = () => { this.blurred = true; this.stopAll(); };
  private focus = () => { this.blurred = false; };
  private visibility = () => { if (document.hidden) this.stopAll(); };

  stopAll(): void {
    this.send(STOP);
    this.lastTorque = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopAll();
    this.probe?.abort();
    window.clearTimeout(this.retry);
    this.socket?.close();
    this.socket = null;
    void this.hid?.close().catch(() => {});
    this.hid = null;
    window.removeEventListener('blur', this.blur);
    window.removeEventListener('focus', this.focus);
    window.removeEventListener('beforeunload', this.blur);
    document.removeEventListener('visibilitychange', this.visibility);
    this.access?.removeEventListener('disconnect', this.disconnectHid);
  }
}
