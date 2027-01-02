import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PublicClient } from 'viem';
import { anvilInstance } from './anvil';
import { controlPhase } from './phaseRpc';
import { local, sendWrite, type Identity } from './wallet';

const { request, getBlock, call } = vi.hoisted(() => {
  vi.stubGlobal('__LOCAL__', true);
  vi.stubGlobal('location', new URL('http://127.0.0.1:5190/'));
  return { request: vi.fn(), getBlock: vi.fn(), call: vi.fn() };
});
vi.mock('./deployment', () => ({
  deployment: { chainId: 31337 },
  client: { request, getBlock, call },
  verifyDeployment: vi.fn(),
  owner: () => identity.account,
}));

const identity = {
  account: '0x0000000000000000000000000000000000000001',
  id: 1n,
  name: 'Owner',
} as const;
const address = '0x0000000000000000000000000000000000000002';
const metadata = { chainId: 31337, clientVersion: 'anvil/v1', instanceId: 'node' };
const wallet = vi.fn();
const writes: string[] = [];
let active: Identity | undefined;
const client = {
  request,
  getBlock,
  getChainId: async () => 31337,
  transport: { url: 'http://127.0.0.1:8614' },
  readContract: async ({ functionName }: { functionName: string }) => {
    if (functionName === 'observations') return [[90n], [10n], 1n];
    if (functionName === 'phaseInfo') return [128n, 33n];
    if (functionName === 'currentPhase') return 3n;
    return 2n;
  },
} as unknown as PublicClient;
const run = (action: 'sample' | 'sync') =>
  controlPhase(client, address, action, 1, metadata.instanceId, () => active);

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('__LOCAL__', true);
  vi.stubGlobal('__E2E__', false);
  vi.stubGlobal('window', { ethereum: { request: wallet } });
  vi.stubGlobal('__SCENARIOS__', {
    roles: [{ id: 'owner', address: identity.account, memberId: '1' }],
  });
  active = identity;
  writes.length = 0;
  getBlock.mockResolvedValue({ number: 100n, timestamp: 200n, hash: '0xab' });
  request.mockImplementation(async ({ method }) => {
    if (method === 'anvil_metadata') return metadata;
    if (method === 'txpool_status') return { pending: '0x0', queued: '0x0' };
    if (method === 'anvil_getIntervalMining') return null;
    if (method === 'anvil_getAutomine') return false;
    writes.push(method);
  });
  wallet.mockImplementation(async ({ method }) => {
    if (method === 'eth_chainId') return '0x7a69';
    if (method === 'eth_accounts') return [identity.account];
    if (method === 'eth_getBlockByNumber') return { number: '0x64', hash: '0xab' };
    if (method === 'eth_sendTransaction') throw { code: 4001 };
    throw Error(method);
  });
});
afterEach(() => vi.unstubAllGlobals());

it.each([
  { chainId: 56 },
  { clientVersion: 'other/v1' },
  { instanceId: '  ' },
  { instanceId: 1 },
  { forkedNetwork: { chainId: 56 } },
])('rejects incompatible Anvil metadata %o', async (change) => {
  request.mockResolvedValueOnce({ ...metadata, ...change });
  await expect(anvilInstance(client)).rejects.toThrow('network');
});

it('blocks a cached role on the local dev chain before simulation or direct RPC', async () => {
  expect(local).toBe(true);
  const stale = { ...identity, role: 'owner' };
  const payload = { address, data: '0x12', memberId: 1n, check: vi.fn() } as const;
  await expect(sendWrite(stale, payload, () => true, vi.fn())).rejects.toThrow('changed');
  expect(call).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  active = stale;
  await expect(run('sync')).rejects.toThrow('account');
  expect(writes).toEqual([]);
});

it('blocks ordinary wallet writes before signing when Anvil is paused', async () => {
  const payload = { address, data: '0x12', memberId: 1n, check: vi.fn() } as const;
  await expect(sendWrite(identity, payload, () => true, vi.fn())).rejects.toThrow('paused');
  expect(wallet.mock.calls.some(([r]) => r.method === 'eth_sendTransaction')).toBe(false);
  expect(writes).toEqual([]);
});

it.each([
  { automatic: true, interval: null },
  { automatic: false, interval: 9 },
])('allows wallet signing with mining enabled %o', async ({ automatic, interval }) => {
  request.mockImplementation(async ({ method }) => {
    if (method === 'anvil_getIntervalMining') return interval;
    if (method === 'anvil_getAutomine') return automatic;
    throw Error(method);
  });
  const payload = { address, data: '0x12', memberId: 1n, check: vi.fn() } as const;
  await expect(sendWrite(identity, payload, () => true, vi.fn())).rejects.toThrow('cancelled');
  expect(wallet.mock.calls.filter(([r]) => r.method === 'eth_sendTransaction')).toHaveLength(1);
});

it.each(['sync', 'sample'] as const)(
  'requires the app session before %s changes mining',
  async (action) => {
    active = undefined;
    await expect(run(action)).rejects.toThrow('account');
    expect(wallet).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  },
);

it('leaves mining alone if the wallet sees another node', async () => {
  getBlock.mockResolvedValue({ number: 100n, hash: '0xcd' });
  await expect(run('sample')).rejects.toThrow('changed');
  expect(writes).toEqual([]);
});

it('pins the session even when it changes during the initial node check', async () => {
  const pending = run('sample');
  active = { ...identity, account: address };
  await expect(pending).rejects.toThrow('account');
  expect(writes).toEqual([]);
});

it('requests the connected account once and stops at rejection before mining', async () => {
  await expect(run('sync')).rejects.toMatchObject({ code: 4001 });
  const sent = wallet.mock.calls.filter(([r]) => r.method === 'eth_sendTransaction');
  expect(sent).toHaveLength(1);
  expect(sent[0][0].params[0]).toMatchObject({ from: identity.account, to: address });
  expect(writes).toEqual(['anvil_setIntervalMining', 'anvil_setAutomine']);
});
