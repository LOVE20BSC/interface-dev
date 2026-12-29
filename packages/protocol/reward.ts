import type { Address } from 'viem';
import { PRECISION } from './partnerReward';

export const kinds = ['gov', 'service', 'group', 'lp', 'other'] as const;
export type Kind = (typeof kinds)[number];
const delay = { gov: 1n, service: 3n, group: 3n, lp: 2n, other: 1n };

export function latestRound(phase: bigint, kind: Kind) {
  return phase > delay[kind] ? phase - delay[kind] : 0n;
}

export interface Summary {
  pendingAmount: bigint;
  mintedAmount: bigint;
  status: number;
}
export const serviceRoles = ['verifier', 'owner', 'provider', 'partner'] as const;
export type ServiceRole = (typeof serviceRoles)[number];
export type ServiceAmounts = Record<ServiceRole, Summary>;

export function serviceTotal(roles: ServiceAmounts) {
  const amounts = Object.values(roles);
  const pending = amounts.reduce((sum, role) => sum + role.pendingAmount, 0n);
  const minted = amounts.reduce((sum, role) => sum + role.mintedAmount, 0n);
  // A group owner can have a burn to settle with no transferable balance.
  const status =
    pending || roles.owner.status === 1 ? 1 : minted || roles.owner.status === 2 ? 2 : 0;
  return { pending, minted, status };
}

export interface Currency {
  address: Address;
  decimals: number;
  symbol: string;
}

export function totals(entries: readonly { currency: Currency; pending: bigint }[]) {
  const amounts = new Map<string, Currency & { pending: bigint }>();
  for (const { currency, pending } of entries) {
    if (pending <= 0n) continue;
    const key = currency.address.toLowerCase();
    const previous = amounts.get(key)?.pending ?? 0n;
    amounts.set(key, { ...currency, pending: previous + pending });
  }
  return Array.from(amounts.values());
}

export function share(pool: bigint, weight: bigint, total: bigint = PRECISION) {
  return total === 0n ? 0n : (pool * weight) / total;
}

export function governanceReward(
  pool: bigint,
  votes: bigint,
  total: bigint,
  boost: bigint,
  totalBoost: bigint,
) {
  const votePool = pool / 2n;
  const boostPool = pool - votePool;
  return {
    votePool,
    boostPool,
    vote: share(votePool, votes, total),
    boost: votes && total ? share(boostPool, boost, totalBoost) : 0n,
  };
}

export function lpReward(
  budget: bigint,
  effective: bigint,
  total: bigint,
  govRatio: bigint,
  multiplier: bigint,
  totalPower: bigint,
) {
  const beforeCap = share(budget, effective, total);
  const capRatio = share(govRatio, multiplier);
  const cap = multiplier ? share(budget, capRatio) : null;
  // LpExecutor compares the truncated ratios, but keeps the unrounded share
  // when they tie. Reapplying that ratio would burn a unit in some cases.
  const capped = !totalPower || capRatio < share(PRECISION, effective, total);
  const minted = cap !== null && capped ? cap : beforeCap;
  return { beforeCap, cap, minted, burn: beforeCap - minted };
}

export function providerShares(
  budget: bigint,
  ratios: bigint[],
  contributions: bigint[],
  groupWeight: bigint,
) {
  return ratios.map((ratio, i) => {
    const pool = share(budget, ratio);
    const weight = contributions[i];
    return { ratio, pool, weight, amount: share(pool, weight, groupWeight) };
  });
}
