import {
  encodeAbiParameters,
  getAddress,
  isAddress,
  isHash,
  parseAbiParameters,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex,
} from 'viem';
import { positiveId } from './action';

export function eligibleThreshold(max: bigint, supply: bigint, ratio: bigint) {
  const scale = 10n ** 18n;
  return ((max - supply) * ratio + scale - 1n) / scale;
}
export function launchSymbol(input: string, length: bigint, parent: string) {
  if (
    !/^[A-Z\u4e00-\u9fff][A-Z0-9\u4e00-\u9fff]*$/u.test(input) ||
    BigInt(new TextEncoder().encode(input).length) !== length
  )
    return;
  return parent.startsWith('Test') ? 'Test' + input : input;
}
export function recipient(input: string) {
  const value = input.trim();
  if (isAddress(value) && value !== zeroAddress) return getAddress(value);
}
export function snapshotData(root: string, start: string, phase: bigint) {
  const first = positiveId(start);
  if (!isHash(root) || root === zeroHash || !first || first < phase) return;
  return encodeAbiParameters(parseAbiParameters('bytes32, uint256'), [root, first]);
}
export function parseEntry(text: string, account: Address, root: Hex) {
  const raw = JSON.parse(text);
  if (raw.merkleRoot && raw.merkleRoot.toLowerCase() !== root.toLowerCase()) throw Error('root');
  const rows: unknown[] = Array.isArray(raw) ? raw : (raw.entries ?? [raw]);
  const row = rows.find(
    (entry): entry is { account: string; share: string; proof: unknown[] } =>
      !!entry &&
      typeof entry === 'object' &&
      'account' in entry &&
      typeof entry.account === 'string' &&
      entry.account.toLowerCase() === account.toLowerCase(),
  );
  if (!row) throw Error('missing');
  const share = positiveId(typeof row.share === 'string' ? row.share : '');
  if (
    !share ||
    !Array.isArray(row.proof) ||
    !row.proof.every((v) => typeof v === 'string' && isHash(v))
  )
    throw Error('invalid');
  return { share, proof: row.proof as Hex[] };
}
