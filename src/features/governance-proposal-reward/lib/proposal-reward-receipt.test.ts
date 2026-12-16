import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type TransactionReceipt } from 'viem';
import { mintAbi } from '@/config/abis';
import type { HexAddress } from '@/config/networks';
import { parseProposalRewardCancelled } from './proposal-reward-receipt';

const MINT: HexAddress = '0x00000000000000000000000000000000000000ff';
const OTHER_MINT: HexAddress = '0x00000000000000000000000000000000000000fe';
const TOKEN: HexAddress = '0x000000000000000000000000000000000000000a';
const ROUND = 9n;
const PROPOSAL = 21n;
const AMOUNT = 17n;

function receiptFrom(address: HexAddress, amount = AMOUNT): TransactionReceipt {
  const topics = encodeEventTopics({
    abi: mintAbi,
    eventName: 'ProposalRewardCancelled',
    args: { tokenAddress: TOKEN, round: ROUND, proposalId: PROPOSAL },
  });
  const data = encodeAbiParameters(
    [{ type: 'uint256' }, { type: 'uint256' }],
    [amount, amount * 3n],
  );
  return {
    logs: [{ address, topics, data }],
  } as unknown as TransactionReceipt;
}

describe('parseProposalRewardCancelled', () => {
  it('accepts only a matching Mint log for the submitted intent', () => {
    expect(parseProposalRewardCancelled(receiptFrom(MINT), MINT, TOKEN, ROUND, PROPOSAL)).toEqual({
      proposalId: PROPOSAL,
      amount: AMOUNT,
    });
  });

  it('rejects the same shaped event emitted by another contract', () => {
    expect(
      parseProposalRewardCancelled(receiptFrom(OTHER_MINT), MINT, TOKEN, ROUND, PROPOSAL),
    ).toBeNull();
  });

  it('preserves a zero-valued exact Mint event instead of collapsing it to no event', () => {
    expect(
      parseProposalRewardCancelled(receiptFrom(MINT, 0n), MINT, TOKEN, ROUND, PROPOSAL),
    ).toEqual({
      proposalId: PROPOSAL,
      amount: 0n,
    });
  });

  it('returns no event when the receipt has no matching Mint log', () => {
    expect(
      parseProposalRewardCancelled(
        { logs: [] } as unknown as TransactionReceipt,
        MINT,
        TOKEN,
        ROUND,
        PROPOSAL,
      ),
    ).toBeNull();
  });
});
