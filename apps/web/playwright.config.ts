import { defineConfig } from '@playwright/test';

// Only the export self-containment check runs through Playwright (see
// src/lib/export/__tests__/self-contained.test.ts) -- it needs a real browser to prove the
// exported file has zero network dependencies, which a DOM-less test runner can't verify.
// No webServer/baseURL: the test opens the generated file directly via file://.
export default defineConfig({
  testDir: './src/lib/export/__tests__',
  fullyParallel: true,
  reporter: 'list',
});
