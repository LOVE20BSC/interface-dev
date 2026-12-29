import { maxUint256 } from 'viem';
import { describe, expect, it } from 'vitest';
import { cumulativePrice, meanPrice, poolPrice } from './dex';

describe('pool prices', () => {
  it('scales both assets before truncating the ratio, even below a single output unit', () => {
    expect(poolPrice(2_000_000n, 1n, 6, 18)).toBe('0.0{18}5');
    expect(poolPrice(1n, 2_000_000n, 18, 6)).toBe('2,000,000,000,000,000,000');
    expect(poolPrice(10n, 123_456_789n, 6, 18)).toBe('0.0{4}123456');
  });

  it('truncates the stored UQ112x112 average without rounding it up to the spot price', () => {
    const total = cumulativePrice(0n, 2_000n, 1n, 0, 30n);
    expect(poolPrice(2_000n, 1n, 18, 18)).toBe('0.0005');
    expect(meanPrice(0n, total, 30n, 18, 18)).toBe('0.000499999');
  });

  it('keeps the price across timestamp and accumulator wraparound', () => {
    const end = cumulativePrice(maxUint256, 2n, 1n, 0xffffffff, 0x100000001n);
    expect(end).toBe((1n << 112n) - 1n);
    expect(meanPrice(maxUint256, end, 2n, 6, 18)).toBe('0.0{12}5');
  });
});
