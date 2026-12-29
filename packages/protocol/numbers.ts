import { formatUnits } from 'viem';

const significantDigits = 6;
export const zeroCompressionThreshold = 4;

function grouped(whole: string) {
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// Display only. Editable amounts, clipboard text and transaction data use the original units.
export function exactNumber(value: bigint, decimals = 18) {
  const [whole, fraction] = formatUnits(value, decimals).split('.');
  return grouped(whole) + (fraction ? '.' + fraction : '');
}

export function compactNumber(value: bigint, decimals = 18): string {
  if (value < 0n) return '-' + compactNumber(-value, decimals);
  const [whole, fraction] = formatUnits(value, decimals).split('.');
  const integer = grouped(whole);
  // From 10,000 upwards every integer digit stays visible, including trailing zeros.
  if (!fraction || whole.length >= 5) return integer;

  // Leading fractional zeros set the magnitude, so keep them outside the digit budget.
  const zeros = whole === '0' ? fraction.search(/[1-9]/) : 0;
  const places = whole === '0' ? zeros + significantDigits : significantDigits - whole.length;
  const digits = fraction.slice(0, places).replace(/0+$/, '');
  if (!digits) return integer;
  if (zeros < zeroCompressionThreshold) return integer + '.' + digits;
  // The count includes the displayed zero: 0.0{5}1 expands to 0.000001.
  return '0.0{' + zeros + '}' + digits.slice(zeros);
}

// Prices can be smaller than one unit of the quoted token. Scale before dividing.
export function compactRatio(numerator: bigint, denominator: bigint) {
  if (denominator <= 0n) return '—';
  if (numerator === 0n) return '0';
  const magnitude = numerator < 0n ? -numerator : numerator;
  const places = Math.max(
    0,
    String(denominator).length - String(magnitude).length + significantDigits,
  );
  return compactNumber((numerator * 10n ** BigInt(places)) / denominator, places);
}

function percentText(hundredths: bigint) {
  return compactNumber(hundredths, 2) + '%';
}

export function sharePercent(amount: bigint, total: bigint) {
  if (total <= 0n) return '—';
  const hundredths = (amount * 10_000n) / total;
  if (amount && !hundredths) return amount < 0n ? '>-0.01%' : '<0.01%';
  return percentText(hundredths);
}

// Only the compounded APY is estimated in floating point. Slice its decimal representation
// to avoid changing e.g. 1.15 to 1.14 through binary multiplication followed by a floor.
export function estimatedPercent(percent: number) {
  if (!Number.isFinite(percent) || percent < 0) return '—';
  if (percent === 0) return '0%';
  if (percent < 0.01) return '<0.01%';
  if (percent >= 1e12) return '≥1,000,000,000,000%';
  const [whole, fraction = ''] = String(percent).split('.');
  return percentText(BigInt(whole + fraction.slice(0, 2).padEnd(2, '0')));
}
