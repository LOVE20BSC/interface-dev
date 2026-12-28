import { useWriteContract } from 'wagmi';
import { voteAbi } from '@/config/abis';
import type { WriteAttemptAdapter } from '@/shared/model/use-write-attempt';
import { parseVoteReceipt, type VoteReceiptLine } from '../lib/vote-receipt';
import type { VoteInput } from './use-vote-write';

/**
 * 治理域「投票」的写链 adapter：`persist:'none'`、`approve:'none'`。
 *
 * 回执里的数字只认链上事实（`VoteCast` 事件），解析仍走 `lib/vote-receipt` 的
 * `parseVoteReceipt`；`send` 将页面展示的轮次随投票参数和 nonce 一并传入。
 *
 * `voteData` 的契约（`Vote.sol:86-98`）：要么空数组，要么与提案数组等长。当前详情页
 * 一次只投一个提案，所以「填了就给 `[data]`，没填就给 `[]`」正好满足。
 */
export interface VoteWriteAdapterOptions {
  /** 上链失败 / 回滚时的中文提示（沿用 hook 入参给的 copy，不新增文案）。 */
  readonly reverted: string;
  readonly onConfirmed: () => void;
}

export function useVoteWriteAdapter(
  options: VoteWriteAdapterOptions,
): WriteAttemptAdapter<VoteInput, readonly VoteReceiptLine[], void> {
  const { writeContractAsync } = useWriteContract();
  return {
    persist: 'none',
    reverted: options.reverted,
    send: async (_step, intent, nonce) =>
      writeContractAsync({
        address: intent.voteAddress,
        abi: voteAbi,
        functionName: 'vote',
        args: [
          intent.tokenAddress,
          intent.memberId,
          intent.proposalIds,
          intent.voteAmounts,
          intent.voteData === undefined ? [] : [intent.voteData],
          intent.expectedRound,
        ],
        ...(nonce !== undefined ? { nonce } : {}),
      }),
    parseReceipt: (_step, receipt) => parseVoteReceipt(receipt),
    onConfirmed: options.onConfirmed,
  };
}
