import { exactNumber } from '../../../packages/protocol/numbers';
import { percentOf } from '../../../packages/protocol/partners';

export function decimal(value: bigint, decimals = 0) {
  return exactNumber(value, decimals);
}

export function percent(ratio: bigint) {
  return percentOf(ratio) + '%';
}

export function money(value: bigint, currency: { symbol: string; decimals: number }) {
  return decimal(value, currency.decimals) + ' ' + currency.symbol;
}
