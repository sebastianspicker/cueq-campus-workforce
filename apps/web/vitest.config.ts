import { defineConfig } from 'vitest/config';

/** Pure functions and static markup; behaviour in the browser is checked there. */
export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
