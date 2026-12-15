import { defineConfig } from '@playwright/test';

export default defineConfig({
  globalSetup: './tests/start-server.mjs',
  testDir: './tests',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    browserName: 'chromium',
    serviceWorkers: 'block',
  },
});
