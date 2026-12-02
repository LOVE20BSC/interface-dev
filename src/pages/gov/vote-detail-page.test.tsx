import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommunityToken } from '@/entities/community-token/model/use-community-token';
import { useCommunityToken } from '@/entities/community-token/model/use-community-token';
import type { ProposalDetail } from '@/entities/gov-core/model/use-proposal-detail';
import { useProposalDetail } from '@/entities/gov-core/model/use-proposal-detail';
import { useGovAccess } from '@/entities/gov-core/model/use-gov-access';
import { useVoteQuota } from '@/entities/gov-core/model/use-vote-quota';
import { usePhaseClock } from '@/entities/phase/model/use-phase-clock';
import type { VoteWrite } from '@/features/governance-vote/model/use-vote-write';
import { useVoteWrite } from '@/features/governance-vote/model/use-vote-write';
import { copy } from '@/shared/config/copy-pages';
import { VoteDetailPage } from './vote-detail-page';

const TOKEN = '0x000000000000000000000000000000000000000a';
const VOTE = '0x00000000000000000000000000000000000000ee';
const EXECUTOR = '0x00000000000000000000000000000000000000e1';

vi.mock('@/config/networks', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    configuredAddress: (key: string) => (key === 'vote' ? VOTE : undefined),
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

vi.mock('@/entities/gov-core/model/use-proposal-detail', () => ({
  useProposalDetail: vi.fn(),
}));

vi.mock('@/entities/gov-core/model/use-vote-quota', () => ({
  useVoteQuota: vi.fn(),
}));

vi.mock('@/features/connect-wallet/model/use-wallet-connection', () => ({
  useWalletConnection: vi.fn(() => ({ isWrongChain: false })),
}));

vi.mock('@/features/governance-stake/model/use-gov-context', () => ({
  GOV_POLL_MS: 15_000,
}));

vi.mock('@/features/governance-vote/model/use-vote-write', () => ({
  useVoteWrite: vi.fn(),
}));

vi.mock('@/widgets/gov-access-gate/gov-access-gate', () => ({
  GovAccessGate: ({ children }: { readonly children: ReactNode }) => children,
}));

vi.mock('@/features/governance-vote/ui/vote-detail-panel', () => ({
  VoteDetailPanel: ({ detail }: { readonly detail: ProposalDetail }) => (
    <div data-testid="vote-detail-panel">executor:{String(detail.executorMode)}</div>
  ),
}));

const token = vi.mocked(useCommunityToken);
const access = vi.mocked(useGovAccess);
const clock = vi.mocked(usePhaseClock);
const detail = vi.mocked(useProposalDetail);
const quota = vi.mocked(useVoteQuota);
const voteWrite = vi.mocked(useVoteWrite);

const idleWrite: VoteWrite = {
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
  submit: vi.fn(),
  closeReceipt: vi.fn(),
};

function proposal(executorMode: number): ProposalDetail {
  return {
    proposalId: 1n,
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
    refetchVotes: vi.fn(),
    refetch: vi.fn(),
  };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/vote/1']}>
      <VoteDetailPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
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
  });
  clock.mockReturnValue({
    status: 'ready',
    currentPhase: 2n,
    secondsPerPhase: undefined,
    refetch: vi.fn(),
  });
  detail.mockReturnValue(proposal(1));
  quota.mockReturnValue({
    status: 'ready',
    maxVoteAmount: 100n,
    usedVoteAmount: 0n,
    remaining: 100n,
    refetch: vi.fn(),
  });
  voteWrite.mockReturnValue(idleWrite);
});

describe('VoteDetailPage startup and executor modes', () => {
  it('renders the known cold-start state at phase zero without a permanent detail skeleton', () => {
    clock.mockReturnValue({
      status: 'ready',
      currentPhase: 0n,
      secondsPerPhase: undefined,
      refetch: vi.fn(),
    });

    renderPage();

    expect(screen.getByTestId('gov-vote-detail-not-started')).toHaveTextContent(
      copy.gov.vote.roundNotStartedTitle,
    );
    expect(screen.queryByTestId('vote-detail-panel')).toBeNull();
    expect(screen.queryByText(copy.common.loading)).toBeNull();
    expect(detail).toHaveBeenCalledWith(TOKEN, undefined, 1n, 1n, 15_000);
  });

  it('passes a regular Callback proposal to the read-only panel', () => {
    detail.mockReturnValue(proposal(1));

    renderPage();

    expect(screen.getByTestId('vote-detail-panel')).toHaveTextContent('executor:1');
    expect(detail).toHaveBeenCalledWith(TOKEN, 2n, 1n, 1n, 15_000);
  });
});
