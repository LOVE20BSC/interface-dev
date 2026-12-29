import { maxUint256, type Address } from 'viem';
import { compactRatio } from './numbers';
import { directLiquidity, lpAmounts, minimumShares, type Pool } from './stake';

export type Side = 'pay' | 'receive';
export interface Swap {
  kind: 'swap';
  fixed: Side;
  input: bigint;
  output: bigint;
  maxInput: bigint;
  minOutput: bigint;
}
export interface Deposit {
  kind: 'add';
  smart: boolean;
  amount: bigint;
  otherAmount: bigint;
  used: bigint;
  otherUsed: bigint;
  lp: bigint;
  minLp: bigint;
  minimum: bigint;
  otherMinimum: bigint;
  swap?: { input: Address; amount: bigint; output: bigint };
}
export interface Removal {
  kind: 'remove';
  lp: bigint;
  amount: bigint;
  otherAmount: bigint;
  minimum: bigint;
  otherMinimum: bigint;
}
export type Order = Swap | Deposit | Removal;

export function swapOrder(fixed: Side, input: bigint, output: bigint, bps: bigint): Swap {
  const minOutput = fixed === 'pay' ? minimumShares(output, bps) : output;
  // An exact-output swap needs an inclusive upper bound, rounded up to the next unit.
  const maxInput = fixed === 'receive' ? (input * (10000n + bps) + 9999n) / 10000n : input;
  return { kind: 'swap', fixed, input, output, maxInput, minOutput };
}

export interface HubQuote {
  willSwap: boolean;
  swapTokenIn: Address;
  amountToSwap: bigint;
  amountOutFromSwap: bigint;
  usableAmountA: bigint;
  usableAmountB: bigint;
  expectedLiquidity: bigint;
}

export function addOrder(
  pool: Pool,
  amount: bigint,
  otherAmount: bigint,
  bps: bigint,
  quote?: HubQuote,
): Deposit {
  const {
    amount: used,
    parentAmount: otherUsed,
    shares: lp,
  } = quote
    ? {
        amount: quote.usableAmountA,
        parentAmount: quote.usableAmountB,
        shares: quote.expectedLiquidity,
      }
    : directLiquidity(pool, amount, otherAmount, 0n, 0n);
  return {
    kind: 'add',
    smart: !!quote,
    amount,
    otherAmount,
    used,
    otherUsed,
    lp,
    minimum: quote ? 0n : minimumShares(used, bps),
    otherMinimum: quote ? 0n : minimumShares(otherUsed, bps),
    minLp: quote ? minimumShares(lp, bps) : 0n,
    swap: quote?.willSwap
      ? { input: quote.swapTokenIn, amount: quote.amountToSwap, output: quote.amountOutFromSwap }
      : undefined,
  };
}

export function removeOrder(pool: Pool, lp: bigint, bps: bigint): Removal {
  const { amount, parentAmount: otherAmount } = lpAmounts(pool, lp);
  return {
    kind: 'remove',
    lp,
    amount,
    otherAmount,
    minimum: minimumShares(amount, bps),
    otherMinimum: minimumShares(otherAmount, bps),
  };
}

export function insideBounds(order: Order, next: Order) {
  if (order.kind === 'swap' && next.kind === 'swap') {
    return (
      next.input <= order.maxInput && next.output >= order.minOutput && order.maxInput <= maxUint256
    );
  }
  if (order.kind === 'add' && next.kind === 'add') {
    return (
      next.lp >= order.minLp && next.used >= order.minimum && next.otherUsed >= order.otherMinimum
    );
  }
  return (
    order.kind === 'remove' &&
    next.kind === 'remove' &&
    next.amount >= order.minimum &&
    next.otherAmount >= order.otherMinimum
  );
}

// Both cumulative prices use UQ112x112, with modular timestamps and uint256 addition.
export function cumulativePrice(
  total: bigint,
  input: bigint,
  output: bigint,
  last: number,
  now: bigint,
) {
  const elapsed = BigInt.asUintN(32, now - BigInt(last));
  return BigInt.asUintN(256, total + ((output << 112n) / input) * elapsed);
}

export function poolPrice(
  input: bigint,
  output: bigint,
  inputDecimals: number,
  outputDecimals: number,
) {
  return compactRatio(output * 10n ** BigInt(inputDecimals), input * 10n ** BigInt(outputDecimals));
}

export function meanPrice(
  start: bigint,
  end: bigint,
  seconds: bigint,
  inputDecimals: number,
  outputDecimals: number,
) {
  return poolPrice(
    seconds << 112n,
    BigInt.asUintN(256, end - start),
    inputDecimals,
    outputDecimals,
  );
}
