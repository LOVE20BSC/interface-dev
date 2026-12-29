import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  // The tests share one isolated chain. Each mutating case restores its snapshot.
  workers: 1,
  fullyParallel: false,
  timeout: 90000,
  expect: { timeout: 12000 },
  use: {
    baseURL: 'http://127.0.0.1:5191',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: 'zh-CN',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'pnpm dev --port 5191 --strictPort',
    url: 'http://127.0.0.1:5191',
    reuseExistingServer: false,
    timeout: 40000,
  },
});
