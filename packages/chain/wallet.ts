import {
  encodeFunctionData,
  isAddressEqual,
  isHash,
  numberToHex,
  parseAbi,
  zeroHash,
  type Address,
  type EIP1193Provider,
  type Hex,
  type ReplacementReturnType,
} from 'viem';
import { addresses, client, deployment, owner, verifyDeployment } from './deployment';
import {
  checkWalletCooldown,
  readForConnection,
  walletErrorKind,
  WalletReadError,
} from './walletNetwork';

interface WriteCall {
  readonly address: Address;
  readonly data: Hex;
  readonly value?: bigint;
  readonly memberId: bigint;
}
export interface WriteRequest extends WriteCall {
  readonly check: (call: WriteCall) => Promise<void>;
}
export type Identity = {
  account: Address;
  id: bigint;
  name: string;
  role?: string;
  testInstance?: string;
};
export const local =
  __LOCAL__ &&
  ['localhost', '127.0.0.1'].includes(location.hostname) &&
  deployment.chainId === 31337;
export function testingEnabled(identity?: Identity) {
  return __LOCAL__ && (local || !!(identity?.role && identity.testInstance));
}
const busy = new Set<string>();

async function testWallet(identity: Identity) {
  const url = new URL(deployment.rpc);
  if (
    !testingEnabled(identity) ||
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    !url.port ||
    url.port === '8545' ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  )
    throw Error('changed');
  const info = await client.request<{
    Parameters: [];
    ReturnType: {
      chainId: number;
      clientVersion: string;
      instanceId: string;
      forkedNetwork?: unknown;
    };
  }>({ method: 'anvil_metadata', params: [] });
  if (
    info.chainId !== 31337 ||
    !info.instanceId ||
    (!local && info.instanceId !== identity.testInstance) ||
    info.forkedNetwork ||
    !/^anvil\//i.test(info.clientVersion)
  )
    throw Error('changed');
  if (
    !__SCENARIOS__.roles.some(
      (r) => r.id === identity.role && isAddressEqual(r.address, identity.account),
    )
  )
    throw Error('changed');
  const interval = await client.request<{ Parameters: []; ReturnType: number | null }>({
    method: 'anvil_getIntervalMining',
    params: [],
  });
  const automatic = await client.request<{ Parameters: []; ReturnType: boolean }>({
    method: 'anvil_getAutomine',
    params: [],
  });
  if (!automatic && !interval) throw Error('paused');
}

async function verifySigner(identity: Identity) {
  if (__LOCAL__ && identity.role) {
    await testWallet(identity);
    return;
  }
  const provider = window.ethereum;
  if (!provider) throw Error('changed');
  await verifyWalletBlock(provider, identity.account);
  return provider;
}

type WalletChange = 'walletAccountChanged' | 'walletNetwork' | 'walletDisconnected';

// A switch or permission prompt can resolve before the matching event arrives.
export function watchWalletChanges(
  provider: EIP1193Provider,
  account: () => Address | undefined,
  invalidate: (reason: WalletChange) => void,
) {
  function accountsChanged(accounts: string[]) {
    const expected = account();
    if (expected && accounts[0]?.toLowerCase() !== expected.toLowerCase())
      invalidate('walletAccountChanged');
  }
  function chainChanged(chainId: string) {
    if (account() && Number(chainId) !== deployment.chainId) invalidate('walletNetwork');
  }
  const disconnect = () => invalidate('walletDisconnected');
  provider.on('accountsChanged', accountsChanged);
  provider.on('chainChanged', chainChanged);
  provider.on('disconnect', disconnect);
  return () => {
    provider.removeListener('accountsChanged', accountsChanged);
    provider.removeListener('chainChanged', chainChanged);
    provider.removeListener('disconnect', disconnect);
  };
}

export class WalletMismatch extends Error {
  constructor(
    readonly reason:
      'walletAccountChanged' | 'walletNetwork' | 'walletMissingBlock' | 'walletBlockMismatch',
  ) {
    // Write flows already treat a changed signer or chain as a stale request.
    super('changed');
  }
}

export function isWalletCheckError(error: unknown): error is WalletMismatch | WalletReadError {
  return error instanceof WalletMismatch || error instanceof WalletReadError;
}

// Browsing uses the app's verified RPC. Only a signer needs to prove its node
// sees the same block, so an unavailable wallet block cannot hide a member NFT.
export async function verifyWalletAccount(
  provider: EIP1193Provider,
  account: Address,
  assertActive?: () => void,
) {
  const [chain, accounts] = await Promise.all([
    readForConnection(
      'walletChainUnavailable',
      () => provider.request({ method: 'eth_chainId' }),
      assertActive,
    ),
    readForConnection(
      'walletAccountsUnavailable',
      () => provider.request({ method: 'eth_accounts' }),
      assertActive,
    ),
  ]);
  assertActive?.();
  if (Number(chain) !== deployment.chainId) throw new WalletMismatch('walletNetwork');
  if (!accounts[0] || !isAddressEqual(accounts[0], account))
    throw new WalletMismatch('walletAccountChanged');
}

const blockReader = parseAbi(['function getBlockHash(uint256 blockNumber) view returns (bytes32)']);

// In the pending block, BLOCKHASH can return the latest mined block. A call
// against that block itself would return zero. Always use the wallet's node.
async function readHashViaMulticall(
  provider: EIP1193Provider,
  number: bigint,
  unavailable: WalletReadError,
) {
  const data = encodeFunctionData({
    abi: blockReader,
    functionName: 'getBlockHash',
    args: [number],
  });
  let hash;
  try {
    hash = await provider.request({
      method: 'eth_call',
      params: [{ to: addresses.Multicall3, data }, 'pending'],
    });
  } catch (error) {
    if (walletErrorKind(error) === 'rejected') throw error;
    checkWalletCooldown(error);
    throw unavailable;
  }
  if (typeof hash !== 'string' || !isHash(hash) || hash === zeroHash) throw unavailable;
  return hash;
}

export async function verifyWalletBlock(provider: EIP1193Provider, account: Address) {
  const head = await readForConnection('rpcBlockUnavailable', () => client.getBlock());
  const height = numberToHex(head.number);
  async function readBlock(tag: Hex | 'latest') {
    await verifyWalletAccount(provider, account);
    const block = await provider.request({
      method: 'eth_getBlockByNumber',
      params: [tag, false],
    });
    if (!block?.hash) return null;
    if (block.number != null && BigInt(block.number) !== head.number) {
      if (tag === 'latest') return null;
      throw new WalletMismatch('walletBlockMismatch');
    }
    if (tag === 'latest' && block.number == null) return null;
    return block.hash;
  }
  let hash;
  try {
    hash = await readForConnection('walletBlockUnavailable', () => readBlock(height));
  } catch (error) {
    if (!(error instanceof WalletReadError) || error.reason !== 'walletBlockUnavailable')
      throw error;
    try {
      hash = await readBlock('latest');
    } catch (fallback) {
      if (fallback instanceof WalletReadError || walletErrorKind(fallback) !== 'unavailable')
        throw fallback;
      checkWalletCooldown(fallback);
    }
    if (!hash) hash = await readHashViaMulticall(provider, head.number, error);
  }
  if (!hash) throw new WalletMismatch('walletMissingBlock');
  if (hash.toLowerCase() !== head.hash.toLowerCase())
    throw new WalletMismatch('walletBlockMismatch');
}

type RecordHash = (hash: Hex, replaced?: Hex) => void;

async function confirmWrite(hash: Hex, account: Address, call: WriteCall, record: RecordHash) {
  let replacement: ReplacementReturnType | undefined;
  const receipt = await client.waitForTransactionReceipt({
    hash,
    timeout: 60000,
    pollingInterval: 800,
    retryCount: 1,
    onReplaced(result) {
      replacement = result;
    },
  });
  if (!isAddressEqual(receipt.from, account)) throw Error('failed');
  if (replacement) {
    const { transaction, replacedTransaction, reason } = replacement;
    if (
      replacedTransaction.hash.toLowerCase() !== hash.toLowerCase() ||
      !isAddressEqual(replacedTransaction.from, account) ||
      transaction.nonce !== replacedTransaction.nonce ||
      !isAddressEqual(transaction.from, account) ||
      transaction.hash !== receipt.transactionHash
    )
      throw Error('failed');
    // Even a cancellation or revert consumes this nonce. Keep the mined hash in history.
    record(receipt.transactionHash, hash);
    if (reason === 'cancelled') throw Error('cancelled');
    if (reason !== 'repriced') throw Error('failed');
  } else if (receipt.transactionHash.toLowerCase() !== hash.toLowerCase()) {
    throw Error('failed');
  }
  if (receipt.status !== 'success' || !receipt.to || !isAddressEqual(receipt.to, call.address))
    throw Error('failed');
  // Receipts omit calldata and value. Check the mined call against the reviewed request.
  const transaction = replacement?.transaction ?? (await client.getTransaction({ hash }));
  if (
    transaction.hash !== receipt.transactionHash ||
    !isAddressEqual(transaction.from, account) ||
    !transaction.to ||
    !isAddressEqual(transaction.to, call.address) ||
    transaction.input.toLowerCase() !== call.data.toLowerCase() ||
    transaction.value !== (call.value ?? 0n)
  )
    throw Error('failed');
  return receipt.transactionHash;
}

export async function sendWrite(
  identity: Identity,
  request: WriteRequest,
  stillCurrent: () => boolean,
  onBroadcast: RecordHash,
) {
  const { address, data, memberId, check, value } = request;
  if (memberId !== identity.id || !stillCurrent()) throw Error('changed');
  const key = identity.account.toLowerCase();
  if (busy.has(key)) throw Error('pending');
  busy.add(key);
  let hash: Hex | undefined;
  try {
    const [, signer, holder] = await Promise.all([
      verifyDeployment(),
      verifySigner(identity),
      memberId === 0n ? identity.account : owner(memberId),
    ]);
    if (!isAddressEqual(holder, identity.account)) throw Error('changed');
    // The adapter checks the exact call we will simulate and send, even for a copied request.
    const payment = value === undefined ? {} : { value };
    const call = { address, data, memberId, ...payment };
    await check(call);
    const transaction = {
      from: identity.account,
      to: address,
      data,
      ...(value === undefined ? {} : { value: numberToHex(value) }),
    } as const;
    await client.call({ account: identity.account, to: address, data, ...payment, batch: false });
    if (!stillCurrent()) throw Error('changed');
    if (__LOCAL__ && identity.role) {
      const estimate = await client.estimateGas({
        account: identity.account,
        to: address,
        data,
        ...payment,
      });
      const localTransaction = { ...transaction, gas: numberToHex((estimate * 12n + 9n) / 10n) };
      if (!stillCurrent()) throw Error('changed');
      hash = await client.request<{ Parameters: [typeof localTransaction]; ReturnType: Hex }>(
        { method: 'eth_sendTransaction', params: [localTransaction] },
        { retryCount: 0 },
      );
    } else {
      if (!signer || signer !== window.ethereum) throw Error('changed');
      await verifyWalletAccount(signer, identity.account);
      if (!stillCurrent() || signer !== window.ethereum) throw Error('changed');
      hash = await signer.request({
        method: 'eth_sendTransaction',
        params: [transaction],
      });
    }
    if (!hash) throw Error('failed');
    onBroadcast(hash);
    return await confirmWrite(hash, identity.account, call, onBroadcast);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 4001)
      throw Error('cancelled');
    if (hash && !(error instanceof Error && ['failed', 'cancelled'].includes(error.message)))
      throw Error('pending');
    throw error;
  } finally {
    busy.delete(key);
  }
}
