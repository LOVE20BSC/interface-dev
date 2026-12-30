import { EventEmitter } from 'node:events';
import type { Chain, EIP1193Provider } from 'viem';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { connectWallet } from './walletConnection';

const chain: Chain = {
  id: 56,
  name: 'BSC',
  nativeCurrency: { name: 'BNB', symbol: 'BNB', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc.example.org'] } },
};
const address = '0x0000000000000000000000000000000000000001';
const authorize = 'eth_requestAccounts';
const switchChain = 'wallet_switchEthereumChain';
const addChain = 'wallet_addEthereumChain';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('__LOCAL__', false);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function wallet(pending?: string, error = { code: -32002 }) {
  const events = new EventEmitter();
  const stop = new AbortController();
  const notify = vi.fn();
  const request = vi.fn();
  const provider: EIP1193Provider = Object.assign(events, { request });
  const prompts: string[] = [];
  let accounts = pending === authorize ? [] : [address];
  let network = pending === switchChain || pending === addChain ? '0x1' : '0x38';
  request.mockImplementation(async ({ method }) => {
    if (method === 'eth_accounts') return accounts;
    if (method === 'eth_chainId') return network;
    prompts.push(method);
    if (method === switchChain && pending === addChain) throw { code: 4902 };
    if (method === pending) throw error;
    throw Error('Unexpected prompt: ' + method);
  });
  function approve(emit: boolean) {
    if (pending === authorize) {
      accounts = [address];
      if (emit) events.emit('accountsChanged', accounts);
    } else {
      network = '0x38';
      if (emit) events.emit('chainChanged', network);
    }
  }
  const result = connectWallet(provider, chain, stop.signal, notify);
  return { result, request, prompts, notify, stop, approve };
}

it('reuses an authorized account without another prompt', async () => {
  const { result, prompts } = wallet();
  await expect(result).resolves.toBe(address);
  expect(prompts).toEqual([]);
});

const readCases = [
  ['eth_accounts', 'walletAccountsUnavailable'],
  ['eth_chainId', 'walletChainUnavailable'],
  ['afterSwitch', 'walletChainUnavailable'],
] as const;

function interruptedRead(stage: (typeof readCases)[number][0], failures: number) {
  const stop = new AbortController();
  const notify = vi.fn();
  const request = vi.fn();
  const provider: EIP1193Provider = Object.assign(new EventEmitter(), { request });
  const prompts: string[] = [];
  const reads: number[] = [];
  const start = Date.now();
  const target = stage === 'afterSwitch' ? 'eth_chainId' : stage;
  let network = stage === 'afterSwitch' ? '0x1' : '0x38';
  request.mockImplementation(async ({ method }) => {
    if (method === target && network === '0x38') {
      reads.push(Date.now() - start);
      if (reads.length <= failures)
        throw { code: -32603, data: { originalError: { code: -32002 } } };
    }
    if (method === 'eth_accounts') return [address];
    if (method === 'eth_chainId') return network;
    prompts.push(method);
    if (method !== switchChain) throw Error('Unexpected prompt: ' + method);
    network = '0x38';
    return null;
  });
  const result = connectWallet(provider, chain, stop.signal, notify);
  return { result, notify, stop, reads, prompts };
}

for (const [stage, reason] of readCases) {
  it('retries an unavailable read without prompting again: ' + stage, async () => {
    const { result, notify, reads, prompts } = interruptedRead(stage, 2);
    await Promise.all([expect(result).resolves.toBe(address), vi.runAllTimersAsync()]);
    expect(reads).toEqual([0, 150, 550]);
    expect(prompts).toEqual(stage === 'afterSwitch' ? [switchChain] : []);
    expect(notify.mock.calls.flat()).toEqual(['walletConnect', 'walletSwitch']);
  });

  it('reports the unavailable read after three attempts: ' + stage, async () => {
    const { result, notify, reads, prompts } = interruptedRead(stage, 3);
    const error = result.catch((cause: unknown) => cause);
    await vi.runAllTimersAsync();
    expect(await error).toBeInstanceOf(Error);
    expect(await error).toMatchObject({ reason });
    expect(reads).toEqual([0, 150, 550]);
    expect(prompts).toEqual(stage === 'afterSwitch' ? [switchChain] : []);
    expect(notify).not.toHaveBeenCalledWith('waitAccount');
    expect(notify).not.toHaveBeenCalledWith('waitNetwork');
  });

  it('stops read retries when the sheet closes: ' + stage, async () => {
    const { result, stop, reads, prompts } = interruptedRead(stage, 2);
    await vi.advanceTimersByTimeAsync(100);
    stop.abort();
    await Promise.all([expect(result).rejects.toBe(stop.signal.reason), vi.runAllTimersAsync()]);
    expect(reads).toEqual([0]);
    expect(prompts).toEqual(stage === 'afterSwitch' ? [switchChain] : []);
    expect(vi.getTimerCount()).toBe(0);
  });
}

for (const method of [authorize, switchChain, addChain]) {
  it('does not wait for a user prompt when RPC is paused during ' + method, async () => {
    const failure = {
      code: -32002,
      message: 'RPC endpoint returned too many errors, retrying in 0.5 minutes.',
    };
    const { result, notify, prompts } = wallet(method, failure);
    const assertion = expect(result).rejects.toMatchObject({
      reason: 'walletRpcPaused',
      retryAfterSeconds: 30,
    });
    await Promise.all([assertion, vi.runAllTimersAsync()]);
    expect(notify).not.toHaveBeenCalledWith('waitNetwork');
    expect(notify).not.toHaveBeenCalledWith('waitAccount');
    expect(prompts).toEqual(method === addChain ? [switchChain, addChain] : [method]);
  });

  it.each(['event', 'poll'])(
    'resumes pending ' + method + ' by %s without repeating the prompt',
    async (mode) => {
      const { result, notify, prompts, request, approve } = wallet(method);
      const complete = vi.fn();
      void result.then(complete, complete);
      await vi.advanceTimersByTimeAsync(0);
      expect(notify).toHaveBeenCalledWith(method === authorize ? 'waitAccount' : 'waitNetwork');
      expect(complete).not.toHaveBeenCalled();
      if (mode === 'poll') {
        const count = request.mock.calls.length;
        await vi.advanceTimersByTimeAsync(1500);
        expect(request).toHaveBeenCalledTimes(count + 1);
        approve(false);
        await vi.advanceTimersByTimeAsync(1499);
        expect(request).toHaveBeenCalledTimes(count + 1);
      } else approve(true);
      await vi.advanceTimersByTimeAsync(mode === 'event' ? 0 : 1);
      expect(complete).toHaveBeenCalledOnce();
      await expect(result).resolves.toBe(address);
      expect(prompts).toEqual(method === addChain ? [switchChain, addChain] : [method]);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
}

it('stops checking as soon as the connection is cancelled', async () => {
  const { result, request, stop, approve } = wallet(switchChain);
  await vi.advanceTimersByTimeAsync(0);
  const count = request.mock.calls.length;
  stop.abort();
  await expect(result).rejects.toBe(stop.signal.reason);
  approve(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(request).toHaveBeenCalledTimes(count);
  expect(vi.getTimerCount()).toBe(0);
});

it('ends the pending request after 60 seconds of read-only checks', async () => {
  const { result, prompts, request } = wallet(authorize);
  const complete = vi.fn();
  void result.then(complete, complete);
  await vi.advanceTimersByTimeAsync(59_999);
  expect(complete).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(complete).toHaveBeenCalledOnce();
  await expect(result).rejects.toThrow('walletTimeout');
  expect(prompts).toEqual([authorize]);
  const count = request.mock.calls.length;
  await vi.advanceTimersByTimeAsync(3000);
  expect(request).toHaveBeenCalledTimes(count);
});

it('propagates a user rejection immediately', async () => {
  const error = { code: 4001 };
  const { result, prompts } = wallet(authorize, error);
  await expect(result).rejects.toBe(error);
  expect(prompts).toEqual([authorize]);
  expect(vi.getTimerCount()).toBe(0);
});
