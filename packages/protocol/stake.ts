import { parseUnits } from 'viem';
import { parseAmount } from './action';

export interface Position {
  shares: bigint;
  boost: bigint;
  period: bigint;
  requested: bigint;
  amount: bigint;
  parentAmount: bigint;
  firstRound: bigint;
}

export function position(values: readonly bigint[]): Position {
  const [shares, boost, period, requested, amount, parentAmount, firstRound] = values;
  return { shares, boost, period, requested, amount, parentAmount, firstRound };
}

export interface Pool {
  token: bigint;
  parent: bigint;
  supply: bigint;
}

function sqrt(value: bigint) {
  if (value < 2n) return value;
  let root = 1n << BigInt(Math.ceil(value.toString(2).length / 2));
  for (;;) {
    const next = (root + value / root) / 2n;
    if (next >= root) return root;
    root = next;
  }
}

// Stake prices LP after minting any pending protocol fee. The common divisor
// of both fee ratios cancels in the fraction used by _pendingProtocolFeeLp.
export function effectiveSupply(pool: Pool, kLast: bigint, lpFee: bigint, protocolFee: bigint) {
  if (!protocolFee || !kLast || !pool.supply) return pool.supply;
  const root = sqrt(pool.token * pool.parent);
  const last = sqrt(kLast);
  if (root <= last) return pool.supply;
  return (
    pool.supply + (pool.supply * (root - last) * protocolFee) / (lpFee * root + protocolFee * last)
  );
}

export function lpAmounts(pool: Pool, lp: bigint) {
  return {
    amount: pool.supply ? (lp * pool.token) / pool.supply : 0n,
    parentAmount: pool.supply ? (lp * pool.parent) / pool.supply : 0n,
  };
}

// A direct Stake call never swaps and trims the surplus side of the deposit.
export function directLiquidity(
  pool: Pool,
  amount: bigint,
  parentAmount: bigint,
  totalShares: bigint,
  withdrawable: bigint,
) {
  let minted: bigint;
  if (!pool.token || !pool.parent) {
    const first = sqrt(amount * parentAmount) - 1000n;
    minted = first > 0n ? first : 0n;
  } else {
    const idealParent = (amount * pool.parent) / pool.token;
    if (idealParent <= parentAmount) parentAmount = idealParent;
    else amount = (parentAmount * pool.token) / pool.parent;
    const tokenLp = (amount * pool.supply) / pool.token;
    const parentLp = (parentAmount * pool.supply) / pool.parent;
    minted = tokenLp < parentLp ? tokenLp : parentLp;
  }
  const shares = totalShares && withdrawable ? (totalShares * minted) / withdrawable : minted;
  return { amount, parentAmount, shares };
}

export function optionalAmount(value: string, decimals: number) {
  if (value === '') return 0n;
  if (/^0{1,78}(?:\.0+)?$/.test(value) && (value.split('.')[1]?.length ?? 0) <= decimals) return 0n;
  return parseAmount(value, decimals);
}

export function slippageBps(value: string) {
  if (/^\d{1,2}(?:\.\d{1,2})?$/.test(value)) return parseUnits(value, 2);
}

export function minimumShares(shares: bigint, bps: bigint) {
  if (bps < 0n || bps > 9999n) throw Error('changed');
  return (shares * (10000n - bps)) / 10000n;
}

export function maximumBoost(cap: bigint, used: bigint, balance: bigint) {
  if (used >= cap) return 0n;
  return balance < cap - used ? balance : cap - used;
}

export function mergedPosition(source: Position, target: Position) {
  const period = target.period || source.period;
  const shares = source.shares + target.shares;
  return { period, shares, boost: source.boost + target.boost, power: shares * period };
}
