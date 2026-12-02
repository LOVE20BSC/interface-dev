import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { HexAddress } from '@/config/networks';
import type { SubmitContext } from '@/entities/gov-core/model/use-submit-context';
import { copy } from '@/shared/config/copy-pages';
import type { TxWatch } from '@/shared/model/use-tx-watch';
import type { SubmitWrite } from '../model/use-submit-write';
import { SubmitPanel } from './submit-panel';

const TOKEN: HexAddress = '0x0000000000000000000000000000000000000001';
const SUBMIT: HexAddress = '0x0000000000000000000000000000000000000002';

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
  round: { number: 1n, blockNumber: 10n },
  canSubmit: true,
  submitMinRatio: 5n * 10n ** 15n,
  totalGovPower: 100n,
  myGovPower: 100n,
  requiredGovPower: 1n,
  limits: {
    maxTitleLength: 1024n,
    maxDetailsLength: 1024n,
    maxCreationDataBytes: 16384n,
  },
  submittedProposalThisRound: 0n,
  refetch: () => {},
};

function write(): SubmitWrite {
  return {
    stage: 'idle',
    error: null,
    watch: IDLE_WATCH,
    receipt: null,
    submit: vi.fn(),
    closeReceipt: vi.fn(),
  };
}

describe('SubmitPanel proposal executor copy', () => {
  it('显示授权铸造地址，并说明接收方在铸造时另行指定', () => {
    render(
      <MemoryRouter>
        <SubmitPanel
          submitAddress={SUBMIT}
          symbol="LOVE20"
          tokenAddress={TOKEN}
          memberId={1n}
          context={CONTEXT}
          submittedTitle={undefined}
          write={write()}
          onRefetch={() => {}}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText(copy.gov.submit.executorHint)).toBeVisible();
    expect(copy.gov.submit.executorHint).toContain('授权铸造地址');
    expect(copy.gov.submit.executorHint).toContain('接收方在铸造时另行指定');
    expect(copy.gov.submit.executorHint).not.toContain('提案奖励');
  });
});
