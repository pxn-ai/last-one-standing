import { defineConfig } from 'vite';

export default defineConfig({
  server: { port: 5173, host: true },
  preview: { port: 4173, host: true },
  worker: { format: 'es' },
  build: { chunkSizeWarningLimit: 6000, target: 'es2022', sourcemap: false },
  optimizeDeps: { exclude: ['@dimforge/rapier3d-compat'] },
});
