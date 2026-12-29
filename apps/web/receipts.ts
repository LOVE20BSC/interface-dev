import { isHash, type Address, type Hex } from 'viem';
import { saved, save } from './preferences';

// Keep only references locally. The receipt and call are always read from the selected chain.
function key(account: Address) {
  return 'receipts:' + account.toLowerCase();
}
export function localTransactions(account: Address): Hex[] {
  const last = saved('tx:' + account);
  try {
    const data = JSON.parse(saved(key(account)) ?? '[]');
    if (Array.isArray(data))
      return [
        ...new Set(
          [last, ...data].filter(
            (value): value is Hex => typeof value === 'string' && isHash(value),
          ),
        ),
      ];
  } catch {
    /* Support a single previous receipt if the list was lost. */
  }
  return last && isHash(last) ? [last] : [];
}
export function remember(account: Address, hash: Hex, replaced?: Hex) {
  const previous = localTransactions(account).filter(
    (item) =>
      item.toLowerCase() !== hash.toLowerCase() && item.toLowerCase() !== replaced?.toLowerCase(),
  );
  save(key(account), JSON.stringify([hash, ...previous]));
  save('tx:' + account, hash);
}
