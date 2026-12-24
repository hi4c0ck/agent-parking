// tools/build.mjs — bundle src/ into desktop/plugin.js via esbuild
// Usage: node tools/build.mjs

import { build } from 'esbuild';
import { mkdirSync } from 'fs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');

mkdirSync(`${ROOT}/desktop`, { recursive: true });

await build({
  entryPoints: [`${ROOT}/src/index.js`],
  outfile: `${ROOT}/desktop/plugin.js`,
  bundle: true,
  splitting: false,
  format: 'esm',
  platform: 'browser',
  external: [
    '@hermes/plugin-sdk',
    'react',
    'react/jsx-runtime',
  ],
  minify: false,
  sourcemap: true,
});

console.log('Built desktop/plugin.js');