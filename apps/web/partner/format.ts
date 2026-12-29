import { formatUnits } from 'viem';
import { percentOf } from '../../../packages/protocol/partners';

export function decimal(value: bigint, decimals = 0) {
  const [integer, fraction] = formatUnits(value, decimals).split('.');
  const grouped = BigInt(integer).toLocaleString('en-US');
  return fraction ? grouped + '.' + fraction : grouped;
}

export function percent(ratio: bigint) {
  return percentOf(ratio) + '%';
}

export function money(value: bigint, currency: { symbol: string; decimals: number }) {
  return decimal(value, currency.decimals) + ' ' + currency.symbol;
}
