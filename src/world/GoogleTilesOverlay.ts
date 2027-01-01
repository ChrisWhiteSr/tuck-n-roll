// Google Photorealistic 3D Tiles overlay for the real-world CA-84 track.
//
// Local frame: +X East, +Y Up, -Z North (metres). y = 0 is `origin.elevM` above sea level.
//
// The track data is a flat projection (constant metres-per-degree, y = elevation), while
// Google's tiles sit on the curved WGS84 ellipsoid. A single rigid transform at the origin
// would leave the road ~35 m off in height and tens of metres off horizontally 20 km away,
// so by default the (still rigid) tangent frame is re-anchored under the camera each frame.
// At the origin this is exactly the plain ECEF -> ENU transform.

import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { TilesRenderer } from '3d-tiles-renderer';
import { GoogleCloudAuthPlugin } from '3d-tiles-renderer/core/plugins';
import { GLTFExtensionsPlugin } from '3d-tiles-renderer/three/plugins';

export interface GeoOrigin {
  lat: number;
  lon: number;
  elevM: number;
}

export interface GoogleTilesStatus {
  active: boolean;
  state: 'off' | 'loading' | 'live' | 'error';
  message: string;
  attribution: string;
  tilesLoaded: number;
}

export interface GoogleTilesConfig {
  enabled: boolean;
  apiKey: string;
  heightOffsetM: number;
}

const DRACO_DECODER_PATH = 'https://www.gstatic.com/draco/versioned/decoders/1.5.7/';
const ERROR_TARGET = 8;
const MAX_DEPTH = 16;

const WGS84_A = 6378137.0;
const WGS84_E2 = 0.00669437999014;

// Must match the projection in scripts/fetch-ca84.mjs
const TRACK_M_PER_LAT = 111132;
const TRACK_M_PER_LON = 111320 * Math.cos((37.38 * Math.PI) / 180);

/** EGM96 geoid undulation around Palo Alto: ellipsoid height = sea-level height + this. */
export const DEFAULT_GEOID_OFFSET_M = -32;
const MAX_VERTICAL_OFFSET_M = 50;

const STORAGE_KEY = 'tucknroll.googleTiles';

/**
 * Rigid ECEF -> local (+X East, +Y Up, +Z South) transform which places
 * the given geodetic point (height above the WGS84 ellipsoid) at (0, 0, 0).
 */
export function computeEcefToLocal(
  latDeg: number,
  lonDeg: number,
  ellipsoidHeightM: number,
  target = new THREE.Matrix4()
): THREE.Matrix4 {
  const lat = THREE.MathUtils.degToRad(latDeg);
  const lon = THREE.MathUtils.degToRad(lonDeg);
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const sinLon = Math.sin(lon);
  const cosLon = Math.cos(lon);

  const n = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  const o = new THREE.Vector3(
    (n + ellipsoidHeightM) * cosLat * cosLon,
    (n + ellipsoidHeightM) * cosLat * sinLon,
    (n * (1 - WGS84_E2) + ellipsoidHeightM) * sinLat
  );

  const east = new THREE.Vector3(-sinLon, cosLon, 0);
  const up = new THREE.Vector3(cosLat * cosLon, cosLat * sinLon, sinLat);
  const south = new THREE.Vector3(sinLat * cosLon, sinLat * sinLon, -cosLat);

  // Rows are the local axes expressed in ECEF; translation is -R * O
  return target.set(
    east.x, east.y, east.z, -east.dot(o),
    up.x, up.y, up.z, -up.dot(o),
    south.x, south.y, south.z, -south.dot(o),
    0, 0, 0, 1
  );
}

export class GoogleTilesOverlay {
  readonly group = new THREE.Group();

  /** Ellipsoid-minus-sea-level height at the track. Applied on the next enable/update. */
  geoidOffsetM = DEFAULT_GEOID_OFFSET_M;
  /** Re-anchor the tangent frame under the camera (see header). */
  followCamera = true;
  /** Optional listener, fired when state or message changes. */
  onStatusChange: ((status: GoogleTilesStatus) => void) | null = null;

  private tiles: TilesRenderer | null = null;
  private dracoLoader: DRACOLoader | null = null;
  private origin: GeoOrigin | null = null;
  private verticalOffsetM = 0;
  private readonly anchor = new THREE.Vector2(); // local x, z
  private readonly cameraPos = new THREE.Vector3();
  private readonly matrix = new THREE.Matrix4();
  private state: GoogleTilesStatus['state'] = 'off';
  private message = 'Google 3D Tiles off';
  private tilesLoaded = 0;

  constructor(scene: THREE.Scene) {
    this.group.name = 'GoogleTilesOverlay';
    scene.add(this.group);
  }

  enable(
    apiKey: string,
    origin: GeoOrigin,
    camera: THREE.PerspectiveCamera,
    renderer: THREE.WebGLRenderer
  ): void {
    this.disposeTiles();

    const key = apiKey.trim();
    if (!key) {
      this.setStatus('error', 'Enter a Google Maps API key');
      return;
    }

    const draco = new DRACOLoader();
    draco.setDecoderPath(DRACO_DECODER_PATH);

    const tiles = new TilesRenderer();
    tiles.registerPlugin(new GoogleCloudAuthPlugin({ apiToken: key, autoRefreshToken: true }));
    tiles.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: draco, autoDispose: false }));
    // Set after registration: the Google plugin applies its own errorTarget on init
    tiles.errorTarget = ERROR_TARGET;
    tiles.maxDepth = MAX_DEPTH;

    tiles.addEventListener('load-model', () => {
      if (this.tiles !== tiles) return;
      this.tilesLoaded++;
      if (this.state !== 'live') this.setStatus('live', 'Google 3D Tiles live');
    });
    tiles.addEventListener('dispose-model', () => {
      if (this.tiles !== tiles) return;
      this.tilesLoaded = Math.max(0, this.tilesLoaded - 1);
    });
    tiles.addEventListener('load-error', (event) => {
      if (this.tiles !== tiles) return;
      this.handleLoadError(event.error, event.tile === null);
    });

    this.tiles = tiles;
    this.dracoLoader = draco;
    this.origin = { ...origin };
    this.anchor.set(0, 0);
    this.applyTransform();
    this.group.add(tiles.group);
    this.setStatus('loading', 'Loading Google 3D Tiles…');
    this.update(camera, renderer);
  }

  /** Call once per frame. */
  update(camera: THREE.PerspectiveCamera, renderer: THREE.WebGLRenderer): void {
    const tiles = this.tiles;
    if (!tiles) return;

    camera.updateMatrixWorld();
    if (this.followCamera) {
      camera.getWorldPosition(this.cameraPos);
      const dx = this.cameraPos.x - this.anchor.x;
      const dz = this.cameraPos.z - this.anchor.y;
      if (dx * dx + dz * dz > 1) {
        this.anchor.set(this.cameraPos.x, this.cameraPos.z);
        this.applyTransform();
      }
    }

    tiles.setCamera(camera);
    tiles.setResolutionFromRenderer(camera, renderer);
    tiles.update();
  }

  /** Fine-tune height: positive raises Google's world relative to the road. */
  setVerticalOffset(meters: number): void {
    if (!Number.isFinite(meters)) return;
    this.verticalOffsetM = THREE.MathUtils.clamp(meters, -MAX_VERTICAL_OFFSET_M, MAX_VERTICAL_OFFSET_M);
    this.applyTransform();
  }

  getStatus(): GoogleTilesStatus {
    const attribution = this.tiles
      ? this.tiles
          .getAttributions()
          .filter((a) => a.type === 'string' && a.value)
          .map((a) => String(a.value))
          .join('; ')
      : '';
    return {
      active: this.tiles !== null,
      state: this.state,
      message: this.message,
      attribution,
      tilesLoaded: this.tilesLoaded
    };
  }

  disable(): void {
    this.disposeTiles();
    this.setStatus('off', 'Google 3D Tiles off');
  }

  dispose(): void {
    this.disable();
    this.onStatusChange = null;
    this.group.removeFromParent();
  }

  private disposeTiles(): void {
    const tiles = this.tiles;
    this.tiles = null; // detach first so late events are ignored
    this.origin = null;
    this.tilesLoaded = 0;
    if (tiles) {
      this.group.remove(tiles.group);
      tiles.dispose();
    }
    this.dracoLoader?.dispose();
    this.dracoLoader = null;
  }

  private applyTransform(): void {
    const { tiles, origin } = this;
    if (!tiles || !origin) return;

    const { x, y: z } = this.anchor;
    computeEcefToLocal(
      origin.lat - z / TRACK_M_PER_LAT,
      origin.lon + x / TRACK_M_PER_LON,
      origin.elevM + this.geoidOffsetM,
      this.matrix
    );
    const e = this.matrix.elements;
    e[12] += x;
    e[13] += this.verticalOffsetM;
    e[14] += z;

    this.matrix.decompose(tiles.group.position, tiles.group.quaternion, tiles.group.scale);
    tiles.group.updateMatrixWorld(true);
  }

  private handleLoadError(error: Error, isRoot: boolean): void {
    // Never surface the raw error or URL: they can carry the API key
    const code = Number(/error code (\d{3})/.exec(error?.message ?? '')?.[1] ?? 0);
    let message: string | null = null;
    if (code === 429) message = 'Google 3D Tiles quota reached (429)';
    else if (code === 400 || code === 401 || code === 403) {
      message = `Google rejected the API key (${code}): check the key, Map Tiles API and billing`;
    } else if (isRoot) {
      message = code
        ? `Google 3D Tiles failed to load (${code})`
        : 'Cannot reach Google 3D Tiles: check your connection';
    }
    // Isolated tile failures (404, network blips) are not worth reporting
    if (message) this.setStatus('error', message);
  }

  private setStatus(state: GoogleTilesStatus['state'], message: string): void {
    if (this.state === state && this.message === message) return;
    this.state = state;
    this.message = message;
    this.onStatusChange?.(this.getStatus());
  }
}

function envApiKey(): string {
  return String(import.meta.env?.VITE_GOOGLE_3D_TILES_KEY ?? '').trim();
}

export function loadGoogleTilesConfig(): GoogleTilesConfig {
  const config: GoogleTilesConfig = { enabled: false, apiKey: envApiKey(), heightOffsetM: 0 };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<GoogleTilesConfig> | null;
    if (typeof saved?.enabled === 'boolean') config.enabled = saved.enabled;
    if (typeof saved?.apiKey === 'string' && saved.apiKey) config.apiKey = saved.apiKey;
    if (Number.isFinite(saved?.heightOffsetM)) config.heightOffsetM = saved!.heightOffsetM!;
  } catch {
    // storage unavailable or corrupt: use defaults
  }
  return config;
}

export function saveGoogleTilesConfig(config: GoogleTilesConfig): void {
  try {
    // Don't copy the build-time env key into browser storage
    const apiKey = config.apiKey === envApiKey() ? '' : config.apiKey;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...config, apiKey }));
  } catch {
    // storage unavailable: settings last for this session only
  }
}
