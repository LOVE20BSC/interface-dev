import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useReadContracts } from 'wagmi';
import { useProposalVotes } from './use-proposal-votes';

vi.mock('wagmi', () => ({
  useReadContracts: vi.fn(),
}));

vi.mock('@/config/networks', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    configuredAddress: (key: string) =>
      key === 'vote' ? '0x00000000000000000000000000000000000000ee' : undefined,
  };
});

const TOKEN = '0x0000000000000000000000000000000000000001';
const ROUND = 9n;
const MEMBER = 7n;
const PROPOSAL = 21n;

const readContracts = vi.mocked(useReadContracts);
const refetch = vi.fn();

function mockBatch(overrides: Record<string, unknown> = {}): void {
  readContracts.mockReturnValue({
    data: undefined,
    isError: false,
    isPending: false,
    isLoading: false,
    isFetching: false,
    fetchStatus: 'idle',
    refetch,
    ...overrides,
  } as unknown as ReturnType<typeof useReadContracts>);
}

function renderVotes() {
  return renderHook(() => useProposalVotes(TOKEN, ROUND, MEMBER, [PROPOSAL]));
}

beforeEach(() => {
  readContracts.mockReset();
  refetch.mockReset();
});

describe('useProposalVotes paused projection', () => {
  it('exposes cold-paused data as retryable and keeps refetch enabled only when args exist', () => {
    mockBatch({
      isPending: true,
      isLoading: true,
      fetchStatus: 'paused',
    });

    const { result } = renderVotes();

    expect(result.current.status).toBe('paused');
    expect(result.current.byId).toEqual(new Map());
    act(() => result.current.refetch());
    expect(refetch).toHaveBeenCalledOnce();

    const disabled = renderHook(() => useProposalVotes(TOKEN, undefined, MEMBER, [PROPOSAL]));
    act(() => disabled.result.current.refetch());
    expect(readContracts.mock.calls.at(-1)?.[0]?.query?.enabled).toBe(false);
    expect(refetch).toHaveBeenCalledOnce();
  });

  it('keeps known cached values ready when a background fetch pauses', () => {
    mockBatch({
      data: [
        { status: 'success', result: 2n },
        { status: 'success', result: 5n },
      ],
      fetchStatus: 'paused',
    });

    const { result } = renderVotes();

    expect(result.current.status).toBe('ready');
    expect(result.current.byId.get(PROPOSAL)).toEqual({ mine: 2n, total: 5n });
  });
});
