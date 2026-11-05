// UI build, dev server and test runner. The app lives in ccc_ui/; `build/` at
// the repo root is what stage-dist.sh copies into dist/web.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'ccc_ui',
  base: './',
  plugins: [react()],
  build: {
    outDir: '../build',
    emptyOutDir: true,
    // Vite strips licence comments from the bundle, so third-party notices ship
    // as a file. Top level, not the default .vite/: stage-dist.sh copies build/*.
    license: { fileName: 'THIRD-PARTY-LICENSES.md' },
  },
  server: {
    port: Number(process.env.MATRIX_UI_PORT || 3000),
    strictPort: true, // a taken port fails loudly instead of moving silently
    host: process.env.MATRIX_BIND_HOST || '127.0.0.1',
    open: process.env.BROWSER !== 'none',
    fs: { allow: ['..'] }, // stackPorts.js imports ccc_config/stack-defaults.json
  },
  test: {
    globals: true,
    environment: 'jsdom',
    include: ['src/**/*.test.{js,jsx}'],
    mockReset: true, // matches CRA's Jest default (resetMocks)
  },
});
