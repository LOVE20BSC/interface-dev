import { toHex } from 'viem';
import { beforeEach, expect, it, vi } from 'vitest';
import { localTransactions, remember } from './receipts';

const storage = new Map<string, string>();
vi.mock('./preferences', () => ({
  saved: (key: string) => storage.get(key) ?? null,
  save: (key: string, value: string) => storage.set(key, value),
}));

const account = '0x0000000000000000000000000000000000000001';
const prior = toHex(1, { size: 32 });
const pending = toHex(2, { size: 32 });
const mined = toHex(3, { size: 32 });

beforeEach(() => {
  storage.clear();
});

it('replaces the pending hash in both history and latest transaction without duplicates', () => {
  remember(account, prior);
  remember(account, pending);
  remember(account, mined, pending);
  remember(account, mined, pending);
  expect(localTransactions(account)).toEqual([mined, prior]);
  expect(storage.get('tx:' + account)).toBe(mined);
});

it('updates a single legacy transaction even when the history is unreadable', () => {
  storage.set('tx:' + account, pending);
  storage.set('receipts:' + account, '{');
  expect(localTransactions(account)).toEqual([pending]);
  remember(account, mined, pending);
  expect(localTransactions(account)).toEqual([mined]);
});
