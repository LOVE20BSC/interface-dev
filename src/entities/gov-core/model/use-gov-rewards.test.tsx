import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useReadContracts } from 'wagmi';
import { useGovRewards } from './use-gov-rewards';

/**
 * W-IF-10 回归：`useReadContracts` 默认 `allowFailure: true`，单条子调用失败时整批
 * 不会 `isError`，失败只在该项 `status === 'failure'`。旧实现只看整批 `isError`，
 * 于是「雷池/我的奖励/我的票数」任一读失败的那一轮被 `rows` 静默跳过、状态仍是 ready。
 * 现在任一子读失败 → `status='error'`（页面给读失败 + 重试，与 use-proposal-votes 同口径）。
 */

vi.mock('wagmi', () => ({
  useReadContracts: vi.fn(),
}));

const TOKEN = '0x8aCd85898458400f7Db866d53FCFF6f0D49741FF';
const MEMBER = 7n;

const readContracts = vi.mocked(useReadContracts);

interface ReadContractsState {
  readonly data: readonly unknown[] | undefined;
  readonly isError?: boolean;
  readonly isLoading?: boolean;
  readonly isFetching?: boolean;
}

/** `useGovRewards` 只有一次 `useReadContracts`：每轮 3 条（池子 / 我的奖励 / 我的票数）。 */
function mockReads(state: ReadContractsState): void {
  readContracts.mockReturnValue({
    data: state.data,
    isError: state.isError ?? false,
    isLoading: state.isLoading ?? false,
    isFetching: state.isFetching ?? false,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useReadContracts>);
}

const POOL = { status: 'success', result: 300n };
const MINE = { status: 'success', result: [10n, 20n, false] as const };
const MY_VOTES = { status: 'success', result: 5n };

function renderGovRewards() {
  return renderHook(() =>
    useGovRewards(TOKEN, {
      memberId: MEMBER,
      currentPhase: 3n,
    }),
  );
}

beforeEach(() => {
  readContracts.mockReset();
});

describe('useGovRewards — 读取完整性', () => {
  it('全部成功时 status=ready，并按轮倒序逐行给出奖励/是否已铸/我的票数', () => {
    mockReads({ data: [POOL, MINE, MY_VOTES, POOL, MINE, MY_VOTES] });
    const { result } = renderGovRewards();
    expect(result.current.status).toBe('ready');
    expect(result.current.rows).toEqual([
      {
        round: 2n,
        roundPool: 300n,
        voteReward: 10n,
        boostReward: 20n,
        minted: false,
        myVoteAmount: 5n,
      },
      {
        round: 1n,
        roundPool: 300n,
        voteReward: 10n,
        boostReward: 20n,
        minted: false,
        myVoteAmount: 5n,
      },
    ]);
    expect(result.current.oldestLoadedRound).toBe(1n);
    expect(result.current.hasMore).toBe(false);
  });

  it('某一轮任一子调用失败 → status=error（不再静默少一行）', () => {
    mockReads({
      data: [
        POOL,
        MINE,
        MY_VOTES,
        { status: 'failure', error: new Error('rpc boom') },
        MINE,
        MY_VOTES,
      ],
    });
    expect(renderGovRewards().result.current.status).toBe('error');

    mockReads({
      data: [
        POOL,
        { status: 'failure', error: new Error('rpc boom') },
        MY_VOTES,
        POOL,
        MINE,
        MY_VOTES,
      ],
    });
    expect(renderGovRewards().result.current.status).toBe('error');

    mockReads({
      data: [POOL, MINE, { status: 'failure', error: new Error('rpc boom') }, POOL, MINE, MY_VOTES],
    });
    expect(renderGovRewards().result.current.status).toBe('error');
  });

  it('整批 isError 仍 → status=error（原有行为不回退）', () => {
    mockReads({ data: undefined, isError: true });
    expect(renderGovRewards().result.current.status).toBe('error');
  });
});
