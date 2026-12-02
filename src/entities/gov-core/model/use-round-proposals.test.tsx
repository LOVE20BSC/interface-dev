import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useReadContract } from 'wagmi';
import { useRoundProposals } from './use-round-proposals';

vi.mock('wagmi', () => ({
  useReadContract: vi.fn(),
}));

vi.mock('@/config/networks', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    configuredAddress: (key: string) =>
      key === 'submit' ? '0x00000000000000000000000000000000000000aa' : undefined,
  };
});

const TOKEN = '0x0000000000000000000000000000000000000001';
const ROUND = 9n;

interface ReadState {
  readonly data: unknown;
  readonly fetchStatus: 'fetching' | 'paused' | 'idle';
  readonly isLoading?: boolean;
  readonly isFetching?: boolean;
  readonly isError?: boolean;
  readonly dataUpdatedAt?: number;
}

let submits: ReadState;
let infos: ReadState;
const refetchSubmits = vi.fn();
const refetchInfos = vi.fn();
const readContract = vi.mocked(useReadContract);

function renderProposals() {
  return renderHook(() => useRoundProposals(TOKEN, { round: ROUND }));
}

beforeEach(() => {
  refetchSubmits.mockReset();
  refetchInfos.mockReset();
  submits = {
    data: undefined,
    fetchStatus: 'paused',
    isLoading: false,
    isFetching: false,
    dataUpdatedAt: 0,
  };
  infos = { data: undefined, fetchStatus: 'idle', isLoading: false, isFetching: false };
  readContract.mockImplementation((options) => {
    const functionName = options?.functionName;
    const state = functionName === 'submitInfos' ? submits : infos;
    return {
      data: state.data,
      fetchStatus: state.fetchStatus,
      isLoading: state.isLoading ?? false,
      isFetching: state.isFetching ?? false,
      dataUpdatedAt: state.dataUpdatedAt ?? 0,
      isError: state.isError ?? false,
      refetch: functionName === 'submitInfos' ? refetchSubmits : refetchInfos,
    } as unknown as ReturnType<typeof useReadContract>;
  });
});

describe('useRoundProposals paused projection', () => {
  it('keeps every round-scoped read and manual retry disabled when the round is unknown', () => {
    const { result } = renderHook(() => useRoundProposals(TOKEN, { round: undefined }));

    expect(readContract.mock.calls.every(([options]) => options?.query?.enabled === false)).toBe(
      true,
    );
    result.current.refetch();
    expect(refetchSubmits).not.toHaveBeenCalled();
    expect(refetchInfos).not.toHaveBeenCalled();
  });

  it('keeps cold paused data out of ready, exposes manual retry, then resumes with rows', () => {
    const { result, rerender } = renderProposals();

    expect(result.current.status).toBe('paused');
    expect(result.current.fetchStatus).toBe('paused');
    expect(result.current.total).toBeUndefined();
    expect(result.current.items).toEqual([]);

    act(() => result.current.refetch());
    expect(refetchSubmits).toHaveBeenCalledTimes(1);
    expect(refetchInfos).not.toHaveBeenCalled();

    submits = {
      data: [[{ submitterId: 1n, proposalId: 1n }], 1n],
      fetchStatus: 'idle',
      dataUpdatedAt: 12,
    };
    infos = {
      data: [
        {
          head: { id: 1n, author: 1n },
          body: { title: '提案 1', details: '正文', executor: TOKEN, executorMode: 0n },
        },
      ],
      fetchStatus: 'idle',
    };
    rerender();

    expect(result.current.status).toBe('ready');
    expect(result.current.fetchStatus).toBe('idle');
    expect(result.current.total).toBe(1n);
    expect(result.current.items.map((item) => item.proposalId)).toEqual([1n]);
  });

  it('keeps cached page data usable when the refresh pauses', () => {
    submits = {
      data: [[{ submitterId: 1n, proposalId: 1n }], 1n],
      fetchStatus: 'paused',
      dataUpdatedAt: 12,
    };
    infos = {
      data: [
        {
          head: { id: 1n, author: 1n },
          body: { title: '提案 1', details: '正文', executor: TOKEN, executorMode: 0n },
        },
      ],
      fetchStatus: 'paused',
    };

    const { result } = renderProposals();

    expect(result.current.status).toBe('ready');
    expect(result.current.fetchStatus).toBe('paused');
    expect(result.current.total).toBe(1n);
    expect(result.current.items.map((item) => item.proposalId)).toEqual([1n]);
  });

  it('ignores disabled root-read error, busy and paused residue when the round is unknown', () => {
    submits = {
      data: [[{ submitterId: 1n, proposalId: 1n }], 1n],
      fetchStatus: 'paused',
      isLoading: true,
      isFetching: true,
      isError: true,
    };
    infos = {
      data: [
        {
          head: { id: 1n, author: 1n },
          body: { title: '旧提案', details: '旧正文', executor: TOKEN, executorMode: 0n },
        },
      ],
      fetchStatus: 'paused',
      isLoading: true,
      isFetching: true,
      isError: true,
    };

    const { result } = renderHook(() => useRoundProposals(TOKEN, { round: undefined }));
    act(() => result.current.refetch());

    expect(result.current.status).toBe('ready');
    expect(result.current.fetchStatus).toBe('idle');
    expect(result.current.isFetching).toBe(false);
    expect(result.current.total).toBeUndefined();
    expect(result.current.totalUpdatedAt).toBe(0);
    expect(result.current.items).toEqual([]);
    expect(refetchSubmits).not.toHaveBeenCalled();
    expect(refetchInfos).not.toHaveBeenCalled();
    expect(readContract.mock.calls.every(([options]) => options?.query?.enabled === false)).toBe(
      true,
    );
  });

  it('ignores disabled proposal-info error, busy and paused residue when the page has no ids', () => {
    submits = {
      data: [[], 0n],
      fetchStatus: 'idle',
      dataUpdatedAt: 12,
    };
    infos = {
      data: [
        {
          head: { id: 1n, author: 1n },
          body: { title: '旧提案', details: '旧正文', executor: TOKEN, executorMode: 0n },
        },
      ],
      fetchStatus: 'paused',
      isLoading: true,
      isFetching: true,
      isError: true,
    };

    const { result } = renderProposals();
    act(() => result.current.refetch());

    expect(result.current.status).toBe('ready');
    expect(result.current.fetchStatus).toBe('idle');
    expect(result.current.isFetching).toBe(false);
    expect(result.current.total).toBe(0n);
    expect(result.current.items).toEqual([]);
    expect(refetchSubmits).toHaveBeenCalledOnce();
    expect(refetchInfos).not.toHaveBeenCalled();
    expect(readContract.mock.calls[1]?.[0]?.query?.enabled).toBe(false);
  });
});
