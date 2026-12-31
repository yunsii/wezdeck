import { defineConfig } from 'vitest/config'

// Headless Chromium needs no display, yet its GPU process connects to the
// one WAYLAND_DISPLAY / DISPLAY name (WSLg). When WSLg stops answering, that
// process never finishes starting and the page paints no frame at all:
// every test waiting on a frame timed out (2026-12-31, docs/web-jank.md).
// Test workers inherit this process's environment.
delete process.env.WAYLAND_DISPLAY
delete process.env.DISPLAY

export default defineConfig({
  test: {
    include: ['tests/**/*.cdp.test.ts'],
    // refuse a stack built from other sources than the ones under test
    globalSetup: ['tests/version.setup.ts'],
    // each file starts from an empty WezDeck session store
    // and fails fast when the stack stops serving one whole build
    // (stack-health.setup.ts) instead of timing out test by test
    setupFiles: ['tests/stack-health.setup.ts', 'tests/session-store.setup.ts'],
    // the files share one test stack (attention file, device approvals):
    // run them one after another so none rewrites another's fixtures
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
})
