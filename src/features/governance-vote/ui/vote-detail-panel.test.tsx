import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { HexAddress } from '@/config/networks';
import type { ProposalDetail } from '@/entities/gov-core/model/use-proposal-detail';
import type { VoteQuota } from '@/entities/gov-core/model/use-vote-quota';
import { copy } from '@/shared/config/copy-pages';
import type { TxWatch } from '@/shared/model/use-tx-watch';
import type { VoteWrite } from '../model/use-vote-write';
import { VoteDetailPanel } from './vote-detail-panel';

const VOTE_ADDRESS: HexAddress = '0x0000000000000000000000000000000000000001';
const TOKEN_ADDRESS: HexAddress = '0x0000000000000000000000000000000000000002';
const EXECUTOR: HexAddress = '0x0000000000000000000000000000000000000003';

const IDLE_WATCH: TxWatch = {
  status: 'idle',
  hash: null,
  receipt: null,
  remainingMs: 0,
  remainingSeconds: 0,
  isStuck: false,
  isSettled: false,
  refresh: () => {},
};

const QUOTA: VoteQuota = {
  status: 'ready',
  maxVoteAmount: 100n,
  usedVoteAmount: 0n,
  remaining: 100n,
  refetch: () => {},
};

function detail(executorMode: number): ProposalDetail {
  return {
    proposalId: 42n,
    status: 'ready',
    authorId: 7n,
    title: '测试提案',
    details: '测试正文',
    executor: EXECUTOR,
    executorMode,
    mine: 0n,
    total: 10n,
    submitterId: 7n,
    roundTotalVotes: 100n,
    roundGovPower: 1_000n,
    minVoteRatio: 50_000_000_000_000_000n,
    votesStatus: 'ready',
    refetchVotes: () => {},
    refetch: () => {},
  };
}

function renderPanel(executorMode: number): void {
  const write: VoteWrite = {
    stage: 'idle',
    error: null,
    watch: IDLE_WATCH,
    receipt: null,
    submit: vi.fn(),
    closeReceipt: vi.fn(),
  };
  render(
    <MemoryRouter>
      <VoteDetailPanel
        voteAddress={VOTE_ADDRESS}
        tokenAddress={TOKEN_ADDRESS}
        memberId={7n}
        symbol="LOVE20"
        roundLabel={copy.gov.vote.roundHint('3')}
        detail={detail(executorMode)}
        quota={QUOTA}
        write={write}
        onRefetch={() => {}}
      />
    </MemoryRouter>,
  );
}

describe('VoteDetailPanel executor modes', () => {
  it.each([
    { executorMode: 1, message: copy.gov.vote.callbackReadOnly },
    { executorMode: 2, message: copy.gov.executorMode.unsupportedReadOnly },
  ])('执行模式 $executorMode 只读且不渲染投票写操作', ({ executorMode, message }) => {
    renderPanel(executorMode);

    expect(screen.getByText(message)).toBeVisible();
    expect(screen.queryByTestId('gov-vote-detail-quick')).toBeNull();
    expect(screen.queryByTestId('gov-vote-detail-amount')).toBeNull();
    expect(screen.queryByTestId('gov-vote-detail-submit')).toBeNull();
    expect(screen.queryByRole('button', { name: copy.gov.vote.detail.submit })).toBeNull();
  });
});
