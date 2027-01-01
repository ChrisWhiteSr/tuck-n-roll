import fs from 'node:fs';
import path from 'node:path';
import { ENGINE_SOUNDS_DIR, scanEngineSoundsManifest } from './audio-scanner.mjs';

const OUT_DIR = path.resolve(process.cwd(), 'public/audio/bikes');
const MANIFEST_PATH = path.join(OUT_DIR, 'manifest.json');

export function syncStaticAudio() {
  // On GitHub Actions CI, `Engine sounds/` isn't needed if `public/audio/bikes/` is already committed.
  if (!fs.existsSync(ENGINE_SOUNDS_DIR)) {
    if (fs.existsSync(MANIFEST_PATH)) {
      console.log('[sync:audio] Engine sounds/ not present; using committed public/audio/bikes/manifest.json');
    } else {
      console.log('[sync:audio] Engine sounds/ not present and no static manifest found.');
    }
    return;
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const scanned = scanEngineSoundsManifest();
  const copiedFiles = new Set();
  const staticManifest = {};

  for (const [bikeId, entry] of Object.entries(scanned.manifest)) {
    const filename = entry.filename;
    if (!filename) continue;
    const src = path.join(ENGINE_SOUNDS_DIR, filename);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(OUT_DIR, filename);

    if (!copiedFiles.has(filename)) {
      const srcStat = fs.statSync(src);
      const needsCopy = !fs.existsSync(dst) || fs.statSync(dst).size !== srcStat.size;
      if (needsCopy) {
        fs.copyFileSync(src, dst);
      }
      copiedFiles.add(filename);
    }

    staticManifest[bikeId] = {
      file: `./audio/bikes/${encodeURIComponent(filename)}`,
      filename,
      exact: Boolean(entry.exact),
      sibling: Boolean(entry.sibling),
      ...(entry.siblingOf ? { siblingOf: entry.siblingOf } : {}),
      sizeBytes: entry.sizeBytes
    };
  }

  fs.writeFileSync(
    MANIFEST_PATH,
    JSON.stringify(
      {
        filesCount: copiedFiles.size,
        matchedBikesCount: Object.keys(staticManifest).length,
        exactCount: Object.values(staticManifest).filter((m) => m.exact).length,
        manifest: staticManifest
      },
      null,
      2
    ),
    'utf8'
  );
  console.log(
    `[sync:audio] Bundled ${copiedFiles.size} audio files -> ${Object.keys(staticManifest).length} bikes in ${OUT_DIR}`
  );
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('sync-audio.mjs')) {
  syncStaticAudio();
}
