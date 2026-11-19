// UI build, dev server and test runner. The app lives in UI/; `build/` at
// the repo root is what stage-dist.sh copies into dist/web.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'UI',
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
    // The presentation layer is standalone: the dev server serves UI/ and the
    // packages, nothing else in the repo. Port defaults come from the generated
    // UI/src/api/stackDefaults.gen.js, not from DATA/config/.
    fs: { allow: ['.', '../node_modules'] },
  },
  test: {
    // Tests live outside the app, in TESTS/presentation (gitignored, never
    // committed); they import the code under test from UI/src only.
    root: '.',
    globals: true,
    environment: 'jsdom',
    mockReset: true, // matches CRA's Jest default (resetMocks)
    projects: [
      // The standalone layer suite: UI/src only, the backend faked under httpClient
      // (TESTS/presentation/fakes/backend.js); an unscripted request fails the test.
      { extends: true, test: { name: 'presentation', include: ['TESTS/presentation/**/*.test.{js,jsx}'],
                               setupFiles: ['TESTS/presentation/setup.js'] } },
    ],
  },
});
