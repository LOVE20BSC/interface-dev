import { describe, it, expect } from 'vitest';
import { parseShares, percentOf, sameShares } from './partners';
describe('partner shares', () => {
  it('preserves 16 fractional percent digits and order', () => {
    const input = [
      { id: '4', percent: '30.0000000000000001' },
      { id: '3', percent: '69.9999999999999999' },
    ];
    const { ids, ratios } = parseShares(input, 1n);
    expect(ids).toEqual([4n, 3n]);
    expect(ratios.map(percentOf)).toEqual(input.map((x) => x.percent));
    expect(
      sameShares(
        [
          { memberId: 3n, ratio: ratios[1] },
          { memberId: 4n, ratio: ratios[0] },
        ],
        ids,
        ratios,
      ),
    ).toBe(false);
  });
  it.each(['0', '100.1', '1.12345678901234567', '1e1', '-0.1', ''])(
    'rejects ambiguous or invalid share %s',
    (percent) => expect(() => parseShares([{ id: '2', percent }], 1n)).toThrow('percent'),
  );
  it('validates duplicate, group, and combined shares', () => {
    const first = { id: '2', percent: '80' };
    expect(() => parseShares([first, first], 1n)).toThrow('duplicate');
    expect(() => parseShares([first], 2n)).toThrow('duplicate');
    expect(() => parseShares([first, { ...first, id: '3' }], 1n)).toThrow('percent');
    expect(parseShares([], 1n)).toEqual({ ids: [], ratios: [] });
  });
});
