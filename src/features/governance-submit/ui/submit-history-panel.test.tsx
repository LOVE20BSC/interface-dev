import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { configuredAddress, type HexAddress } from '@/config/networks';
import type { ProposalHistory } from '@/entities/gov-core/model/use-proposal-history';
import type { SubmitContext } from '@/entities/gov-core/model/use-submit-context';
import { copy } from '@/shared/config/copy-pages';
import type { TxWatch } from '@/shared/model/use-tx-watch';
import type { SubmitExistingWrite } from '../model/use-submit-existing';
import { SubmitHistoryPanel } from './submit-history-panel';

const SUBMIT_ADDRESS: HexAddress = '0x0000000000000000000000000000000000000001';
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

const CONTEXT: SubmitContext = {
  status: 'ready',
  round: { number: 3n, blockNumber: 100n },
  canSubmit: true,
  submitMinRatio: 5_000_000_000_000_000n,
  totalGovPower: 1_000n,
  myGovPower: 100n,
  requiredGovPower: 50n,
  limits: {
    maxTitleLength: 256n,
    maxDetailsLength: 4_096n,
    maxCreationDataBytes: 16_384n,
  },
  submittedProposalThisRound: 0n,
  refetch: () => {},
};

function history(executorMode: number, executor: string = EXECUTOR): ProposalHistory {
  return {
    status: 'ready',
    items: [
      {
        proposalId: 42n,
        authorId: 7n,
        title: '测试提案',
        details: '测试正文',
        executor: executor as HexAddress,
        executorMode,
        submittedThisRound: false,
      },
    ],
    total: 1n,
    refetch: () => {},
  };
}

function renderPanel(
  executorMode: number,
  executor?: string,
): {
  readonly write: SubmitExistingWrite;
  readonly updateContext: (context: SubmitContext) => void;
} {
  const write: SubmitExistingWrite = {
    stage: 'idle',
    error: null,
    watch: IDLE_WATCH,
    receipt: null,
    submit: vi.fn(),
    closeReceipt: vi.fn(),
  };
  const panel = (context: SubmitContext) => (
    <MemoryRouter>
      <SubmitHistoryPanel
        submitAddress={SUBMIT_ADDRESS}
        symbol="LOVE20"
        tokenAddress={TOKEN_ADDRESS}
        memberId={7n}
        context={context}
        page={1}
        totalPages={1}
        history={history(executorMode, executor)}
        write={write}
        onRefetch={() => {}}
        onPageChange={() => {}}
      />
    </MemoryRouter>
  );
  const { rerender } = render(panel(CONTEXT));
  return { write, updateContext: (context) => rerender(panel(context)) };
}

describe('SubmitHistoryPanel · 已知执行器的推举回调不读数据', () => {
  it('回调提案的执行地址是已知执行器时，不开抽屉直接推举，推举数据固定 0x', () => {
    const lpExecutor = configuredAddress('lpExecutor') ?? EXECUTOR;
    const { write } = renderPanel(1, lpExecutor);

    fireEvent.click(screen.getByTestId('gov-submit-history-action-42'));

    expect(screen.queryByTestId('gov-submit-history-callback')).toBeNull();
    expect(write.submit).toHaveBeenCalledWith(
      expect.objectContaining({ expectedRound: 3n, proposalId: 42n, submitData: '0x' }),
    );
  });
});

describe('SubmitHistoryPanel executor modes', () => {
  it('closes a pending callback on a round change and blocks submission without a round', () => {
    const { write, updateContext } = renderPanel(1);
    fireEvent.click(screen.getByTestId('gov-submit-history-action-42'));
    expect(screen.getByTestId('gov-submit-history-callback-confirm')).toBeEnabled();
    updateContext({ ...CONTEXT, round: { number: 4n, blockNumber: 200n } });
    expect(screen.queryByTestId('gov-submit-history-callback-confirm')).toBeNull();
    updateContext({ ...CONTEXT, round: undefined });
    expect(screen.getByTestId('gov-submit-history-action-42')).toBeDisabled();
    expect(write.submit).not.toHaveBeenCalled();
  });

  it('未知执行模式只读且不渲染推举按钮', () => {
    renderPanel(2);

    const row = screen.getByTestId('gov-submit-history-row-42');
    expect(within(row).queryByRole('button')).toBeNull();
    expect(screen.getByTestId('gov-submit-history-action-42')).toHaveTextContent(
      copy.gov.executorMode.unsupportedReadOnly,
    );
  });

  it('不回调提案一键推举，载荷固定 0x', () => {
    const { write } = renderPanel(0);

    fireEvent.click(screen.getByTestId('gov-submit-history-action-42'));

    expect(write.submit).toHaveBeenCalledWith(
      expect.objectContaining({ expectedRound: 3n, proposalId: 42n, submitData: '0x' }),
    );
  });

  it('回调提案先开抽屉填推举数据，填完才发交易', () => {
    const { write } = renderPanel(1);

    fireEvent.click(screen.getByTestId('gov-submit-history-action-42'));
    expect(write.submit).not.toHaveBeenCalled();
    expect(screen.getByTestId('gov-submit-history-callback')).toHaveTextContent(
      copy.gov.submit.historyCallbackSheetBody('42', '测试提案'),
    );

    fireEvent.change(screen.getByTestId('gov-submit-history-data'), {
      target: { value: '0xAB' },
    });
    fireEvent.click(screen.getByTestId('gov-submit-history-callback-confirm'));

    expect(write.submit).toHaveBeenCalledWith(
      expect.objectContaining({ expectedRound: 3n, proposalId: 42n, submitData: '0xAB' }),
    );
  });

  it('回调提案的推举数据格式不对时本地拦住，不发交易', () => {
    const { write } = renderPanel(1);

    fireEvent.click(screen.getByTestId('gov-submit-history-action-42'));
    fireEvent.change(screen.getByTestId('gov-submit-history-data'), {
      target: { value: '0xabc' },
    });
    fireEvent.click(screen.getByTestId('gov-submit-history-callback-confirm'));

    expect(write.submit).not.toHaveBeenCalled();
    expect(screen.getByTestId('gov-submit-history-data-error')).toHaveTextContent(
      copy.gov.submit.issueSubmitDataInvalid,
    );
  });

  it('回调提案留空推举数据时按 0x 提交', () => {
    const { write } = renderPanel(1);

    fireEvent.click(screen.getByTestId('gov-submit-history-action-42'));
    fireEvent.click(screen.getByTestId('gov-submit-history-callback-confirm'));

    expect(write.submit).toHaveBeenCalledWith(
      expect.objectContaining({ expectedRound: 3n, proposalId: 42n, submitData: '0x' }),
    );
  });
});
