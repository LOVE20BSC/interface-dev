import { isAddressEqual, type Address } from 'viem';
import { client, deployment, owner, verifyDeployment } from '../../../packages/chain/deployment';

export function isHostedDev() {
  if (
    !__LOCAL__ ||
    deployment.chainId !== 31337 ||
    typeof window === 'undefined' ||
    window.top !== window ||
    location.protocol !== 'https:' ||
    ['localhost', '127.0.0.1'].includes(location.hostname)
  )
    return false;

  let rpc: URL;
  try {
    rpc = new URL(deployment.rpc);
  } catch {
    return false;
  }
  return (
    ['http:', 'https:'].includes(rpc.protocol) &&
    ['127.0.0.1', 'localhost'].includes(rpc.hostname) &&
    !['', '0', '8545'].includes(rpc.port) &&
    (deployment.rpc === rpc.origin || deployment.rpc === rpc.origin + '/')
  );
}

async function instance() {
  const node = await client.request<{
    Parameters: [];
    ReturnType: {
      clientVersion: string;
      chainId: number;
      instanceId: string;
      forkedNetwork?: unknown;
    };
  }>({ method: 'anvil_metadata', params: [] });
  if (
    node.chainId !== 31337 ||
    !/^anvil\//i.test(node.clientVersion) ||
    node.forkedNetwork ||
    typeof node.instanceId !== 'string' ||
    !node.instanceId.trim()
  )
    throw Error('network');
  return node.instanceId;
}

export async function verifyTestAccess() {
  if (!isHostedDev()) throw Error('endpoint');
  const { roles } = __SCENARIOS__;
  const required = ['partner', 'member', 'owner', 'provider', 'governor', 'verifier'];
  if (
    roles.length !== required.length ||
    !required.every((id) => roles.some((role) => role.id === id)) ||
    new Set(roles.map((role) => role.address.toLowerCase())).size !== roles.length ||
    new Set(roles.map((role) => role.memberId)).size !== roles.length
  )
    throw Error('scenarios');

  const id = await instance();
  await verifyDeployment();
  const [accounts, block] = await Promise.all([
    client.request<{ Parameters: []; ReturnType: Address[] }>({
      method: 'eth_accounts',
      params: [],
    }),
    client.getBlockNumber(),
  ]);
  if (!roles.every(({ address }) => accounts.some((account) => isAddressEqual(account, address))))
    throw Error('accounts');

  const holders = await Promise.all(roles.map(({ memberId }) => owner(BigInt(memberId), block)));
  if (holders.some((holder, i) => !isAddressEqual(holder, roles[i].address))) throw Error('owner');
  if ((await instance()) !== id) throw Error('changed');
  return id;
}
