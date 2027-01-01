import {
  createPublicClient,
  defineChain,
  http,
  isAddressEqual,
  parseAbi,
  type PublicClient,
  type Address,
} from 'viem';
import { anvilInstance } from './anvil';

export const deployment = __DEPLOYMENT__;
export const addresses = deployment.addresses;
export const chain = defineChain({
  id: deployment.chainId,
  name: deployment.network,
  nativeCurrency: {
    name: __LOCAL__ ? 'Ether' : 'BNB',
    symbol: __LOCAL__ ? 'ETH' : 'BNB',
    decimals: 18,
  },
  rpcUrls: { default: { http: [deployment.rpc] } },
  contracts: { multicall3: { address: addresses.Multicall3, blockCreated: deployment.block } },
});

function connect(multicall: boolean): PublicClient {
  return createPublicClient({
    chain,
    cacheTime: 0,
    batch: multicall ? { multicall: { batchSize: 4096, wait: 8 } } : undefined,
    transport: http(deployment.rpc, {
      batch: { batchSize: 30, wait: 5 },
      retryCount: 1,
      timeout: 8000,
    }),
  }) as PublicClient;
}
const direct = connect(false);
export const client = connect(true);
const bindings = parseAbi([
  'function FIRST_TOKEN_ADDRESS() view returns (address)',
  'function MEMBER_NFT_ADDRESS() view returns (address)',
  'function MINT_ADDRESS() view returns (address)',
  'function VOTE_ADDRESS() view returns (address)',
  'function SUBMIT_ADDRESS() view returns (address)',
  'function PHASE_ADDRESS() view returns (address)',
  'function GROUP_JOIN_ADDRESS() view returns (address)',
  'function GROUP_ACTION_EXECUTOR_ADDRESS() view returns (address)',
  'function GROUP_MANAGER_ADDRESS() view returns (address)',
  'function LAUNCH_ADDRESS() view returns (address)',
]);
const references = [
  ['Launch', 'FIRST_TOKEN_ADDRESS', 'LOVE20Token'],
  ['Launch', 'MEMBER_NFT_ADDRESS', 'MemberNFT'],
  ['Launch', 'MINT_ADDRESS', 'Mint'],
  ['Vote', 'SUBMIT_ADDRESS', 'Submit'],
  ['Vote', 'PHASE_ADDRESS', 'Phase'],
  ['Mint', 'VOTE_ADDRESS', 'Vote'],
  ['Mint', 'LAUNCH_ADDRESS', 'Launch'],
  ['GroupJoin', 'SUBMIT_ADDRESS', 'Submit'],
  ['GroupJoin', 'GROUP_MANAGER_ADDRESS', 'GroupManager'],
  ['GroupActionExecutor', 'GROUP_JOIN_ADDRESS', 'GroupJoin'],
  ['GroupServiceExecutor', 'GROUP_ACTION_EXECUTOR_ADDRESS', 'GroupActionExecutor'],
  ['GroupServiceExecutor', 'LAUNCH_ADDRESS', 'Launch'],
  ['LpExecutor', 'MINT_ADDRESS', 'Mint'],
  ['GroupChat', 'PHASE_ADDRESS', 'Phase'],
] as const;

// Direct calls establish the root before delegating subsequent reads to Multicall.
export async function verifyDeployment() {
  const [chainId, blockNumber] = await Promise.all([
    direct.getChainId(),
    direct.getBlockNumber(),
    __LOCAL__ ? anvilInstance(direct) : undefined,
  ]);
  if (chainId !== deployment.chainId || blockNumber < BigInt(deployment.block))
    throw Error('network');
  const [multi, ...links] = await Promise.all([
    direct.getCode({ address: addresses.Multicall3, blockNumber }),
    ...references.map(([contract, functionName]) =>
      direct.readContract({
        address: addresses[contract],
        abi: bindings,
        functionName,
        blockNumber,
      }),
    ),
  ]);
  if (
    !multi ||
    multi === '0x' ||
    links.some((actual, i) => !isAddressEqual(actual, addresses[references[i][2]]))
  )
    throw Error('binding');
  return true;
}

export const nftAbi = parseAbi([
  'function memberName(uint256) view returns (string)',
  'function ownerOf(uint256) view returns (address)',
  'function balanceOf(address) view returns (uint256)',
  'function tokenOfOwnerByIndex(address,uint256) view returns (uint256)',
]);
export function owner(id: bigint, blockNumber?: bigint) {
  return client.readContract({
    address: addresses.MemberNFT,
    abi: nftAbi,
    functionName: 'ownerOf',
    args: [id],
    blockNumber,
  });
}
export async function identities(account: Address) {
  const blockNumber = await client.getBlockNumber();
  const options = { address: addresses.MemberNFT, abi: nftAbi, blockNumber } as const;
  const count = await client.readContract({
    ...options,
    functionName: 'balanceOf',
    args: [account],
  });
  const members = [];
  for (let offset = 0; offset < Number(count); offset += 30) {
    const page = await Promise.all(
      Array.from({ length: Math.min(30, Number(count) - offset) }, async (_, index) => {
        const id = await client.readContract({
          ...options,
          functionName: 'tokenOfOwnerByIndex',
          args: [account, BigInt(offset + index)],
        });
        const name = await client.readContract({
          ...options,
          functionName: 'memberName',
          args: [id],
        });
        return { id, name };
      }),
    );
    members.push(...page);
  }
  return members;
}

const phaseAbi = parseAbi([
  'function currentPhase() view returns (uint256)',
  'function phaseInfo(uint256) view returns (uint256 startBlock,uint256 phaseBlocks)',
]);
export interface Clock {
  secondsPerBlock?: number;
  recentBlockTime?: number;
  blockNumber: bigint;
  hash: string;
  phase: bigint;
  remaining: bigint;
}
export async function readClock(previous?: Clock): Promise<Clock> {
  const { number: blockNumber, hash } = await direct.getBlock({ blockTag: 'latest' });
  // A change to the local mining interval doesn't have to produce a block.
  const interval = __LOCAL__
    ? await direct
        .request<{ Parameters: []; ReturnType: number | null }>({
          method: 'anvil_getIntervalMining',
          params: [],
        })
        .catch(() => null)
    : null;
  if (previous?.hash === hash) {
    if (!__LOCAL__ || previous.secondsPerBlock === (interval || undefined)) return previous;
    return {
      ...previous,
      secondsPerBlock: interval || undefined,
      recentBlockTime: interval ? undefined : await averageBlockTime(blockNumber),
    };
  }
  if (previous && blockNumber <= previous.blockNumber) await verifyDeployment();
  const options = { address: addresses.Phase, abi: phaseAbi, blockNumber } as const;
  const phase = await client.readContract({ ...options, functionName: 'currentPhase' });
  const [next] = await client.readContract({
    ...options,
    functionName: 'phaseInfo',
    args: [phase + 1n],
  });
  const secondsPerBlock = __LOCAL__ ? interval || undefined : await averageBlockTime(blockNumber);
  const recentBlockTime = __LOCAL__ && !interval ? await averageBlockTime(blockNumber) : undefined;
  return {
    blockNumber,
    hash,
    phase,
    remaining: next - blockNumber,
    secondsPerBlock,
    recentBlockTime,
  };
}

async function averageBlockTime(block: bigint) {
  if (block < 32n) return;
  try {
    const [end, start] = await Promise.all([
      direct.getBlock({ blockNumber: block }),
      direct.getBlock({ blockNumber: block - 32n }),
    ]);
    return Number(end.timestamp - start.timestamp) / 32 || undefined;
  } catch {
    return undefined;
  }
}
