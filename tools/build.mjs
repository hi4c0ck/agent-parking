// tools/build.mjs — bundle src/desktop/plugin.js into desktop/plugin.js via esbuild
// Usage: node tools/build.mjs
//
// desktop/plugin.js is a GENERATED runtime artifact (a GENERATED FILE — DO NOT
// EDIT banner is prepended to every build). The single authoring source is
// src/desktop/plugin.js — never edit desktop/plugin.js by hand; re-run this
// script after any source change so Hermes loads a bundle that matches the
// sources.
import { build } from 'esbuild';
import { mkdirSync } from 'fs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');

const BANNER = '/* GENERATED FILE — DO NOT EDIT. Authoring source: src/desktop/plugin.js. Rebuild with `node tools/build.mjs` (npm run build). */\n';

mkdirSync(`${ROOT}/desktop`, { recursive: true });

await build({
  entryPoints: [`${ROOT}/src/desktop/plugin.js`],
  outfile: `${ROOT}/desktop/plugin.js`,
  bundle: true,
  splitting: false,
  format: 'esm',
  platform: 'browser',
  banner: { js: BANNER },
  external: [
    '@hermes/plugin-sdk',
    'react',
    'react/jsx-runtime',
  ],
  minify: false,
  sourcemap: true,
});

console.log('Built desktop/plugin.js');
