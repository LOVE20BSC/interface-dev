import { describe, expect, it } from 'vitest';
import type { ProposalRewardRow } from '@/entities/gov-core/model/use-proposal-rewards';
import { copy } from '@/shared/config/copy-pages';
import { proposalRewardRowView } from './proposal-reward-row';

const pendingBelowThreshold: ProposalRewardRow = {
  proposalId: 1n,
  voteAmount: 10n,
  minVoteAmount: 20n,
  amount: 0n,
  settlement: 0,
  eligible: false,
};

describe('proposalRewardRowView', () => {
  it('NoCallback 且符合条件时允许取消', () => {
    expect(proposalRewardRowView(pendingBelowThreshold, 0).canCancel).toBe(true);
  });

  it('Callback 保留结算状态，但不给通用取消入口', () => {
    const view = proposalRewardRowView(pendingBelowThreshold, 1);
    expect(view.canCancel).toBe(false);
    expect(view.hint).toBe(copy.gov.proposalRewards.callbackReadOnlyHint);
  });

  it('执行模式未知时同样只读', () => {
    const view = proposalRewardRowView(pendingBelowThreshold, undefined);
    expect(view.canCancel).toBe(false);
    expect(view.hint).toBe(copy.gov.executorMode.unsupportedReadOnly);
  });

  it('无事件确认后不再提供取消入口，但保留正常读取的状态', () => {
    const view = proposalRewardRowView(pendingBelowThreshold, 0, { amount: null });
    expect(view.canCancel).toBe(false);
    expect(view.status).toBe(copy.gov.proposalRewards.statusPending);
    expect(view.hint).toBe(copy.gov.proposalRewards.confirmedNoEventHint);
  });

  it('精确事件金额覆盖后到的旧读取状态', () => {
    const view = proposalRewardRowView(
      { ...pendingBelowThreshold, settlement: 1, amount: 99n },
      0,
      { amount: 0n },
    );
    expect(view.canCancel).toBe(false);
    expect(view.status).toBe(copy.gov.proposalRewards.statusCancelled);
    expect(view.hint).toBe(copy.gov.proposalRewards.confirmedCancelledHint);
    expect(view.tone).toBe('danger');
  });
});
