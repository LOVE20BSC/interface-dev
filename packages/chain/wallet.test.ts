import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sendWrite, type WriteRequest } from './wallet';

const { client, owner, verifyDeployment } = vi.hoisted(() => {
  vi.stubGlobal('__LOCAL__', false);
  vi.stubGlobal('__E2E__', false);
  return {
    client: {
      getBlock: vi.fn(),
      call: vi.fn(),
      getTransaction: vi.fn(),
      waitForTransactionReceipt: vi.fn(),
    },
    owner: vi.fn(),
    verifyDeployment: vi.fn(),
  };
});
vi.mock('./deployment', () => ({
  client,
  owner,
  verifyDeployment,
  deployment: { chainId: 56 },
  addresses: { Multicall3: '0xcA11bde05977b3631167028862bE2a173976CA11' },
}));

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
const minedHash = '0x02';
const original = {
  hash,
  nonce: 12,
  from: identity.account,
  to: call.address,
  input: call.data,
  value: 0n,
};
const receipt = {
  status: 'success',
  transactionHash: hash,
  from: identity.account,
  to: call.address,
};
const provider = vi.fn();
const broadcast = vi.fn();
const send = (request: WriteRequest) => sendWrite(identity, request, () => true, broadcast);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('__LOCAL__', false);
  vi.stubGlobal('__E2E__', false);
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
  client.getTransaction.mockResolvedValue(original);
  client.waitForTransactionReceipt.mockResolvedValue(receipt);
});

afterEach(() => {
  vi.useRealTimers();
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
  expect(client.getTransaction).toHaveBeenCalledWith({ hash });
});

function replace(reason: string, changes = {}, status = 'success') {
  const transaction = { ...original, hash: minedHash, ...changes };
  const transactionReceipt = { ...receipt, transactionHash: minedHash, to: transaction.to, status };
  client.waitForTransactionReceipt.mockImplementationOnce(async ({ onReplaced }) => {
    onReplaced({ reason, replacedTransaction: original, transaction, transactionReceipt });
    return transactionReceipt;
  });
}

it('returns and records the mined hash when only the gas price changes', async () => {
  replace('repriced');
  await expect(send({ ...call, check: vi.fn() })).resolves.toBe(minedHash);
  expect(broadcast.mock.calls).toEqual([[hash], [minedHash, hash]]);
  expect(client.getTransaction).not.toHaveBeenCalled();
});

it.each([
  ['cancelled', { to: identity.account, input: '0x' }, 'success', 'cancelled'],
  ['replaced', { input: '0x12345679' }, 'success', 'failed'],
  ['repriced', { input: '0x12345679' }, 'success', 'failed'],
  ['repriced', { value: 1n }, 'success', 'failed'],
  ['repriced', {}, 'reverted', 'failed'],
] as const)('records but rejects %s %o (%s)', async (reason, changes, status, error) => {
  replace(reason, changes, status);
  await expect(send({ ...call, check: vi.fn() })).rejects.toThrow(error);
  expect(broadcast.mock.calls).toEqual([[hash], [minedHash, hash]]);
});

it('rejects a different nonce or an unannounced change of hash', async () => {
  replace('repriced', { nonce: 13 });
  await expect(send({ ...call, check: vi.fn() })).rejects.toThrow('failed');
  client.waitForTransactionReceipt.mockResolvedValueOnce({
    ...receipt,
    transactionHash: minedHash,
  });
  await expect(send({ ...call, check: vi.fn() })).rejects.toThrow('failed');
  expect(broadcast.mock.calls).toEqual([[hash], [hash]]);
});

it('checks the actual input and payment even when a wallet returns the mined hash directly', async () => {
  client.getTransaction.mockResolvedValueOnce({ ...original, input: '0x12345679' });
  await expect(send({ ...call, check: vi.fn() })).rejects.toThrow('failed');
  await expect(send({ ...call, value: 2n, check: vi.fn() })).rejects.toThrow('failed');
  client.getTransaction.mockResolvedValueOnce({ ...original, value: 2n });
  await expect(send({ ...call, value: 2n, check: vi.fn() })).resolves.toBe(hash);
});

it('keeps the broadcast hash pending when the receipt times out', async () => {
  client.waitForTransactionReceipt.mockRejectedValueOnce(Error('timeout'));
  await expect(send({ ...call, check: vi.fn() })).rejects.toThrow('pending');
  expect(broadcast.mock.calls).toEqual([[hash]]);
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

it.each([
  ['0xc', '0xab', undefined],
  ['0xd', '0xab', 'walletBlockUnavailable'],
  ['0xc', '0xcd', 'changed'],
] as const)(
  'only accepts the latest block at the pinned height and hash (%s, %s)',
  async (number, hash, reason) => {
    provider.mockImplementation(async ({ method, params }) => {
      if (method === 'eth_chainId') return '0x38';
      if (method === 'eth_accounts') return [identity.account];
      if (method === 'eth_getBlockByNumber') {
        if (params[0] !== 'latest') throw { code: -32002 };
        return { number, hash };
      }
      if (method === 'eth_sendTransaction') return original.hash;
      throw Error(method);
    });
    const check = vi.fn();
    const result = send({ ...call, check });
    if (reason) {
      await expect(result).rejects.toThrow(reason);
      expect(client.call).not.toHaveBeenCalled();
      expect(check).not.toHaveBeenCalled();
      expect(broadcast).not.toHaveBeenCalled();
    } else {
      await expect(result).resolves.toBe(original.hash);
      expect(broadcast).toHaveBeenCalledWith(original.hash);
    }
    const reads = provider.mock.calls
      .map(([request]) => request)
      .filter((r) => r.method === 'eth_getBlockByNumber');
    expect(reads.map((r) => r.params)).toEqual([
      ['0xc', false],
      ['0xc', false],
      ['0xc', false],
      ['latest', false],
    ]);
  },
);

it('never retries a signature rejected with resource unavailable', async () => {
  provider.mockImplementation(async ({ method }) => {
    if (method === 'eth_chainId') return '0x38';
    if (method === 'eth_accounts') return [identity.account];
    if (method === 'eth_getBlockByNumber') return { hash: '0xab' };
    throw { code: -32002 };
  });
  await expect(send({ ...call, check: vi.fn() })).rejects.toMatchObject({ code: -32002 });
  expect(provider.mock.calls.filter(([r]) => r.method === 'eth_sendTransaction')).toHaveLength(1);
  expect(broadcast).not.toHaveBeenCalled();
});

const headHash = '0x' + 'bc'.repeat(32);
const paused = {
  code: -32002,
  message:
    'RPC endpoint returned too many errors, retrying in 0.5 minutes. Consider using a different RPC endpoint.',
};

it.each(['pinned', 'latest', 'pending'])(
  'stops at the first explicit wallet RPC cooldown during the %s read',
  async (stage) => {
    vi.useFakeTimers();
    const reads: string[] = [];
    provider.mockImplementation(async ({ method, params }) => {
      if (method === 'eth_chainId') return '0x38';
      if (method === 'eth_accounts') return [identity.account];
      if (method === 'eth_getBlockByNumber' || method === 'eth_call') {
        const tag =
          method === 'eth_call' ? 'pending' : params[0] === 'latest' ? 'latest' : 'pinned';
        reads.push(tag);
        if (tag === stage) throw { code: -32603, data: { originalError: paused } };
        throw { code: -32002 };
      }
      throw Error(method);
    });
    const check = vi.fn();
    const result = expect(send({ ...call, check })).rejects.toMatchObject({
      reason: 'walletRpcPaused',
      retryAfterSeconds: 30,
    });
    await Promise.all([result, vi.runAllTimersAsync()]);
    expect(reads.filter((read) => read === stage)).toHaveLength(1);
    expect(reads.at(-1)).toBe(stage);
    expect(check).not.toHaveBeenCalled();
    expect(provider.mock.calls.some(([r]) => r.method === 'eth_sendTransaction')).toBe(false);
  },
);

it.each([
  ['matching', headHash, undefined],
  ['different', '0x' + 'de'.repeat(32), 'walletBlockMismatch'],
  ['missing', '0x' + '00'.repeat(32), 'walletBlockUnavailable'],
  ['malformed', '0x1234', 'walletBlockUnavailable'],
  ['unsupported', null, 'walletBlockUnavailable'],
  ['switched account', headHash, 'walletAccountChanged'],
] as const)(
  'checks the pinned block through the wallet contract call: %s',
  async (scenario, value, reason) => {
    vi.useFakeTimers();
    client.getBlock.mockResolvedValue({ number: 12n, hash: headHash });
    let account: string = identity.account;
    provider.mockImplementation(async ({ method }) => {
      if (method === 'eth_chainId') return '0x38';
      if (method === 'eth_accounts') return [account];
      if (method === 'eth_getBlockByNumber') throw { code: -32002 };
      if (method === 'eth_call') {
        if (scenario === 'switched account') account = call.address;
        if (!value) throw { code: -32601 };
        return value;
      }
      if (method === 'eth_sendTransaction') return hash;
      throw Error(method);
    });
    const result = send({ ...call, check: vi.fn() });
    const assertion = reason
      ? expect(result).rejects.toMatchObject({ reason })
      : expect(result).resolves.toBe(hash);
    await Promise.all([assertion, vi.runAllTimersAsync()]);
    expect(provider.mock.calls.filter(([r]) => r.method === 'eth_call')).toHaveLength(1);
    expect(provider.mock.calls.filter(([r]) => r.method === 'eth_sendTransaction')).toHaveLength(
      reason ? 0 : 1,
    );
    expect(broadcast).toHaveBeenCalledTimes(reason ? 0 : 1);
  },
);
