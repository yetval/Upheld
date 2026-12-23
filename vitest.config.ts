import { defineConfig } from 'vitest/config';
// Real CLI files run side by side, but never enough containers at once to crowd the Docker VM.
export default defineConfig({ test: { maxWorkers: 4, testTimeout: 60_000, hookTimeout: 60_000 } });
