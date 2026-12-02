import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HexAddress } from '@/config/networks';
import type { CommunityToken } from '@/entities/community-token/model/use-community-token';
import { useCommunityToken } from '@/entities/community-token/model/use-community-token';
import type { GovAccess } from '@/entities/gov-core/model/use-gov-access';
import { useGovAccess } from '@/entities/gov-core/model/use-gov-access';
import { useProposalVotes } from '@/entities/gov-core/model/use-proposal-votes';
import {
  useRoundProposals,
  type RoundProposals,
} from '@/entities/gov-core/model/use-round-proposals';
import { useVoteQuota } from '@/entities/gov-core/model/use-vote-quota';
import { usePhaseClock } from '@/entities/phase/model/use-phase-clock';
import { useWalletConnection } from '@/features/connect-wallet/model/use-wallet-connection';
import { VotePage } from './vote-page';

const TOKEN: HexAddress = '0x000000000000000000000000000000000000000a';

vi.mock('@/config/networks', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    configuredAddress: (key: string) =>
      key === 'vote' ? '0x00000000000000000000000000000000000000ee' : undefined,
  };
});

vi.mock('@/features/switch-community/model/use-community-context', () => ({
  useCommunityContext: vi.fn(() => ({ symbol: 'Alpha', fromUrl: true, switchSymbol: vi.fn() })),
}));

vi.mock('@/entities/community-token/model/use-community-token', () => ({
  useCommunityToken: vi.fn(),
}));

vi.mock('@/entities/gov-core/model/use-gov-access', () => ({
  useGovAccess: vi.fn(),
}));

vi.mock('@/entities/phase/model/use-phase-clock', () => ({
  usePhaseClock: vi.fn(),
}));

vi.mock('@/entities/gov-core/model/use-round-proposals', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    useRoundProposals: vi.fn(),
  };
});

vi.mock('@/entities/gov-core/model/use-vote-quota', () => ({
  useVoteQuota: vi.fn(),
}));

vi.mock('@/entities/gov-core/model/use-proposal-votes', () => ({
  useProposalVotes: vi.fn(),
}));

vi.mock('@/features/connect-wallet/model/use-wallet-connection', () => ({
  useWalletConnection: vi.fn(() => ({ isWrongChain: false })),
}));

vi.mock('@/features/governance-stake/model/use-gov-context', () => ({
  GOV_POLL_MS: 10_000,
}));

vi.mock('@/widgets/gov-access-gate/gov-access-gate', () => ({
  GovAccessGate: ({ children }: { readonly children: ReactNode }) => children,
}));

vi.mock('@/features/governance-vote/ui/round-proposal-list', () => ({
  RoundProposalList: ({ roundLabel }: { readonly roundLabel: string }) => (
    <div data-testid="round-proposal-list">{roundLabel}</div>
  ),
}));

vi.mock('@/features/governance-vote/ui/vote-quota-card', () => ({
  VoteQuotaCard: () => <div data-testid="vote-quota-card" />,
}));

const token = vi.mocked(useCommunityToken);
const access = vi.mocked(useGovAccess);
const clock = vi.mocked(usePhaseClock);
const proposals = vi.mocked(useRoundProposals);
const quota = vi.mocked(useVoteQuota);
const votes = vi.mocked(useProposalVotes);

let phaseStatus: ReturnType<typeof usePhaseClock>['status'];
let phase: bigint | undefined;
let roundStatus: RoundProposals['status'];
let roundRefetch: ReturnType<typeof vi.fn>;
let roundCalls: Array<bigint | undefined>;

function roundRead(overrides: Partial<RoundProposals> = {}): RoundProposals {
  return {
    status: roundStatus,
    items: [],
    total: undefined,
    totalUpdatedAt: 0,
    isFetching: false,
    fetchStatus: 'idle',
    refetch: roundRefetch,
    ...overrides,
  };
}

function renderPage() {
  return render(
    <MemoryRouter>
      <VotePage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  phaseStatus = 'ready';
  phase = 2n;
  roundStatus = 'ready';
  roundRefetch = vi.fn();
  roundCalls = [];
  token.mockReturnValue({
    status: 'ready',
    address: TOKEN,
    name: 'Alpha',
    symbol: 'Alpha',
    decimals: 18,
    isMetadataLoading: false,
    metadataError: false,
    refetch: vi.fn(),
  } satisfies CommunityToken);
  access.mockReturnValue({
    gate: 'ready',
    account: TOKEN,
    memberId: 1n,
    refetch: vi.fn(),
  } satisfies GovAccess);
  clock.mockReturnValue({
    status: phaseStatus,
    currentPhase: phase,
    secondsPerPhase: undefined,
    refetch: vi.fn(),
  });
  proposals.mockImplementation((_token, options) => {
    roundCalls.push(options.round);
    return roundRead();
  });
  quota.mockReturnValue({
    status: 'ready',
    maxVoteAmount: 100n,
    usedVoteAmount: 0n,
    remaining: 100n,
    refetch: vi.fn(),
  });
  votes.mockReturnValue({ status: 'unavailable', byId: new Map(), refetch: vi.fn() });
  vi.mocked(useWalletConnection).mockReturnValue({
    isWrongChain: false,
  } as ReturnType<typeof useWalletConnection>);
});

describe('VotePage paused and startup reads', () => {
  it('treats a cold paused round/body read as retryable instead of an empty round', () => {
    roundStatus = 'paused';
    proposals.mockImplementation((_token, options) => {
      roundCalls.push(options.round);
      return roundRead({ status: 'paused', fetchStatus: 'paused' });
    });
    renderPage();

    expect(screen.getByTestId('gov-vote-list-error')).toBeVisible();
    expect(screen.getByTestId('gov-vote-list-retry')).toBeVisible();
    expect(screen.queryByTestId('gov-vote-empty')).toBeNull();
    expect(screen.queryByTestId('gov-vote-propose')).toBeNull();

    fireEvent.click(screen.getByTestId('gov-vote-list-retry'));
    expect(roundRefetch).toHaveBeenCalledOnce();
  });

  it('does not render a known empty round when the phase is still unknown', () => {
    phaseStatus = 'loading';
    phase = undefined;
    clock.mockReturnValue({
      status: 'loading',
      currentPhase: undefined,
      secondsPerPhase: undefined,
      refetch: vi.fn(),
    });
    renderPage();

    expect(screen.getByTestId('gov-vote-loading')).toBeVisible();
    expect(screen.queryByTestId('gov-vote-empty')).toBeNull();
    expect(screen.queryByTestId('gov-vote-list-error')).toBeNull();
  });

  it('uses the genesis startup state at phase zero without querying round zero', () => {
    phase = 0n;
    clock.mockReturnValue({
      status: 'ready',
      currentPhase: 0n,
      secondsPerPhase: undefined,
      refetch: vi.fn(),
    });
    renderPage();

    expect(screen.getByTestId('gov-vote-not-started')).toBeVisible();
    expect(screen.queryByTestId('gov-vote-empty')).toBeNull();
    expect(screen.queryByTestId('gov-vote-propose')).toBeNull();
    expect(roundCalls.length).toBeGreaterThan(0);
    expect(roundCalls.every((round) => round === undefined)).toBe(true);
  });

  it('restores the real round list after a paused read succeeds', () => {
    roundStatus = 'paused';
    const view = renderPage();
    expect(screen.getByTestId('gov-vote-list-error')).toBeVisible();

    roundStatus = 'ready';
    proposals.mockImplementation((_token, options) => {
      roundCalls.push(options.round);
      return roundRead({
        status: 'ready',
        items: [
          {
            proposalId: 1n,
            authorId: 1n,
            title: '提案一',
            details: '正文',
            executor: TOKEN,
            executorMode: 0,
          },
        ],
        total: 1n,
        totalUpdatedAt: 1,
      });
    });
    view.rerender(
      <MemoryRouter>
        <VotePage />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('round-proposal-list')).toBeVisible();
    expect(screen.queryByTestId('gov-vote-list-error')).toBeNull();
  });
});
