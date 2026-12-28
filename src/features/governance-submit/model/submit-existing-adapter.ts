import type { TransactionReceipt } from 'viem';
import { useWriteContract } from 'wagmi';
import { submitAbi } from '@/config/abis';
import type { WriteAttemptAdapter } from '@/shared/model/use-write-attempt';
import type { SubmitExistingInput, SubmitExistingReceipt } from './use-submit-existing';

/**
 * 治理域「推举历史提案」的写链 adapter：`persist:'none'`、`approve:'none'`。
 *
 * 合约调用是 `Submit.submit(token, memberId, proposalId, submitData, expectedRound)`（不新建提案，
 * 所以回执事实来自 `ProposalSubmitted`）；轮次取自推举时的资格快照。
 */
export interface SubmitExistingAdapterOptions {
  /** 上链失败 / 回滚时的中文提示（沿用 hook 入参给的 copy，不新增文案）。 */
  readonly reverted: string;
  readonly onConfirmed: () => void;
  parse(receipt: TransactionReceipt): SubmitExistingReceipt;
}

export function useSubmitExistingAdapter(
  options: SubmitExistingAdapterOptions,
): WriteAttemptAdapter<SubmitExistingInput, SubmitExistingReceipt, void> {
  const { writeContractAsync } = useWriteContract();
  return {
    persist: 'none',
    reverted: options.reverted,
    send: async (_step, intent, nonce) =>
      writeContractAsync({
        address: intent.submitAddress,
        abi: submitAbi,
        functionName: 'submit',
        args: [
          intent.tokenAddress,
          intent.memberId,
          intent.proposalId,
          intent.submitData,
          intent.expectedRound,
        ],
        ...(nonce !== undefined ? { nonce } : {}),
      }),
    parseReceipt: (_step, receipt) => options.parse(receipt),
    onConfirmed: options.onConfirmed,
  };
}
