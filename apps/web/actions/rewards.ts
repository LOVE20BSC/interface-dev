import { encodeFunctionData, isAddressEqual, parseEventLogs, type Abi, type Address } from 'viem';
import GroupActionExecutor from '../../../networks/abis/GroupActionExecutor.json';
import LpExecutor from '../../../networks/abis/LpExecutor.json';
import GroupServiceExecutor from '../../../networks/abis/GroupServiceExecutor.json';
import type { FeatureProps } from '../feature';
import type { Snapshot } from '../overview/read';
import { actionReader } from './read';

const executors = {
  group: 'GroupActionExecutor',
  lp: 'LpExecutor',
  service: 'GroupServiceExecutor',
} as const;
const abis = { GroupActionExecutor, LpExecutor, GroupServiceExecutor };
export type RewardKind = keyof typeof executors;
export interface MemberReward {
  token: Address;
  memberId: bigint;
  kind: RewardKind;
  round: bigint;
  id: bigint;
  pending: bigint;
  minted: bigint;
  status: number;
}

export async function readMemberReward(
  ctx: Snapshot,
  kind: RewardKind,
  round: bigint,
  id: bigint,
): Promise<MemberReward> {
  const { token, memberId } = ctx;
  const [pending, minted, status] = await actionReader(ctx)<[bigint, bigint, number]>(
    executors[kind],
    'memberReward',
    [token, round, id, memberId],
  );
  return { kind, round, id, token, memberId, pending, minted, status };
}

export async function mintMemberReward(ctx: FeatureProps, input: MemberReward) {
  const { kind, round, id, token, memberId, pending, minted, status } = input;
  if (status !== 1 || !memberId || ctx.memberId !== memberId || !isAddressEqual(ctx.token, token))
    throw Error('changed');
  const contract = executors[kind];
  const address = ctx.addresses[contract];
  const abi = abis[contract] as Abi;
  const args = [token, round, id, memberId];
  const data = encodeFunctionData({ abi, functionName: 'mintMemberReward', args });
  const hash = await ctx.send({
    address,
    memberId,
    data,
    async check(call) {
      if (
        call.data !== data ||
        call.value ||
        call.memberId !== memberId ||
        !isAddressEqual(call.address, address)
      )
        throw Error('changed');
      const latest = { ...ctx, blockNumber: await ctx.client.getBlockNumber({ cacheTime: 0 }) };
      const [reward, [executor, mode]] = await Promise.all([
        readMemberReward(latest, kind, round, id),
        actionReader(latest)<[Address, number]>('Submit', 'proposalExecutor', [token, id]),
      ]);
      if (
        mode !== 1 ||
        !isAddressEqual(address, executor) ||
        reward.status !== 1 ||
        reward.pending !== pending ||
        reward.minted !== minted
      )
        throw Error('changed');
    },
  });
  const receipt = await ctx.client.getTransactionReceipt({ hash });
  const events = parseEventLogs({
    abi,
    eventName: 'MemberRewardMinted',
    logs: receipt.logs.filter((log) => isAddressEqual(log.address, address)),
  });
  const matched = events.some((event) => {
    const fields = event.args as unknown as {
      tokenAddress: Address;
      memberId: bigint;
      actionId: bigint;
      round: bigint;
      mintAmount: bigint;
    };
    return (
      fields.actionId === id &&
      fields.round === round &&
      fields.memberId === memberId &&
      isAddressEqual(fields.tokenAddress, token) &&
      fields.mintAmount === pending
    );
  });
  return { hash, matched, blockNumber: receipt.blockNumber };
}
