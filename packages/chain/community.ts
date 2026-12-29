import { erc20Abi, getAddress, isAddress, parseAbi, zeroAddress, type Address } from 'viem';
import { addresses, client } from './deployment';

export interface Community {
  address: Address;
  symbol: string;
}
const launch = {
  address: addresses.Launch,
  abi: parseAbi([
    'function isLOVE20Token(address) view returns (bool)',
    'function parentToken(address) view returns (address)',
    'function childTokens(address,uint256,uint256,bool) view returns (address[],uint256)',
    'function tokenAddressBySymbol(string) view returns (address)',
  ]),
};

export async function readCommunity(address: Address, blockNumber: bigint): Promise<Community> {
  if (!isAddress(address) || address === zeroAddress) throw Error('unregistered');
  const registered = await client.readContract({
    ...launch,
    functionName: 'isLOVE20Token',
    args: [address],
    blockNumber,
  });
  if (!registered) throw Error('unregistered');
  const symbol = await client.readContract({
    address,
    abi: erc20Abi,
    functionName: 'symbol',
    blockNumber,
  });
  if (!symbol) throw Error('missingSymbol');
  return { address: getAddress(address), symbol };
}

export async function communityBySymbol(input: string, blockNumber: bigint): Promise<Community> {
  const symbol = input.trim();
  if (!symbol || new TextEncoder().encode(symbol).length > 32) throw Error('unregistered');
  const address = await client.readContract({
    ...launch,
    functionName: 'tokenAddressBySymbol',
    args: [symbol],
    blockNumber,
  });
  const community = await readCommunity(address, blockNumber);
  if (community.symbol !== symbol) throw Error('unregistered');
  return community;
}

export function uniqueAddresses(input: readonly unknown[]): Address[] {
  return [
    ...new Set(
      input
        .filter(
          (value): value is Address =>
            typeof value === 'string' && isAddress(value) && value !== zeroAddress,
        )
        .map((address) => getAddress(address)),
    ),
  ];
}

// Saved addresses and the root token's external parent may not be communities.
export async function readCommunityLinks(
  current: Address,
  saved: readonly Address[],
  blockNumber: bigint,
) {
  const parent = await client.readContract({
    ...launch,
    functionName: 'parentToken',
    args: [current],
    blockNumber,
  });
  const candidates = uniqueAddresses([...saved, parent]).filter(
    (address) => address !== getAddress(current),
  );
  const entries = await Promise.all(
    candidates.map(async (address) => {
      try {
        return await readCommunity(address, blockNumber);
      } catch (error) {
        if (error instanceof Error && error.message === 'unregistered') return null;
        throw error;
      }
    }),
  );
  const communities = entries.filter((item): item is Community => !!item);
  return { parent: getAddress(parent), communities };
}

export async function readChildren(current: Address, blockNumber: bigint, offset: bigint) {
  const [addresses, count] = await client.readContract({
    ...launch,
    functionName: 'childTokens',
    args: [current, offset, 12n, true],
    blockNumber,
  });
  const next = offset + BigInt(addresses.length);
  if (next < count && !addresses.length) throw Error('incompletePage');
  const items = await Promise.all(
    uniqueAddresses(addresses).map((address) => readCommunity(address, blockNumber)),
  );
  return { items, total: count, next: next < count ? next : undefined };
}
