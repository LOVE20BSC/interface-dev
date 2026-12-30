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

for (const method of [authorize, switchChain, addChain]) {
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
