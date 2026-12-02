import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useReadContract, useReadContracts } from 'wagmi';
import { useProposalRewards } from './use-proposal-rewards';

vi.mock('@/config/networks', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    configuredAddress: (key: string) =>
      key === 'mint'
        ? '0x00000000000000000000000000000000000000ff'
        : key === 'vote'
          ? '0x00000000000000000000000000000000000000ee'
          : undefined,
  };
});

vi.mock('wagmi', () => ({
  useReadContract: vi.fn(),
  useReadContracts: vi.fn(),
}));

const TOKEN = '0x000000000000000000000000000000000000000a';
const ROUND = 9n;

const readContract = vi.mocked(useReadContract);
const readContracts = vi.mocked(useReadContracts);

interface ContractRead {
  readonly data?: unknown;
  readonly fetchStatus: 'idle' | 'fetching' | 'paused';
  readonly isLoading: boolean;
  readonly isFetching: boolean;
  readonly isError: boolean;
  readonly dataUpdatedAt: number;
  readonly refetch: ReturnType<typeof vi.fn>;
}

function read(overrides: Partial<ContractRead> = {}): ContractRead {
  return {
    data: undefined,
    fetchStatus: 'idle',
    isLoading: false,
    isFetching: false,
    isError: false,
    dataUpdatedAt: 0,
    refetch: vi.fn(),
    ...overrides,
  };
}

function batch(overrides: Partial<ContractRead> = {}): ContractRead {
  return read(overrides);
}

function mockReads({
  pool = read({ data: 100n, dataUpdatedAt: 1 }),
  votes = read({ data: 20n, dataUpdatedAt: 1 }),
  ratio = read({ data: 50_000_000_000_000_000n, dataUpdatedAt: 1 }),
  proposals = batch({ data: [], dataUpdatedAt: 0 }),
}: {
  readonly pool?: ContractRead;
  readonly votes?: ContractRead;
  readonly ratio?: ContractRead;
  readonly proposals?: ContractRead;
}) {
  const queue = [pool, votes, ratio];
  readContract.mockImplementation(() => {
    const state = queue.shift();
    if (state === undefined) throw new Error('unexpected contract read');
    return state as unknown as ReturnType<typeof useReadContract>;
  });
  readContracts.mockReturnValue(proposals as unknown as ReturnType<typeof useReadContracts>);
}

function renderRewards(proposalIds: readonly bigint[] = []) {
  return renderHook(() => useProposalRewards(TOKEN, ROUND, proposalIds));
}

beforeEach(() => {
  readContract.mockReset();
  readContracts.mockReset();
});

describe('useProposalRewards paused projection', () => {
  it('shows a retryable paused status even when the proposal page has no rows', () => {
    const pool = read({ fetchStatus: 'paused', isFetching: false });
    const votes = read({ fetchStatus: 'paused', isFetching: false });
    const ratio = read({ data: 50_000_000_000_000_000n, dataUpdatedAt: 1 });
    const proposals = batch({
      data: undefined,
      fetchStatus: 'idle',
      isFetching: false,
      isError: false,
      isLoading: false,
      refetch: vi.fn(),
    });
    mockReads({ pool, votes, ratio, proposals });

    const { result } = renderRewards();
    expect(result.current.status).toBe('paused');
    expect(result.current.rows).toEqual([]);
    expect(result.current.settlementFetchStatus).toBe('paused');

    act(() => result.current.refetch());
    expect(pool.refetch).toHaveBeenCalledOnce();
    expect(votes.refetch).toHaveBeenCalledOnce();
    expect(ratio.refetch).toHaveBeenCalledOnce();
    expect(proposals.refetch).not.toHaveBeenCalled();
  });

  it('reads proposal rows when ids exist and respects the per-proposal paused state', () => {
    const pool = read({ data: 100n, dataUpdatedAt: 1 });
    const votes = read({ data: 20n, dataUpdatedAt: 1 });
    const ratio = read({ data: 50_000_000_000_000_000n, dataUpdatedAt: 1 });
    const proposals = batch({
      data: undefined,
      fetchStatus: 'paused',
      isFetching: false,
      isError: false,
      isLoading: false,
      refetch: vi.fn(),
    });
    mockReads({ pool, votes, ratio, proposals });

    const { result } = renderRewards([21n]);
    expect(result.current.status).toBe('paused');
    expect(result.current.settlementFetchStatus).toBe('paused');

    act(() => result.current.refetch());
    expect(proposals.refetch).toHaveBeenCalledOnce();
  });

  it('does not manually refetch disabled round or row reads when the round is unknown', () => {
    const pool = read({
      fetchStatus: 'paused',
      isFetching: true,
      isLoading: true,
      isError: true,
    });
    const votes = read({
      fetchStatus: 'paused',
      isFetching: true,
      isLoading: true,
      isError: true,
    });
    const ratio = read({
      fetchStatus: 'paused',
      isFetching: true,
      isLoading: true,
      isError: true,
    });
    const proposals = batch({
      data: undefined,
      fetchStatus: 'paused',
      isFetching: true,
      isError: true,
      isLoading: true,
      refetch: vi.fn(),
    });
    mockReads({ pool, votes, ratio, proposals });

    const { result } = renderHook(() => useProposalRewards(TOKEN, undefined, [21n]));
    act(() => result.current.refetch());

    expect(result.current.status).toBe('ready');
    expect(result.current.roundPool).toBeUndefined();
    expect(result.current.rows).toEqual([]);
    expect(result.current.settlementFetchStatus).toBe('idle');
    expect(result.current.settlementUpdatedAt).toBe(0);
    expect(pool.refetch).not.toHaveBeenCalled();
    expect(votes.refetch).not.toHaveBeenCalled();
    expect(ratio.refetch).not.toHaveBeenCalled();
    expect(proposals.refetch).not.toHaveBeenCalled();
    expect(readContract.mock.calls.every(([options]) => options?.query?.enabled === false)).toBe(
      true,
    );
    expect(readContracts.mock.calls[0]?.[0]?.query?.enabled).toBe(false);
  });

  it('ignores disabled per-proposal error, busy and paused residue when the page has no rows', () => {
    const pool = read({ data: 100n, dataUpdatedAt: 1 });
    const votes = read({ data: 20n, dataUpdatedAt: 1 });
    const ratio = read({ data: 50_000_000_000_000_000n, dataUpdatedAt: 1 });
    const proposals = batch({
      data: undefined,
      fetchStatus: 'paused',
      isFetching: true,
      isError: true,
      isLoading: true,
      dataUpdatedAt: 99,
      refetch: vi.fn(),
    });
    mockReads({ pool, votes, ratio, proposals });

    const { result } = renderRewards([]);
    act(() => result.current.refetch());

    expect(result.current.status).toBe('ready');
    expect(result.current.rows).toEqual([]);
    expect(result.current.settlementFetchStatus).toBe('idle');
    expect(result.current.settlementUpdatedAt).toBe(0);
    expect(proposals.refetch).not.toHaveBeenCalled();
    expect(readContracts.mock.calls[0]?.[0]?.query?.enabled).toBe(false);
  });
});
