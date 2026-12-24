import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import baseConfig from './playwright.config.mjs';

const focusArtifact = (part) => fileURLToPath(new URL(`../../artifacts/${part}`, import.meta.url));
const appOrigin = 'http://127.0.0.1:4173';
const weeklyHarnessOrigin = 'http://127.0.0.1:4174';
const project = (name, kind, device, browserName) => ({
  name,
  testMatch: `**/${kind}.focus-regression.mjs`,
  use: {
    ...devices[device],
    browserName,
    baseURL: kind === 'actual-confirmation' ? weeklyHarnessOrigin : appOrigin,
  },
});

export default defineConfig({
  ...baseConfig,
  testMatch: '**/*.focus-regression.mjs',
  testIgnore: [],
  workers: 1,
  retries: 0,
  outputDir: focusArtifact('playwright-focus-results'),
  reporter: process.env.CI ? [
    ['list'],
    ['json', { outputFile: focusArtifact('playwright-focus-results.json') }],
    ['html', { outputFolder: focusArtifact('playwright-focus-report'), open: 'never' }],
  ] : 'list',
  projects: [
    project('actual-chromium', 'actual-confirmation', 'Desktop Chrome', 'chromium'),
    project('actual-webkit-mobile', 'actual-confirmation', 'iPhone 13', 'webkit'),
    project('month-chromium-mobile', 'month-day-sheet', 'Pixel 7', 'chromium'),
    project('month-webkit-mobile', 'month-day-sheet', 'iPhone 13', 'webkit'),
  ],
  webServer: baseConfig.webServer.filter(server => [appOrigin, weeklyHarnessOrigin].includes(server.url)),
});
