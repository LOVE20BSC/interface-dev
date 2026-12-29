import { formatUnits, parseUnits } from 'viem';

export type ShareInput = { id: string; percent: string };
export const percentOf = (ratio: bigint) => formatUnits(ratio, 16);
export function parseShares(rows: ShareInput[], groupId: bigint) {
  const ids: bigint[] = [],
    ratios: bigint[] = [];
  for (const row of rows) {
    if (!/^[1-9][0-9]*$/.test(row.id) || BigInt(row.id) >= 2n ** 256n) throw Error('invalidId');
    const id = BigInt(row.id);
    if (id === groupId || ids.includes(id)) throw Error('duplicate');
    if (!/^\d{1,3}(?:\.\d{1,16})?$/.test(row.percent)) throw Error('percent');
    const ratio = parseUnits(row.percent, 16);
    if (ratio <= 0n) throw Error('percent');
    ids.push(id);
    ratios.push(ratio);
  }
  if (ratios.reduce((a, b) => a + b, 0n) > 10n ** 18n) throw Error('percent');
  return { ids, ratios };
}
export function sameShares(
  before: readonly { memberId: bigint; ratio: bigint }[],
  ids: readonly bigint[],
  ratios: readonly bigint[],
) {
  return (
    before.length === ids.length &&
    before.every((item, i) => item.memberId === ids[i] && item.ratio === ratios[i])
  );
}
