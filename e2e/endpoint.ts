import { testEndpoints } from '../tooling/testEndpoints';

export const { endpoint, port } = testEndpoints(
  process.env.LOVE20_RPC ?? 'http://127.0.0.1:8614',
  process.env.E2E_PORT ?? '5191',
);
