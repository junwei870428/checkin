import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist/client',
    emptyOutDir: true,
    assetsInlineLimit: file => (/\.woff2?$/.test(file) ? false : undefined),
  },
  server: { proxy: { '/api': { target: 'http://localhost:8787', ws: true } } },
  test: {
    include: ['tests/**/*.test.ts'],
    alias: { 'cloudflare:workers': fileURLToPath(new URL('./tests/helpers/cloudflare-workers.ts', import.meta.url)) },
  },
});
