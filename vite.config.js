import { defineConfig } from 'vite';

export default defineConfig({
  root: 'src/renderer',
  // Relative base is required or the packaged file:// load 404s on every asset.
  base: './',
  build: {
    outDir: '../../dist/renderer',
    emptyOutDir: true,
    target: 'chrome120',
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
