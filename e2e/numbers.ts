// Independent reference for amounts read from a test block. Reduce the smallest units
// before inserting the decimal point, without importing the UI's presentation code.
export function expectedNumber(value: bigint, decimals = 18): string {
  if (value < 0n) return '-' + expectedNumber(-value, decimals);
  const scale = 10n ** BigInt(decimals);
  const whole = value / scale;
  const grouped = whole.toLocaleString('en-US');
  if (whole >= 10_000n || value % scale === 0n) return grouped;
  const drop = Math.max(0, value.toString().length - 6);
  const fraction = String((value % scale) / 10n ** BigInt(drop))
    .padStart(decimals - drop, '0')
    .replace(/0+$/, '');
  if (!fraction) return grouped;
  const zeros = fraction.length - fraction.replace(/^0+/, '').length;
  if (whole || zeros < 4) return grouped + '.' + fraction;
  return '0.0{' + zeros + '}' + fraction.slice(zeros);
}
