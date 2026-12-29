import { describe, expect, it } from 'vitest';
import { canSubmit, parseScores, pendingDuty, totals } from './verify';

describe('public verification', () => {
  it('only accepts the selected verification round, even for a repeat winner', () => {
    expect(pendingDuty(10n, 10n, 6n, 2, 6n)).toBe(true);
    expect(pendingDuty(11n, 10n, 6n, 2, 6n)).toBe(false);
    expect(pendingDuty(10n, 11n, 6n, 2, 6n)).toBe(false);
    expect(pendingDuty(0n, 0n, 6n, 2, 6n)).toBe(false);
  });

  it('requires one explicit empty submission for a listed empty group', () => {
    const empty = { count: 0n, verified: 0n, done: false };
    const full = { count: 2n, verified: 2n, done: true };
    expect(totals([empty, full])).toEqual({ members: 2n, scored: 2n, completed: 1 });
    expect(canSubmit(empty, [])).toBe(true);
    expect(canSubmit(empty, [0n])).toBe(false);
    expect(canSubmit({ ...empty, verified: 1n }, [])).toBe(false);
    expect(canSubmit({ ...empty, count: 1n }, [])).toBe(false);
    const confirmed = { ...empty, done: true };
    expect(canSubmit(confirmed, [])).toBe(false);
    expect(totals([confirmed, full])).toEqual({ members: 2n, scored: 2n, completed: 2 });
    expect(pendingDuty(10n, 10n, 6n, 4, 6n)).toBe(false);
  });
  it('keeps zero scores and requires the contiguous prefix for both inputs', () => {
    const roster = [3n, 2n];
    expect(parseScores(roster, '#3,0\n2 100')).toEqual({ scores: [0n, 100n] });
    expect(parseScores(roster, { '3': '0', '2': '' })).toEqual({ scores: [0n] });
    expect(parseScores(roster, { '2': '100' }).issue).toMatchObject({
      reason: 'order',
      expected: 3n,
    });
    expect(parseScores(roster, '3 1\n3 2').issue).toEqual({ reason: 'duplicate', line: 2 });
    expect(parseScores(roster, '3 101').issue).toMatchObject({ reason: 'invalidScore' });
    expect(parseScores(roster, '3 90.5').issue).toMatchObject({ reason: 'invalidScore' });
    expect(canSubmit({ count: 3n, verified: 2n, done: false }, [0n, 100n])).toBe(false);
  });
});
