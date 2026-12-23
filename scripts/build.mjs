import { build } from 'esbuild';
import fs from 'node:fs';
fs.rmSync('dist', { recursive: true, force: true });
const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const common = { bundle: true, platform: 'node', format: 'esm', target: 'node22', define: { TOOL_VERSION: JSON.stringify(version) }, logLevel: 'warning' };
await Promise.all([
  build({ ...common, entryPoints: { worker: 'src/worker/main.ts', recorder: 'src/worker/recorder.ts' }, outdir: 'dist', outExtension: { '.js': '.mjs' } }),
  build({ ...common, entryPoints: { cli: 'src/cli/main.ts' }, outdir: 'dist', packages: 'external', banner: { js: '#!/usr/bin/env node' } }),
]);
fs.chmodSync('dist/cli.js', 0o755);
