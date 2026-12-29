import { describe, expect, it } from 'vitest';
import { annualRate } from './action';

describe('estimated action APY', () => {
  const year = 365 * 24 * 60 * 60;

  it('compounds before truncating and preserves small nonzero returns', () => {
    expect(annualRate(13n, 1_000n, year / 2)).toBe('2.61%');
    expect(annualRate(1n, 20_000n, year)).toBe('<0.01%');
    expect(annualRate(1n, 1n, 1)).toBe('≥1,000,000,000,000%');
  });

  it('distinguishes a zero budget from a missing basis for the estimate', () => {
    expect(annualRate(0n, 1n, year)).toBe('0%');
    expect(annualRate(1n, 0n, year)).toBe('—');
    expect(annualRate(1n, undefined, year)).toBe('—');
    expect(annualRate(1n, 1n, undefined)).toBe('—');
  });
});
