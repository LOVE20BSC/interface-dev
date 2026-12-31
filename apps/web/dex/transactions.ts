import {
  encodeFunctionData,
  isAddressEqual,
  parseEventLogs,
  type Abi,
  type Address,
  type Hex,
} from 'viem';
import { ensureAllowance } from '../../../packages/chain/allowance';
import { insideBounds, removeOrder, type Order } from '../../../packages/protocol/dex';
import type { FeatureProps } from '../feature';
import { abis, depositQuote, market, swapQuote, type Market } from './read';

export interface Review {
  data: Market;
  order: Order;
  bps: bigint;
}

export function payments({ data, order }: Review) {
  const { token, other, lp } = data;
  if (order.kind === 'swap') return [{ asset: token, amount: order.maxInput }];
  if (order.kind === 'remove') return [{ asset: lp, amount: order.lp }];
  return [
    { asset: token, amount: order.amount },
    { asset: other, amount: order.otherAmount },
  ].filter((item) => item.amount > 0n);
}

export function destination({ data, order }: Review) {
  if (data.wrap) return 'WETH9';
  return order.kind === 'add' && order.smart ? 'LOVE20Hub' : 'UniswapV2Router02';
}

export function approvalPayments(review: Review) {
  return {
    contract: destination(review),
    payments: review.data.wrap ? [] : payments(review).filter(({ asset }) => !asset.native),
  };
}

function encode(review: Review, to: Address, deadline: bigint) {
  const { data, order } = review;
  const { token, other, path, wrap } = data;
  const call = (functionName: string, args: unknown[], value?: bigint) => ({
    data: encodeFunctionData({ abi: abis[destination(review)] as Abi, functionName, args }),
    value,
  });
  if (order.kind === 'swap') {
    const { input, output, minOutput, maxInput, fixed } = order;
    if (wrap) return token.native ? call('deposit', [], input) : call('withdraw', [input]);
    const recipient = [path, to, deadline];
    if (token.native)
      return fixed === 'pay'
        ? call('swapExactETHForTokens', [minOutput, ...recipient], input)
        : call('swapETHForExactTokens', [output, ...recipient], maxInput);
    if (fixed === 'pay')
      return call(other.native ? 'swapExactTokensForETH' : 'swapExactTokensForTokens', [
        input,
        minOutput,
        ...recipient,
      ]);
    return call(other.native ? 'swapTokensForExactETH' : 'swapTokensForExactTokens', [
      output,
      maxInput,
      ...recipient,
    ]);
  }
  const limits = [order.minimum, order.otherMinimum, to, deadline];
  if (order.kind === 'remove')
    return other.native
      ? call('removeLiquidityETH', [token.address, order.lp, ...limits])
      : call('removeLiquidity', [...path, order.lp, ...limits]);
  const { amount, otherAmount, minLp } = order;
  if (order.smart) {
    const shared = { minLiquidity: minLp, to, deadline };
    if (other.native)
      return call(
        'addLiquidityWithNative',
        [{ tokenAddress: token.address, amountTokenDesired: amount, ...shared }],
        otherAmount,
      );
    return call('addLiquidityWithToken', [
      {
        tokenA: token.address,
        tokenB: other.address,
        amountADesired: amount,
        amountBDesired: otherAmount,
        ...shared,
      },
    ]);
  }
  return other.native
    ? call('addLiquidityETH', [token.address, amount, ...limits], otherAmount)
    : call('addLiquidity', [...path, amount, otherAmount, ...limits]);
}

function selection({ data }: Review) {
  return { left: data.token.address, right: data.other.address, pools: data.pools };
}

async function recheck(ctx: FeatureProps, review: Review, deadline?: bigint) {
  const block = await ctx.client.getBlock({ blockTag: 'latest' });
  const latest = { ...ctx, blockNumber: block.number, blockHash: block.hash };
  const { data, order, bps } = review;
  const next = await market(latest, selection(review));
  if (
    !isAddressEqual(data.lp.address, next.lp.address) ||
    data.token.decimals !== next.token.decimals ||
    data.other.decimals !== next.other.decimals ||
    data.lp.decimals !== next.lp.decimals ||
    (deadline && block.timestamp > deadline)
  )
    throw Error('changed');
  if (payments({ ...review, data: next }).some(({ asset, amount }) => asset.balance < amount))
    throw Error('insufficient');
  let quote: Order;
  if (order.kind === 'swap')
    quote = await swapQuote(
      latest,
      next,
      order.fixed,
      order.fixed === 'pay' ? order.input : order.output,
      bps,
    );
  else if (order.kind === 'add')
    quote = await depositQuote(latest, next, order.smart, order.amount, order.otherAmount, bps);
  else quote = removeOrder(next.effective, order.lp, bps);
  if (!insideBounds(order, quote)) throw Error('changed');
  return next;
}

export async function submit(
  ctx: FeatureProps,
  review: Review,
  allowances: bigint[],
  approved: (hash: Hex, symbol: string) => void,
) {
  const { account, addresses, memberId, client } = ctx;
  if (!account) throw Error('changed');
  const plan = approvalPayments(review);
  const address = addresses[plan.contract];
  for (const [index, { asset, amount }] of plan.payments.entries()) {
    await ensureAllowance(
      {
        ...ctx,
        async send(request) {
          const hash = await ctx.send(request);
          approved(hash, asset.symbol);
          return hash;
        },
      },
      asset.address,
      address,
      amount,
      allowances[index],
      async () => {
        await recheck(ctx, review);
      },
    );
  }
  const deadline = (await client.getBlock({ blockTag: 'latest' })).timestamp + 1200n;
  const { data, value } = encode(review, account, deadline);
  let before: Market | undefined;
  const hash = await ctx.send({
    address,
    memberId,
    data,
    value,
    async check(call) {
      if (
        call.data !== data ||
        call.value !== value ||
        call.memberId !== memberId ||
        !isAddressEqual(call.address, address)
      )
        throw Error('changed');
      before = await recheck(ctx, review, review.data.wrap ? undefined : deadline);
    },
  });
  return { hash, before };
}

export async function result(
  ctx: FeatureProps,
  review: Review,
  hash: Hex,
  before: Market | undefined,
) {
  if (!before || !ctx.account) throw Error('unverified');
  const receipt = await ctx.client.getTransactionReceipt({ hash });
  const after = await market(
    { ...ctx, blockNumber: receipt.blockNumber, blockHash: receipt.blockHash },
    selection(review),
  );
  const { order, data } = review;
  const gas = receipt.gasUsed * receipt.effectiveGasPrice;
  const left = after.token.balance - before.token.balance + (after.token.native ? gas : 0n);
  const right = after.other.balance - before.other.balance + (after.other.native ? gas : 0n);
  const lp = after.lp.balance - before.lp.balance;
  const contract = data.wrap ? ctx.addresses.WETH9 : after.lp.address;
  const event = data.wrap
    ? data.token.native
      ? 'Deposit'
      : 'Withdrawal'
    : ({ swap: 'Swap', add: 'Mint', remove: 'Burn' } as const)[order.kind];
  const logs = parseEventLogs({
    abi: (data.wrap ? abis.WETH9 : abis.UniswapV2Pair) as Abi,
    eventName: event,
    strict: true,
    logs: receipt.logs.filter((log) => isAddressEqual(log.address, contract)),
  });
  if (!logs.length) throw Error('unverified');
  if (order.kind === 'swap') {
    const exact = order.fixed === 'pay' ? -left === order.input : right === order.output;
    if (!exact || left >= 0n || right <= 0n || -left > order.maxInput || right < order.minOutput)
      throw Error('unverified');
  } else if (order.kind === 'add') {
    if (lp <= 0n || lp < order.minLp || -left > order.amount || -right > order.otherAmount)
      throw Error('unverified');
    if (!order.smart && (-left < order.minimum || -right < order.otherMinimum))
      throw Error('unverified');
  } else if (-lp !== order.lp || left < order.minimum || right < order.otherMinimum)
    throw Error('unverified');
  return { hash, left, right, lp, after };
}
export type Result = Awaited<ReturnType<typeof result>>;
