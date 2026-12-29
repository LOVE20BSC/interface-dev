import { isAddressEqual, maxUint256, parseUnits, zeroAddress, type Address } from 'viem';
import { estimatedPercent } from './numbers';

export function positiveId(input: string | null) {
  if (!input || !/^[1-9]\d{0,77}$/.test(input)) return undefined;
  const id = BigInt(input);
  if (id <= maxUint256) return id;
}

// parseUnits rounds excess precision, which could change a deposit or a withdrawal.
export function parseAmount(input: string, decimals: number) {
  if (!/^\d{1,78}(?:\.\d+)?$/.test(input) || (input.split('.')[1]?.length ?? 0) > decimals)
    return undefined;
  const amount = parseUnits(input, decimals);
  if (amount > 0n && amount <= maxUint256) return amount;
}

export function validField(value: string) {
  return !!value.trim() && new TextEncoder().encode(value).length <= 1024;
}

export interface Position {
  ownAmount: bigint;
  providerAmount: bigint;
  groupId: bigint;
  providerId: bigint;
  joinedRound: bigint;
}

export interface Quota {
  quotaAmount: bigint;
  unusedAmount: bigint;
  usedAmount: bigint;
  providerId: bigint;
  boundActionId: bigint;
  boundTokenAddress: Address;
}

export interface JoinRules {
  token: Address;
  id: bigint;
  minimum: bigint;
  maximum: bigint;
  balance: bigint;
  position: Position;
}

export function sourceLimits(action: JoinRules, quota?: Quota) {
  const { position, maximum, minimum, token, id } = action;
  const { ownAmount, providerAmount, providerId } = position;
  const free = maximum - ownAmount - providerAmount;
  const available = quota ? quota.unusedAmount : action.balance;
  const limit = free < 0n ? 0n : free < available ? free : available;
  const min = (quota ? providerAmount : ownAmount) > 0n ? 1n : minimum;
  let reason: 'otherProvider' | 'bound' | 'cap' | 'insufficient' | 'noQuota' | undefined;
  if (quota && providerId && quota.providerId !== providerId) reason = 'otherProvider';
  else if (
    quota &&
    quota.boundTokenAddress !== zeroAddress &&
    (!isAddressEqual(quota.boundTokenAddress, token) || quota.boundActionId !== id)
  )
    reason = 'bound';
  else if (free < min) reason = 'cap';
  else if (available < min) reason = quota ? 'noQuota' : 'insufficient';
  return { min, limit: reason ? 0n : limit, reason };
}

export function canWithdraw(own: bigint, amount: bigint, minimum: bigint) {
  return amount > 0n && (amount === own || own - amount >= minimum);
}

const precision = 10n ** 18n;
export function voteThreshold(totalVotes: bigint, ratio: bigint) {
  return (totalVotes * ratio + precision - 1n) / precision;
}

export function proposalBudget(pool: bigint, votes: bigint, totalVotes: bigint, threshold: bigint) {
  return totalVotes && votes >= threshold ? (pool * votes) / totalVotes : 0n;
}

// Use integer quantities for token amounts, including LP valuation. Floating point
// is confined to compounding this illustrative rate over a fractional year.
export function annualRate(budget: bigint, value: bigint | undefined, seconds: number | undefined) {
  if (!value) return '—';
  if (!budget) return estimatedPercent(0);
  if (!seconds || seconds <= 0) return '—';
  const power = (Math.log1p(Number(budget) / Number(value)) * 31536000) / seconds;
  if (power >= Math.log(1e10)) return '≥1,000,000,000,000%';
  return estimatedPercent(Math.expm1(power) * 100);
}
