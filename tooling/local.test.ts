import { expect, it } from 'vitest';
import { options } from './local.mjs';
import { testEndpoints } from './testEndpoints';

it('keeps timed development mining independent of acceptance and sync', () => {
  expect(options(['start'])).toMatchObject({
    chain: { port: 8571, pinned: false, timedMining: true },
    web: { port: 5190, rpc: 'http://127.0.0.1:8571' },
  });
  expect(options(['test'])).toMatchObject({
    chain: { port: 8614, pinned: false, timedMining: false },
    web: { port: 5191, rpc: 'http://127.0.0.1:8614' },
  });
  expect(options(['sync']).chain.timedMining).toBe(false);
  expect(
    options(['test', '--', '--test-port', '8726', '--e2e-port', '5296', '--pinned']),
  ).toMatchObject({
    chain: { port: 8726, pinned: true },
    web: { port: 5296, rpc: 'http://127.0.0.1:8726' },
  });
});

it('requires explicit confirmation for a reset, including a custom chain', () => {
  expect(() => options(['reset', '--port', '8727'])).toThrow('--yes');
  expect(options(['reset', '--yes', '--port', '8727']).chain).toMatchObject({
    port: 8727,
    timedMining: true,
  });
  expect(() => options(['stop', '--yes'])).toThrow();
});

it.each([
  ['http://127.0.0.1:8571', '5191'],
  ['http://localhost:8545', '5191'],
  ['http://localhost:8614', '5190'],
  ['http://localhost:8614', '8614'],
  ['http://localhost:8614', ''],
  ['https://rpc.example:8614', '5191'],
  ['http://localhost:8614/other', '5191'],
])('rejects unsafe Playwright endpoints %s and %s', (rpc, port) => {
  expect(() => testEndpoints(rpc, port)).toThrow();
});

it.each([
  ['start', '--port', '8545'],
  ['reset', '--yes', '--port', '8614'],
  ['test', '--test-port', '8571'],
  ['test', '--e2e-port', '5190'],
  ['test', '--port', '8727'],
  ['test', '--test-port', '5296', '--e2e-port', '5296'],
  ['sync', '--port', '8571.0'],
  ['start', '--web-port', '65536'],
])('rejects conflicting or invalid ports before accessing a node: %s %s %s', (...args) => {
  expect(() => options(args)).toThrow();
});
