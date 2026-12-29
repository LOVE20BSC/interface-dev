import { isAddressEqual, numberToHex, type Address, type Hex } from 'viem';
import { client, deployment, owner, verifyDeployment } from './deployment';

interface WriteCall {
  readonly address: Address;
  readonly data: Hex;
  readonly memberId: bigint;
}
export interface WriteRequest extends WriteCall {
  readonly check: (call: WriteCall) => Promise<void>;
}
export type Identity = { account: Address; id: bigint; name: string; role?: string };
export const local =
  __LOCAL__ &&
  ['localhost', '127.0.0.1'].includes(location.hostname) &&
  deployment.chainId === 31337;
const busy = new Set<string>();

async function testWallet(identity: Identity) {
  const url = new URL(deployment.rpc);
  if (
    !local ||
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
    info.forkedNetwork ||
    !/^anvil\//i.test(info.clientVersion)
  )
    throw Error('changed');
  if (
    !__SCENARIOS__.roles.some(
      (r) =>
        r.id === identity.role &&
        BigInt(r.memberId) === identity.id &&
        isAddressEqual(r.address, identity.account),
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
  const [chain, accounts, head] = await Promise.all([
    provider.request({ method: 'eth_chainId' }),
    provider.request({ method: 'eth_accounts' }),
    client.getBlock(),
  ]);
  if (
    Number(chain) !== deployment.chainId ||
    !accounts[0] ||
    !isAddressEqual(accounts[0], identity.account)
  )
    throw Error('changed');
  const common = await provider.request({
    method: 'eth_getBlockByNumber',
    params: [numberToHex(head.number), false],
  });
  if (!common || common.hash !== head.hash) throw Error('changed');
  return provider;
}

export async function sendWrite(
  identity: Identity,
  request: WriteRequest,
  stillCurrent: () => boolean,
  onBroadcast: (hash: Hex) => void,
) {
  const { address, data, memberId, check } = request;
  if (memberId !== identity.id || !stillCurrent()) throw Error('changed');
  const key = identity.account.toLowerCase();
  if (busy.has(key)) throw Error('pending');
  busy.add(key);
  let hash: Hex | undefined;
  try {
    const [, signer, holder] = await Promise.all([
      verifyDeployment(),
      verifySigner(identity),
      owner(memberId),
    ]);
    if (!isAddressEqual(holder, identity.account)) throw Error('changed');
    // The adapter checks the exact call we will simulate and send, even for a copied request.
    await check({ address, data, memberId });
    const transaction = { from: identity.account, to: address, data } as const;
    await client.call({ account: identity.account, to: address, data, batch: false });
    if (!stillCurrent()) throw Error('changed');
    if (__LOCAL__ && identity.role) {
      hash = await client.request<{ Parameters: [typeof transaction]; ReturnType: Hex }>(
        { method: 'eth_sendTransaction', params: [transaction] },
        { retryCount: 0 },
      );
    } else {
      if (!signer || signer !== window.ethereum) throw Error('changed');
      hash = await signer.request({
        method: 'eth_sendTransaction',
        params: [transaction],
      });
    }
    if (!hash) throw Error('failed');
    onBroadcast(hash);
    const receipt = await client.waitForTransactionReceipt({
      hash,
      timeout: 60000,
      pollingInterval: 800,
      retryCount: 1,
    });
    if (
      receipt.status !== 'success' ||
      !receipt.to ||
      !isAddressEqual(receipt.to, address) ||
      !isAddressEqual(receipt.from, identity.account)
    )
      throw Error('failed');
    return receipt.transactionHash;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 4001)
      throw Error('cancelled');
    if (hash && !(error instanceof Error && error.message === 'failed')) throw Error('pending');
    throw error;
  } finally {
    busy.delete(key);
  }
}
