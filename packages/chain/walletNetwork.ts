import { numberToHex, type Chain, type EIP1193Provider } from 'viem';

export function walletNetworkName(chain: Chain): string {
  if (__LOCAL__ && chain.id === 31337) return 'LOVE20 Anvil';
  if (chain.id === 56) return 'BNB Smart Chain';
  if (chain.id === 97) return 'BNB Smart Chain Testnet';
  return chain.name;
}

type WalletErrorKind = 'rejected' | 'unavailable' | 'unsupported' | 'network' | 'unknown';
const errors = new Map<number, WalletErrorKind>([
  [4001, 'rejected'],
  [-32002, 'unavailable'],
  [4200, 'unsupported'],
  [-32601, 'unsupported'],
  [-32004, 'unsupported'],
  [4900, 'network'],
  [4901, 'network'],
  [4902, 'network'],
]);

// Some wallets wrap the original provider error in a generic JSON-RPC error.
function* walletErrors(error: unknown) {
  const queue = [error];
  const seen = new Set<object>();
  for (const entry of queue) {
    if (!entry || typeof entry !== 'object' || seen.has(entry)) continue;
    seen.add(entry);
    const {
      code,
      message,
      cause,
      data,
      originalError,
      error: nested,
    } = entry as Record<string, unknown>;
    const numeric = typeof code === 'string' && /^-?[0-9]+$/.test(code) ? Number(code) : code;
    if (typeof numeric === 'number' && errors.has(numeric))
      yield { code: numeric, message: typeof message === 'string' ? message : '' };
    queue.push(cause, data, originalError, nested);
  }
}

function walletCode(error: unknown) {
  return walletErrors(error).next().value?.code;
}

export function walletErrorKind(error: unknown): WalletErrorKind {
  const code = walletCode(error);
  if (code !== undefined) return errors.get(code) ?? 'unknown';
  if (error instanceof Error && error.message === 'network') return 'network';
  return 'unknown';
}

export class WalletReadError extends Error {
  constructor(
    readonly reason:
      | 'walletAccountsUnavailable'
      | 'walletChainUnavailable'
      | 'walletBlockUnavailable'
      | 'walletRpcPaused'
      | 'rpcDeploymentUnavailable'
      | 'rpcIdentitiesUnavailable'
      | 'rpcBlockUnavailable',
    cause: unknown,
    readonly retryAfterSeconds?: number,
  ) {
    super(reason, { cause });
  }
}

// MetaMask's circuit breaker rejects all RPC methods for the same endpoint.
// A generic -32002 can instead be a transient read failure or an open prompt.
export function checkWalletCooldown(error: unknown) {
  for (const { code, message } of walletErrors(error)) {
    if (code !== -32002) return;
    if (!/RPC endpoint returned too many errors/i.test(message)) continue;
    const delay = /retrying in (\d+(?:\.\d+)?) (minute|second)s?\b/i.exec(message);
    const seconds = delay ? Math.ceil(Number(delay[1]) * (/minute/i.test(delay[2]) ? 60 : 1)) : 0;
    throw new WalletReadError(
      'walletRpcPaused',
      error,
      seconds > 0 && seconds <= 3600 ? seconds : undefined,
    );
  }
}

// EIP-1474 uses -32002 for an unavailable resource. Only interactive wallet
// calls can interpret it as an outstanding prompt. Never replay those here.
export async function readForConnection<T>(
  reason: WalletReadError['reason'],
  read: () => Promise<T>,
  assertActive?: () => void,
): Promise<T> {
  const delays = [150, 400];
  for (let attempt = 0; ; attempt++) {
    assertActive?.();
    try {
      const result = await read();
      if (result !== null || attempt === delays.length) return result;
    } catch (error) {
      if (error instanceof WalletReadError || walletErrorKind(error) !== 'unavailable') throw error;
      if (reason.startsWith('wallet')) checkWalletCooldown(error);
      if (attempt === delays.length) throw new WalletReadError(reason, error);
    }
    await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
  }
}

function allowedRpc(rpc: string, local: boolean) {
  if (!URL.canParse(rpc)) return false;
  const url = new URL(rpc);
  if (url.username || url.password || url.hash) return false;
  if (!local)
    return url.protocol === 'https:' && !/^(localhost[.]?$|127[.]|0[.]|\[::1\])/.test(url.hostname);
  return (
    __LOCAL__ &&
    ['http:', 'https:'].includes(url.protocol) &&
    ['127.0.0.1', 'localhost'].includes(url.hostname) &&
    Number(url.port) > 0 &&
    url.port !== '8545' &&
    url.pathname === '/' &&
    !url.search
  );
}

export async function addWalletNetwork(provider: EIP1193Provider, chain: Chain) {
  const rpcUrls = chain.rpcUrls.default.http;
  if (!rpcUrls.length || !rpcUrls.every((rpc) => allowedRpc(rpc, chain.id === 31337)))
    throw Error('network');
  const explorer = chain.blockExplorers?.default.url;
  try {
    return await provider.request({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId: numberToHex(chain.id),
          chainName: walletNetworkName(chain),
          nativeCurrency: chain.nativeCurrency,
          rpcUrls,
          ...(explorer && { blockExplorerUrls: [explorer] }),
        },
      ],
    });
  } catch (error) {
    checkWalletCooldown(error);
    throw error;
  }
}

export async function ensureWalletNetwork(
  provider: EIP1193Provider,
  chain: Chain,
  assertActive: () => void,
): Promise<void> {
  async function request<T>(send: () => Promise<T>) {
    assertActive();
    try {
      return await send();
    } finally {
      assertActive();
    }
  }
  async function matches() {
    const current = await readForConnection('walletChainUnavailable', () =>
      request(() => provider.request({ method: 'eth_chainId' })),
    );
    if (typeof current !== 'string' || !/^0x[0-9a-f]+$/i.test(current)) throw Error('network');
    return Number(current) === chain.id;
  }
  if (await matches()) return;
  const chainId = numberToHex(chain.id);
  const switchChain = () =>
    request(() =>
      provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] }),
    );
  try {
    await switchChain();
  } catch (error) {
    if (walletCode(error) !== 4902) throw error;
    await request(() => addWalletNetwork(provider, chain));
    if (await matches()) return;
    await switchChain();
  }
  if (!(await matches())) throw Error('network');
}
