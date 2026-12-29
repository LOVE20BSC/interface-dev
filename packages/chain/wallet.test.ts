import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sendWrite, type WriteRequest } from './wallet';

const { client, owner, verifyDeployment } = vi.hoisted(() => {
  vi.stubGlobal('__LOCAL__', false);
  return {
    client: { getBlock: vi.fn(), call: vi.fn(), waitForTransactionReceipt: vi.fn() },
    owner: vi.fn(),
    verifyDeployment: vi.fn(),
  };
});
vi.mock('./deployment', () => ({ client, owner, verifyDeployment, deployment: { chainId: 56 } }));

const identity = {
  id: 4n,
  account: '0x0000000000000000000000000000000000000004',
  name: 'Alice',
} as const;
const call = {
  memberId: identity.id,
  address: '0x0000000000000000000000000000000000000001',
  data: '0x12345678',
} as const;
const hash = '0x01';
const provider = vi.fn();
const broadcast = vi.fn();
const send = (request: WriteRequest) => sendWrite(identity, request, () => true, broadcast);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('__LOCAL__', false);
  vi.stubGlobal('window', { ethereum: { request: provider } });
  owner.mockResolvedValue(identity.account);
  client.getBlock.mockResolvedValue({ number: 12n, hash: '0xab' });
  provider.mockImplementation(async ({ method }) => {
    if (method === 'eth_chainId') return '0x38';
    if (method === 'eth_accounts') return [identity.account];
    if (method === 'eth_getBlockByNumber') return { hash: '0xab' };
    if (method === 'eth_sendTransaction') return hash;
    throw Error(method);
  });
  client.waitForTransactionReceipt.mockResolvedValue({
    status: 'success',
    transactionHash: hash,
    from: identity.account,
    to: call.address,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it('checks the exact payload before simulation and broadcasting', async () => {
  const check = vi.fn().mockResolvedValue(undefined);
  await expect(send({ ...call, check })).resolves.toBe(hash);
  expect(verifyDeployment).toHaveBeenCalledOnce();
  expect(check).toHaveBeenCalledWith(call);
  expect(check).toHaveBeenCalledBefore(client.call);
  expect(client.call).toHaveBeenCalledWith({
    account: identity.account,
    to: call.address,
    data: call.data,
    batch: false,
  });
  expect(provider).toHaveBeenCalledWith({
    method: 'eth_sendTransaction',
    params: [{ from: identity.account, to: call.address, data: call.data }],
  });
  expect(broadcast).toHaveBeenCalledWith(hash);
});

it('propagates adapter rejections and releases the account for a corrected request', async () => {
  const check = vi.fn().mockRejectedValueOnce(Error('invalidIntent')).mockResolvedValue(undefined);
  await expect(send({ ...call, check })).rejects.toThrow('invalidIntent');
  expect(client.call).not.toHaveBeenCalled();
  expect(broadcast).not.toHaveBeenCalled();
  await expect(send({ ...call, check })).resolves.toBe(hash);
});

it('stops if the member owner or the checked wallet changes', async () => {
  const check = vi.fn().mockResolvedValue(undefined);
  owner.mockResolvedValueOnce(call.address);
  await expect(send({ ...call, check })).rejects.toThrow('changed');
  expect(check).not.toHaveBeenCalled();
  const replacement = vi.fn();
  client.call.mockImplementationOnce(async () =>
    vi.stubGlobal('window', { ethereum: { request: replacement } }),
  );
  await expect(send({ ...call, check })).rejects.toThrow('changed');
  expect(replacement).not.toHaveBeenCalled();
  expect(broadcast).not.toHaveBeenCalled();
});
