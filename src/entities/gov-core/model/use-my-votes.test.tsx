import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useReadContracts } from 'wagmi';
import { useMyVotes } from './use-my-votes';

/**
 * W-IF-10 回归：`useReadContracts` 默认 `allowFailure: true`，单条子调用失败时整批
 * 不会 `isError`，失败只在该项 `status === 'failure'`。旧实现只看整批 `isError`，
 * 于是失败轮次被 `perRound` 静默跳过、状态仍是 ready——用户会以为「那几轮我没投过票」。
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

/**
 * `useMyVotes` 里 `useReadContracts` 的调用顺序：
 * 1) 逐轮 `votedProposalIdsByMemberId`；2) 逐提案 `voteAmountByProposalId`；3) `proposalInfosByProposalIds`。
 */
function mockReads(states: readonly ReadContractsState[]): void {
  let call = 0;
  readContracts.mockImplementation(() => {
    const state = states[call];
    call += 1;
    return {
      data: state?.data,
      isError: state?.isError ?? false,
      isLoading: state?.isLoading ?? false,
      isFetching: state?.isFetching ?? false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useReadContracts>;
  });
}

function renderMyVotes() {
  return renderHook(() =>
    useMyVotes(TOKEN, {
      memberId: MEMBER,
      currentPhase: 3n,
    }),
  );
}

beforeEach(() => {
  readContracts.mockReset();
});

describe('useMyVotes — 读取完整性', () => {
  it('全部成功时 status=ready，并按轮倒序给出标题/我的票数/提案总票数', () => {
    mockReads([
      {
        data: [
          { status: 'success', result: [[11n], [100n], 1n] },
          { status: 'success', result: [[], [], 0n] },
          { status: 'success', result: [[], [], 0n] },
        ],
      },
      { data: [{ status: 'success', result: 250n }] },
      {
        data: [
          {
            status: 'success',
            result: [{ head: { id: 11n }, body: { title: '提案十一' } }],
          },
        ],
      },
    ]);
    const { result } = renderMyVotes();
    expect(result.current.status).toBe('ready');
    expect(result.current.rounds).toHaveLength(1);
    const round = result.current.rounds[0];
    expect(round?.round).toBe(3n);
    expect(round?.entries).toEqual([
      { proposalId: 11n, title: '提案十一', myVotes: 100n, proposalTotalVotes: 250n },
    ]);
  });

  it('某一轮的 votedProposalIds 子调用失败 → status=error（不再静默少一轮）', () => {
    mockReads([
      {
        data: [
          { status: 'success', result: [[11n], [100n], 1n] },
          { status: 'failure', error: new Error('rpc boom') },
          { status: 'success', result: [[], [], 0n] },
        ],
      },
      { data: [{ status: 'success', result: 250n }] },
      {
        data: [
          {
            status: 'success',
            result: [{ head: { id: 11n }, body: { title: '提案十一' } }],
          },
        ],
      },
    ]);
    const { result } = renderMyVotes();
    expect(result.current.status).toBe('error');
  });

  it('标题或提案总票数的子调用失败同样 → status=error', () => {
    mockReads([
      {
        data: [
          { status: 'success', result: [[11n], [100n], 1n] },
          { status: 'success', result: [[], [], 0n] },
          { status: 'success', result: [[], [], 0n] },
        ],
      },
      { data: [{ status: 'failure', error: new Error('rpc boom') }] },
      {
        data: [
          {
            status: 'success',
            result: [{ head: { id: 11n }, body: { title: '提案十一' } }],
          },
        ],
      },
    ]);
    expect(renderMyVotes().result.current.status).toBe('error');

    mockReads([
      {
        data: [
          { status: 'success', result: [[11n], [100n], 1n] },
          { status: 'success', result: [[], [], 0n] },
          { status: 'success', result: [[], [], 0n] },
        ],
      },
      { data: [{ status: 'success', result: 250n }] },
      { data: [{ status: 'failure', error: new Error('rpc boom') }] },
    ]);
    expect(renderMyVotes().result.current.status).toBe('error');
  });

  it('整批 isError 仍 → status=error（原有行为不回退）', () => {
    mockReads([{ data: undefined, isError: true }, { data: undefined }, { data: undefined }]);
    expect(renderMyVotes().result.current.status).toBe('error');
  });
});
