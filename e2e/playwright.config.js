import { defineConfig } from '@playwright/test';

// Fills an empty database with the demo business, starts the real server on it, and clicks through the app.
// E2E_DATABASE_URL must point at an EMPTY database that may be thrown away.
const url = process.env.E2E_DATABASE_URL;
if (!url) throw new Error('Set E2E_DATABASE_URL to an empty database, for example postgres://postgres:test@localhost:5432/e2e');
export default defineConfig({
  testDir: '.', timeout: 45000, workers: 1, retries: 0, reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4321/', viewport: { width: 1360, height: 860 }, timezoneId: 'Asia/Kolkata', locale: 'en-IN', actionTimeout: 10000,
    screenshot: 'only-on-failure', launchOptions: process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}
  },
  webServer: {
    command: 'node scripts/demo.js && node src/server.js', cwd: '../backend', url: 'http://127.0.0.1:4321/health', timeout: 180000,
    env: { DATABASE_URL: url, DEMO_PASSWORD: 'demo-pass-123', JWT_SECRET: 'only-for-the-screen-tests-0123456789', SERVE_FRONTEND: 'true', NODE_ENV: 'production', AUTO_BACKUP: 'false', PORT: '4321' }
  }
});
