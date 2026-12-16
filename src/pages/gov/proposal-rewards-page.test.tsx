import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, useState, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HexAddress } from '@/config/networks';
import {
  useCommunityToken,
  type CommunityToken,
} from '@/entities/community-token/model/use-community-token';
import { useGovAccess, type GovAccess } from '@/entities/gov-core/model/use-gov-access';
import { useProposalRewards } from '@/entities/gov-core/model/use-proposal-rewards';
import {
  ROUND_PROPOSALS_PAGE_SIZE,
  useRoundProposals,
  type RoundProposal,
  type RoundProposals,
  type RoundProposalsFetchStatus,
  type RoundProposalsOptions,
} from '@/entities/gov-core/model/use-round-proposals';
import { usePhaseClock, type PhaseClock } from '@/entities/phase/model/use-phase-clock';
import { useWalletConnection } from '@/features/connect-wallet/model/use-wallet-connection';
import {
  useProposalRewardWrite,
  type ProposalRewardCancelContext,
  type ProposalRewardCancelInput,
  type ProposalRewardReceipt,
} from '@/features/governance-proposal-reward/model/use-proposal-reward-write';
import type { ProposalRewardPanelProps } from '@/features/governance-proposal-reward/ui/proposal-reward-panel';
import { useCommunityContext } from '@/features/switch-community/model/use-community-context';
import { ProposalRewardsPage } from './proposal-rewards-page';

const TOKEN_A: HexAddress = '0x000000000000000000000000000000000000000a';
const TOKEN_B: HexAddress = '0x000000000000000000000000000000000000000b';
const MINT: HexAddress = '0x00000000000000000000000000000000000000ff';
const panelLifecycle = vi.hoisted(() => ({
  mount: vi.fn(),
  cleanup: vi.fn(),
}));

vi.mock('@/config/networks', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    configuredAddress: (key: string) =>
      key === 'mint' ? '0x00000000000000000000000000000000000000ff' : undefined,
  };
});

vi.mock('@/features/switch-community/model/use-community-context', () => ({
  useCommunityContext: vi.fn(),
}));

vi.mock('@/entities/community-token/model/use-community-token', () => ({
  useCommunityToken: vi.fn(),
}));

vi.mock('@/entities/gov-core/model/use-gov-access', () => ({
  useGovAccess: vi.fn(),
}));

vi.mock('@/entities/gov-core/model/use-round-proposals', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    useRoundProposals: vi.fn(),
  };
});

vi.mock('@/entities/gov-core/model/use-proposal-rewards', () => ({
  useProposalRewards: vi.fn(),
}));

vi.mock('@/entities/phase/model/use-phase-clock', () => ({
  usePhaseClock: vi.fn(),
}));

vi.mock('@/features/connect-wallet/model/use-wallet-connection', () => ({
  useWalletConnection: vi.fn(),
}));

vi.mock('@/features/governance-stake/model/use-gov-context', () => ({
  GOV_POLL_MS: 10_000,
}));

vi.mock('@/features/governance-proposal-reward/model/use-proposal-reward-write', () => ({
  useProposalRewardWrite: vi.fn(() => ({
    stage: 'idle',
    error: null,
    watch: {
      status: 'idle',
      hash: null,
      receipt: null,
      remainingMs: 0,
      remainingSeconds: 0,
      isStuck: false,
      isSettled: false,
      refresh: () => {},
    },
    receipt: null,
    activeCancel: null,
    getConfirmedCancel: () => undefined,
    submit: vi.fn(),
    closeReceipt: vi.fn(),
  })),
}));

vi.mock('@/widgets/gov-access-gate/gov-access-gate', () => ({
  GovAccessGate: ({ children }: { readonly children: ReactNode }) => children,
}));

vi.mock('@/features/governance-proposal-reward/ui/proposal-reward-panel', () => ({
  ProposalRewardPanel: (props: ProposalRewardPanelProps) => {
    useEffect(() => {
      panelLifecycle.mount();
      return panelLifecycle.cleanup;
    }, []);
    const reading =
      (!props.phaseReadFailed && props.pageCorrectionPending && !props.pageCorrectionPaused) ||
      props.proposals.status === 'loading' ||
      (props.proposals.isFetching && props.proposals.items.length === 0);
    const failed =
      !reading &&
      (props.proposals.status === 'error' ||
        props.proposals.status === 'paused' ||
        props.rewards.status === 'error' ||
        props.proposals.items.length !== props.rewards.rows.length);
    const empty = !reading && !failed && props.proposals.items.length === 0;
    const activeCancel = props.write.activeCancel;
    const activeMatchesCurrent =
      activeCancel !== null &&
      activeCancel.tokenAddress.toLowerCase() === props.tokenAddress.toLowerCase() &&
      activeCancel.round === props.round;
    const receipt = props.write.receipt;

    return (
      <div data-testid="proposal-rewards-panel">
        <output data-testid="panel-page">
          {props.page}/{props.totalPages?.toString() ?? '?'}
        </output>
        <output data-testid="panel-phase-error">{props.phaseReadFailed ? 'yes' : 'no'}</output>
        <output data-testid="panel-no-settled-round">{props.noSettledRound ? 'yes' : 'no'}</output>
        <output data-testid="panel-correction-paused">
          {props.pageCorrectionPaused ? 'yes' : 'no'}
        </output>
        <output data-testid="panel-round">{props.round?.toString() ?? '?'}</output>
        <output data-testid="panel-rows">
          {props.proposals.items.map((item) => item.proposalId.toString()).join(',')}
        </output>
        <output data-testid="panel-empty">{empty ? 'yes' : 'no'}</output>
        <output data-testid="panel-read-failed">{failed ? 'yes' : 'no'}</output>
        <output data-testid="panel-active-cancel">
          {activeMatchesCurrent ? `${activeCancel.proposalId.toString()}:${props.symbol}` : 'none'}
        </output>
        <output data-testid="panel-receipt-context">
          {receipt === null
            ? 'none'
            : [
                receipt.tokenAddress,
                receipt.round.toString(),
                receipt.proposalId.toString(),
                receipt.symbol,
                receipt.decimals?.toString() ?? '?',
              ].join(':')}
        </output>
        {props.noSettledRound ? null : (
          <button
            type="button"
            data-testid="panel-cancel-first"
            disabled={
              reading || failed || props.proposals.items.length === 0 || props.round === undefined
            }
            onClick={() => {
              const first = props.proposals.items[0];
              if (first === undefined || props.round === undefined) return;
              props.write.submit({
                mintAddress: props.mintAddress,
                tokenAddress: props.tokenAddress,
                round: props.round,
                proposalId: first.proposalId,
                symbol: props.symbol,
                decimals: props.decimals,
              });
            }}
          >
            cancel first
          </button>
        )}
        <button type="button" data-testid="panel-round-prev" onClick={props.onPrev}>
          previous round
        </button>
        <button type="button" data-testid="panel-round-next" onClick={props.onNext}>
          next round
        </button>
        <button
          type="button"
          data-testid="panel-page-prev"
          onClick={() => props.onProposalPageChange(props.page - 1)}
        >
          previous page
        </button>
        <button
          type="button"
          data-testid="panel-page-next"
          onClick={() => props.onProposalPageChange(props.page + 1)}
        >
          next page
        </button>
        <button type="button" data-testid="panel-refetch" onClick={props.onRefetch}>
          refetch
        </button>
        {props.phaseReadFailed ? (
          <button
            type="button"
            data-testid="gov-proposal-rewards-clock-retry"
            onClick={props.onRefetch}
          >
            retry phase
          </button>
        ) : null}
        {props.pageCorrectionPaused ? (
          <button
            type="button"
            data-testid="gov-proposal-rewards-page-correction-retry"
            onClick={props.onRefetch}
          >
            retry page correction
          </button>
        ) : null}
      </div>
    );
  },
}));

const communityContext = vi.mocked(useCommunityContext);
const communityToken = vi.mocked(useCommunityToken);
const govAccess = vi.mocked(useGovAccess);
const roundProposals = vi.mocked(useRoundProposals);
const proposalRewards = vi.mocked(useProposalRewards);
const phaseClock = vi.mocked(usePhaseClock);
const walletConnection = vi.mocked(useWalletConnection);
const proposalRewardWrite = vi.mocked(useProposalRewardWrite);

interface RoundCall {
  readonly tokenAddress: HexAddress | undefined;
  readonly round: bigint | undefined;
  readonly limit: number | undefined;
  readonly offset: number;
}

let symbol: string;
let tokenAddress: HexAddress;
let memberId: bigint;
let currentPhase: bigint;
let clockStatus: PhaseClock['status'];
let roundCalls: RoundCall[];
let roundStatus: RoundProposals['status'];
let roundTotal: bigint;
let roundTotalUpdatedAt: number;
let roundFetching: boolean;
let roundFetchStatus: RoundProposalsFetchStatus;
let roundPageCache: Map<number, { readonly total: bigint; readonly updatedAt: number }> | null;
let roundRefetchOffsets: number[];

const TOKENS: Readonly<Record<string, CommunityToken>> = {
  Alpha: {
    status: 'ready',
    address: TOKEN_A,
    name: 'Alpha',
    symbol: 'Alpha',
    decimals: 18,
    isMetadataLoading: false,
    metadataError: false,
    refetch: vi.fn(),
  },
  Beta: {
    status: 'ready',
    address: TOKEN_B,
    name: 'Beta',
    symbol: 'Beta',
    decimals: 18,
    isMetadataLoading: false,
    metadataError: false,
    refetch: vi.fn(),
  },
};

function proposalsAt(offset: number, total: bigint): RoundProposal[] {
  const safeOffset = Math.max(0, offset);
  const count = Math.max(0, Math.min(ROUND_PROPOSALS_PAGE_SIZE, Number(total) - safeOffset));
  return Array.from({ length: count }, (_, index) => {
    const proposalId = BigInt(safeOffset + index + 1);
    return {
      proposalId,
      authorId: proposalId,
      title: `Proposal ${proposalId.toString()}`,
      details: 'details',
      executor: MINT,
      executorMode: 0,
    };
  });
}

function access(): GovAccess {
  return {
    gate: 'ready',
    account: TOKEN_A,
    memberId,
    refetch: vi.fn(),
  };
}

function clock(): PhaseClock {
  return {
    status: clockStatus,
    currentPhase,
    secondsPerPhase: undefined,
    refetch: vi.fn(),
  };
}

function renderPage() {
  return render(<ProposalRewardsPage />);
}

beforeEach(() => {
  symbol = 'Alpha';
  tokenAddress = TOKEN_A;
  memberId = 1n;
  currentPhase = 10n;
  clockStatus = 'ready';
  roundCalls = [];
  roundStatus = 'ready';
  roundTotal = 65n;
  roundTotalUpdatedAt = 1;
  roundFetching = false;
  roundFetchStatus = 'idle';
  roundPageCache = null;
  roundRefetchOffsets = [];
  panelLifecycle.mount.mockClear();
  panelLifecycle.cleanup.mockClear();

  communityContext.mockImplementation(() => ({
    symbol,
    fromUrl: true,
    switchSymbol: vi.fn(),
  }));
  communityToken.mockImplementation((requestedSymbol) => TOKENS[requestedSymbol] ?? TOKENS.Alpha!);
  govAccess.mockImplementation((requestedToken) => {
    tokenAddress = requestedToken ?? TOKEN_A;
    return access();
  });
  phaseClock.mockImplementation(clock);
  walletConnection.mockReturnValue({
    isWrongChain: false,
  } as ReturnType<typeof useWalletConnection>);
  roundProposals.mockImplementation(
    (requestedToken, options: RoundProposalsOptions): RoundProposals => {
      const offset = options.offset ?? 0;
      const cached = roundPageCache?.get(offset);
      const total = cached?.total ?? roundTotal;
      const totalUpdatedAt = cached?.updatedAt ?? roundTotalUpdatedAt;
      const coldPaused = roundStatus === 'paused' && roundFetchStatus === 'paused';
      roundCalls.push({
        tokenAddress: requestedToken,
        round: options.round,
        limit: options.limit,
        offset,
      });
      return {
        status: roundStatus,
        items:
          roundStatus === 'ready' && options.round !== undefined ? proposalsAt(offset, total) : [],
        total: roundStatus === 'loading' || coldPaused ? undefined : total,
        totalUpdatedAt: coldPaused ? 0 : totalUpdatedAt,
        isFetching: roundFetching,
        fetchStatus: roundFetchStatus,
        refetch: () => {
          roundRefetchOffsets.push(offset);
        },
      };
    },
  );
  proposalRewards.mockImplementation((_tokenAddress, _round, proposalIds) => ({
    status: 'ready',
    roundPool: 100n,
    totalVoteAmount: 100n,
    minVoteRatio: 50_000_000_000_000_000n,
    rows: proposalIds.map((proposalId) => ({
      proposalId,
      voteAmount: 10n,
      minVoteAmount: 5n,
      amount: 10n,
      settlement: 0,
      eligible: true,
    })),
    settlementUpdatedAt: roundTotalUpdatedAt,
    settlementFetchStatus: roundFetchStatus,
    refetch: vi.fn(),
  }));
  proposalRewardWrite.mockReturnValue({
    stage: 'idle',
    error: null,
    watch: {
      status: 'idle',
      hash: null,
      receipt: null,
      remainingMs: 0,
      remainingSeconds: 0,
      isStuck: false,
      isSettled: false,
      refresh: () => {},
    },
    receipt: null,
    activeCancel: null,
    getConfirmedCancel: () => undefined,
    submit: vi.fn(),
    closeReceipt: vi.fn(),
  });
});

describe('ProposalRewardsPage query scope', () => {
  it('keeps the panel mounted with a retryable phase error and no proposal write surface', () => {
    clockStatus = 'error';
    const retry = vi.fn();
    phaseClock.mockReturnValue({
      status: 'error',
      currentPhase: undefined,
      secondsPerPhase: undefined,
      refetch: retry,
    });
    renderPage();

    expect(screen.getByTestId('proposal-rewards-panel')).toBeVisible();
    expect(screen.getByTestId('panel-phase-error')).toHaveTextContent('yes');
    expect(screen.getByTestId('panel-round')).toHaveTextContent('?');
    expect(screen.getByTestId('panel-rows')).toBeEmptyDOMElement();
    expect(screen.queryByTestId('gov-proposal-rewards-loading')).toBeNull();

    fireEvent.click(screen.getByTestId('gov-proposal-rewards-clock-retry'));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(panelLifecycle.mount).toHaveBeenCalledTimes(1);
    expect(panelLifecycle.cleanup).not.toHaveBeenCalled();
  });

  it.each([0n, 1n])(
    'shows a known empty settlement period at phase %s without issuing round queries',
    (phase) => {
      currentPhase = phase;
      const view = renderPage();

      expect(screen.getByTestId('panel-no-settled-round')).toHaveTextContent('yes');
      expect(screen.getByTestId('panel-rows')).toBeEmptyDOMElement();
      expect(screen.queryByTestId('panel-cancel-first')).toBeNull();
      expect(roundCalls.length).toBeGreaterThan(0);
      expect(roundCalls.every(({ round }) => round === undefined)).toBe(true);

      currentPhase = 2n;
      view.rerender(<ProposalRewardsPage />);
      expect(screen.getByTestId('panel-no-settled-round')).toHaveTextContent('no');
      expect(screen.getByTestId('panel-round')).toHaveTextContent('1');
    },
  );

  it('keeps paging in one context and sends offsets 0, 20 and 40', () => {
    currentPhase = 12n;
    renderPage();

    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/4');
    expect(screen.getByTestId('panel-round')).toHaveTextContent('11');

    fireEvent.click(screen.getByTestId('panel-page-next'));
    fireEvent.click(screen.getByTestId('panel-page-next'));

    expect(
      roundCalls
        .filter(
          (call, index) =>
            index === 0 ||
            call.offset !== roundCalls[index - 1]?.offset ||
            call.round !== roundCalls[index - 1]?.round,
        )
        .map(({ round, offset }) => ({ round, offset })),
    ).toEqual([
      { round: 11n, offset: 0 },
      { round: 11n, offset: 20 },
      { round: 11n, offset: 40 },
    ]);
    expect(screen.getByTestId('panel-page')).toHaveTextContent('3/4');
    expect(screen.getByTestId('panel-round')).toHaveTextContent('11');
    expect(screen.getByTestId('panel-rows')).toHaveTextContent(/^41,42,/);
  });

  it('starts a switched community at page 1 without sending its stale offset', () => {
    const view = renderPage();
    fireEvent.click(screen.getByTestId('panel-page-next'));
    expect(roundCalls.at(-1)).toMatchObject({ tokenAddress: TOKEN_A, offset: 20 });
    roundCalls = [];

    symbol = 'Beta';
    view.rerender(<ProposalRewardsPage />);

    const betaCalls = roundCalls.filter(({ tokenAddress: queried }) => queried === TOKEN_B);
    expect(betaCalls.length).toBeGreaterThan(0);
    expect(
      betaCalls.every(({ round: queriedRound, offset }) => queriedRound === 9n && offset === 0),
    ).toBe(true);
    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/4');
    expect(screen.getByTestId('panel-round')).toHaveTextContent('9');
  });

  it('keeps the source community pending and receipt context after a community switch', () => {
    let confirmOldCancel: (() => void) | undefined;
    proposalRewardWrite.mockImplementation(() => {
      const [stage, setStage] = useState<'idle' | 'pending'>('idle');
      const [activeCancel, setActiveCancel] = useState<ProposalRewardCancelContext | null>(null);
      const [receipt, setReceipt] = useState<ProposalRewardReceipt | null>(null);

      return {
        stage,
        error: null,
        watch: {
          status: stage === 'pending' ? 'pending' : 'idle',
          hash: stage === 'pending' ? `0x${'1'.repeat(64)}` : null,
          receipt: null,
          remainingMs: 0,
          remainingSeconds: 0,
          isStuck: false,
          isSettled: false,
          refresh: () => {},
        },
        receipt,
        activeCancel,
        getConfirmedCancel: () => undefined,
        submit: (input: ProposalRewardCancelInput) => {
          setActiveCancel(input);
          setStage('pending');
          confirmOldCancel = () => {
            setActiveCancel(null);
            setStage('idle');
            setReceipt({ ...input, amount: 1_000n });
          };
        },
        closeReceipt: () => {
          setReceipt(null);
          setActiveCancel(null);
        },
      };
    });
    const view = renderPage();

    fireEvent.click(screen.getByTestId('panel-cancel-first'));
    expect(screen.getByTestId('panel-active-cancel')).toHaveTextContent('1:Alpha');

    symbol = 'Beta';
    view.rerender(<ProposalRewardsPage />);

    expect(screen.getByTestId('panel-active-cancel')).toHaveTextContent('none');
    expect(screen.getByTestId('panel-receipt-context')).toHaveTextContent('none');

    act(() => confirmOldCancel?.());
    view.rerender(<ProposalRewardsPage />);

    expect(screen.getByTestId('panel-receipt-context')).toHaveTextContent(
      `${TOKEN_A}:9:1:Alpha:18`,
    );
  });

  it('starts a switched identity at page 1 without sending the previous offset', () => {
    const view = renderPage();
    fireEvent.click(screen.getByTestId('panel-page-next'));
    roundCalls = [];

    memberId = 2n;
    view.rerender(<ProposalRewardsPage />);

    expect(roundCalls.at(-1)).toMatchObject({
      tokenAddress: tokenAddress,
      round: 9n,
      offset: 0,
    });
    expect(roundCalls.length).toBeGreaterThan(0);
    expect(
      roundCalls.every(({ round: queriedRound, offset }) => queriedRound === 9n && offset === 0),
    ).toBe(true);
    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/4');
  });

  it('keeps a cold paused page retryable with its receipt mounted and resumes after reconnect', () => {
    const receipt: ProposalRewardReceipt = {
      mintAddress: MINT,
      tokenAddress: TOKEN_A,
      round: 9n,
      proposalId: 1n,
      symbol: 'Alpha',
      decimals: 18,
      amount: 1n,
    };
    proposalRewardWrite.mockReturnValue({
      stage: 'idle',
      error: null,
      watch: {
        status: 'idle',
        hash: null,
        receipt: null,
        remainingMs: 0,
        remainingSeconds: 0,
        isStuck: false,
        isSettled: false,
        refresh: () => {},
      },
      receipt,
      activeCancel: null,
      getConfirmedCancel: () => undefined,
      submit: vi.fn(),
      closeReceipt: vi.fn(),
    });
    roundStatus = 'paused';
    roundFetchStatus = 'paused';
    roundRefetchOffsets = [];
    const view = renderPage();

    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/?');
    expect(screen.getByTestId('panel-read-failed')).toHaveTextContent('yes');
    expect(screen.getByTestId('panel-empty')).toHaveTextContent('no');
    expect(screen.getByTestId('panel-receipt-context')).toHaveTextContent(
      `${TOKEN_A}:9:1:Alpha:18`,
    );
    expect(screen.getByTestId('panel-cancel-first')).toBeDisabled();
    expect(roundRefetchOffsets).toEqual([]);

    fireEvent.click(screen.getByTestId('panel-refetch'));
    expect(roundRefetchOffsets).toEqual([0]);

    roundStatus = 'ready';
    roundFetchStatus = 'idle';
    roundTotal = 65n;
    view.rerender(<ProposalRewardsPage />);

    expect(screen.getByTestId('panel-read-failed')).toHaveTextContent('no');
    expect(screen.getByTestId('panel-rows')).toHaveTextContent(/^1,2,/);
    expect(screen.getByTestId('panel-receipt-context')).toHaveTextContent(
      `${TOKEN_A}:9:1:Alpha:18`,
    );
    expect(panelLifecycle.mount).toHaveBeenCalledTimes(1);
    expect(panelLifecycle.cleanup).not.toHaveBeenCalled();
  });

  it('returns to page 1 when an explicit round changes and pages within that round', () => {
    currentPhase = 12n;
    renderPage();
    fireEvent.click(screen.getByTestId('panel-page-next'));
    roundCalls = [];

    fireEvent.click(screen.getByTestId('panel-round-prev'));

    expect(roundCalls.at(-1)).toMatchObject({ round: 10n, offset: 0 });
    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/4');
    expect(screen.getByTestId('panel-round')).toHaveTextContent('10');

    roundCalls = [];
    fireEvent.click(screen.getByTestId('panel-page-next'));

    expect(roundCalls.at(-1)).toMatchObject({ round: 10n, offset: 20 });
    expect(screen.getByTestId('panel-page')).toHaveTextContent('2/4');
    expect(screen.getByTestId('panel-round')).toHaveTextContent('10');
  });

  it('resets the default round and page when the effective upper bound advances', () => {
    currentPhase = 11n;
    const view = renderPage();
    fireEvent.click(screen.getByTestId('panel-page-next'));
    expect(roundCalls.at(-1)).toMatchObject({ round: 10n, offset: 20 });
    roundCalls = [];

    currentPhase = 12n;
    view.rerender(<ProposalRewardsPage />);

    expect(roundCalls.length).toBeGreaterThan(0);
    expect(
      roundCalls.every(
        ({ round: queriedRound, tokenAddress: queriedToken, offset }) =>
          queriedRound === 11n && queriedToken === TOKEN_A && offset === 0,
      ),
    ).toBe(true);
    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/4');
    expect(screen.getByTestId('panel-round')).toHaveTextContent('11');
  });

  it('preserves an explicit legal round and page when the clock advances', () => {
    currentPhase = 11n;
    const view = renderPage();
    fireEvent.click(screen.getByTestId('panel-round-prev'));
    fireEvent.click(screen.getByTestId('panel-page-next'));
    expect(roundCalls.at(-1)).toMatchObject({ round: 9n, offset: 20 });
    roundCalls = [];

    currentPhase = 12n;
    view.rerender(<ProposalRewardsPage />);

    expect(roundCalls.at(-1)).toMatchObject({ round: 9n, tokenAddress: TOKEN_A, offset: 20 });
    expect(screen.getByTestId('panel-page')).toHaveTextContent('2/4');
    expect(screen.getByTestId('panel-round')).toHaveTextContent('9');
    expect(panelLifecycle.mount).toHaveBeenCalledTimes(1);
    expect(panelLifecycle.cleanup).not.toHaveBeenCalled();
  });

  it('clamps an invalid explicit round and returns to page 1 after a rollback', () => {
    currentPhase = 11n;
    const view = renderPage();
    fireEvent.click(screen.getByTestId('panel-round-prev'));
    fireEvent.click(screen.getByTestId('panel-page-next'));
    expect(roundCalls.at(-1)).toMatchObject({ round: 9n, offset: 20 });
    roundCalls = [];

    currentPhase = 9n;
    view.rerender(<ProposalRewardsPage />);

    expect(roundCalls.length).toBeGreaterThan(0);
    expect(
      roundCalls.every(
        ({ round: queriedRound, tokenAddress: queriedToken, offset }) =>
          queriedRound === 8n && queriedToken === TOKEN_A && offset === 0,
      ),
    ).toBe(true);
    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/4');
    expect(screen.getByTestId('panel-round')).toHaveTextContent('8');
  });

  it('keeps a stale smaller offset cache from reopening an invalid page and restores fresh navigation', () => {
    roundPageCache = new Map([
      [0, { total: 21n, updatedAt: 100 }],
      [20, { total: 20n, updatedAt: 200 }],
    ]);
    const view = renderPage();

    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/2');
    fireEvent.click(screen.getByTestId('panel-page-next'));

    expect(roundCalls.map(({ offset }) => offset)).toContain(0);
    expect(roundRefetchOffsets).toContain(0);
    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/1');
    expect(screen.getByTestId('panel-empty')).toHaveTextContent('no');

    roundFetching = true;
    view.rerender(<ProposalRewardsPage />);
    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/1');
    expect(screen.getByTestId('panel-empty')).toHaveTextContent('no');

    roundFetching = false;
    roundPageCache.set(0, { total: 20n, updatedAt: 300 });
    view.rerender(<ProposalRewardsPage />);
    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/1');

    roundPageCache.set(0, { total: 21n, updatedAt: 400 });
    roundPageCache.set(20, { total: 21n, updatedAt: 500 });
    view.rerender(<ProposalRewardsPage />);
    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/2');

    fireEvent.click(screen.getByTestId('panel-page-next'));
    expect(roundCalls.at(-1)).toMatchObject({ round: 9n, offset: 20 });
    expect(screen.getByTestId('panel-page')).toHaveTextContent('2/2');
    expect(screen.getByTestId('panel-rows')).toHaveTextContent(/^21$/);
  });

  it('keeps a paused correction retryable without reopening the invalid page and resumes navigation', () => {
    roundPageCache = new Map([
      [0, { total: 21n, updatedAt: 100 }],
      [20, { total: 20n, updatedAt: 200 }],
    ]);
    const view = renderPage();

    fireEvent.click(screen.getByTestId('panel-page-next'));
    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/1');
    expect(screen.getByTestId('panel-empty')).toHaveTextContent('no');

    roundFetchStatus = 'paused';
    roundRefetchOffsets = [];
    view.rerender(<ProposalRewardsPage />);

    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/1');
    expect(screen.getByTestId('panel-correction-paused')).toHaveTextContent('yes');
    expect(screen.getByTestId('panel-empty')).toHaveTextContent('no');
    expect(roundRefetchOffsets).toEqual([]);

    fireEvent.click(screen.getByTestId('gov-proposal-rewards-page-correction-retry'));
    expect(roundRefetchOffsets).toEqual([0]);

    roundFetching = true;
    roundFetchStatus = 'fetching';
    view.rerender(<ProposalRewardsPage />);
    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/1');
    expect(screen.getByTestId('panel-correction-paused')).toHaveTextContent('no');
    expect(screen.getByTestId('panel-empty')).toHaveTextContent('no');

    roundFetching = false;
    roundFetchStatus = 'idle';
    roundPageCache.set(0, { total: 20n, updatedAt: 300 });
    view.rerender(<ProposalRewardsPage />);
    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/1');

    roundPageCache.set(0, { total: 21n, updatedAt: 400 });
    roundPageCache.set(20, { total: 21n, updatedAt: 500 });
    view.rerender(<ProposalRewardsPage />);
    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/2');

    fireEvent.click(screen.getByTestId('panel-page-next'));
    expect(roundCalls.at(-1)).toMatchObject({ round: 9n, offset: 20 });
    expect(screen.getByTestId('panel-page')).toHaveTextContent('2/2');
    expect(screen.getByTestId('panel-rows')).toHaveTextContent(/^21$/);
  });

  it('waits for a settled total, clamps a vanished page, and reaches the real empty state', () => {
    roundTotal = 21n;
    const view = renderPage();

    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/2');
    fireEvent.click(screen.getByTestId('panel-page-next'));
    expect(screen.getByTestId('panel-page')).toHaveTextContent('2/2');
    expect(screen.getByTestId('panel-rows')).toHaveTextContent(/^21$/);

    roundTotal = 20n;
    roundTotalUpdatedAt = 2;
    roundStatus = 'error';
    view.rerender(<ProposalRewardsPage />);
    expect(screen.getByTestId('panel-page')).toHaveTextContent(/^2\//);
    expect(screen.getByTestId('panel-empty')).toHaveTextContent('no');

    roundStatus = 'ready';
    roundFetching = true;
    view.rerender(<ProposalRewardsPage />);
    expect(screen.getByTestId('panel-page')).toHaveTextContent('2/2');
    expect(screen.getByTestId('panel-empty')).toHaveTextContent('no');

    roundFetching = false;
    roundCalls = [];
    view.rerender(<ProposalRewardsPage />);

    expect(roundCalls.at(-1)).toMatchObject({ round: 9n, offset: 0 });
    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/1');
    expect(screen.getByTestId('panel-rows')).toHaveTextContent(/^1,2,/);
    expect(screen.getByTestId('panel-empty')).toHaveTextContent('no');

    roundTotal = 0n;
    roundTotalUpdatedAt = 3;
    roundCalls = [];
    view.rerender(<ProposalRewardsPage />);

    expect(roundCalls.at(-1)).toMatchObject({ round: 9n, offset: 0 });
    expect(screen.getByTestId('panel-page')).toHaveTextContent('1/1');
    expect(screen.getByTestId('panel-empty')).toHaveTextContent('yes');
    expect(panelLifecycle.mount).toHaveBeenCalledTimes(1);
    expect(panelLifecycle.cleanup).not.toHaveBeenCalled();
  });
});
