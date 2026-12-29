import { describe, expect, it } from 'vitest';
import { parseUnits } from 'viem';
import {
  compactNumber,
  compactRatio,
  estimatedPercent,
  exactNumber,
  sharePercent,
} from './numbers';

describe('compact amounts', () => {
  it.each([
    ['0', '0'],
    ['1197392.022782', '1,197,392'],
    ['10000.999999', '10,000'],
    ['9999.999999', '9,999.99'],
    ['123.456789', '123.456'],
    ['12.34009', '12.34'],
    ['1.000009', '1'],
    ['0.0123456789', '0.0123456'],
    ['0.0005', '0.0005'],
    ['0.000012345678', '0.0{4}123456'],
    ['0.000001234567890123', '0.0{5}123456'],
    ['0.000000000000000001', '0.0{17}1'],
    ['-0.000000000000000001', '-0.0{17}1'],
    ['-0.012345678', '-0.0123456'],
    ['-12500.99', '-12,500'],
  ])('truncates %s to %s without rounding', (raw, display) => {
    expect(compactNumber(parseUnits(raw, 18))).toBe(display);
  });

  it('preserves integers beyond Number.MAX_SAFE_INTEGER and token-specific decimals', () => {
    expect(compactNumber(9007199254740993n, 0)).toBe('9,007,199,254,740,993');
    expect(compactNumber(123456789n, 6)).toBe('123.456');
    expect(compactNumber(1n, 6)).toBe('0.0{5}1');
    expect(exactNumber(-9007199254740993000001n, 6)).toBe('-9,007,199,254,740,993.000001');
  });
});

describe('prices and percentages', () => {
  it('keeps sub-unit prices distinguishable from zero and an absent quote', () => {
    expect(compactRatio(1n, 3n)).toBe('0.333333');
    expect(compactRatio(1n, 10n ** 60n)).toBe('0.0{59}1');
    expect(compactRatio(0n, 1n)).toBe('0');
    expect(compactRatio(1n, 0n)).toBe('—');
  });

  it('never displays a partial share as 100% or a tiny share as 0%', () => {
    expect(sharePercent(999999n, 1000000n)).toBe('99.99%');
    expect(sharePercent(1n, 10001n)).toBe('<0.01%');
    expect(sharePercent(1n, 10000n)).toBe('0.01%');
    expect(sharePercent(0n, 5n)).toBe('0%');
    expect(sharePercent(0n, 0n)).toBe('—');
  });

  it('truncates estimates without losing another digit to binary rounding', () => {
    expect(estimatedPercent(1.15)).toBe('1.15%');
    expect(estimatedPercent(12.3499)).toBe('12.34%');
    expect(estimatedPercent(0.009)).toBe('<0.01%');
    expect(estimatedPercent(1e12)).toBe('≥1,000,000,000,000%');
  });
});
