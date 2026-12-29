import { isAddressEqual, maxUint256, type Address } from 'viem';
import { parseAmount, positiveId, sourceLimits, type Position, type Quota } from './action';

export interface Grant extends Quota {
  memberId: bigint;
  groupId: bigint;
  quotaTokenAddress: Address;
}

export interface Allocation {
  memberId: bigint;
  amount: bigint;
}

export function parseAllocations(
  input: string,
  decimals: number,
  groupId: bigint,
  providerId: bigint,
) {
  const seen = new Set<bigint>();
  const rows: (Allocation & { line: number })[] = [];
  const errors = new Map<number, 'badRow' | 'duplicate' | 'self' | 'recipientOwner' | 'overflow'>();
  let total = 0n;
  input.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim()) return;
    const [id, value, ...extra] = line.trim().split(/\s+/);
    const memberId = positiveId(id);
    const amount = parseAmount(value ?? '', decimals);
    const number = index + 1;
    if (!memberId || !amount || extra.length) errors.set(number, 'badRow');
    else if (seen.has(memberId)) errors.set(number, 'duplicate');
    else if (memberId === providerId) errors.set(number, 'self');
    else if (memberId === groupId) errors.set(number, 'recipientOwner');
    else if (amount + total > maxUint256) errors.set(number, 'overflow');
    else {
      rows.push({ memberId, amount, line: number });
      seen.add(memberId);
      total += amount;
    }
  });
  return { rows, total, errors };
}

export function summarizeGrants(grants: readonly Grant[]) {
  let total = 0n;
  let used = 0n;
  for (const grant of grants) {
    if (grant.usedAmount + grant.unusedAmount !== grant.quotaAmount) throw Error('changed');
    total += grant.quotaAmount;
    used += grant.usedAmount;
  }
  return { total, used, unused: total - used, percent: total ? (used * 10000n) / total : 0n };
}

export function sameGrant(before: Grant, current: Grant) {
  return (
    before.groupId === current.groupId &&
    before.memberId === current.memberId &&
    before.providerId === current.providerId &&
    isAddressEqual(before.quotaTokenAddress, current.quotaTokenAddress) &&
    before.quotaAmount === current.quotaAmount &&
    before.usedAmount === current.usedAmount &&
    before.boundActionId === current.boundActionId &&
    isAddressEqual(before.boundTokenAddress, current.boundTokenAddress)
  );
}

export interface Suggestion {
  id: bigint;
  token: Address;
  minimum: bigint;
  maximum: bigint;
  position: Position;
  open: boolean;
}

export function usable(action: Suggestion, grant: Grant) {
  if (action.position.groupId && action.position.groupId !== grant.groupId)
    return { limit: 0n, reason: 'otherGroup' as const };
  if (!action.open) return { limit: 0n, reason: 'started' as const };
  const { limit, reason } = sourceLimits({ ...action, balance: 0n }, grant);
  return { limit, reason: reason ?? (limit === 0n ? ('cap' as const) : undefined) };
}

export function invitation(
  chain: number,
  action: { id: bigint; token: Address },
  groupId: bigint,
  providerId: bigint,
  memberId: bigint,
) {
  return (
    '#/actions?id=' +
    action.id +
    '&group=' +
    groupId +
    '&provider=' +
    providerId +
    '&member=' +
    memberId +
    '&chain=' +
    chain +
    '&token=' +
    action.token
  );
}
