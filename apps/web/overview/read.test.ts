import { describe, expect, it, vi } from 'vitest';
import type { Address, PublicClient } from 'viem';
import {
  readChats,
  readElection,
  readList,
  readMessages,
  readParticipation,
  samePhase,
  type Snapshot,
} from './read';

const addresses = {
  GroupJoin: '0x0000000000000000000000000000000000000001',
  GroupActionExecutor: '0x0000000000000000000000000000000000000002',
  GroupServiceExecutor: '0x0000000000000000000000000000000000000003',
  LpExecutor: '0x0000000000000000000000000000000000000004',
} as const;

type Request = { functionName: string; args: unknown[]; blockNumber: bigint; address: Address };

function context(replies: Record<string, (request: Request) => unknown> = {}) {
  const handlers: typeof replies = {
    currentPhase: () => 12n,
    phaseInfo: () => [12400n, 120n],
    totalVoteAmount: () => 100n,
    voteAmountByProposalId: ({ args }) => (args[2] === 3n ? 0n : 15n),
    voteAmountsByMemberIdByProposalIds: ({ args }) => (args[3] as bigint[]).map(() => 12n),
    currentActionIdsByMemberId: ({ address }) =>
      address === addresses.GroupJoin ? [[3n], 1n] : [[], 0n],
    proposalInfosByProposalIds: ({ args }) =>
      (args[1] as bigint[]).map((id) => ({
        head: { id, author: 1n },
        body: {
          title: '原文 ' + id,
          details: '详情',
          executorMode: id === 1n ? 0 : 1,
          executor:
            id === 4n
              ? addresses.LpExecutor
              : id === 2n
                ? addresses.GroupServiceExecutor
                : addresses.GroupActionExecutor,
        },
      })),
    memberName: ({ args }) => 'member-' + args[0],
    ...replies,
  };
  const readContract = vi.fn(async (request: Request) => {
    const respond = handlers[request.functionName];
    if (!respond) throw Error('Unexpected read ' + request.functionName);
    return respond(request);
  });
  const ctx: Snapshot = {
    client: { readContract } as unknown as PublicClient,
    addresses,
    token: '0x0000000000000000000000000000000000000005',
    memberId: 5n,
    blockNumber: 12345n,
  };
  return { ctx, readContract };
}

describe('snapshot overview', () => {
  it('uses the next phase boundary at the list snapshot for voting and joining, even with no rows', async () => {
    const { ctx, readContract } = context({
      submitInfos: () => [[], 0n],
      votedProposalIds: () => [[], 0n],
      phaseInfo: ({ args, blockNumber }) => {
        expect(args).toEqual([13n]);
        expect(blockNumber).toBe(12345n);
        return [12400n, 120n];
      },
    });
    expect(await readList(ctx, 'actions')).toMatchObject({
      round: 11n,
      remaining: 55n,
      blockNumber: 12345n,
      rows: [],
    });
    expect(await readList(ctx, 'governance')).toMatchObject({
      round: 12n,
      remaining: 55n,
      blockNumber: 12345n,
      rows: [],
    });
    expect(
      readContract.mock.calls.filter(([request]) => request.functionName === 'phaseInfo'),
    ).toHaveLength(2);
  });

  it('uses the supplied clock without reading the boundary again, preserving zero', async () => {
    const { ctx, readContract } = context({ votedProposalIds: () => [[], 0n] });
    expect(await readList({ ...ctx, remaining: 0n }, 'actions')).toMatchObject({ remaining: 0n });
    expect(readContract.mock.calls.some(([request]) => request.functionName === 'phaseInfo')).toBe(
      false,
    );
  });

  it('retains the previous snapshot only within the active phase and on forward updates', async () => {
    const { ctx } = context({ votedProposalIds: () => [[], 0n] });
    const list = await readList(ctx, 'actions');
    expect(samePhase(list, { ...ctx, blockNumber: 12399n, remaining: 1n })).toBe(true);
    expect(samePhase(list, { ...ctx, blockNumber: 12400n })).toBe(false);
    expect(samePhase(list, { ...ctx, blockNumber: 12399n, remaining: 120n })).toBe(false);
    expect(samePhase(list, { ...ctx, blockNumber: 12344n })).toBe(false);
  });
  it('pages the voting round and classifies callbacks by deployed executor, preserving proposal text', async () => {
    const { ctx, readContract } = context({
      submitInfos: ({ args }) => {
        expect(args[1]).toBe(12n);
        return [
          (args[2] === 0n ? [1n, 2n] : [3n, 4n]).map((proposalId) => ({
            proposalId,
            submitterId: 9n,
          })),
          4n,
        ];
      },
    });
    const { rows, round, joinRound } = await readList(ctx, 'governance');
    expect([round, joinRound]).toEqual([12n, 11n]);
    expect(rows.map((row) => row.kind)).toEqual(['lp', 'group', 'service', 'other']);
    expect(rows[1]).toMatchObject({
      body: { title: '原文 3' },
      votes: 0n,
      submitter: 9n,
      joined: true,
    });
    expect(
      readContract.mock.calls.every(([request]) => request.blockNumber === ctx.blockNumber),
    ).toBe(true);
  });

  it('keeps an older position on the personal list without a new vote, and reads the join currency', async () => {
    const { ctx, readContract } = context({
      votedProposalIds: ({ args }) => {
        expect(args[1]).toBe(11n);
        return [[2n], 1n];
      },
      joinInfo: ({ args }) => {
        expect(args).toEqual([ctx.token, 11n, 3n, ctx.memberId]);
        return {
          groupId: 10n,
          joinedRound: 2n,
          providerId: 7n,
          ownAmount: 20n,
          providerAmount: 80n,
        };
      },
      joinTokenAddress: () => addresses.GroupJoin,
      symbol: ({ address }) => {
        expect(address).toBe(addresses.GroupJoin);
        return 'TOK';
      },
      decimals: () => 6,
      verificationInfosByRound: () => [['记录'], ['成员原文']],
    });
    const actions = await readList(ctx, 'actions');
    const joined = await readList(ctx, 'joined');
    expect(actions.rows.map((row) => row.kind)).toEqual(['service']);
    expect(joined.rows.map((row) => row.head.id)).toEqual([3n]);
    expect(await readParticipation(ctx, joined.rows[0], joined.joinRound)).toMatchObject({
      total: 100n,
      decimals: 6,
      fields: [['记录'], ['成员原文']],
    });
    expect(
      readContract.mock.calls.every(([request]) => request.blockNumber === ctx.blockNumber),
    ).toBe(true);
  });

  it('reads all personal verifier choices independently of the current leader', async () => {
    const { ctx } = context({
      submitInfos: () => [[{ proposalId: 3n, submitterId: 7n }], 1n],
      verifierElectionByRound: () => [6n, 30n, 1],
      votedVerifierIdsByRound: () => [[6n, 7n, 8n], 3n],
      voterIdsByVerifierId: ({ args }) => {
        if (args[3] === 6n) return [[9n], [30n], 1n];
        if (args[4] === 0n) return [[1n], [2n], 2n];
        return [[5n], [args[3] === 7n ? 7n : 5n], 2n];
      },
    });
    const { rows, round } = await readList(ctx, 'governance');
    expect(await readElection(ctx, rows[0], round)).toMatchObject({
      id: 6n,
      choices: [
        { id: 7n, votes: 7n },
        { id: 8n, votes: 5n },
      ],
    });
  });

  it('distinguishes a not-yet-started round from an unavailable index', async () => {
    const early = context({ currentPhase: () => 1n });
    expect(await readList(early.ctx, 'actions')).toMatchObject({ round: 0n, rows: [] });
    expect(early.readContract).toHaveBeenCalledOnce();
    const broken = context({ votedProposalIds: () => [[], 3n] });
    await expect(readList(broken.ctx, 'actions')).rejects.toThrow('Incomplete index');
  });

  it('requests reverse chat pages and resolves each sender at the same height', async () => {
    const { ctx, readContract } = context({
      groupIds: ({ args }) => {
        expect(args).toEqual([0n, 12n, true]);
        return [[1n], 1n];
      },
      chatInfosByGroupIds: () => [{ groupId: 1n, postingAllowed: false }],
      messages: ({ args }) => {
        expect(args).toEqual([1n, 20n, 20n, true]);
        return [[{ messageId: 1n, senderId: 3n, content: '消息' }], 21n];
      },
    });
    const chats = await readChats(ctx, 0n);
    expect(chats.items[0]).toMatchObject({ name: 'member-1', postingAllowed: false });
    const messages = await readMessages(ctx, chats.items[0].groupId, 20n);
    expect(messages.items[0]).toMatchObject({ sender: 'member-3', content: '消息' });
    expect(
      readContract.mock.calls.every(([request]) => request.blockNumber === ctx.blockNumber),
    ).toBe(true);
  });
});
