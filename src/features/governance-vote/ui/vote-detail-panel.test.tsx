import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters } from 'viem';
import { configuredAddress, type HexAddress } from '@/config/networks';
import type { ProposalDetail } from '@/entities/gov-core/model/use-proposal-detail';
import type { VoteQuota } from '@/entities/gov-core/model/use-vote-quota';
import { copy } from '@/shared/config/copy-pages';
import type { TxWatch } from '@/shared/model/use-tx-watch';
import type { VoteWrite } from '../model/use-vote-write';
import { VoteDetailPanel } from './vote-detail-panel';

const VOTE_ADDRESS: HexAddress = '0x0000000000000000000000000000000000000001';
const TOKEN_ADDRESS: HexAddress = '0x0000000000000000000000000000000000000002';
const EXECUTOR: HexAddress = '0x0000000000000000000000000000000000000003';

const IDLE_WATCH: TxWatch = {
  status: 'idle',
  hash: null,
  receipt: null,
  remainingMs: 0,
  remainingSeconds: 0,
  isStuck: false,
  isSettled: false,
  refresh: () => {},
};

const QUOTA: VoteQuota = {
  status: 'ready',
  maxVoteAmount: 100n * 10n ** 18n,
  usedVoteAmount: 0n,
  remaining: 100n * 10n ** 18n,
  refetch: () => {},
};

function detail(executorMode: number, submitterId: bigint | undefined = 7n): ProposalDetail {
  return {
    proposalId: 42n,
    status: 'ready',
    authorId: 7n,
    title: '测试提案',
    details: '测试正文',
    executor: EXECUTOR,
    executorMode,
    mine: 0n,
    total: 10n,
    submitterId,
    roundTotalVotes: 100n,
    roundGovPower: 1_000n,
    minVoteRatio: 50_000_000_000_000_000n,
    votesStatus: 'ready',
    refetchVotes: () => {},
    refetch: () => {},
  };
}

function renderPanel(
  executorMode: number,
  options: {
    readonly submitterId?: bigint | undefined;
    readonly quota?: VoteQuota;
    readonly proposal?: Partial<ProposalDetail>;
    readonly writeError?: string;
  } = {},
): { readonly write: VoteWrite } {
  const write: VoteWrite = {
    stage: 'idle',
    error: options.writeError ?? null,
    watch: IDLE_WATCH,
    receipt: null,
    submit: vi.fn(),
    closeReceipt: vi.fn(),
  };
  const submitterId = Object.hasOwn(options, 'submitterId') ? options.submitterId : 7n;
  render(
    <MemoryRouter>
      <VoteDetailPanel
        voteAddress={VOTE_ADDRESS}
        tokenAddress={TOKEN_ADDRESS}
        memberId={7n}
        symbol="LOVE20"
        expectedRound={3n}
        detail={{ ...detail(executorMode, submitterId), ...options.proposal }}
        quota={options.quota ?? QUOTA}
        write={write}
        onRefetch={() => {}}
      />
    </MemoryRouter>,
  );
  return { write };
}

describe('VoteDetailPanel executor modes', () => {
  it('跨轮回滚后即使新一轮未推举该提案，也能看到刷新提示', () => {
    renderPanel(0, { submitterId: 0n, writeError: copy.gov.vote.revert });
    expect(screen.queryByTestId('gov-vote-detail-submit')).toBeNull();
    expect(screen.getByTestId('gov-vote-detail-error-text')).toHaveTextContent('刷新后重试');
  });

  it('shows the existing retry card when the proposal body read is paused', () => {
    const retry = vi.fn();
    render(
      <MemoryRouter>
        <VoteDetailPanel
          voteAddress={VOTE_ADDRESS}
          tokenAddress={TOKEN_ADDRESS}
          memberId={7n}
          symbol="LOVE20"
          expectedRound={3n}
          detail={{ ...detail(0), status: 'paused' }}
          quota={QUOTA}
          write={{
            stage: 'idle',
            error: null,
            watch: IDLE_WATCH,
            receipt: null,
            submit: vi.fn(),
            closeReceipt: vi.fn(),
          }}
          onRefetch={retry}
        />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('gov-vote-detail-error')).toBeVisible();
    expect(screen.queryByTestId('gov-vote-detail-submit')).toBeNull();
    screen.getByTestId('gov-vote-detail-retry').click();
    expect(retry).toHaveBeenCalledOnce();
  });

  it('未知执行模式只读：不渲染额度、输入与投票按钮', () => {
    renderPanel(2);

    expect(screen.getByTestId('gov-vote-detail-executor-mode')).toHaveTextContent(
      copy.gov.executorMode.unsupportedReadOnly,
    );
    expect(screen.queryByTestId('gov-vote-detail-quick')).toBeNull();
    expect(screen.queryByTestId('gov-vote-detail-amount')).toBeNull();
    expect(screen.queryByTestId('gov-vote-detail-data')).toBeNull();
    expect(screen.queryByTestId('gov-vote-detail-submit')).toBeNull();
    expect(screen.queryByRole('button', { name: copy.gov.vote.detail.submit })).toBeNull();
  });

  it.each([
    {
      label: '额度仍在加载且本轮没有推举人',
      submitterId: undefined,
      quota: {
        ...QUOTA,
        status: 'loading',
        maxVoteAmount: undefined,
        usedVoteAmount: undefined,
        remaining: undefined,
      } satisfies VoteQuota,
    },
    {
      label: '本轮未推举',
      submitterId: 0n,
      quota: QUOTA,
    },
  ])('未知执行模式 $label 时仍只读，不渲染额度与推举状态', ({ submitterId, quota }) => {
    renderPanel(2, { submitterId, quota });

    expect(screen.getByTestId('gov-vote-detail-executor-mode')).toBeVisible();
    expect(screen.queryByTestId('gov-vote-detail-not-submitted')).toBeNull();
    expect(screen.queryByTestId('gov-vote-detail-quota')).toBeNull();
    expect(screen.queryByTestId('gov-vote-detail-exhausted')).toBeNull();
    expect(screen.queryByTestId('gov-vote-detail-quick')).toBeNull();
    expect(screen.queryByTestId('gov-vote-detail-submit')).toBeNull();
  });

  it('回调提案可以投票，并多一个可选的投票数据输入', () => {
    renderPanel(1);

    expect(screen.queryByTestId('gov-vote-detail-executor-mode')).toBeNull();
    expect(screen.getByTestId('gov-vote-detail-quick')).toBeVisible();
    expect(screen.getByTestId('gov-vote-detail-callback')).toHaveTextContent(
      copy.gov.vote.callbackVoteHint,
    );
    expect(screen.getByTestId('gov-vote-detail-data')).toBeVisible();
  });

  it('回调提案填了投票数据就随交易带上，留空则不传', () => {
    const { write } = renderPanel(1);

    fireEvent.change(screen.getByTestId('gov-vote-detail-amount'), { target: { value: '5' } });
    fireEvent.change(screen.getByTestId('gov-vote-detail-data'), { target: { value: '0xAB' } });
    fireEvent.click(screen.getByTestId('gov-vote-detail-submit'));

    expect(write.submit).toHaveBeenCalledWith(
      expect.objectContaining({ expectedRound: 3n, proposalIds: [42n], voteData: '0xAB' }),
    );
  });

  it('回调提案留空投票数据时按不传处理（合约允许空数组）', () => {
    const { write } = renderPanel(1);

    fireEvent.change(screen.getByTestId('gov-vote-detail-amount'), { target: { value: '5' } });
    fireEvent.click(screen.getByTestId('gov-vote-detail-submit'));

    const input = vi.mocked(write.submit).mock.calls[0]?.[0];
    expect(input?.expectedRound).toBe(3n);
    expect(input !== undefined && 'voteData' in input).toBe(false);
  });

  it('投票数据格式不对时本地拦住，不发交易', () => {
    const { write } = renderPanel(1);

    fireEvent.change(screen.getByTestId('gov-vote-detail-amount'), { target: { value: '5' } });
    fireEvent.change(screen.getByTestId('gov-vote-detail-data'), { target: { value: '0xabc' } });

    expect(screen.getByTestId('gov-vote-detail-data-error')).toHaveTextContent(
      copy.gov.vote.issueVoteDataInvalid,
    );
    expect(screen.getByTestId('gov-vote-detail-submit')).toBeDisabled();
    fireEvent.click(screen.getByTestId('gov-vote-detail-submit'));

    expect(write.submit).not.toHaveBeenCalled();
  });

  it('keeps cold-paused vote totals retryable in a readable Callback detail', () => {
    const retryVotes = vi.fn();
    render(
      <MemoryRouter>
        <VoteDetailPanel
          voteAddress={VOTE_ADDRESS}
          tokenAddress={TOKEN_ADDRESS}
          memberId={7n}
          symbol="LOVE20"
          expectedRound={3n}
          detail={{
            ...detail(1, undefined),
            total: undefined,
            roundTotalVotes: undefined,
            roundGovPower: undefined,
            minVoteRatio: undefined,
            votesStatus: 'paused',
            refetchVotes: retryVotes,
          }}
          quota={QUOTA}
          write={{
            stage: 'idle',
            error: null,
            watch: IDLE_WATCH,
            receipt: null,
            submit: vi.fn(),
            closeReceipt: vi.fn(),
          }}
          onRefetch={() => {}}
        />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('gov-vote-detail-body')).toHaveTextContent('测试正文');
    expect(screen.getByTestId('gov-vote-detail-votes-error')).toBeVisible();

    fireEvent.click(screen.getByTestId('gov-vote-detail-votes-retry'));
    expect(retryVotes).toHaveBeenCalledOnce();
  });
});

describe('VoteDetailPanel 执行器插件的投票附件能力（ADR-0016）', () => {
  const LP_EXECUTOR = configuredAddress('lpExecutor') ?? EXECUTOR;
  const GROUP_ACTION = configuredAddress('groupActionExecutor') ?? EXECUTOR;
  const GROUP_SERVICE = configuredAddress('groupServiceExecutor') ?? EXECUTOR;

  it('不接受附件的执行器收起填写框并说明原因（LP 行动）', () => {
    const { write } = renderPanel(1, { proposal: { executor: LP_EXECUTOR } });

    expect(screen.queryByTestId('gov-vote-detail-data')).toBeNull();
    expect(screen.queryByTestId('gov-vote-detail-payload')).toBeNull();
    expect(screen.getByTestId('gov-vote-detail-payload-none')).toHaveTextContent(
      copy.gov.executorPayload.voteNoneNote,
    );

    fireEvent.change(screen.getByTestId('gov-vote-detail-amount'), { target: { value: '5' } });
    fireEvent.click(screen.getByTestId('gov-vote-detail-submit'));
    expect(write.submit).toHaveBeenCalledWith(
      expect.objectContaining({ expectedRound: 3n, voteAmounts: [5n * 10n ** 18n] }),
    );
    const input = vi.mocked(write.submit).mock.calls[0]?.[0];
    expect(input !== undefined && 'voteData' in input).toBe(false);
  });

  it('链群服务同样不收附件', () => {
    renderPanel(1, { proposal: { executor: GROUP_SERVICE } });
    expect(screen.getByTestId('gov-vote-detail-payload-none')).toBeVisible();
    expect(screen.queryByTestId('gov-vote-detail-data')).toBeNull();
  });

  it('链群行动：验证人编号可选，留空就是不传', () => {
    const { write } = renderPanel(1, { proposal: { executor: GROUP_ACTION } });

    expect(screen.getByTestId('gov-vote-detail-payload')).toBeVisible();
    expect(screen.getByTestId('gov-vote-detail-payload-verifier-id')).toBeVisible();
    fireEvent.change(screen.getByTestId('gov-vote-detail-amount'), { target: { value: '5' } });
    fireEvent.click(screen.getByTestId('gov-vote-detail-submit'));

    const input = vi.mocked(write.submit).mock.calls[0]?.[0];
    expect(input !== undefined && 'voteData' in input).toBe(false);
  });

  it('链群行动：填了验证人编号就带 32 字节载荷', () => {
    const { write } = renderPanel(1, { proposal: { executor: GROUP_ACTION } });

    fireEvent.change(screen.getByTestId('gov-vote-detail-amount'), { target: { value: '5' } });
    fireEvent.change(screen.getByTestId('gov-vote-detail-payload-verifier-id'), {
      target: { value: '9' },
    });
    fireEvent.click(screen.getByTestId('gov-vote-detail-submit'));

    expect(write.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRound: 3n,
        voteData: encodeAbiParameters([{ type: 'uint256' }], [9n]),
      }),
    );
  });

  it('链群行动：验证人编号不是整数时字段报错、按钮禁用', () => {
    const { write } = renderPanel(1, { proposal: { executor: GROUP_ACTION } });

    fireEvent.change(screen.getByTestId('gov-vote-detail-amount'), { target: { value: '5' } });
    fireEvent.change(screen.getByTestId('gov-vote-detail-payload-verifier-id'), {
      target: { value: 'abc' },
    });

    expect(screen.getByTestId('gov-vote-detail-payload-verifier-id-error')).toHaveTextContent(
      copy.gov.executorPayload.issues.uint256Invalid,
    );
    expect(screen.getByTestId('gov-vote-detail-submit')).toBeDisabled();
    fireEvent.click(screen.getByTestId('gov-vote-detail-submit'));
    expect(write.submit).not.toHaveBeenCalled();
  });
});
