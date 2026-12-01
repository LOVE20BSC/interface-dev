import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { HexAddress } from '@/config/networks';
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

function history(executorMode: number): ProposalHistory {
  return {
    status: 'ready',
    items: [
      {
        proposalId: 42n,
        authorId: 7n,
        title: '测试提案',
        details: '测试正文',
        executor: EXECUTOR,
        executorMode,
        submittedThisRound: false,
      },
    ],
    total: 1n,
    refetch: () => {},
  };
}

function renderPanel(executorMode: number): void {
  const write: SubmitExistingWrite = {
    stage: 'idle',
    error: null,
    watch: IDLE_WATCH,
    receipt: null,
    submit: vi.fn(),
    closeReceipt: vi.fn(),
  };
  render(
    <MemoryRouter>
      <SubmitHistoryPanel
        submitAddress={SUBMIT_ADDRESS}
        symbol="LOVE20"
        tokenAddress={TOKEN_ADDRESS}
        memberId={7n}
        context={CONTEXT}
        page={1}
        totalPages={1}
        history={history(executorMode)}
        write={write}
        onRefetch={() => {}}
        onPageChange={() => {}}
      />
    </MemoryRouter>,
  );
}

describe('SubmitHistoryPanel executor modes', () => {
  it.each([
    { executorMode: 1, message: copy.gov.submit.historyCallbackReadOnly },
    { executorMode: 2, message: copy.gov.executorMode.unsupportedReadOnly },
  ])('执行模式 $executorMode 只读且不渲染推举按钮', ({ executorMode, message }) => {
    renderPanel(executorMode);

    const row = screen.getByTestId('gov-submit-history-row-42');
    expect(within(row).queryByRole('button')).toBeNull();
    expect(screen.getByTestId('gov-submit-history-action-42')).toHaveTextContent(message);
  });
});
