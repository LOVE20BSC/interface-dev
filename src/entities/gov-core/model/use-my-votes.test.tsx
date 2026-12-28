import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useMyVotes, type MyVotesOptions } from './use-my-votes';

const { getBlockNumber, readContract, readContracts } = vi.hoisted(() => ({
  getBlockNumber: vi.fn(),
  readContract: vi.fn(),
  readContracts: vi.fn(),
}));
vi.mock('wagmi', () => ({ useConfig: () => ({}) }));
vi.mock('wagmi/actions', () => ({ getBlockNumber, readContract, readContracts }));

const TOKEN = '0x8aCd85898458400f7Db866d53FCFF6f0D49741FF';
const MEMBER = 7n;
const TITLE = { head: { id: 11n }, body: { title: '提案十一' } };

function renderMyVotes(
  pageSize = 10,
  initialProps: MyVotesOptions = { memberId: MEMBER, currentPhase: 100n },
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook((options: MyVotesOptions) => useMyVotes(TOKEN, { ...options, pageSize }), {
    initialProps,
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

beforeEach(() => {
  getBlockNumber.mockReset().mockResolvedValue(123n);
  readContract.mockReset();
  readContracts.mockReset();
});

describe('useMyVotes — 成员参与轮次', () => {
  it('当前轮次读不到时仍能独立读取历史，时钟恢复后保留结果', async () => {
    readContract.mockResolvedValueOnce([[3n], 1n]).mockResolvedValueOnce([TITLE]);
    readContracts.mockResolvedValueOnce([[[11n], [20n], 1n]]).mockResolvedValueOnce([30n]);
    const { result, rerender } = renderMyVotes(10, { memberId: MEMBER, currentPhase: undefined });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.rounds[0]?.round).toBe(3n);
    rerender({ memberId: MEMBER, currentPhase: 100n });
    expect(result.current.rounds[0]?.round).toBe(3n);
    expect(getBlockNumber).toHaveBeenCalledTimes(1);
  });

  it('首次读取暂停时显示错误，恢复联网后继续读取', async () => {
    readContract.mockResolvedValueOnce([[], 0n]);
    onlineManager.setOnline(false);
    try {
      const { result } = renderMyVotes();
      expect(result.current.status).toBe('error');
      act(() => onlineManager.setOnline(true));
      await waitFor(() => expect(result.current.status).toBe('ready'));
      expect(result.current.rounds).toEqual([]);
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('跳过空轮，按轮次区分同一提案的票数，标题只读一次', async () => {
    readContract.mockResolvedValueOnce([[80n, 3n], 2n]).mockResolvedValueOnce([TITLE]);
    readContracts
      .mockResolvedValueOnce([
        [[11n], [100n], 1n],
        [[11n], [20n], 1n],
      ])
      .mockResolvedValueOnce([250n, 30n]);
    const { result } = renderMyVotes();
    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(readContract).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      expect.objectContaining({
        functionName: 'votedRoundsByMemberId',
        args: [TOKEN, MEMBER, 0n, 10n, true],
        blockNumber: 123n,
      }),
    );
    expect(readContract).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.objectContaining({
        functionName: 'proposalInfosByProposalIds',
        args: [TOKEN, [11n]],
        blockNumber: 123n,
      }),
    );
    expect(readContracts.mock.calls[0]?.[1].contracts).toHaveLength(2);
    expect(result.current.rounds).toEqual([
      {
        round: 80n,
        entries: [{ proposalId: 11n, title: '提案十一', myVotes: 100n, proposalTotalVotes: 250n }],
      },
      {
        round: 3n,
        entries: [{ proposalId: 11n, title: '提案十一', myVotes: 20n, proposalTotalVotes: 30n }],
      },
    ]);
    expect(result.current.hasMore).toBe(false);
  });

  it('加载更多沿用首屏区块和已读偏移量，切换成员清空上一身份的记录', async () => {
    for (const round of [100n, 3n]) {
      readContract.mockResolvedValueOnce([[round], 2n]).mockResolvedValueOnce([TITLE]);
      readContracts.mockResolvedValueOnce([[[11n], [100n], 1n]]).mockResolvedValueOnce([250n]);
    }
    const { result, rerender } = renderMyVotes(1);
    await waitFor(() => expect(result.current.hasMore).toBe(true));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.rounds).toHaveLength(2));
    expect(result.current.rounds.map((item) => item.round)).toEqual([100n, 3n]);
    expect(result.current.hasMore).toBe(false);
    expect(getBlockNumber).toHaveBeenCalledTimes(1);
    expect(readContract).toHaveBeenNthCalledWith(
      3,
      expect.anything(),
      expect.objectContaining({
        args: [TOKEN, MEMBER, 1n, 1n, true],
        blockNumber: 123n,
      }),
    );
    for (const [, request] of readContracts.mock.calls) {
      expect(request).toMatchObject({ blockNumber: 123n, allowFailure: false });
    }
    readContract.mockResolvedValueOnce([[], 0n]);
    rerender({ memberId: 8n, currentPhase: 100n });
    expect(result.current.rounds).toEqual([]);
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.rounds).toEqual([]);
    expect(readContracts).toHaveBeenCalledTimes(4);
  });

  it.each(['手动刷新', '自动切轮'])('%s时用同一个新区块重读已展开的两页', async (trigger) => {
    getBlockNumber.mockResolvedValueOnce(123n).mockResolvedValueOnce(456n);
    for (const round of [80n, 3n, 100n, 80n]) {
      readContract.mockResolvedValueOnce([[round], 3n]).mockResolvedValueOnce([TITLE]);
      readContracts.mockResolvedValueOnce([[[11n], [round], 1n]]).mockResolvedValueOnce([200n]);
    }
    const { result, rerender } = renderMyVotes(1);
    await waitFor(() => expect(result.current.hasMore).toBe(true));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.rounds.map((item) => item.round)).toEqual([80n, 3n]));

    if (trigger === '手动刷新') {
      act(() => result.current.refetch());
    } else {
      rerender({ memberId: MEMBER, currentPhase: undefined });
      expect(result.current.rounds.map((item) => item.round)).toEqual([80n, 3n]);
      rerender({ memberId: MEMBER, currentPhase: 101n });
      expect(result.current.rounds.map((item) => item.round)).toEqual([80n, 3n]);
    }
    await waitFor(() =>
      expect(result.current.rounds.map((item) => item.round)).toEqual([100n, 80n]),
    );
    expect(result.current.rounds.map((item) => item.entries[0]?.myVotes)).toEqual([100n, 80n]);
    expect(getBlockNumber).toHaveBeenCalledTimes(2);
    expect(readContract.mock.calls.slice(4).map(([, request]) => request.blockNumber)).toEqual([
      456n,
      456n,
      456n,
      456n,
    ]);
  });

  it('同一轮超过 50 个提案时分批取标题，保留最后一项票数和占比分母', async () => {
    const ids = Array.from({ length: 51 }, (_, index) => BigInt(index + 1));
    readContract
      .mockResolvedValueOnce([[3n], 1n])
      .mockImplementation((_, { args }) =>
        args[1].map((id: bigint) => ({ head: { id }, body: { title: String(id) } })),
      );
    readContracts
      .mockResolvedValueOnce([[ids, ids, 51n]])
      .mockResolvedValueOnce(ids.map((id) => id * 2n));
    const { result } = renderMyVotes();
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(readContracts.mock.calls[0]?.[1].contracts[0].args[4]).toBeGreaterThanOrEqual(51n);
    expect(readContract.mock.calls.length).toBeGreaterThan(2);
    expect(result.current.rounds[0]?.entries.at(-1)).toEqual({
      proposalId: 51n,
      title: '51',
      myVotes: 51n,
      proposalTotalVotes: 102n,
    });
  });

  it('未取得身份时手动重试也不会请求链上记录', () => {
    const { result } = renderMyVotes(10, { memberId: undefined, currentPhase: 100n });
    act(() => result.current.refetch());
    expect(result.current.status).toBe('loading');
    expect(getBlockNumber).not.toHaveBeenCalled();
  });

  it('时钟不可用时轮次索引失败仍能重试，读到空索引后停止读取', async () => {
    readContract.mockRejectedValueOnce(new Error('rpc')).mockResolvedValueOnce([[], 0n]);
    const { result } = renderMyVotes(10, { memberId: MEMBER, currentPhase: undefined });
    await waitFor(() => expect(result.current.status).toBe('error'));
    act(() => result.current.refetch());
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.rounds).toEqual([]);
    expect(result.current.hasMore).toBe(false);
    expect(readContracts).not.toHaveBeenCalled();
  });

  // W-IF-10：任一子读失败都必须给出错误状态，避免把缺失数据呈现为空轮。
  it.each(['votes', 'totals', 'titles'])('%s 读取失败时整页进入错误态', async (source) => {
    const error = new Error('rpc');
    readContract.mockResolvedValueOnce([[3n], 1n]);
    if (source === 'votes') {
      readContracts.mockRejectedValueOnce(error);
    } else {
      readContracts.mockResolvedValueOnce([[[11n], [100n], 1n]]);
      if (source === 'totals') {
        readContract.mockResolvedValueOnce([TITLE]);
        readContracts.mockRejectedValueOnce(error);
      } else {
        readContract.mockRejectedValueOnce(error);
        readContracts.mockResolvedValueOnce([250n]);
      }
    }
    const { result } = renderMyVotes();
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.rounds).toEqual([]);
  });
});
