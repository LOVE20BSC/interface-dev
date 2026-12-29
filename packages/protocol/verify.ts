import { positiveId } from './action';

export const election = { pending: 2, completed: 3, unnecessary: 4, failed: 5 } as const;

export interface Progress {
  count: bigint;
  verified: bigint;
  done: boolean;
}

export function pendingDuty(
  currentRound: bigint,
  round: bigint,
  verifier: bigint,
  status: number,
  member: bigint,
) {
  return (
    round > 0n &&
    currentRound === round &&
    !!member &&
    member === verifier &&
    status === election.pending
  );
}

export function canSubmit(progress: Progress, scores: readonly bigint[]) {
  const { done, verified, count } = progress;
  if (done || verified < 0n || verified > count) return false;
  if (!count) return scores.length === 0;
  return (
    scores.length > 0 &&
    verified + BigInt(scores.length) <= count &&
    scores.every((score) => score >= 0n && score <= 100n)
  );
}

export function totals(groups: readonly Progress[]) {
  let completed = 0;
  let members = 0n;
  let scored = 0n;
  for (const { count, verified, done } of groups) {
    if (verified > count || (count > 0n && done !== (verified === count)))
      throw Error('Inconsistent verification progress');
    // For a listed empty group only isGroupVerified tells whether it is complete.
    if (done) completed++;
    members += count;
    scored += verified;
  }
  return { completed, members, scored };
}

export function validScore(input: string) {
  return /^\d{1,3}$/.test(input) && Number(input) <= 100;
}

export type ScoreIssue = {
  reason: 'syntax' | 'duplicate' | 'invalidScore' | 'order' | 'extra';
  line: number;
  expected?: bigint;
};
export type ScoreBatch = { scores: bigint[]; issue?: ScoreIssue };

// No sorting. The executor assigns scores by position, never by the pasted NFT ID.
export function parseScores(
  pending: readonly bigint[],
  input: string | Record<string, string>,
): ScoreBatch {
  const scores: bigint[] = [];
  const seen = new Set<bigint>();
  const rows =
    typeof input === 'string'
      ? input.split(/\r?\n/).map((line) => line.trim().split(/\s*[,，]\s*|\s+/))
      : pending.map((id) => {
          const score = input[String(id)];
          return score ? [String(id), score] : [''];
        });
  for (const [index, fields] of rows.entries()) {
    const line = index + 1;
    if (!fields[0] && fields.length === 1) continue;
    const id = positiveId(fields[0].replace(/^#/, ''));
    if (!id || fields.length !== 2) return { scores, issue: { reason: 'syntax', line } };
    if (seen.has(id)) return { scores, issue: { reason: 'duplicate', line } };
    const expected = pending[scores.length];
    if (!expected) return { scores, issue: { reason: 'extra', line } };
    if (expected !== id) return { scores, issue: { reason: 'order', line, expected } };
    if (!validScore(fields[1])) return { scores, issue: { reason: 'invalidScore', line } };
    scores.push(BigInt(fields[1]));
    seen.add(id);
  }
  return { scores };
}
