import {
  encodeFunctionData,
  getAddress,
  parseEventLogs,
  toHex,
  type Address,
  type Hex,
} from 'viem';
import { expect } from './evidence';
import { abi, account, address, client, rpc } from './launchFixture';

export type Call = {
  contract: Parameters<typeof address>[0];
  name: string;
  args: unknown[];
  eventName: string;
  expected: Record<string, unknown>;
  target?: Address;
};

// Queue ordinary transactions from one unlocked test account. Mining a group
// of requests per block lets the roster fit into the actual joining phase.
export async function submit(calls: Call[], from = account('owner')) {
  const events = [];
  let nonce = await client.getTransactionCount({ address: from });
  // Fit 409 fixture calls into the 21 remaining blocks of the 33-block phase.
  const batchSize = 21;
  for (let i = 0; i < calls.length; i += batchSize) {
    const page = calls.slice(i, i + batchSize);
    const hashes: Hex[] = [];
    for (const { contract, name, args, target } of page) {
      const data = encodeFunctionData({ abi: abi(contract), functionName: name, args });
      hashes.push(
        await rpc<Hex>('eth_sendTransaction', {
          from,
          to: target ?? address(contract),
          data,
          nonce: toHex(nonce++),
          gas: toHex(2_800_000n),
        }),
      );
    }
    await rpc('anvil_mine', '0x1');
    const receipts = await Promise.all(
      hashes.map((hash) => client.getTransactionReceipt({ hash })),
    );
    for (const [index, receipt] of receipts.entries()) {
      const { contract, name, eventName, target, expected } = page[index];
      expect(receipt.status, name + ' ' + receipt.transactionHash).toBe('success');
      const logs = receipt.logs.filter(
        (log) => getAddress(log.address) === (target ?? address(contract)),
      );
      const [event] = parseEventLogs({ abi: abi(contract), logs, eventName, strict: true });
      expect(event?.args).toMatchObject(expected);
      events.push(event);
    }
  }
  return events;
}
