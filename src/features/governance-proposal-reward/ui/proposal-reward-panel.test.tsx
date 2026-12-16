import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { HexAddress } from '@/config/networks';
import type {
  ProposalRewardRow,
  ProposalRewards,
} from '@/entities/gov-core/model/use-proposal-rewards';
import {
  ROUND_PROPOSALS_PAGE_SIZE,
  type RoundProposal,
  type RoundProposals,
} from '@/entities/gov-core/model/use-round-proposals';
import { copy } from '@/shared/config/copy-pages';
import type { TxWatch } from '@/shared/model/use-tx-watch';
import type {
  ProposalRewardReceipt,
  ProposalRewardWrite,
} from '../model/use-proposal-reward-write';
import { ProposalRewardPanel } from './proposal-reward-panel';

const TOKEN: HexAddress = '0x0000000000000000000000000000000000000001';
const TOKEN_B: HexAddress = '0x0000000000000000000000000000000000000004';
const MINT: HexAddress = '0x0000000000000000000000000000000000000002';
const EXECUTOR: HexAddress = '0x0000000000000000000000000000000000000003';
const ROUND = 9n;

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

const ROWS: readonly ProposalRewardRow[] = [
  {
    proposalId: 1n,
    voteAmount: 10n,
    minVoteAmount: 20n,
    amount: 0n,
    settlement: 0,
    eligible: false,
  },
  {
    proposalId: 2n,
    voteAmount: 10n,
    minVoteAmount: 20n,
    amount: 0n,
    settlement: 0,
    eligible: false,
  },
  {
    proposalId: 3n,
    voteAmount: 10n,
    minVoteAmount: 20n,
    amount: 0n,
    settlement: 0,
    eligible: false,
  },
  {
    proposalId: 4n,
    voteAmount: 20n,
    minVoteAmount: 20n,
    amount: 40n,
    settlement: 0,
    eligible: true,
  },
  {
    proposalId: 5n,
    voteAmount: 0n,
    minVoteAmount: 20n,
    amount: 0n,
    settlement: 0,
    eligible: false,
  },
  {
    proposalId: 6n,
    voteAmount: 10n,
    minVoteAmount: 20n,
    amount: 10n,
    settlement: 2,
    eligible: false,
  },
];

const PROPOSALS: readonly RoundProposal[] = ROWS.map((row, index) => ({
  proposalId: row.proposalId,
  authorId: BigInt(index + 1),
  title: `提案 ${row.proposalId}`,
  details: '正文',
  executor: EXECUTOR,
  executorMode: row.proposalId === 2n ? 1 : row.proposalId === 3n ? 2 : 0,
}));

const PROPOSAL_READ: RoundProposals = {
  status: 'ready',
  items: PROPOSALS,
  total: BigInt(PROPOSALS.length),
  totalUpdatedAt: 1,
  isFetching: false,
  fetchStatus: 'idle',
  refetch: () => {},
};

const REWARDS: ProposalRewards = {
  status: 'ready',
  roundPool: 100n,
  totalVoteAmount: 60n,
  minVoteRatio: 333_333_333_333_333_333n,
  rows: ROWS,
  settlementUpdatedAt: 1,
  settlementFetchStatus: 'idle',
  refetch: () => {},
};

function write(): ProposalRewardWrite {
  return {
    stage: 'idle',
    error: null,
    watch: IDLE_WATCH,
    receipt: null,
    activeCancel: null,
    getConfirmedCancel: () => undefined,
    submit: vi.fn(),
    closeReceipt: vi.fn(),
  };
}

describe('ProposalRewardPanel cancel gating', () => {
  it('shows the known empty period before a settled round and keeps a receipt mounted', () => {
    const receipt: ProposalRewardReceipt = {
      mintAddress: MINT,
      tokenAddress: TOKEN,
      round: ROUND,
      proposalId: 1n,
      symbol: 'Alpha',
      decimals: 18,
      amount: 1n,
    };
    render(
      <ProposalRewardPanel
        tokenAddress={TOKEN}
        mintAddress={MINT}
        symbol="LOVE20"
        decimals={18}
        round={undefined}
        newestRound={undefined}
        page={1}
        totalPages={undefined}
        pageCorrectionPending={false}
        pageCorrectionPaused={false}
        phaseReadFailed={false}
        noSettledRound
        proposals={{ ...PROPOSAL_READ, items: [], total: undefined }}
        rewards={{ ...REWARDS, rows: [] }}
        write={{ ...write(), receipt }}
        onPrev={() => {}}
        onNext={() => {}}
        onProposalPageChange={() => {}}
        onRefetch={() => {}}
      />,
    );

    expect(screen.getByTestId('gov-proposal-rewards-not-started')).toHaveTextContent(
      copy.gov.proposalRewards.notStartedTitle,
    );
    expect(screen.queryByTestId('gov-proposal-rewards-round')).toBeNull();
    expect(screen.queryByTestId('gov-proposal-rewards-loading')).toBeNull();
    expect(screen.queryByTestId('gov-proposal-rewards-list')).toBeNull();
    expect(screen.queryByTestId('gov-proposal-rewards-cancel-1')).toBeNull();
    expect(screen.getByTestId('gov-proposal-rewards-receipt')).toBeVisible();
  });

  it('keeps pending write state visible during a retryable phase read error', () => {
    const retry = vi.fn();
    const pendingWrite: ProposalRewardWrite = {
      ...write(),
      stage: 'pending',
      activeCancel: {
        mintAddress: MINT,
        tokenAddress: TOKEN,
        round: ROUND,
        proposalId: 1n,
        symbol: 'LOVE20',
        decimals: 18,
      },
      watch: {
        ...IDLE_WATCH,
        status: 'pending',
        hash: `0x${'1'.repeat(64)}`,
        remainingSeconds: 12,
      },
    };
    render(
      <ProposalRewardPanel
        tokenAddress={TOKEN}
        mintAddress={MINT}
        symbol="LOVE20"
        decimals={18}
        round={undefined}
        newestRound={undefined}
        page={1}
        totalPages={undefined}
        pageCorrectionPending={false}
        pageCorrectionPaused={false}
        phaseReadFailed
        proposals={{ ...PROPOSAL_READ, items: [], total: undefined }}
        rewards={{ ...REWARDS, rows: [] }}
        write={pendingWrite}
        onPrev={() => {}}
        onNext={() => {}}
        onProposalPageChange={() => {}}
        onRefetch={retry}
      />,
    );

    expect(screen.getByTestId('gov-proposal-rewards-clock-error')).toBeVisible();
    expect(screen.getByTestId('gov-proposal-rewards-busy')).toHaveTextContent(
      copy.gov.proposalRewards.pending,
    );
    expect(screen.getByTestId('tx-watch-pending')).toBeVisible();
    expect(screen.queryByTestId('gov-proposal-rewards-loading')).toBeNull();
    expect(screen.queryByTestId('gov-proposal-rewards-list')).toBeNull();
    expect(screen.queryByTestId('gov-proposal-rewards-cancel-1')).toBeNull();

    fireEvent.click(screen.getByTestId('gov-proposal-rewards-clock-retry'));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('keeps a source-community receipt open during a retryable phase read error', () => {
    const retry = vi.fn();
    const receipt: ProposalRewardReceipt = {
      mintAddress: MINT,
      tokenAddress: TOKEN,
      round: ROUND,
      proposalId: 1n,
      symbol: 'Alpha',
      decimals: 2,
      amount: 123n,
    };
    render(
      <ProposalRewardPanel
        tokenAddress={TOKEN_B}
        mintAddress={MINT}
        symbol="Beta"
        decimals={18}
        round={undefined}
        newestRound={undefined}
        page={1}
        totalPages={undefined}
        pageCorrectionPending={false}
        pageCorrectionPaused={false}
        phaseReadFailed
        proposals={{ ...PROPOSAL_READ, items: [], total: undefined }}
        rewards={{ ...REWARDS, rows: [] }}
        write={{ ...write(), receipt }}
        onPrev={() => {}}
        onNext={() => {}}
        onProposalPageChange={() => {}}
        onRefetch={retry}
      />,
    );

    expect(screen.getByTestId('gov-proposal-rewards-clock-error')).toBeVisible();
    expect(screen.getByTestId('gov-proposal-rewards-receipt')).toBeVisible();
    expect(screen.getByTestId('gov-proposal-rewards-receipt-line')).toHaveTextContent(
      copy.gov.proposalRewards.receiptLine('1', '1.23', 'Alpha'),
    );
    expect(screen.queryByTestId('gov-proposal-rewards-cancel-1')).toBeNull();

    fireEvent.click(screen.getByTestId('gov-proposal-rewards-clock-retry'));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('exposes a retryable paused correction without showing the invalid page', () => {
    const retry = vi.fn();
    render(
      <ProposalRewardPanel
        tokenAddress={TOKEN}
        mintAddress={MINT}
        symbol="LOVE20"
        decimals={18}
        round={ROUND}
        newestRound={ROUND}
        page={1}
        totalPages={1}
        pageCorrectionPending
        pageCorrectionPaused
        phaseReadFailed={false}
        proposals={{
          ...PROPOSAL_READ,
          items: [],
          total: 20n,
          fetchStatus: 'paused',
        }}
        rewards={{ ...REWARDS, rows: [] }}
        write={write()}
        onPrev={() => {}}
        onNext={() => {}}
        onProposalPageChange={() => {}}
        onRefetch={retry}
      />,
    );

    expect(screen.getByTestId('gov-proposal-rewards-page-correction-error')).toHaveTextContent(
      copy.gov.proposalRewards.readFailed,
    );
    expect(screen.queryByTestId('gov-proposal-rewards-loading')).toBeNull();
    expect(screen.queryByTestId('gov-proposal-rewards-empty')).toBeNull();
    expect(screen.queryByTestId('gov-proposal-rewards-list')).toBeNull();

    fireEvent.click(screen.getByTestId('gov-proposal-rewards-page-correction-retry'));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('页数收缩时在纠正查询落定前保持加载态，不闪错误空态', () => {
    render(
      <ProposalRewardPanel
        tokenAddress={TOKEN}
        mintAddress={MINT}
        symbol="LOVE20"
        decimals={18}
        round={ROUND}
        newestRound={ROUND}
        page={2}
        totalPages={1}
        pageCorrectionPending
        pageCorrectionPaused={false}
        phaseReadFailed={false}
        proposals={{
          ...PROPOSAL_READ,
          items: [],
          total: 20n,
        }}
        rewards={{
          ...REWARDS,
          rows: [],
        }}
        write={write()}
        onPrev={() => {}}
        onNext={() => {}}
        onProposalPageChange={() => {}}
        onRefetch={() => {}}
      />,
    );

    expect(screen.getByTestId('gov-proposal-rewards-loading')).toBeVisible();
    expect(screen.queryByTestId('gov-proposal-rewards-empty')).toBeNull();
    expect(screen.queryByTestId('gov-proposal-rewards-list')).toBeNull();
  });

  it('只给 NoCallback、未结算、有票且未达门槛的提案显示取消入口', () => {
    const writeState = write();
    render(
      <ProposalRewardPanel
        tokenAddress={TOKEN}
        mintAddress={MINT}
        symbol="LOVE20"
        decimals={18}
        round={ROUND}
        newestRound={ROUND}
        page={1}
        totalPages={1}
        pageCorrectionPending={false}
        pageCorrectionPaused={false}
        phaseReadFailed={false}
        proposals={PROPOSAL_READ}
        rewards={REWARDS}
        write={writeState}
        onPrev={() => {}}
        onNext={() => {}}
        onProposalPageChange={() => {}}
        onRefetch={() => {}}
      />,
    );

    expect(screen.getByTestId('gov-proposal-rewards-cancel-1')).toBeVisible();
    expect(screen.getByTestId('gov-proposal-rewards-cancel-note-1')).toHaveTextContent(
      copy.gov.proposalRewards.cancelNote,
    );
    for (const id of [2, 3, 4, 5, 6]) {
      expect(screen.queryByTestId(`gov-proposal-rewards-cancel-${id}`)).toBeNull();
    }

    expect(screen.getByTestId('gov-proposal-rewards-row-hint-2')).toHaveTextContent(
      copy.gov.proposalRewards.callbackReadOnlyHint,
    );
    expect(screen.getByTestId('gov-proposal-rewards-row-hint-3')).toHaveTextContent(
      copy.gov.executorMode.unsupportedReadOnly,
    );
    expect(screen.getByTestId('gov-proposal-rewards-row-hint-4')).toHaveTextContent(
      copy.gov.proposalRewards.eligibleHint,
    );
    expect(screen.getByTestId('gov-proposal-rewards-row-hint-5')).toHaveTextContent(
      copy.gov.proposalRewards.noVoteHint,
    );

    fireEvent.click(screen.getByTestId('gov-proposal-rewards-cancel-1'));
    expect(writeState.submit).toHaveBeenCalledWith({
      mintAddress: MINT,
      tokenAddress: TOKEN,
      round: ROUND,
      proposalId: 1n,
      symbol: 'LOVE20',
      decimals: 18,
    });
  });

  it('keeps retry and previous-page navigation when a later page settlement read fails', () => {
    const retry = vi.fn();
    const changePage = vi.fn();
    render(
      <ProposalRewardPanel
        tokenAddress={TOKEN}
        mintAddress={MINT}
        symbol="LOVE20"
        decimals={18}
        round={ROUND}
        newestRound={ROUND}
        page={2}
        totalPages={4}
        pageCorrectionPending={false}
        pageCorrectionPaused={false}
        phaseReadFailed={false}
        proposals={{
          ...PROPOSAL_READ,
          items: [{ ...PROPOSALS[0]!, proposalId: 21n }],
        }}
        rewards={{ ...REWARDS, status: 'error', rows: [] }}
        write={write()}
        onPrev={() => {}}
        onNext={() => {}}
        onProposalPageChange={changePage}
        onRefetch={retry}
      />,
    );

    expect(screen.getByTestId('gov-proposal-rewards-read-error')).toBeVisible();
    expect(screen.getByTestId('gov-proposal-rewards-page')).toHaveTextContent(
      copy.gov.proposalRewards.pageLabel('2', '4'),
    );
    expect(screen.getByTestId('gov-proposal-rewards-page-prev')).toBeEnabled();

    fireEvent.click(screen.getByTestId('gov-proposal-rewards-read-retry'));
    expect(retry).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId('gov-proposal-rewards-page-prev'));
    expect(changePage).toHaveBeenCalledWith(1);
  });

  it('allows read-only pagination while keeping the single cancel write locked', () => {
    const pagedRows: readonly ProposalRewardRow[] = Array.from(
      { length: ROUND_PROPOSALS_PAGE_SIZE + 2 },
      (_, index) => ({
        proposalId: BigInt(index + 1),
        voteAmount: 10n,
        minVoteAmount: 20n,
        amount: 0n,
        settlement: 0,
        eligible: false,
      }),
    );
    const pagedProposals: readonly RoundProposal[] = pagedRows.map((row) => ({
      proposalId: row.proposalId,
      authorId: row.proposalId,
      title: `提案 ${row.proposalId}`,
      details: '正文',
      executor: EXECUTOR,
      executorMode: 0,
    }));
    const writeState: ProposalRewardWrite = {
      ...write(),
      stage: 'pending',
      activeCancel: {
        mintAddress: MINT,
        tokenAddress: TOKEN,
        round: ROUND,
        proposalId: 1n,
        symbol: 'LOVE20',
        decimals: 18,
      },
    };

    function PagedPanel() {
      const [page, setPage] = useState(1);
      const start = (page - 1) * ROUND_PROPOSALS_PAGE_SIZE;
      return (
        <ProposalRewardPanel
          tokenAddress={TOKEN}
          mintAddress={MINT}
          symbol="LOVE20"
          decimals={18}
          round={ROUND}
          newestRound={ROUND}
          page={page}
          totalPages={2}
          pageCorrectionPending={false}
          pageCorrectionPaused={false}
          phaseReadFailed={false}
          proposals={{
            ...PROPOSAL_READ,
            items: pagedProposals.slice(start, start + ROUND_PROPOSALS_PAGE_SIZE),
            total: BigInt(pagedProposals.length),
          }}
          rewards={{
            ...REWARDS,
            rows: pagedRows.slice(start, start + ROUND_PROPOSALS_PAGE_SIZE),
          }}
          write={writeState}
          onPrev={() => {}}
          onNext={() => {}}
          onProposalPageChange={setPage}
          onRefetch={() => {}}
        />
      );
    }

    render(<PagedPanel />);

    expect(screen.getByTestId('gov-proposal-rewards-busy')).toBeVisible();
    expect(screen.getByTestId('gov-proposal-rewards-page-next')).toBeEnabled();
    fireEvent.click(screen.getByTestId('gov-proposal-rewards-page-next'));

    expect(screen.getByTestId('gov-proposal-rewards-page')).toHaveTextContent(
      copy.gov.proposalRewards.pageLabel('2', '2'),
    );
    expect(screen.getByTestId('gov-proposal-rewards-busy')).toBeVisible();
    expect(screen.getByTestId('gov-proposal-rewards-page-prev')).toBeEnabled();
    expect(screen.getByTestId('gov-proposal-rewards-cancel-22')).toBeDisabled();
  });

  it('keeps a no-event confirmation read-only while preserving its current read status', () => {
    const retry = vi.fn();
    const writeState: ProposalRewardWrite = {
      ...write(),
      getConfirmedCancel: ({ mintAddress, tokenAddress, round, proposalId }) =>
        mintAddress === MINT && tokenAddress === TOKEN && round === ROUND && proposalId === 1n
          ? { amount: null }
          : undefined,
    };
    render(
      <ProposalRewardPanel
        tokenAddress={TOKEN}
        mintAddress={MINT}
        symbol="LOVE20"
        decimals={18}
        round={ROUND}
        newestRound={ROUND}
        page={1}
        totalPages={1}
        pageCorrectionPending={false}
        pageCorrectionPaused={false}
        phaseReadFailed={false}
        proposals={PROPOSAL_READ}
        rewards={REWARDS}
        write={writeState}
        onPrev={() => {}}
        onNext={() => {}}
        onProposalPageChange={() => {}}
        onRefetch={retry}
      />,
    );

    expect(screen.queryByTestId('gov-proposal-rewards-cancel-1')).toBeNull();
    expect(screen.getByTestId('gov-proposal-rewards-row-hint-1')).toHaveTextContent(
      copy.gov.proposalRewards.confirmedNoEventHint,
    );
    expect(screen.getByTestId('gov-proposal-rewards-row-status-1')).toHaveTextContent(
      copy.gov.proposalRewards.statusPending,
    );
    fireEvent.click(screen.getByTestId('gov-proposal-rewards-reconcile-1'));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('keeps the exact Cancelled event status and amount when a later stale row says pending', () => {
    const eventWrite: ProposalRewardWrite = {
      ...write(),
      getConfirmedCancel: () => ({ amount: 0n }),
    };
    const view = render(
      <ProposalRewardPanel
        tokenAddress={TOKEN}
        mintAddress={MINT}
        symbol="LOVE20"
        decimals={0}
        round={ROUND}
        newestRound={ROUND}
        page={1}
        totalPages={1}
        pageCorrectionPending={false}
        pageCorrectionPaused={false}
        phaseReadFailed={false}
        proposals={PROPOSAL_READ}
        rewards={REWARDS}
        write={eventWrite}
        onPrev={() => {}}
        onNext={() => {}}
        onProposalPageChange={() => {}}
        onRefetch={() => {}}
      />,
    );

    expect(screen.queryByTestId('gov-proposal-rewards-cancel-1')).toBeNull();
    expect(screen.getByTestId('gov-proposal-rewards-row-status-1')).toHaveTextContent(
      copy.gov.proposalRewards.statusCancelled,
    );
    expect(screen.getByTestId('gov-proposal-rewards-row-amount-1')).toHaveTextContent('0');

    view.rerender(
      <ProposalRewardPanel
        tokenAddress={TOKEN}
        mintAddress={MINT}
        symbol="LOVE20"
        decimals={0}
        round={ROUND}
        newestRound={ROUND}
        page={1}
        totalPages={1}
        pageCorrectionPending={false}
        pageCorrectionPaused={false}
        phaseReadFailed={false}
        proposals={PROPOSAL_READ}
        rewards={{
          ...REWARDS,
          rows: [{ ...ROWS[0]!, settlement: 0, amount: 0n }, ...ROWS.slice(1)],
        }}
        write={eventWrite}
        onPrev={() => {}}
        onNext={() => {}}
        onProposalPageChange={() => {}}
        onRefetch={() => {}}
      />,
    );

    expect(screen.getByTestId('gov-proposal-rewards-row-status-1')).toHaveTextContent(
      copy.gov.proposalRewards.statusCancelled,
    );
    expect(screen.getByTestId('gov-proposal-rewards-row-status-1')).toHaveClass(
      'text-danger-strong',
    );
    expect(screen.getByTestId('gov-proposal-rewards-row-amount-1')).toHaveTextContent('0');

    view.rerender(
      <ProposalRewardPanel
        tokenAddress={TOKEN}
        mintAddress={MINT}
        symbol="LOVE20"
        decimals={0}
        round={ROUND}
        newestRound={ROUND}
        page={1}
        totalPages={1}
        pageCorrectionPending={false}
        pageCorrectionPaused={false}
        phaseReadFailed={false}
        proposals={PROPOSAL_READ}
        rewards={{
          ...REWARDS,
          rows: [{ ...ROWS[0]!, settlement: 1, amount: 99n }, ...ROWS.slice(1)],
        }}
        write={eventWrite}
        onPrev={() => {}}
        onNext={() => {}}
        onProposalPageChange={() => {}}
        onRefetch={() => {}}
      />,
    );

    expect(screen.getByTestId('gov-proposal-rewards-row-status-1')).toHaveTextContent(
      copy.gov.proposalRewards.statusCancelled,
    );
    expect(screen.getByTestId('gov-proposal-rewards-row-status-1')).toHaveClass(
      'text-danger-strong',
    );
    expect(screen.getByTestId('gov-proposal-rewards-row-amount-1')).toHaveTextContent('0');
  });

  it('切换社区后不把旧交易的提交行列成取消中，回执仍使用提交时口径', () => {
    const pendingWrite: ProposalRewardWrite = {
      ...write(),
      stage: 'pending',
      activeCancel: {
        mintAddress: MINT,
        tokenAddress: TOKEN,
        round: ROUND,
        proposalId: 1n,
        symbol: 'Alpha',
        decimals: 2,
      },
    };
    const view = render(
      <ProposalRewardPanel
        tokenAddress={TOKEN}
        mintAddress={MINT}
        symbol="Alpha"
        decimals={2}
        round={ROUND}
        newestRound={ROUND}
        page={1}
        totalPages={1}
        pageCorrectionPending={false}
        pageCorrectionPaused={false}
        phaseReadFailed={false}
        proposals={PROPOSAL_READ}
        rewards={REWARDS}
        write={pendingWrite}
        onPrev={() => {}}
        onNext={() => {}}
        onProposalPageChange={() => {}}
        onRefetch={() => {}}
      />,
    );

    expect(screen.getByTestId('gov-proposal-rewards-cancel-1')).toHaveTextContent(
      copy.gov.proposalRewards.cancelling,
    );

    view.rerender(
      <ProposalRewardPanel
        tokenAddress={TOKEN_B}
        mintAddress={MINT}
        symbol="Beta"
        decimals={18}
        round={ROUND}
        newestRound={ROUND}
        page={1}
        totalPages={1}
        pageCorrectionPending={false}
        pageCorrectionPaused={false}
        phaseReadFailed={false}
        proposals={PROPOSAL_READ}
        rewards={REWARDS}
        write={pendingWrite}
        onPrev={() => {}}
        onNext={() => {}}
        onProposalPageChange={() => {}}
        onRefetch={() => {}}
      />,
    );

    expect(screen.getByTestId('gov-proposal-rewards-cancel-1')).toHaveTextContent(
      copy.gov.proposalRewards.cancel,
    );

    const receipt: ProposalRewardReceipt = {
      mintAddress: MINT,
      tokenAddress: TOKEN,
      round: ROUND,
      proposalId: 1n,
      symbol: 'Alpha',
      decimals: 2,
      amount: 123n,
    };
    view.rerender(
      <ProposalRewardPanel
        tokenAddress={TOKEN_B}
        mintAddress={MINT}
        symbol="Beta"
        decimals={18}
        round={ROUND}
        newestRound={ROUND}
        page={1}
        totalPages={1}
        pageCorrectionPending={false}
        pageCorrectionPaused={false}
        phaseReadFailed={false}
        proposals={PROPOSAL_READ}
        rewards={REWARDS}
        write={{ ...write(), receipt }}
        onPrev={() => {}}
        onNext={() => {}}
        onProposalPageChange={() => {}}
        onRefetch={() => {}}
      />,
    );

    expect(screen.getByTestId('gov-proposal-rewards-receipt-line')).toHaveTextContent(
      copy.gov.proposalRewards.receiptLine('1', '1.23', 'Alpha'),
    );
  });

  it('超过 20 个提案时能翻到第二页，并保留 Callback 只读与 NoCallback 取消口径', () => {
    const pagedRows: readonly ProposalRewardRow[] = Array.from(
      { length: ROUND_PROPOSALS_PAGE_SIZE + 5 },
      (_, index) => {
        const proposalId = BigInt(index + 1);
        return {
          proposalId,
          voteAmount: 10n,
          minVoteAmount: 20n,
          amount: 0n,
          settlement: 0,
          eligible: false,
        };
      },
    );
    const pagedProposals: readonly RoundProposal[] = pagedRows.map((row) => ({
      proposalId: row.proposalId,
      authorId: row.proposalId,
      title: `提案 ${row.proposalId}`,
      details: '正文',
      executor: EXECUTOR,
      executorMode: row.proposalId === 21n ? 1 : 0,
    }));
    const writeState = write();

    function PagedPanel() {
      const [page, setPage] = useState(1);
      const start = (page - 1) * ROUND_PROPOSALS_PAGE_SIZE;
      const pageProposals = pagedProposals.slice(start, start + ROUND_PROPOSALS_PAGE_SIZE);
      return (
        <ProposalRewardPanel
          tokenAddress={TOKEN}
          mintAddress={MINT}
          symbol="LOVE20"
          decimals={18}
          round={ROUND}
          newestRound={ROUND}
          page={page}
          totalPages={2}
          pageCorrectionPending={false}
          pageCorrectionPaused={false}
          phaseReadFailed={false}
          proposals={{
            ...PROPOSAL_READ,
            items: pageProposals,
            total: BigInt(pagedProposals.length),
          }}
          rewards={{
            ...REWARDS,
            rows: pagedRows.slice(start, start + ROUND_PROPOSALS_PAGE_SIZE),
          }}
          write={writeState}
          onPrev={() => {}}
          onNext={() => {}}
          onProposalPageChange={setPage}
          onRefetch={() => {}}
        />
      );
    }

    render(<PagedPanel />);

    expect(screen.getByTestId('gov-proposal-rewards-row-20')).toBeVisible();
    expect(screen.queryByTestId('gov-proposal-rewards-row-21')).toBeNull();
    expect(screen.getByTestId('gov-proposal-rewards-page')).toHaveTextContent(
      copy.gov.proposalRewards.pageLabel('1', '2'),
    );
    expect(screen.getByTestId('gov-proposal-rewards-page-next')).toBeEnabled();

    fireEvent.click(screen.getByTestId('gov-proposal-rewards-page-next'));

    expect(screen.getByTestId('gov-proposal-rewards-page')).toHaveTextContent(
      copy.gov.proposalRewards.pageLabel('2', '2'),
    );
    expect(screen.queryByTestId('gov-proposal-rewards-row-20')).toBeNull();
    expect(screen.getByTestId('gov-proposal-rewards-row-21')).toBeVisible();
    expect(screen.queryByTestId('gov-proposal-rewards-cancel-21')).toBeNull();
    expect(screen.getByTestId('gov-proposal-rewards-row-hint-21')).toHaveTextContent(
      copy.gov.proposalRewards.callbackReadOnlyHint,
    );

    fireEvent.click(screen.getByTestId('gov-proposal-rewards-cancel-22'));
    expect(writeState.submit).toHaveBeenCalledWith({
      mintAddress: MINT,
      tokenAddress: TOKEN,
      round: ROUND,
      proposalId: 22n,
      symbol: 'LOVE20',
      decimals: 18,
    });
  });
});
