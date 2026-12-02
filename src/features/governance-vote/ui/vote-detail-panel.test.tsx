import { fireEvent, render, screen } from '@testing-library/react';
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

function detail(executorMode: number, submitterId: bigint | undefined = 7n): ProposalDetail {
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
    submitterId,
    roundTotalVotes: 100n,
    roundGovPower: 1_000n,
    minVoteRatio: 50_000_000_000_000_000n,
    votesStatus: 'ready',
    refetchVotes: () => {},
    refetch: () => {},
  };
}

function renderPanel(
  executorMode: number,
  options: {
    readonly submitterId?: bigint | undefined;
    readonly quota?: VoteQuota;
  } = {},
): void {
  const write: VoteWrite = {
    stage: 'idle',
    error: null,
    watch: IDLE_WATCH,
    receipt: null,
    submit: vi.fn(),
    closeReceipt: vi.fn(),
  };
  const submitterId = Object.hasOwn(options, 'submitterId') ? options.submitterId : 7n;
  render(
    <MemoryRouter>
      <VoteDetailPanel
        voteAddress={VOTE_ADDRESS}
        tokenAddress={TOKEN_ADDRESS}
        memberId={7n}
        symbol="LOVE20"
        roundLabel={copy.gov.vote.roundHint('3')}
        detail={detail(executorMode, submitterId)}
        quota={options.quota ?? QUOTA}
        write={write}
        onRefetch={() => {}}
      />
    </MemoryRouter>,
  );
}

describe('VoteDetailPanel executor modes', () => {
  it('shows the existing retry card when the proposal body read is paused', () => {
    const retry = vi.fn();
    render(
      <MemoryRouter>
        <VoteDetailPanel
          voteAddress={VOTE_ADDRESS}
          tokenAddress={TOKEN_ADDRESS}
          memberId={7n}
          symbol="LOVE20"
          roundLabel={copy.gov.vote.roundHint('3')}
          detail={{ ...detail(0), status: 'paused' }}
          quota={QUOTA}
          write={{
            stage: 'idle',
            error: null,
            watch: IDLE_WATCH,
            receipt: null,
            submit: vi.fn(),
            closeReceipt: vi.fn(),
          }}
          onRefetch={retry}
        />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('gov-vote-detail-error')).toBeVisible();
    expect(screen.queryByTestId('gov-vote-detail-submit')).toBeNull();
    screen.getByTestId('gov-vote-detail-retry').click();
    expect(retry).toHaveBeenCalledOnce();
  });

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

  it.each([
    {
      label: '额度仍在加载且本轮没有推举人',
      executorMode: 1,
      submitterId: undefined,
      quota: {
        ...QUOTA,
        status: 'loading',
        maxVoteAmount: undefined,
        usedVoteAmount: undefined,
        remaining: undefined,
      } satisfies VoteQuota,
    },
    {
      label: '本轮未推举',
      executorMode: 1,
      submitterId: 0n,
      quota: QUOTA,
    },
    {
      label: '本轮额度已用完',
      executorMode: 1,
      submitterId: 7n,
      quota: {
        ...QUOTA,
        usedVoteAmount: 100n,
        remaining: 0n,
      } satisfies VoteQuota,
    },
    {
      label: '当前身份没有投票权',
      executorMode: 1,
      submitterId: 7n,
      quota: {
        ...QUOTA,
        maxVoteAmount: 0n,
        remaining: 0n,
      } satisfies VoteQuota,
    },
    {
      label: '执行模式未知且本轮没有推举人',
      executorMode: 2,
      submitterId: 0n,
      quota: QUOTA,
    },
  ])('$label 时回调/未知模式说明优先于额度与推举状态', ({ executorMode, submitterId, quota }) => {
    renderPanel(executorMode, { submitterId, quota });

    expect(
      screen.getByText(
        executorMode === 1
          ? copy.gov.vote.callbackReadOnly
          : copy.gov.executorMode.unsupportedReadOnly,
      ),
    ).toBeVisible();
    expect(screen.queryByTestId('gov-vote-detail-not-submitted')).toBeNull();
    expect(screen.queryByTestId('gov-vote-detail-quota')).toBeNull();
    expect(screen.queryByTestId('gov-vote-detail-exhausted')).toBeNull();
    expect(screen.queryByTestId('gov-vote-detail-quick')).toBeNull();
    expect(screen.queryByTestId('gov-vote-detail-submit')).toBeNull();
  });

  it('keeps cold-paused vote totals retryable in a readable Callback detail', () => {
    const retryVotes = vi.fn();
    render(
      <MemoryRouter>
        <VoteDetailPanel
          voteAddress={VOTE_ADDRESS}
          tokenAddress={TOKEN_ADDRESS}
          memberId={7n}
          symbol="LOVE20"
          roundLabel={copy.gov.vote.roundHint('3')}
          detail={{
            ...detail(1, undefined),
            total: undefined,
            roundTotalVotes: undefined,
            roundGovPower: undefined,
            minVoteRatio: undefined,
            votesStatus: 'paused',
            refetchVotes: retryVotes,
          }}
          quota={QUOTA}
          write={{
            stage: 'idle',
            error: null,
            watch: IDLE_WATCH,
            receipt: null,
            submit: vi.fn(),
            closeReceipt: vi.fn(),
          }}
          onRefetch={() => {}}
        />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('gov-vote-detail-body')).toHaveTextContent('测试正文');
    expect(screen.getByTestId('gov-vote-detail-executor-mode')).toHaveTextContent(
      copy.gov.vote.callbackReadOnly,
    );
    expect(screen.getByTestId('gov-vote-detail-votes-error')).toBeVisible();
    expect(screen.queryByTestId('gov-vote-detail-quick')).toBeNull();

    fireEvent.click(screen.getByTestId('gov-vote-detail-votes-retry'));
    expect(retryVotes).toHaveBeenCalledOnce();
  });
});
