import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isHostedDev, verifyTestAccess } from './testAccess';

const mock = vi.hoisted(() => ({
  deployment: { chainId: 31337, rpc: '' },
  client: { request: vi.fn(), getBlockNumber: vi.fn() },
  owner: vi.fn(),
  verifyDeployment: vi.fn(),
}));
vi.mock('../../../packages/chain/deployment', () => mock);

const roles = ['owner', 'member', 'provider', 'partner', 'governor', 'verifier'].map((id, i) => ({
  id,
  name: id,
  memberId: String(i + 1),
  address: '0x' + (i + 10).toString(16).repeat(40),
}));
const accounts = roles.map(({ address }) => address).reverse();
const metadata = { clientVersion: 'anvil/v1', instanceId: 'first', chainId: 31337 };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('__LOCAL__', true);
  vi.stubGlobal('__SCENARIOS__', { round: '9', roles });
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('top', globalThis);
  vi.stubGlobal('location', new URL('https://pages.example/app/'));
  mock.deployment.chainId = 31337;
  mock.deployment.rpc = 'http://127.0.0.1:8571';
  mock.verifyDeployment.mockResolvedValue(true);
  mock.client.getBlockNumber.mockResolvedValue(123n);
  mock.client.request.mockImplementation(async ({ method }) => {
    if (method === 'anvil_metadata') return metadata;
    if (method === 'eth_accounts') return accounts;
    throw Error(method);
  });
  mock.owner.mockImplementation(async (id: bigint) => roles[Number(id) - 1].address);
});

afterEach(() => vi.unstubAllGlobals());

it('offers access only on a top-level hosted HTTPS dev page', () => {
  expect(isHostedDev()).toBe(true);
  mock.deployment.rpc = 'https://localhost:8571/';
  expect(isHostedDev()).toBe(true);
  vi.stubGlobal('__LOCAL__', false);
  expect(isHostedDev()).toBe(false);
  vi.stubGlobal('__LOCAL__', true);
  mock.deployment.chainId = 56;
  expect(isHostedDev()).toBe(false);
  mock.deployment.chainId = 31337;
  vi.stubGlobal('top', {});
  expect(isHostedDev()).toBe(false);
  vi.stubGlobal('top', globalThis);
  for (const page of ['http://pages.example', 'https://localhost', 'https://127.0.0.1']) {
    vi.stubGlobal('location', new URL(page));
    expect(isHostedDev()).toBe(false);
  }
  expect(mock.client.request).not.toHaveBeenCalled();
});

it.each([
  'invalid',
  'http://127.0.0.1:8545',
  'http://localhost:08545',
  'http://127.0.0.1:0',
  'http://127.0.0.1',
  'http://127.1:8571',
  'https://rpc.example:8571',
  'ws://localhost:8571',
  'http://localhost:8571/path',
  'http://localhost:8571?redirect=1',
  'http://localhost:8571/#part',
  'http://user@localhost:8571',
])('rejects %s before reading the node', async (rpc) => {
  mock.deployment.rpc = rpc;
  expect(isHostedDev()).toBe(false);
  await expect(verifyTestAccess()).rejects.toThrow('endpoint');
  expect(mock.client.request).not.toHaveBeenCalled();
  expect(mock.verifyDeployment).not.toHaveBeenCalled();
});

it('checks all six wallets and NFT owners at one block and returns the instance ID', async () => {
  await expect(verifyTestAccess()).resolves.toBe(metadata.instanceId);
  expect(mock.verifyDeployment).toHaveBeenCalledOnce();
  expect(mock.owner.mock.calls).toEqual(roles.map(({ memberId }) => [BigInt(memberId), 123n]));
});

it.each([
  { forkedNetwork: { chainId: 56 } },
  { chainId: 56 },
  { clientVersion: 'other/v1' },
  { instanceId: '' },
  { instanceId: 1 },
])('rejects incompatible node metadata %o', async (change) => {
  mock.client.request.mockResolvedValueOnce({ ...metadata, ...change });
  await expect(verifyTestAccess()).rejects.toThrow('network');
});

it('accepts six distinct NFTs held by one verified wallet', async () => {
  const address = roles[0].address;
  vi.stubGlobal('__SCENARIOS__', { roles: roles.map((role) => ({ ...role, address })) });
  mock.owner.mockResolvedValue(address);
  await expect(verifyTestAccess()).resolves.toBe(metadata.instanceId);
});

it('rejects incomplete or duplicated scenario roles', async () => {
  vi.stubGlobal('__SCENARIOS__', { roles: roles.slice(1) });
  await expect(verifyTestAccess()).rejects.toThrow('scenarios');
  vi.stubGlobal('__SCENARIOS__', { roles: [{ ...roles[0], id: 'member' }, ...roles.slice(1)] });
  await expect(verifyTestAccess()).rejects.toThrow('scenarios');
  expect(mock.client.request).not.toHaveBeenCalled();
});

it('propagates deployment errors and rejects a missing signer or a transferred NFT', async () => {
  mock.verifyDeployment.mockRejectedValueOnce(Error('binding'));
  await expect(verifyTestAccess()).rejects.toThrow('binding');
  mock.client.request.mockResolvedValueOnce(metadata).mockResolvedValueOnce(accounts.slice(1));
  await expect(verifyTestAccess()).rejects.toThrow('accounts');
  mock.owner.mockResolvedValueOnce(roles[1].address);
  await expect(verifyTestAccess()).rejects.toThrow('owner');
});

it('rejects a node restart during verification', async () => {
  mock.client.request
    .mockResolvedValueOnce(metadata)
    .mockResolvedValueOnce(accounts)
    .mockResolvedValueOnce({ ...metadata, instanceId: 'second' });
  await expect(verifyTestAccess()).rejects.toThrow('changed');
});
