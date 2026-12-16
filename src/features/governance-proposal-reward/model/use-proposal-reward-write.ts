import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { HexAddress } from '@/config/networks';
import { configuredAddress } from '@/config/networks';
import { copy } from '@/shared/config/copy-pages';
import { isSameAddress } from '@/shared/lib/format';
import type { WriteStage } from '@/shared/lib/write-attempt';
import type { TxWatch } from '@/shared/model/use-tx-watch';
import { useWriteAttempt } from '@/shared/model/use-write-attempt';
import { invalidateProposalRewardReads } from '../lib/proposal-reward-cache';
import { useProposalRewardWriteAdapter } from './proposal-reward-write-adapter';

/**
 * 提案激励取消的写链状态机：一笔 `Mint.cancelProposalReward(token, round, proposalId)`。
 *
 * 合约口径（`Mint.sol:152-191`）：
 * - 只有**已结束**轮次能结算（`_checkSettlementRound`，`round >= currentPhase` 直接 revert）；
 * - 票数为 0、票数到门槛、已经取消过 → **静默返回**（这笔交易会成功但不产生事件）；
 * - 真正取消时发 `ProposalRewardCancelled`，带本次金额。
 *
 * 所以回执里的数字只从事件取（`lib/proposal-reward-receipt`），拿不到就只显示标题；
 * 页面上的「取消中…」只按提交时的社区、轮次和提案编号标在源行。
 *
 * 达标提案的激励只能由提案执行地址授权铸造，接收方由它调用
 * `mintProposalReward` 时另行指定；core 覆盖范围内这一页**不给铸造按钮**，只有这一笔写操作。
 *
 * 写链生命周期由 `useWriteAttempt` 纯核持有；这里投影提交上下文与页面需要的字段。
 */
export interface ProposalRewardCancelContext {
  readonly mintAddress: HexAddress;
  readonly tokenAddress: HexAddress;
  readonly round: bigint;
  readonly proposalId: bigint;
  /** 提交时社区的显示口径，回执不随之后的社区切换变化。 */
  readonly symbol: string;
  readonly decimals: number | undefined;
}

export type ProposalRewardCancelInput = ProposalRewardCancelContext;
export type ProposalRewardCancelScope = Pick<
  ProposalRewardCancelContext,
  'mintAddress' | 'tokenAddress' | 'round' | 'proposalId'
>;

export interface ProposalRewardReceipt extends ProposalRewardCancelContext {
  /** 回执里 `ProposalRewardCancelled.amount`；解析不到时为 null（页面不编数字）。 */
  readonly amount: bigint | null;
}

export interface ProposalRewardWrite {
  readonly stage: WriteStage;
  readonly error: string | null;
  readonly watch: TxWatch;
  readonly receipt: ProposalRewardReceipt | null;
  /** 正在（或最近一次）提交的完整上下文，用来只把源社区的那一行显示成「取消中…」。 */
  readonly activeCancel: ProposalRewardCancelContext | null;
  /** 本页面生命周期内已确认的源行；`null` 表示回执没有 Cancelled 事件。 */
  readonly getConfirmedCancel: (
    scope: ProposalRewardCancelScope,
  ) => ProposalRewardConfirmedCancel | undefined;
  readonly submit: (input: ProposalRewardCancelInput) => void;
  readonly closeReceipt: () => void;
}

export interface ProposalRewardConfirmedCancel {
  /** 精确匹配源 Mint 日志的真实金额，包括 `0n`；没有事件时为 `null`。 */
  readonly amount: bigint | null;
}

export function useProposalRewardWrite(): ProposalRewardWrite {
  const [activeCancel, setActiveCancel] = useState<ProposalRewardCancelContext | null>(null);
  const confirmedCancels = useRef<
    readonly {
      readonly scope: ProposalRewardCancelScope;
      readonly amount: bigint | null;
    }[]
  >([]);
  const queryClient = useQueryClient();
  const voteAddress = configuredAddress('vote');
  const invalidatedReceipt = useRef<ProposalRewardReceipt | null>(null);
  const adapter = useProposalRewardWriteAdapter({
    reverted: copy.gov.proposalRewards.revert,
  });
  const write = useWriteAttempt(adapter);

  useEffect(() => {
    const receipt = write.receipt;
    if (receipt === null) {
      invalidatedReceipt.current = null;
      return;
    }
    if (invalidatedReceipt.current === receipt) return;
    invalidatedReceipt.current = receipt;
    const scope: ProposalRewardCancelScope = {
      mintAddress: receipt.mintAddress,
      tokenAddress: receipt.tokenAddress,
      round: receipt.round,
      proposalId: receipt.proposalId,
    };
    if (!confirmedCancels.current.some((entry) => sameCancelScope(entry.scope, scope))) {
      confirmedCancels.current = [...confirmedCancels.current, { scope, amount: receipt.amount }];
    }
    if (voteAddress !== undefined) {
      void invalidateProposalRewardReads(queryClient, {
        mintAddress: receipt.mintAddress,
        voteAddress,
        tokenAddress: receipt.tokenAddress,
        round: receipt.round,
      });
    }
  }, [queryClient, voteAddress, write.receipt]);

  const getConfirmedCancel = (
    scope: ProposalRewardCancelScope,
  ): ProposalRewardConfirmedCancel | undefined => {
    const locked = confirmedCancels.current.find((entry) => sameCancelScope(entry.scope, scope));
    if (locked !== undefined) return { amount: locked.amount };
    const receipt = write.receipt;
    if (receipt === null || !sameCancelScope(receipt, scope)) return undefined;
    return { amount: receipt.amount };
  };
  const isCancelBlocked = (scope: ProposalRewardCancelScope): boolean =>
    getConfirmedCancel(scope) !== undefined;

  const submit = (input: ProposalRewardCancelInput): void => {
    if (isCancelBlocked(input)) return;
    setActiveCancel(input);
    void write.run(input);
  };

  return {
    stage: write.stage,
    error: write.error?.message ?? null,
    watch: write.watch,
    receipt: write.receipt,
    activeCancel,
    getConfirmedCancel,
    submit,
    closeReceipt: () => {
      setActiveCancel(null);
      write.clearReceipt();
    },
  };
}

function sameCancelScope(
  left: ProposalRewardCancelScope,
  right: ProposalRewardCancelScope,
): boolean {
  return (
    isSameAddress(left.mintAddress, right.mintAddress) &&
    isSameAddress(left.tokenAddress, right.tokenAddress) &&
    left.round === right.round &&
    left.proposalId === right.proposalId
  );
}
