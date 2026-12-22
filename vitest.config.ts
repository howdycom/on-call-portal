import { defineConfig } from 'vitest/config'

export default defineConfig({
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    include: ['test/**/*.test.{ts,tsx}'],
    setupFiles: ['test/support/setup.ts'],
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
    coverage: {
      provider: 'v8',
      // Every file of the portal counts, also the ones that no test loads.
      include: ['src/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}'],
      reporter: ['text', 'json-summary', 'lcov', 'html'],
      reportOnFailure: true,
      skipFull: true,
      // A change that leaves something without a test does not pass.
      thresholds: { lines: 100, functions: 100, branches: 100, statements: 100 },
    },
  },
})
