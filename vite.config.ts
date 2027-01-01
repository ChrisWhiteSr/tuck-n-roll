import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import { deleteCustomBike, lookupMotorcycleByName, saveCustomBike } from './scripts/bike-lookup.mjs';
import { syncBikes } from './scripts/sync-bikes.mjs';
import { ENGINE_SOUNDS_DIR, scanEngineSoundsManifest } from './scripts/audio-scanner.mjs';

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); }
      catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(obj));
}

function mimeFor(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.ogg') return 'audio/ogg';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.m4a') return 'audio/mp4';
  if (ext === '.flac') return 'audio/flac';
  if (ext === '.opus') return 'audio/opus';
  return 'application/octet-stream';
}

function bikeApiPlugin() {
  return {
    name: 'motofit-bike-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url) return next();

        // Live Engine sounds/ folder scanner & streamer!
        if (req.method === 'GET' && req.url.startsWith('/api/audio/manifest')) {
          return sendJson(res, 200, scanEngineSoundsManifest());
        }
        if (req.method === 'GET' && req.url.startsWith('/api/audio/file/')) {
          const encoded = req.url.slice('/api/audio/file/'.length).split('?')[0];
          const filename = path.basename(decodeURIComponent(encoded));
          const full = path.resolve(ENGINE_SOUNDS_DIR, filename);
          if (!full.startsWith(ENGINE_SOUNDS_DIR) || !fs.existsSync(full)) {
            res.statusCode = 404;
            res.end('Not found');
            return;
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', mimeFor(full));
          res.setHeader('Cache-Control', 'no-cache');
          fs.createReadStream(full).pipe(res);
          return;
        }

        if (!req.url.startsWith('/api/bikes/')) return next();
        try {
          if (req.method === 'POST' && req.url === '/api/bikes/lookup') {
            const body = await readBody(req);
            const result = await lookupMotorcycleByName(body.query || '');
            return sendJson(res, 200, result);
          }
          if (req.method === 'POST' && req.url === '/api/bikes/save') {
            const body = await readBody(req);
            const saved = saveCustomBike(body.bike || body);
            syncBikes();
            return sendJson(res, 200, { ok: true, bike: saved });
          }
          if (req.method === 'POST' && req.url === '/api/bikes/delete') {
            const body = await readBody(req);
            const deleted = deleteCustomBike(String(body.id || ''));
            if (deleted) syncBikes();
            return sendJson(res, 200, { ok: deleted });
          }
          return sendJson(res, 404, { error: 'Unknown bike API route' });
        } catch (err) {
          return sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
      });
    }
  };
}

export default defineConfig({
  base: './',
  plugins: [bikeApiPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: false
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three']
        }
      }
    }
  }
});
