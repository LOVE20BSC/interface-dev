import { defineConfig } from '@playwright/test';
import { endpoint } from './e2e/endpoint';

const port = Number(process.env.E2E_PORT ?? 5191);
if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 8545)
  throw Error('Invalid E2E_PORT');
const baseURL = 'http://127.0.0.1:' + port;

export default defineConfig({
  testDir: './e2e',
  outputDir: 'test-results/' + port,
  // The tests share one isolated chain. Each mutating case restores its snapshot.
  workers: 1,
  fullyParallel: false,
  timeout: 90000,
  expect: { timeout: 12000 },
  use: {
    baseURL,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: 'zh-CN',
    trace: { mode: 'on', screenshots: true, snapshots: true, sources: true },
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'pnpm dev --port ' + port + ' --strictPort',
    env: { LOVE20_RPC: endpoint.origin, E2E_PORT: String(port) },
    url: baseURL,
    reuseExistingServer: false,
    timeout: 40000,
  },
});
