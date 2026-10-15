// Relocate the CRA app into ccc_ui/ without ejecting.
//
// The earlier approach mutated the cached `react-scripts/config/paths` module
// as a top-level side effect. That is load-order dependent: craco resolves and
// caches CRA's paths (getCraPaths) for its webpack/devServer pipeline before our
// side effect runs, so `craco start` kept resolving the repo-root ./public and
// ./src and failed with "Could not find a required file: index.html".
//
// craco's official `paths` hook is the robust seam: craco calls it with the
// resolved CRA paths and then writes the returned object back into the require
// cache (overrideCraPaths -> overrideModule), so both craco's pipeline AND
// react-scripts' own start/build scripts read the relocated values.
const path = require('path');

const ui = (...p) => path.resolve(__dirname, 'ccc_ui', ...p);

module.exports = {
  webpack: {
    configure: (webpackConfig) => {
      const scope = (webpackConfig.resolve.plugins || []).find(
        (plugin) => plugin && plugin.constructor && plugin.constructor.name === 'ModuleScopePlugin',
      );
      if (scope && scope.allowedFiles && typeof scope.allowedFiles.add === 'function') {
        scope.allowedFiles.add(path.resolve(__dirname, 'ccc_config', 'stack-defaults.json'));
      }
      return webpackConfig;
    },
  },
  paths: (paths) => {
    paths.appSrc = ui('src');
    paths.appIndexJs = ui('src', 'index.js');
    paths.appPublic = ui('public');
    paths.appHtml = ui('public', 'index.html');
    return paths;
  },
  // react-scripts' createJestConfig hardcodes `<rootDir>/src` literals for
  // roots/testMatch/collectCoverageFrom/setupFilesAfterEnv and ignores the
  // relocated `paths.appSrc` above — so `craco test` looks for ./src at the
  // repo root and fails validation. Remap those literals onto ccc_ui/src.
  jest: {
    configure: (jestConfig) => {
      const remap = (s) =>
        typeof s === 'string'
          ? s
              .replace('<rootDir>/src', '<rootDir>/ccc_ui/src')
              .replace(/^src\//, 'ccc_ui/src/')
              .replace(/^!src\//, '!ccc_ui/src/')
          : s;
      jestConfig.roots = (jestConfig.roots || []).map(remap);
      jestConfig.testMatch = (jestConfig.testMatch || []).map(remap);
      jestConfig.collectCoverageFrom = (jestConfig.collectCoverageFrom || []).map(remap);
      jestConfig.setupFilesAfterEnv = (jestConfig.setupFilesAfterEnv || []).map(remap);
      // CodeMirror (and its @lezer/@marijn/crelt/style-mod deps) ship as ESM,
      // which jsdom/jest won't parse under the default node_modules ignore.
      // Allow-list them through Babel so any component importing SwarmEditor
      // (e.g. the coordinator Workspace) is testable.
      jestConfig.transformIgnorePatterns = [
        'node_modules/(?!(@codemirror|@uiw|@lezer|@marijn|codemirror|crelt|style-mod|w3c-keyname)/)',
        '^.+\\.module\\.(css|sass|scss)$',
      ];
      return jestConfig;
    },
  },
};
