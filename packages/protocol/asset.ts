import { getAddress, isAddress, maxUint256, zeroAddress, type Address } from 'viem';
import { parseAmount, positiveId } from './action';

export interface TransferInput {
  line: number;
  to: string;
  amount?: bigint;
}
export interface Recipient {
  address: Address;
  member?: { id: bigint; name: string };
}
export interface Payment extends Recipient {
  line: number;
  amount: bigint;
}
export function recipientAddress(input: string) {
  if (input !== zeroAddress && isAddress(input)) return getAddress(input);
}

export function parseBatch(input: string, nft: boolean, decimals: number) {
  const rows: TransferInput[] = [];
  const invalid: number[] = [];
  input.split(/\r?\n/).forEach((raw, index) => {
    const text = raw.trim();
    if (!text) return;
    const [target, quantity, extra] = text.split(/[\s,，;；]+/);
    const to = nft ? target.replace(/^#/, '') : target;
    const line = index + 1;
    const amount = parseAmount(quantity ?? '', decimals);
    if (!amount || extra !== undefined || !(nft ? positiveId(to) : recipientAddress(to)))
      invalid.push(line);
    else rows.push({ line, to, amount });
  });
  return { rows, invalid };
}

export function paymentTotal(payments: Payment[]) {
  const total = payments.reduce((sum, payment) => sum + payment.amount, 0n);
  if (total > 0n && total <= maxUint256) return total;
}

// Keep individual payments in the call. Only the balance comparison is by wallet.
export function expectedChanges(sender: Address, payments: Payment[]) {
  const account = getAddress(sender);
  const changes = new Map<Address, { lines: number[]; net: bigint }>();
  const debit = { lines: [] as number[], net: 0n };
  changes.set(account, debit);
  for (const { address, amount, line } of payments) {
    const to = getAddress(address);
    const entry = changes.get(to) ?? { lines: [], net: 0n };
    entry.lines.push(line);
    debit.net -= amount;
    entry.net += amount;
    changes.set(to, entry);
  }
  return [...changes].map(([address, entry]) => ({ address, ...entry }));
}

export function reconcile(
  changes: ReturnType<typeof expectedChanges>,
  before: bigint[],
  after: bigint[],
  nativeFee: bigint,
) {
  if (before.length !== changes.length || after.length !== changes.length) throw Error('changed');
  return changes.map(({ address, net }, i) => {
    const delta = after[i] - before[i];
    const expected = i === 0 ? net - nativeFee : net;
    return { address, before: before[i], after: after[i], delta, difference: delta - expected };
  });
}
