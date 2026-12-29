import { isAddressEqual, zeroAddress, type Address } from 'viem';
import Stake from '../../../networks/abis/Stake.json';
import LOVE20Hub from '../../../networks/abis/LOVE20Hub.json';
import UniswapV2Pair from '../../../networks/abis/UniswapV2Pair.json';
import UniswapV2Factory from '../../../networks/abis/UniswapV2Factory.json';
import UniswapV2Router02 from '../../../networks/abis/UniswapV2Router02.json';
import {
  directLiquidity,
  effectiveSupply,
  lpAmounts,
  maximumBoost,
  position,
} from '../../../packages/protocol/stake';
import { availableVotes } from '../../../packages/protocol/voting';
import { reader as baseReader } from '../overview/read';
import type { FeatureProps } from '../feature';

export const abis = { Stake, LOVE20Hub, UniswapV2Factory, UniswapV2Pair, UniswapV2Router02 };
const reader = (ctx: FeatureProps) => baseReader(ctx, abis);
export function scope(ctx: FeatureProps) {
  return [
    'stake',
    ctx.client.uid,
    ctx.addresses.Stake,
    ctx.addresses.LOVE20Hub,
    ctx.token,
    ctx.account,
    String(ctx.memberId),
    String(ctx.blockNumber),
    ctx.blockHash,
  ];
}

async function readPool(ctx: FeatureProps, parent: Address, pair: Address) {
  if (pair === zeroAddress) return;
  const read = reader(ctx);
  const [token0, token1, [reserve0, reserve1], supply, feeTo, lpFee, protocolFee] =
    await Promise.all([
      read<Address>('UniswapV2Pair', 'token0', [], pair),
      read<Address>('UniswapV2Pair', 'token1', [], pair),
      read<bigint[]>('UniswapV2Pair', 'getReserves', [], pair),
      read<bigint>('UniswapV2Pair', 'totalSupply', [], pair),
      read<Address>('UniswapV2Factory', 'feeTo'),
      read<bigint>('Stake', 'SWAP_FEE_FOR_LP_RATIO'),
      read<bigint>('Stake', 'SWAP_FEE_FOR_PROTOCOL_RATIO'),
    ]);
  const first = isAddressEqual(token0, ctx.token);
  if (
    !isAddressEqual(first ? token1 : token0, parent) ||
    !isAddressEqual(first ? token0 : token1, ctx.token)
  )
    throw Error('binding');
  const pool = { token: first ? reserve0 : reserve1, parent: first ? reserve1 : reserve0, supply };
  const kLast =
    feeTo === zeroAddress || !protocolFee
      ? 0n
      : await read<bigint>('UniswapV2Pair', 'kLast', [], pair);
  return { ...pool, supply: effectiveSupply(pool, kLast, lpFee, protocolFee) };
}

async function readMarket(ctx: FeatureProps) {
  const read = reader(ctx);
  const { addresses, token, account } = ctx;
  const [parent, wrapped, routerWrapped, stake, factory, hubFactory, router, cachedPair] =
    await Promise.all([
      read<Address>('LOVE20Token', 'PARENT_TOKEN_ADDRESS', [], token),
      read<Address>('LOVE20Hub', 'WRAPPED_NATIVE_ADDRESS'),
      read<Address>('UniswapV2Router02', 'WETH'),
      read<Address>('LOVE20Hub', 'STAKE_ADDRESS'),
      read<Address>('Stake', 'PAIR_FACTORY_ADDRESS'),
      read<Address>('LOVE20Hub', 'PAIR_FACTORY_ADDRESS'),
      read<Address>('LOVE20Hub', 'ROUTER_ADDRESS'),
      read<Address>('Stake', 'pairAddress', [token]),
    ]);
  if (!isAddressEqual(factory, addresses.UniswapV2Factory)) throw Error('binding');
  const hub =
    isAddressEqual(stake, addresses.Stake) &&
    isAddressEqual(factory, hubFactory) &&
    isAddressEqual(router, addresses.UniswapV2Router02);
  const native =
    hub &&
    isAddressEqual(parent, wrapped) &&
    isAddressEqual(parent, routerWrapped) &&
    isAddressEqual(parent, addresses.WETH9);
  const [parentSymbol, parentDecimals, pair, parentBalance] = await Promise.all([
    read<string>('LOVE20Token', 'symbol', [], parent),
    read<number>('LOVE20Token', 'decimals', [], parent),
    read<Address>('UniswapV2Factory', 'getPair', [token, parent]),
    account ? read<bigint>('LOVE20Token', 'balanceOf', [account], parent) : 0n,
  ]);
  if (cachedPair !== zeroAddress && !isAddressEqual(cachedPair, pair)) throw Error('binding');
  const pool = await readPool(ctx, parent, pair);
  return {
    parent,
    parentSymbol,
    parentDecimals,
    pair,
    pool,
    hub,
    parentBalance,
    nativeSymbol: native ? ctx.client.chain?.nativeCurrency.symbol : undefined,
  };
}

export async function readPosition(ctx: FeatureProps, id: bigint) {
  const read = reader(ctx);
  const [values, holder, name] = await Promise.all([
    read<bigint[]>('Stake', 'memberStake', [ctx.token, id]),
    read<Address>('MemberNFT', 'ownerOf', [id]),
    read<string>('MemberNFT', 'memberName', [id]),
  ]);
  return { ...position(values), id, holder, name };
}
export type MemberStake = Awaited<ReturnType<typeof readPosition>>;

export async function dashboard(ctx: FeatureProps) {
  const { account, token, memberId, phase, client, blockNumber, blockHash } = ctx;
  const read = reader(ctx);
  const key = [token, phase, memberId];
  const [
    market,
    totals,
    member,
    min,
    max,
    totalGov,
    totalPower,
    gov,
    power,
    voted,
    submitted,
    limit,
    major,
    canWithdraw,
    decimals,
    balance,
    nativeBalance,
    [cap, used],
  ] = await Promise.all([
    readMarket(ctx),
    read<bigint[]>('Stake', 'totalStake', [token]),
    memberId ? readPosition(ctx, memberId) : undefined,
    read<bigint>('Stake', 'PROMISED_WAITING_PHASES_MIN'),
    read<bigint>('Stake', 'PROMISED_WAITING_PHASES_MAX'),
    read<bigint>('Stake', 'totalGovPower', [token, phase]),
    read<bigint>('Stake', 'totalBoostPower', [token, phase]),
    memberId ? read<bigint>('Stake', 'govPower', key) : 0n,
    memberId ? read<bigint>('Stake', 'boostPower', key) : 0n,
    memberId ? read<bigint>('Vote', 'voteAmountByMemberId', key) : 0n,
    memberId ? read<bigint>('Submit', 'proposalIdBySubmitterId', key) : 0n,
    memberId ? read<bigint>('Vote', 'maxVoteAmount', [token, memberId]) : 0n,
    memberId ? read<bigint>('Stake', 'lastMajorStakeRound', [token, memberId]) : 0n,
    memberId ? read<boolean>('Stake', 'canWithdraw', [token, memberId]) : false,
    read<number>('LOVE20Token', 'decimals', [], token),
    account ? read<bigint>('LOVE20Token', 'balanceOf', [account], token) : 0n,
    account ? client.getBalance({ address: account, blockNumber }) : 0n,
    memberId ? read<bigint[]>('Stake', 'boostStakeCap', [token, memberId]) : [0n, 0n],
  ]);
  const [shares, totalLp, withdrawable, fee, boost, amount, parentAmount, firstRound] = totals;
  if (totalLp && !market.pool) throw Error('binding');
  const total = { shares, totalLp, withdrawable, fee, boost, amount, parentAmount, firstRound };
  const fees = market.pool ? lpAmounts(market.pool, fee) : undefined;
  const memberLp = member && shares ? (member.shares * withdrawable) / shares : 0n;
  return {
    blockNumber,
    blockHash,
    phase,
    ...market,
    total,
    fees,
    member,
    min,
    max,
    totalGov,
    totalPower,
    gov,
    power,
    voted,
    available: availableVotes(limit, voted),
    submitted,
    major,
    canWithdraw,
    decimals,
    balance,
    nativeBalance,
    cap,
    used,
    maximum: maximumBoost(cap, used, balance),
    memberLp,
  };
}
export type Dashboard = Awaited<ReturnType<typeof dashboard>>;

export async function boostFactors(ctx: FeatureProps) {
  const read = reader(ctx);
  const [principal, supply, maxSupply, equivalence, factor, multiplier] = await Promise.all([
    read<bigint>('Stake', 'liquidityTokenAmount', [ctx.token]),
    read<bigint>('LOVE20Token', 'totalSupply', [], ctx.token),
    read<bigint>('LOVE20Token', 'MAX_SUPPLY', [], ctx.token),
    read<bigint>('Stake', 'LIQUIDITY_TOKEN_EQUIVALENCE_FACTOR'),
    read<bigint>('Stake', 'BOOST_STAKE_SUPPLY_FACTOR'),
    read<bigint>('Stake', 'BOOST_STAKE_MULTIPLIER'),
  ]);
  return { principal, supply, maxSupply, equivalence, factor, multiplier };
}

export type Route = 'native' | 'hub' | 'direct';
export interface Deposit {
  route: Route;
  amount: bigint;
  parentAmount: bigint;
  period: bigint;
}
interface HubQuote {
  willSwap: boolean;
  swapTokenIn: Address;
  amountToSwap: bigint;
  amountOutFromSwap: bigint;
  usableTokenAmount: bigint;
  usableParentTokenAmount: bigint;
  liquiditySharesAdded: bigint;
  govPowerAdded: bigint;
}
export async function quote(ctx: FeatureProps, data: Dashboard, deposit: Deposit) {
  const { amount, parentAmount, period, route } = deposit;
  if (!data.pool) throw Error('changed');
  if (route === 'direct') {
    const result = directLiquidity(
      data.pool,
      amount,
      parentAmount,
      data.total.shares,
      data.total.withdrawable,
    );
    return { ...result, gov: result.shares * period };
  }
  const fn = route === 'native' ? 'quoteStakeLiquidityWithNative' : 'quoteStakeLiquidity';
  const q = await reader(ctx)<HubQuote>('LOVE20Hub', fn, [
    ctx.token,
    amount,
    parentAmount,
    ctx.memberId,
    period,
  ]);
  const swap = q.willSwap
    ? {
        tokenIn: isAddressEqual(q.swapTokenIn, ctx.token),
        input: q.amountToSwap,
        output: q.amountOutFromSwap,
      }
    : undefined;
  return {
    amount: q.usableTokenAmount,
    parentAmount: q.usableParentTokenAmount,
    shares: q.liquiditySharesAdded,
    gov: q.govPowerAdded,
    swap,
  };
}

export interface RecordRow {
  round: bigint;
  blockNumber: bigint;
  memberId: bigint;
  caller: Address;
  boostSharesBurned?: bigint;
  liquidityShares?: bigint;
  lpToFeeLp?: bigint;
}
export async function records(
  ctx: FeatureProps,
  community: boolean,
  boost: boolean,
  offset: bigint,
) {
  const fn =
    (boost ? 'boost' : 'liquidity') + 'StakeAbandonInfos' + (community ? '' : 'ByMemberId');
  const args = community ? [ctx.token] : [ctx.token, ctx.memberId];
  const [rows, count] = await reader(ctx)<[RecordRow[], bigint]>('Stake', fn, [
    ...args,
    offset,
    6n,
    true,
  ]);
  const next = offset + BigInt(rows.length);
  if (!rows.length && next < count) throw Error('Incomplete stake history');
  return { rows, next: next < count ? next : undefined };
}
