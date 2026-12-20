import { defineConfig } from '@playwright/test';
import localConfig from './playwright.config.mjs';

export default defineConfig({
  ...localConfig,
  testMatch: '**/workflow-security.spec.js',
  use: { ...localConfig.use, browserName: 'firefox' },
});
