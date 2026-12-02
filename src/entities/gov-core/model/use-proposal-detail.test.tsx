import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useReadContract, useReadContracts } from 'wagmi';
import { CONTRACT_ERROR_CATALOG } from '@/config/errors.generated';
import {
  isProposalNotFoundRevert,
  PROPOSAL_NOT_FOUND_SELECTOR,
  useProposalDetail,
} from './use-proposal-detail';

/**
 * W-IF-03 回归：`/vote/:proposalId` 的 proposalId 是数字但不存在时，合约直接
 * revert `ProposalNotFound`（`Submit._checkExistingProposal`）。旧实现把这种 revert
 * 当通用读失败，页面显示「这个提案暂时读不到 + 重试」——重试永远不会成功，而且把
 * 用户引导到错误的方向。现在命中该 selector 时返回 `not-found`（无重试按钮）。
 *
 * 同时钉住：其它读失败仍是 `error`（不能被这个特判吞掉）。
 */

vi.mock('wagmi', () => ({
  useReadContract: vi.fn(),
  useReadContracts: vi.fn(),
}));

const TOKEN = '0x8aCd85898458400f7Db866d53FCFF6f0D49741FF';
const ROUND = 3n;
const MEMBER = 7n;
const PROPOSAL = 999_999n;

const readContract = vi.mocked(useReadContract);
const readContracts = vi.mocked(useReadContracts);

interface ReadState {
  readonly data?: unknown;
  readonly error?: unknown;
  readonly isError: boolean;
  readonly isPending: boolean;
  readonly fetchStatus?: 'idle' | 'fetching' | 'paused';
  readonly refetch?: ReturnType<typeof vi.fn>;
}

function readyRead(data: unknown): ReadState {
  return { data, isError: false, isPending: false };
}

function errorRead(error: unknown): ReadState {
  return { error, isError: true, isPending: false };
}

/** `useProposalDetail` 里 `useReadContract` 的调用顺序：info → submitter → totalVoteAmount → totalGovPower → 门槛比例。 */
function mockReads(states: readonly ReadState[]): void {
  const queue = [...states];
  const fallback: ReadState = { isError: false, isPending: true };
  readContract.mockImplementation(
    () =>
      ({
        data: undefined,
        error: undefined,
        isError: false,
        isPending: true,
        isFetching: false,
        refetch: vi.fn(),
        ...(queue.length > 0 ? queue.shift() : fallback),
      }) as unknown as ReturnType<typeof useReadContract>,
  );
}

function mockVotesReady(): void {
  mockVotesRead();
}

function mockVotesRead(overrides: Record<string, unknown> = {}): void {
  readContracts.mockReturnValue({
    data: undefined,
    isError: false,
    isPending: false,
    isLoading: false,
    isFetching: false,
    refetch: vi.fn(),
    ...overrides,
  } as unknown as ReturnType<typeof useReadContracts>);
}

function renderDetail() {
  return renderHook(() => useProposalDetail(TOKEN, ROUND, MEMBER, PROPOSAL, 30_000));
}

beforeEach(() => {
  readContract.mockReset();
  readContracts.mockReset();
  mockVotesReady();
});

describe('isProposalNotFoundRevert', () => {
  it('从错误目录按 name 取 ProposalNotFound 的 selector（不手写死值）', () => {
    const catalogEntry = CONTRACT_ERROR_CATALOG.find((entry) => entry.name === 'ProposalNotFound');
    expect(catalogEntry).toBeDefined();
    expect(PROPOSAL_NOT_FOUND_SELECTOR).toBe(catalogEntry?.selector.toLowerCase());
  });

  it('识别顶层与嵌套 cause 里的 revert data，忽略其它 selector / 无 data', () => {
    const selector = PROPOSAL_NOT_FOUND_SELECTOR ?? '';
    expect(selector).toMatch(/^0x[0-9a-f]{8}$/);
    // 真实 viem 错误通常把 revert data 放在 cause/info 里；walker 两者都要能走通。
    expect(isProposalNotFoundRevert({ data: `${selector}0000` })).toBe(true);
    expect(isProposalNotFoundRevert({ cause: { data: `${selector}deadbeef` } })).toBe(true);
    expect(isProposalNotFoundRevert({ info: { error: { data: selector } } })).toBe(true);
    // 别的合约错误、纯网络错误、空值都不得命中。
    expect(isProposalNotFoundRevert({ data: '0xdeadbeef' })).toBe(false);
    expect(isProposalNotFoundRevert(new Error('Failed to fetch'))).toBe(false);
    expect(isProposalNotFoundRevert(null)).toBe(false);
    expect(isProposalNotFoundRevert(undefined)).toBe(false);
  });
});

describe('useProposalDetail — 不存在的提案', () => {
  it('body read paused without data is retryable instead of an endless skeleton', () => {
    const retry = vi.fn();
    mockReads([
      {
        isError: false,
        isPending: true,
        fetchStatus: 'paused',
        refetch: retry,
      },
    ]);
    const { result } = renderDetail();

    expect(result.current.status).toBe('paused');
    result.current.refetch();
    expect(retry).toHaveBeenCalledOnce();
  });

  it('round submitter read paused without data is retryable after the body arrives', () => {
    const retry = vi.fn();
    mockReads([
      readyRead([
        {
          head: { author: MEMBER },
          body: {
            title: '提案一',
            details: '正文',
            executor: TOKEN,
            executorMode: 0n,
          },
        },
      ]),
      {
        isError: false,
        isPending: true,
        fetchStatus: 'paused',
        refetch: retry,
      },
    ]);
    const { result } = renderDetail();

    expect(result.current.status).toBe('paused');
    result.current.refetch();
    expect(retry).toHaveBeenCalledOnce();
  });

  it('keeps a Callback body readable when the write-side submitter read is paused', () => {
    const submitterRetry = vi.fn();
    const votesRetry = vi.fn();
    mockReads([
      readyRead([
        {
          head: { author: MEMBER },
          body: {
            title: '回调提案',
            details: '回调正文',
            executor: TOKEN,
            executorMode: 1n,
          },
        },
      ]),
      {
        isError: false,
        isPending: true,
        fetchStatus: 'paused',
        refetch: submitterRetry,
      },
      readyRead(10n),
      readyRead(1_000n),
      readyRead(10n ** 16n),
    ]);
    mockVotesRead({
      isPending: true,
      isLoading: true,
      fetchStatus: 'paused',
      refetch: votesRetry,
    });

    const { result } = renderDetail();

    expect(result.current.status).toBe('ready');
    expect(result.current.title).toBe('回调提案');
    expect(result.current.details).toBe('回调正文');
    expect(result.current.submitterId).toBeUndefined();
    expect(result.current.votesStatus).toBe('paused');
    result.current.refetchVotes();
    expect(votesRetry).toHaveBeenCalledOnce();
  });

  it.each([0n, 1n, 2n])(
    'projects cold-paused detail vote reads as retryable for executor mode %s',
    (executorMode) => {
      mockReads([
        readyRead([
          {
            head: { author: MEMBER },
            body: {
              title: '提案',
              details: '正文',
              executor: TOKEN,
              executorMode,
            },
          },
        ]),
        readyRead(MEMBER),
        readyRead(10n),
        readyRead(1_000n),
        readyRead(10n ** 16n),
      ]);
      mockVotesRead({
        isPending: true,
        isLoading: true,
        fetchStatus: 'paused',
      });

      const { result } = renderDetail();

      expect(result.current.status).toBe('ready');
      expect(result.current.votesStatus).toBe('paused');
    },
  );

  it('turns a cold-paused round denominator into a retryable votes section', () => {
    mockReads([
      readyRead([
        {
          head: { author: MEMBER },
          body: { title: '提案', details: '正文', executor: TOKEN, executorMode: 0n },
        },
      ]),
      readyRead(MEMBER),
      {
        isError: false,
        isPending: true,
        fetchStatus: 'paused',
      },
      readyRead(1_000n),
      readyRead(10n ** 16n),
    ]);
    mockVotesRead({
      data: [
        { status: 'success', result: 0n },
        { status: 'success', result: 0n },
      ],
    });

    const { result } = renderDetail();

    expect(result.current.status).toBe('ready');
    expect(result.current.votesStatus).toBe('paused');
    expect(result.current.roundTotalVotes).toBeUndefined();
    expect(result.current.roundGovPower).toBe(1_000n);
  });

  it('info 读失败是 ProposalNotFound → status=not-found（不是 error）', () => {
    mockReads([errorRead({ cause: { data: `${PROPOSAL_NOT_FOUND_SELECTOR}0000` } })]);
    const { result } = renderDetail();
    expect(result.current.status).toBe('not-found');
    expect(result.current.proposalId).toBe(PROPOSAL);
    expect(result.current.title).toBeUndefined();
    expect(result.current.votesStatus).toBe('loading');
  });

  it('其它 revert / 网络错误 → 仍是 error（保留重试路径）', () => {
    mockReads([errorRead({ cause: { data: `0xdeadbeef${'00'.repeat(32)}` } })]);
    expect(renderDetail().result.current.status).toBe('error');

    mockReads([errorRead(new Error('Failed to fetch'))]);
    expect(renderDetail().result.current.status).toBe('error');
  });

  it('提案存在时保持 ready（特判不误伤正常路径）', () => {
    mockReads([
      readyRead([
        {
          head: { author: MEMBER },
          body: {
            title: '提案一',
            details: '正文',
            executor: TOKEN,
            executorMode: 0n,
          },
        },
      ]),
      readyRead(MEMBER),
      readyRead(10n),
      readyRead(1_000n),
      readyRead(10n ** 16n),
    ]);
    const { result } = renderDetail();
    expect(result.current.status).toBe('ready');
    expect(result.current.title).toBe('提案一');
    expect(result.current.executor).toBe(TOKEN);
    expect(result.current.executorMode).toBe(0);
    expect(result.current.submitterId).toBe(MEMBER);
    expect(result.current.votesStatus).toBe('ready');
  });
});
