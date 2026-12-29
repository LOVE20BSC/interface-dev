import { isAddressEqual, zeroAddress, type Address } from 'viem';
import LOVE20Hub from '../../../networks/abis/LOVE20Hub.json';
import UniswapV2Factory from '../../../networks/abis/UniswapV2Factory.json';
import UniswapV2Pair from '../../../networks/abis/UniswapV2Pair.json';
import UniswapV2Router02 from '../../../networks/abis/UniswapV2Router02.json';
import WETH9 from '../../../networks/abis/WETH9.json';
import {
  addOrder,
  cumulativePrice,
  meanPrice,
  swapOrder,
  type HubQuote,
  type Side,
} from '../../../packages/protocol/dex';
import { effectiveSupply } from '../../../packages/protocol/stake';
import { walletAssets, type WalletAsset } from '../assets/read';
import type { FeatureProps } from '../feature';
import { reader } from '../overview/read';

export const abis = { LOVE20Hub, UniswapV2Factory, UniswapV2Pair, UniswapV2Router02, WETH9 };
const readAt = (ctx: FeatureProps) => reader(ctx, abis);
export interface Selection {
  pools: boolean;
  left?: Address;
  right?: Address;
}

async function checkBindings(ctx: FeatureProps, pools: boolean) {
  const read = readAt(ctx);
  const { addresses } = ctx;
  const [wrapped, factory, hub] = await Promise.all([
    read<Address>('UniswapV2Router02', 'WETH'),
    read<Address>('UniswapV2Router02', 'factory'),
    pools
      ? Promise.all([
          read<Address>('LOVE20Hub', 'WRAPPED_NATIVE_ADDRESS'),
          read<Address>('LOVE20Hub', 'PAIR_FACTORY_ADDRESS'),
          read<Address>('LOVE20Hub', 'ROUTER_ADDRESS'),
        ])
      : undefined,
  ]);
  if (
    !isAddressEqual(wrapped, addresses.WETH9) ||
    !isAddressEqual(factory, addresses.UniswapV2Factory)
  )
    throw Error('binding');
  if (
    hub &&
    (!isAddressEqual(hub[0], wrapped) ||
      !isAddressEqual(hub[1], factory) ||
      !isAddressEqual(hub[2], addresses.UniswapV2Router02))
  )
    throw Error('binding');
  return wrapped;
}

async function fromPair(ctx: FeatureProps, assets: WalletAsset[], lp: string) {
  const read = readAt(ctx);
  const options = assets.filter(
    (asset) => !asset.native && !isAddressEqual(asset.address, ctx.token),
  );
  const pairs = await Promise.all(
    options.map((asset) =>
      read<Address>('UniswapV2Factory', 'getPair', [ctx.token, asset.address]),
    ),
  );
  return options.find(
    (_, index) => pairs[index] !== zeroAddress && pairs[index].toLowerCase() === lp.toLowerCase(),
  );
}

export async function market(ctx: FeatureProps, selection: Selection) {
  const { pools, left, right } = selection;
  const { blockNumber, blockHash, params, account } = ctx;
  const [assets, wrapped] = await Promise.all([walletAssets(ctx), checkBindings(ctx, pools)]);
  const find = (address: string) =>
    assets.find((asset) => asset.address.toLowerCase() === address.toLowerCase());
  const token = left && !pools ? find(left) : find(ctx.token);
  const lpQuery = pools && !right && (params.get('lp') || params.get('pair'));
  const requested = right ?? params.get('token');
  let other: WalletAsset | undefined;
  if (lpQuery) other = await fromPair(ctx, assets, lpQuery);
  else if (requested) other = find(requested);
  else other = pools ? assets[1] : find(zeroAddress);
  if (!token || !other || isAddressEqual(token.address, other.address)) throw Error('selection');
  const first = token.native ? wrapped : token.address;
  const second = other.native ? wrapped : other.address;
  const path = [first, second];
  const wrap = isAddressEqual(first, second);
  const read = readAt(ctx);
  const address = wrap ? zeroAddress : await read<Address>('UniswapV2Factory', 'getPair', path);
  const base = { blockNumber, blockHash, assets, token, other, wrap, path, pools };
  if (address === zeroAddress) {
    const pool = { token: 0n, parent: 0n, supply: 0n };
    const lp: WalletAsset = { address, symbol: 'LP', decimals: 18, balance: 0n, lp: true };
    return { ...base, pool, effective: pool, lp };
  }
  const [factory, token0, token1, [r0, r1], supply, balance, decimals, feeTo] = await Promise.all([
    read<Address>('UniswapV2Pair', 'factory', [], address),
    read<Address>('UniswapV2Pair', 'token0', [], address),
    read<Address>('UniswapV2Pair', 'token1', [], address),
    read<[bigint, bigint, number]>('UniswapV2Pair', 'getReserves', [], address),
    read<bigint>('UniswapV2Pair', 'totalSupply', [], address),
    account ? read<bigint>('UniswapV2Pair', 'balanceOf', [account], address) : 0n,
    read<number>('UniswapV2Pair', 'decimals', [], address),
    pools ? read<Address>('UniswapV2Factory', 'feeTo') : zeroAddress,
  ]);
  const ordered = isAddressEqual(token0, first);
  if (
    !isAddressEqual(factory, ctx.addresses.UniswapV2Factory) ||
    !isAddressEqual(ordered ? token0 : token1, first) ||
    !isAddressEqual(ordered ? token1 : token0, second)
  )
    throw Error('binding');
  const pool = { token: ordered ? r0 : r1, parent: ordered ? r1 : r0, supply };
  const lp: WalletAsset = { address, symbol: 'LP', decimals, balance, lp: true };
  const kLast =
    feeTo === zeroAddress ? 0n : await read<bigint>('UniswapV2Pair', 'kLast', [], address);
  // This factory deploys the V2 pair with a fixed 5:1 split in _mintFee.
  const effective = { ...pool, supply: effectiveSupply(pool, kLast, 5n, 1n) };
  return { ...base, pool, effective, lp };
}
export type Market = Awaited<ReturnType<typeof market>>;

export async function swapQuote(
  ctx: FeatureProps,
  data: Market,
  fixed: Side,
  amount: bigint,
  bps: bigint,
) {
  if (data.wrap) return swapOrder(fixed, amount, amount, 0n);
  const fn = fixed === 'pay' ? 'getAmountsOut' : 'getAmountsIn';
  const [input, output] = await readAt(ctx)<bigint[]>('UniswapV2Router02', fn, [amount, data.path]);
  return swapOrder(fixed, input, output, bps);
}

export async function depositQuote(
  ctx: FeatureProps,
  data: Market,
  smart: boolean,
  amount: bigint,
  otherAmount: bigint,
  bps: bigint,
) {
  let quote: HubQuote | undefined;
  if (smart) {
    const native = data.other.native;
    const args = native
      ? [data.token.address, amount, otherAmount]
      : [...data.path, amount, otherAmount];
    quote = await readAt(ctx)<HubQuote>(
      'LOVE20Hub',
      native ? 'quoteLpWithNative' : 'quoteLp',
      args,
    );
  }
  return addOrder(data.effective, amount, otherAmount, bps, quote);
}

export async function average(ctx: FeatureProps, data: Market) {
  const pair = data.lp.address;
  const start = data.blockNumber - 30n;
  if (start < 1n) return null;
  // A node restored from a snapshot may have no state at older block heights.
  const code = await ctx.client
    .getCode({ address: pair, blockNumber: start })
    .catch((error: unknown) => {
      if (
        error instanceof Error &&
        /BlockOutOfRangeError|historical state unavailable|missing trie node/i.test(error.message)
      )
        return undefined;
      throw error;
    });
  if (!code || code === '0x') return null;
  const first = isAddressEqual(
    await readAt(ctx)<Address>('UniswapV2Pair', 'token0', [], pair),
    data.path[0],
  );
  async function observation(blockNumber: bigint) {
    const read = readAt({ ...ctx, blockNumber });
    const [{ timestamp }, [r0, r1, last], total] = await Promise.all([
      ctx.client.getBlock({ blockNumber }),
      read<[bigint, bigint, number]>('UniswapV2Pair', 'getReserves', [], pair),
      read<bigint>(
        'UniswapV2Pair',
        first ? 'price0CumulativeLast' : 'price1CumulativeLast',
        [],
        pair,
      ),
    ]);
    if (!r0 || !r1) return;
    return {
      timestamp,
      total: cumulativePrice(total, first ? r0 : r1, first ? r1 : r0, last, timestamp),
    };
  }
  const [from, to] = await Promise.all([observation(start), observation(data.blockNumber)]);
  if (!from || !to || to.timestamp <= from.timestamp) return null;
  return meanPrice(
    from.total,
    to.total,
    to.timestamp - from.timestamp,
    data.token.decimals,
    data.other.decimals,
  );
}
