import type { TransactionReceipt } from 'viem';
import { useWriteContract } from 'wagmi';
import { submitAbi } from '@/config/abis';
import type { WriteAttemptAdapter } from '@/shared/model/use-write-attempt';
import type { SubmitInput, SubmitReceipt } from './use-submit-write';

/**
 * 治理域「推举新提案」的写链 adapter：`persist:'none'`（治理不落盘）、`approve:'none'`
 * （治理域没有代币授权），所以只接 `send` / `parseReceipt` / `translate` 三个端口。
 *
 * - `send` 透传推举时的预期轮次和 nonce；`submitData`
 *   由页面按执行模式给出（不回调是 `0x`，回调是用户填的载荷）；
 * - 回执解析由投影 hook 注入（`parseSubmitReceipt` 仍是唯一真相），core 只决定何时拿到回执；
 * - 错误文案仍是 `toUserMessage`，与迁移前的 `useContractWrite` 一致。
 */
export interface SubmitWriteAdapterOptions {
  /** 上链失败 / 回滚时的中文提示（沿用 hook 入参给的 copy，不新增文案）。 */
  readonly reverted: string;
  readonly onConfirmed: () => void;
  parse(receipt: TransactionReceipt): SubmitReceipt;
}

export function useSubmitWriteAdapter(
  options: SubmitWriteAdapterOptions,
): WriteAttemptAdapter<SubmitInput, SubmitReceipt, void> {
  const { writeContractAsync } = useWriteContract();
  return {
    persist: 'none',
    reverted: options.reverted,
    send: async (_step, intent, nonce) =>
      writeContractAsync({
        address: intent.submitAddress,
        abi: submitAbi,
        functionName: 'submitNewProposal',
        args: [
          intent.tokenAddress,
          intent.memberId,
          intent.body,
          intent.submitData,
          intent.expectedRound,
        ],
        ...(nonce !== undefined ? { nonce } : {}),
      }),
    parseReceipt: (_step, receipt) => options.parse(receipt),
    onConfirmed: options.onConfirmed,
  };
}
