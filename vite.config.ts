import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: 'apps/web/dist',
  build: {
    outDir: '.cloudflare/vite-out',
  },
  plugins: [cloudflare()],
});
