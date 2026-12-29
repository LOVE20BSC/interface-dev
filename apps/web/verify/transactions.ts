import {
  encodeFunctionData,
  isAddressEqual,
  parseEventLogs,
  type Abi,
  type Address,
  type Hex,
} from 'viem';
import GroupActionExecutor from '../../../networks/abis/GroupActionExecutor.json';
import { contractRevert } from '../../../packages/chain/revert';
import { canSubmit, pendingDuty } from '../../../packages/protocol/verify';
import type { FeatureProps } from '../feature';
import { reader } from '../overview/read';
import { progress, type Group } from './read';

const abi = GroupActionExecutor as Abi;
const executor = 'GroupActionExecutor';
export interface Submission {
  id: bigint;
  round: bigint;
  group: Group;
  members: bigint[];
  scores: bigint[];
}

export function scoreFailure(error: unknown) {
  const revert = contractRevert(error, abi);
  if (revert?.errorName === 'RoundNotCurrent') return { code: 'roundChanged' };
  const code = error instanceof Error ? error.message : '';
  return { code: code === 'failed' ? 'failedTx' : code, reason: revert?.reason };
}

export async function sendScores(ctx: FeatureProps, batch: Submission) {
  const { token, memberId, client } = ctx;
  const { id, round, group, members, scores } = batch;
  if (!memberId || members.length !== scores.length || !canSubmit(group, scores))
    throw Error('changed');
  const address = ctx.addresses.GroupActionExecutor;
  const data = encodeFunctionData({
    abi,
    functionName: 'submitOriginScores',
    args: [token, id, memberId, group.id, group.verified, scores, round],
  });
  return ctx.send({
    address,
    data,
    memberId,
    async check(call) {
      if (
        !isAddressEqual(address, call.address) ||
        data !== call.data ||
        memberId !== call.memberId ||
        call.value
      )
        throw Error('changed');
      const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
      const latest = { ...ctx, blockNumber };
      const read = reader(latest);
      const key = [token, round, id];
      const [current, [deadline], [winner, , status], now, [ids, count]] = await Promise.all([
        read<bigint>(executor, 'currentVerifyRound'),
        read<[bigint, bigint]>('Phase', 'phaseInfo', [round + 3n]),
        read<[bigint, bigint, number]>(executor, 'verifierElectionByRound', key),
        progress(latest, id, round, group.id),
        read<[bigint[], bigint]>('GroupJoin', 'memberIdsByGroupId', [
          ...key,
          group.id,
          group.verified,
          BigInt(scores.length),
          false,
        ]),
      ]);
      // Avoid asking for a signature when the earliest inclusion block is already too late.
      if (current !== round || blockNumber + 1n >= deadline) throw Error('roundChanged');
      if (
        !pendingDuty(current, round, winner, status, memberId) ||
        group.verified !== now.verified ||
        count !== group.count ||
        !canSubmit(now, scores) ||
        ids.length !== members.length ||
        ids.some((item, index) => item !== members[index])
      )
        throw Error('changed');
    },
  });
}

export async function confirmScores(ctx: FeatureProps, batch: Submission, hash: Hex) {
  const receipt = await ctx.client.getTransactionReceipt({ hash });
  const { id, round, group, scores, members } = batch;
  const logs = receipt.logs.filter((log) =>
    isAddressEqual(log.address, ctx.addresses.GroupActionExecutor),
  );
  const [event] = parseEventLogs({ abi, logs, eventName: 'OriginScoresSubmitted', strict: true });
  const args = event?.args as Record<string, unknown> | undefined;
  const end = group.verified + BigInt(scores.length);
  if (
    !args ||
    !isAddressEqual(args.tokenAddress as Address, ctx.token) ||
    args.actionId !== id ||
    args.round !== round ||
    args.verifierId !== ctx.memberId ||
    args.groupId !== group.id ||
    args.startIndex !== group.verified ||
    args.submittedMemberCount !== BigInt(scores.length) ||
    args.groupVerified !== (end === group.count)
  )
    throw Error('unverified');
  const confirmed = { ...ctx, blockNumber: receipt.blockNumber };
  const read = reader(confirmed);
  const [now, stored] = await Promise.all([
    progress(confirmed, id, round, group.id),
    Promise.all(
      members.map((member) =>
        read<[bigint, boolean]>(executor, 'originScore', [ctx.token, round, id, member]),
      ),
    ),
  ]);
  if (
    now.verified < end ||
    (end === group.count && !now.done) ||
    stored.some(([score, verified], index) => !verified || score !== scores[index])
  )
    throw Error('unverified');
}
