import { formatUnits, maxUint256, numberToHex, parseUnits, type Hex } from 'viem';

const precision = 10n ** 18n;
export const votes = (amount: bigint) => formatUnits(amount, 18);
export const availableVotes = (limit: bigint, cast: bigint) => (limit > cast ? limit - cast : 0n);
export const threshold = (total: bigint, ratio: bigint) =>
  (total * ratio + precision - 1n) / precision;

export function shareOf(amount: bigint, total: bigint) {
  if (!total) return '—';
  if (!amount) return '0%';
  if (amount * 10000n < total) return '<0.01%';
  return formatUnits((amount * 10000n + total / 2n) / total, 2) + '%';
}

// The row being edited can reuse its own allocation. Votes have 18 decimal places on chain.
export function quickAmount(available: bigint, assigned: bigint, current: bigint, percent: number) {
  const base = availableVotes(available, assigned - current);
  return votes((base * BigInt(percent)) / 100n);
}

export function parseAmount(value: string, decimals = 18) {
  if (!/^\d{1,78}(?:\.\d+)?$/.test(value) || (value.split('.')[1]?.length ?? 0) > decimals)
    return undefined;
  const amount = parseUnits(value, decimals);
  return amount <= maxUint256 ? amount : undefined;
}

export function callbackData(value = '0x'): Hex | undefined {
  return /^0x(?:[0-9a-fA-F]{2})*$/.test(value) ? (value as Hex) : undefined;
}

export interface VoteInput {
  amount?: string;
  // A zero verifier is the user's explicit choice to vote for the proposal alone.
  verifier?: bigint;
  data?: string;
}
export interface VoteItem {
  id: bigint;
  amount: bigint;
  verifier?: bigint;
  data: Hex;
}
export interface Ballot {
  items: VoteItem[];
  allocated: bigint;
  invalid?: bigint;
  missing?: bigint;
}

export function allocate(
  proposals: readonly { head: { id: bigint }; kind: string; body: { executorMode: number } }[],
  draft: Record<string, VoteInput>,
): Ballot {
  const ballot: Ballot = { items: [], allocated: 0n };
  for (const {
    head: { id },
    kind,
    body,
  } of proposals) {
    const input = draft[String(id)];
    if (!input?.amount) continue;
    const amount = parseAmount(input.amount);
    if (amount === undefined) {
      ballot.invalid ??= id;
      continue;
    }
    if (!amount) continue;
    ballot.allocated += amount;
    const verifier = kind === 'group' ? input.verifier : undefined;
    if (kind === 'group' && verifier === undefined) {
      ballot.missing ??= id;
      continue;
    }
    const data =
      kind === 'other' && body.executorMode === 1
        ? callbackData(input.data)
        : verifier
          ? numberToHex(verifier, { size: 32 })
          : '0x';
    if (!data) {
      ballot.invalid ??= id;
      continue;
    }
    ballot.items.push({ id, amount, verifier, data });
  }
  return ballot;
}

export function previewLeader(
  leader: { id: bigint; votes: bigint },
  candidate: { id: bigint; votes: bigint },
  added: bigint,
) {
  const after = candidate.votes + added;
  const leads = candidate.id === leader.id || after > leader.votes;
  return { after, leads, difference: leads ? after - leader.votes : leader.votes - after };
}
