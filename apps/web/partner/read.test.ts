import { describe, expect, it, vi } from 'vitest';
import type { Address, PublicClient } from 'viem';
import { money } from './format';
import {
  readRound,
  readGroup,
  readContributions,
  readService,
  readReward,
  type ChainContext,
  type Service,
} from './read';

const source: Address = '0x0000000000000000000000000000000000000001';
const other: Address = '0x0000000000000000000000000000000000000002';
const service: Service = { serviceTokenAddress: source, serviceActionId: 6n, rewardAmount: 0n };
const foreign = { ...service, serviceTokenAddress: other, rewardAmount: 1000000n };
const empty = [[], 0n];

interface Request {
  address: Address;
  functionName: string;
  args: unknown[];
  blockNumber: bigint;
}

function context(replies: Record<string, (request: Request) => unknown>) {
  const getLogs = vi.fn();
  const readContract = vi.fn(async (request: Request) => {
    const handler = replies[request.functionName];
    if (handler) return handler(request);
    if (request.functionName === 'currentPhase') return 12n;
    if (
      request.functionName === 'actionIdsByGroupId' ||
      request.functionName === 'actionIdsWithPartners'
    )
      return empty;
    throw Error('Unexpected read ' + request.functionName);
  });
  const ctx: ChainContext = {
    addresses: { GroupServiceExecutor: other },
    client: { readContract, getLogs } as unknown as PublicClient,
    memberId: 4n,
    blockNumber: 10000n,
    token: source,
  };
  return { ctx, getLogs, readContract };
}

describe('partner discovery and currency', () => {
  it('checks both contribution denominators across pages, including unrelated actions', async () => {
    const { ctx } = context({
      actionIdsWithGeneratedActionReward: ({ args }) => [args[2] === 0n ? [1n, 2n] : [3n], 3n],
      proposalInfosByProposalIds: ({ args }) =>
        (args[1] as bigint[]).map((id) => ({ head: { id }, body: { title: 'Action ' + id } })),
      generatedActionReward: ({ args }) => (args[2] as bigint) * 10n,
      generatedActionRewardByGroupId: ({ args }) => (args[2] === 2n ? 0n : 5n),
    });
    expect(await readContributions(ctx, 9n, 1n)).toEqual({
      totalWeight: 60n,
      groupWeight: 10n,
      rows: [
        { actionId: 1n, title: 'Action 1', reward: 10n, groupReward: 5n },
        { actionId: 2n, title: 'Action 2', reward: 20n, groupReward: 0n },
        { actionId: 3n, title: 'Action 3', reward: 30n, groupReward: 5n },
      ],
    });
  });
  it('uses a single historical index for both currencies and keeps only positive assignments', async () => {
    const { ctx, getLogs, readContract } = context({
      votedServiceActionInfosByActionTokenAddress: ({ args }) => [
        args[2] === 0n ? [service] : [foreign],
        2n,
      ],
      groupIdsWithPartnerRewardByPartnerId: () => [[8n], 1n],
      actionIdsWithPartnerRewardByGroupIdByPartnerId: () => [[7n, 8n], 2n],
      partners: ({ args }) => (args[2] === 7n ? [[4n], [1n]] : [[9n], [1n]]),
      proposalInfosByProposalIds: ({ args }) => [
        { head: { id: (args[1] as bigint[])[0] }, body: { title: 'Same title' } },
      ],
      memberName: () => 'Group',
      symbol: ({ address }) => (address === other ? 'READ20' : 'LOVE20'),
      decimals: ({ address }) => (address === other ? 6 : 18),
      partnerRewardBySourceActionIdByGroupId: ({ args }) =>
        args[0] === other ? [123456n, true] : [0n, false],
    });
    const data = await readRound(ctx, 9n);
    expect(data.services).toEqual([service, foreign]);
    expect(data.groups).toEqual([{ groupId: 8n, actionIds: [7n, 8n] }]);
    const group = await readGroup(ctx, 9n, data.groups![0]);
    expect(group.actions.map((config) => config.actionId)).toEqual([7n]);
    const amounts = await Promise.all(
      data.services!.map(async (item) => {
        const reward = await readReward(ctx, group.actions[0], item);
        return [money(reward.amount, await readService(ctx, item)), reward.minted];
      }),
    );
    expect(amounts).toEqual([
      ['0 LOVE20', false],
      ['0.123456 READ20', true],
    ]);
    const reads = readContract.mock.calls.map(([request]) => request);
    expect(reads.every((read) => read.blockNumber === ctx.blockNumber)).toBe(true);
    expect(
      reads.filter((read) => read.functionName === 'groupIdsWithPartnerRewardByPartnerId'),
    ).toHaveLength(1);
    expect(getLogs).not.toHaveBeenCalled();
  });

  it('uses the end of verification for historical configurations without voted services', async () => {
    const { ctx, getLogs } = context({
      votedServiceActionInfosByActionTokenAddress: () => empty,
      phaseInfo: ({ args }) => [(args[0] as bigint) * 500n, 500n],
      currentVerifyRound: () => 4n,
      groupIdsByPartnerId: ({ blockNumber }) => (blockNumber === 3499n ? [[8n], 1n] : empty),
      actionIdsByGroupIdByPartnerId: () => [[1n], 1n],
    });
    expect((await readRound(ctx, 4n)).groups).toEqual([{ groupId: 8n, actionIds: [1n] }]);
    expect(getLogs).not.toHaveBeenCalled();
  });

  it('replays event pages in chain order, including inherited, replaced and cleared shares', async () => {
    const { ctx, getLogs } = context({
      votedServiceActionInfosByActionTokenAddress: () => empty,
      phaseInfo: ({ args }) => [(args[0] as bigint) * 500n, 500n],
      currentVerifyRound: () => {
        throw Error('No archive');
      },
    });
    const change = (actionId: bigint, partnerIds: bigint[], round: bigint, logIndex: number) => ({
      blockNumber: (round + 2n) * 500n,
      logIndex,
      args: { round, groupId: 2n, sourceActionId: actionId, partnerIds },
    });
    getLogs
      .mockResolvedValueOnce([
        change(1n, [4n], 1n, 1),
        change(2n, [4n], 2n, 1),
        change(3n, [4n], 3n, 1),
      ])
      .mockResolvedValueOnce([
        change(3n, [], 6n, 2),
        change(3n, [4n], 6n, 1),
        change(2n, [5n], 5n, 1),
      ]);
    expect((await readRound(ctx, 6n)).groups).toEqual([{ groupId: 2n, actionIds: [1n] }]);
    expect(getLogs.mock.calls.map(([request]) => [request.fromBlock, request.toBlock])).toEqual([
      [1500n, 3499n],
      [3500n, 4499n],
    ]);
  });

  it('keeps the current configuration visible on a service discovery failure', async () => {
    const { ctx } = context({
      votedServiceActionInfosByActionTokenAddress: () => {
        throw Error('No service page');
      },
      groupIdsByPartnerId: () => [[2n], 1n],
      actionIdsByGroupIdByPartnerId: () => [[1n], 1n],
    });
    const result = await readRound(ctx, 0n);
    expect(result.round).toBe(10n);
    expect(result.groups).toEqual([{ groupId: 2n, actionIds: [1n] }]);
    expect(result.services).toBeNull();
  });
});
