import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { configuredAddress, type HexAddress } from '@/config/networks';
import type { ProposalVotesRead } from '@/entities/gov-core/model/use-proposal-votes';
import type { RoundProposal } from '@/entities/gov-core/model/use-round-proposals';
import { copy } from '@/shared/config/copy-pages';
import { RoundProposalList } from './round-proposal-list';

const EXECUTOR: HexAddress = '0x0000000000000000000000000000000000000001';
const VOTES: ProposalVotesRead = {
  status: 'ready',
  byId: new Map([
    [1n, { mine: 1n, total: 2n }],
    [2n, { mine: 0n, total: 3n }],
    [3n, { mine: 0n, total: 4n }],
  ]),
  refetch: () => {},
};

const PROPOSALS: readonly RoundProposal[] = [
  {
    proposalId: 1n,
    authorId: 7n,
    title: '普通提案',
    details: '正文',
    executor: EXECUTOR,
    executorMode: 0,
  },
  {
    proposalId: 2n,
    authorId: 8n,
    title: '回调提案',
    details: '正文',
    executor: EXECUTOR,
    executorMode: 1,
  },
  {
    proposalId: 3n,
    authorId: 9n,
    title: '未知模式提案',
    details: '正文',
    executor: EXECUTOR,
    executorMode: 2,
  },
];

describe('RoundProposalList', () => {
  it('NoCallback 与 Callback 都能进投票，未知模式只保留只读详情', () => {
    render(
      <MemoryRouter>
        <RoundProposalList
          proposals={PROPOSALS}
          votes={VOTES}
          symbol="LOVE20"
          roundLabel="治理第 1 轮"
        />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('gov-vote-open-1')).toHaveTextContent(copy.gov.vote.openProposal);
    expect(screen.getByTestId('gov-vote-open-2')).toHaveTextContent(copy.gov.vote.openProposal);
    expect(screen.getByTestId('gov-vote-open-2')).toHaveAttribute('href', '/vote/2?symbol=LOVE20');
    expect(screen.getByTestId('gov-vote-proposal-executor-2')).toHaveTextContent(
      copy.gov.vote.callbackVoteHint,
    );
    expect(screen.queryByTestId('gov-vote-view-2')).toBeNull();

    expect(screen.getByTestId('gov-vote-view-3')).toHaveTextContent(copy.gov.vote.viewProposal);
    expect(screen.getByTestId('gov-vote-view-3')).toHaveAttribute('href', '/vote/3?symbol=LOVE20');
    expect(screen.getByTestId('gov-vote-proposal-executor-3')).toHaveTextContent(
      copy.gov.executorMode.unsupportedReadOnly,
    );
    expect(screen.queryByTestId('gov-vote-open-3')).toBeNull();
  });

  it('已知执行器不收投票附件时，列表说明与详情页口径一致', () => {
    const lpExecutor = configuredAddress('lpExecutor') ?? EXECUTOR;
    const groupAction = configuredAddress('groupActionExecutor') ?? EXECUTOR;
    render(
      <MemoryRouter>
        <RoundProposalList
          proposals={[
            { ...PROPOSALS[1]!, proposalId: 4n, executor: lpExecutor, executorMode: 1 },
            { ...PROPOSALS[1]!, proposalId: 5n, executor: groupAction, executorMode: 1 },
          ]}
          votes={{ status: 'ready', byId: new Map(), refetch: () => {} }}
          symbol="LOVE20"
          roundLabel="治理第 1 轮"
        />
      </MemoryRouter>,
    );

    // LpExecutor 不收附件：列表不能再写「可以附上投票数据」，否则和详情页说反。
    expect(screen.getByTestId('gov-vote-proposal-executor-4')).toHaveTextContent(
      copy.gov.vote.callbackVoteHintNoData,
    );
    // 链群行动可以附（验证人编号），保留原句。
    expect(screen.getByTestId('gov-vote-proposal-executor-5')).toHaveTextContent(
      copy.gov.vote.callbackVoteHint,
    );
  });

  it('renders cold-paused proposal votes as unknown with one guarded retry', () => {
    const refetch = vi.fn();
    render(
      <MemoryRouter>
        <RoundProposalList
          proposals={PROPOSALS}
          votes={{
            status: 'paused',
            byId: new Map(),
            refetch,
          }}
          symbol="LOVE20"
          roundLabel="治理第 1 轮"
        />
      </MemoryRouter>,
    );

    const error = screen.getByTestId('gov-vote-proposal-votes-error');
    expect(error).toHaveTextContent(copy.gov.vote.proposalVotesReadFailed);
    expect(screen.getByTestId('gov-vote-proposal-total-1')).toHaveTextContent(copy.common.unknown);

    fireEvent.click(screen.getByTestId('gov-vote-proposal-votes-retry'));
    expect(refetch).toHaveBeenCalledOnce();
  });
});
