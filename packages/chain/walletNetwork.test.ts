import type { Chain, EIP1193Provider } from 'viem';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ensureWalletNetwork, walletErrorKind, walletNetworkName } from './walletNetwork';

const chain: Chain = {
  id: 31337,
  name: 'development',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['http://127.0.0.1:8571'] } },
};

beforeEach(() => {
  vi.stubGlobal('__LOCAL__', true);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function wallet() {
  const request = vi.fn();
  const provider: EIP1193Provider = { request, on: vi.fn(), removeListener: vi.fn() };
  const connect = (target = chain, active: () => void = vi.fn()) =>
    ensureWalletNetwork(provider, target, active);
  return { connect, request, methods: () => request.mock.calls.map(([call]) => call.method) };
}

it('uses the local name only in development and names both BNB networks', () => {
  expect(walletNetworkName(chain)).toBe('LOVE20 Anvil');
  vi.stubGlobal('__LOCAL__', false);
  expect(walletNetworkName(chain)).toBe('development');
  expect(walletNetworkName({ ...chain, id: 56 })).toBe('BNB Smart Chain');
  expect(walletNetworkName({ ...chain, id: 97 })).toBe('BNB Smart Chain Testnet');
  expect(walletNetworkName({ ...chain, id: 1, name: 'Ethereum' })).toBe('Ethereum');
});

it('leaves the active network alone and verifies a switch to an existing network', async () => {
  const { connect, request, methods } = wallet();
  request.mockResolvedValueOnce('0x7A69');
  await connect();
  expect(methods()).toEqual(['eth_chainId']);
  request
    .mockClear()
    .mockResolvedValueOnce('0x1')
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce('0x7a69');
  await connect();
  expect(methods()).toEqual(['eth_chainId', 'wallet_switchEthereumChain', 'eth_chainId']);
  expect(request).toHaveBeenNthCalledWith(2, {
    method: 'wallet_switchEthereumChain',
    params: [{ chainId: '0x7a69' }],
  });
});

it('adds a missing local network after nested 4902 and recognizes an automatic switch', async () => {
  const { connect, request, methods } = wallet();
  request
    .mockResolvedValueOnce('0x38')
    .mockRejectedValueOnce({ code: -32603, data: { originalError: { code: '4902' } } })
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce('0x7a69');
  await connect();
  expect(methods()).toEqual([
    'eth_chainId',
    'wallet_switchEthereumChain',
    'wallet_addEthereumChain',
    'eth_chainId',
  ]);
  expect(request).toHaveBeenNthCalledWith(3, {
    method: 'wallet_addEthereumChain',
    params: [
      {
        chainId: '0x7a69',
        chainName: 'LOVE20 Anvil',
        nativeCurrency: chain.nativeCurrency,
        rpcUrls: ['http://127.0.0.1:8571'],
      },
    ],
  });
});

it('uses the public deployment and switches again when adding does not select the network', async () => {
  vi.stubGlobal('__LOCAL__', false);
  const { connect, request, methods } = wallet();
  request
    .mockResolvedValueOnce('0x1')
    .mockRejectedValueOnce({ code: 4902 })
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce('0x1')
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce('0x38');
  const nativeCurrency = { name: 'BNB', symbol: 'BNB', decimals: 18 };
  await connect({
    ...chain,
    id: 56,
    nativeCurrency,
    rpcUrls: { default: { http: ['https://rpc.example.org/bsc'] } },
    blockExplorers: { default: { name: 'Explorer', url: 'https://explorer.example.org' } },
  });
  expect(request).toHaveBeenNthCalledWith(3, {
    method: 'wallet_addEthereumChain',
    params: [
      {
        chainId: '0x38',
        chainName: 'BNB Smart Chain',
        nativeCurrency,
        rpcUrls: ['https://rpc.example.org/bsc'],
        blockExplorerUrls: ['https://explorer.example.org'],
      },
    ],
  });
  expect(methods().slice(3)).toEqual(['eth_chainId', 'wallet_switchEthereumChain', 'eth_chainId']);
});

it.each([
  [{ code: 4001, cause: { code: 4902 } }, 'rejected'],
  [{ code: -32002 }, 'unavailable'],
  [{ cause: { code: -32002 } }, 'unavailable'],
  [{ code: -32603, data: { originalError: { code: '-32002' } } }, 'unavailable'],
  [{ code: 4200 }, 'unsupported'],
  [{ error: { code: -32601 } }, 'unsupported'],
  [{ code: -32004 }, 'unsupported'],
  [{ code: 4901 }, 'network'],
  [Error('4902'), 'unknown'],
] as const)('propagates switch errors %o as %s without prompting to add', async (error, kind) => {
  const { connect, request, methods } = wallet();
  request.mockResolvedValueOnce('0x1').mockRejectedValueOnce(error);
  await expect(connect()).rejects.toBe(error);
  expect(walletErrorKind(error)).toBe(kind);
  expect(methods()).toEqual(['eth_chainId', 'wallet_switchEthereumChain']);
});

it('verifies the final chain even when a wallet reports a successful switch', async () => {
  const { connect, request } = wallet();
  request.mockResolvedValueOnce('0x1').mockResolvedValueOnce(null).mockResolvedValueOnce('0x1');
  await expect(connect().catch(walletErrorKind)).resolves.toBe('network');
  expect(request).toHaveBeenCalledTimes(3);
});

it('stops when the user declines adding the requested network', async () => {
  const { connect, request } = wallet();
  const rejected = { code: 4001 };
  request
    .mockResolvedValueOnce('0x1')
    .mockRejectedValueOnce({ code: 4902 })
    .mockRejectedValueOnce(rejected);
  await expect(connect()).rejects.toBe(rejected);
  expect(request).toHaveBeenCalledTimes(3);
});

it.each([0, 1, 2, 3, 4, 5, 6])(
  'stops at the wallet request where the dialog closes (%i)',
  async (closedAt) => {
    const { connect, request } = wallet();
    request
      .mockResolvedValueOnce('0x1')
      .mockRejectedValueOnce({ code: 4902 })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('0x1')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('0x7a69');
    const active = () => {
      if (request.mock.calls.length >= closedAt) throw Error('closed');
    };
    await expect(connect(chain, active)).rejects.toThrow('closed');
    expect(request).toHaveBeenCalledTimes(closedAt);
  },
);

it.each([
  [31337, 'http://127.0.0.1:8545'],
  [31337, 'http://localhost:0'],
  [31337, 'https://rpc.example.org:8571'],
  [31337, 'http://localhost:8571/path'],
  [56, 'http://rpc.example.org'],
  [56, 'https://127.0.0.1:8545'],
  [97, 'https://user@rpc.example.org'],
] as const)('rejects an invalid default RPC for chain %i (%s) before adding', async (id, rpc) => {
  const { connect, request, methods } = wallet();
  request.mockResolvedValueOnce('0x1').mockRejectedValueOnce({ code: 4902 });
  const unsafe = { ...chain, id, rpcUrls: { default: { http: [rpc] } } };
  await expect(connect(unsafe).catch(walletErrorKind)).resolves.toBe('network');
  expect(methods()).toEqual(['eth_chainId', 'wallet_switchEthereumChain']);
});

it('restricts the local RPC exception to development builds', async () => {
  vi.stubGlobal('__LOCAL__', false);
  const { connect, request, methods } = wallet();
  request.mockResolvedValueOnce('0x1').mockRejectedValueOnce({ code: 4902 });
  await expect(connect().catch(walletErrorKind)).resolves.toBe('network');
  expect(methods()).toEqual(['eth_chainId', 'wallet_switchEthereumChain']);
});
