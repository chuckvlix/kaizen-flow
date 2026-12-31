import { cpSync, createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import preact from '@preact/preset-vite';
import { defineConfig, type Plugin } from 'vite';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const sharedAssetsDir = resolve(__dirname, '../../shared/assets');
const outDir = resolve(__dirname, 'dist');

const MIME_TYPES: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};

function sharedAssetsPlugin(): Plugin {
  return {
    name: 'kaizen-shared-assets',
    configureServer(server) {
      server.middlewares.use('/assets', (req, res, next) => {
        const cleanUrl = (req.url ?? '/').split('?')[0].replace(/^\/+/, '');
        const candidate = resolve(sharedAssetsDir, cleanUrl);
        if (!candidate.startsWith(sharedAssetsDir) || !existsSync(candidate)) {
          return next();
        }
        const stat = statSync(candidate);
        if (!stat.isFile()) {
          return next();
        }
        const mime = MIME_TYPES[extname(candidate).toLowerCase()];
        if (mime) {
          res.setHeader('Content-Type', mime);
        }
        createReadStream(candidate).pipe(res);
      });
    },
    closeBundle() {
      if (existsSync(sharedAssetsDir)) {
        cpSync(sharedAssetsDir, join(outDir, 'assets'), { recursive: true });
      }
    },
  };
}

export default defineConfig({
  plugins: [preact(), sharedAssetsPlugin()],
  envDir: '../..',
  envPrefix: ['VITE_', 'SUPABASE_'],
  server: {
    fs: {
      allow: ['../..'],
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'esnext',
  },
});
