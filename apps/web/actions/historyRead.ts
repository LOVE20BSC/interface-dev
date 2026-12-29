import { parseAbiItem } from 'viem';
import type { FeatureProps } from '../feature';
import { pages, type Proposal, type Snapshot, type Row } from '../overview/read';
import { actionReader, readAsset, readProposal, serviceInfo } from './read';
import { readMemberReward } from './rewards';
import type { Position } from '../../../packages/protocol/action';

type Index = [bigint[], bigint];
const executor = 'GroupActionExecutor';
const countOnly = [0n, 0n, false];

const proposalMinted = parseAbiItem(
  'event ProposalRewardMinted(address indexed tokenAddress,uint256 indexed round,uint256 indexed proposalId,address recipient,uint256 amount,uint256 totalRewardMinted)',
);
export async function recipient(ctx: Snapshot, id: bigint, round: bigint) {
  const [start] = await actionReader(ctx)<[bigint, bigint]>('Phase', 'phaseInfo', [round + 1n]);
  for (let fromBlock = start; fromBlock <= ctx.blockNumber; fromBlock += 2000n) {
    const logs = await ctx.client.getLogs({
      address: ctx.addresses.Mint,
      event: proposalMinted,
      args: { tokenAddress: ctx.token, round, proposalId: id },
      strict: true,
      fromBlock,
      toBlock: fromBlock + 1999n < ctx.blockNumber ? fromBlock + 1999n : ctx.blockNumber,
    });
    if (logs.length) return { hash: logs[0].transactionHash, ...logs[0].args };
  }
  return null;
}

export async function readHistory(ctx: Snapshot, row: Row, round: bigint) {
  const read = actionReader(ctx);
  const id = row.head.id;
  const key = [ctx.token, round, id];
  const [proposal, submitter, settlement, [, voters], reward] = await Promise.all([
    readProposal(ctx, id, round),
    read<bigint>('Submit', 'submitterIdByProposalId', key),
    read<[bigint, number]>('Mint', 'proposalRewardSettlement', key),
    read<Index>('Vote', 'voterIdsByProposalId', [...key, ...countOnly]),
    ctx.memberId && row.kind !== 'other' ? readMemberReward(ctx, row.kind, round, id) : undefined,
  ]);
  return { proposal, submitter, settlement, voters, reward, blockNumber: ctx.blockNumber };
}

export type Roster = 'voters' | 'candidates' | 'lp' | bigint;

async function rosterAmounts(
  ctx: Snapshot,
  id: bigint,
  round: bigint,
  roster: Roster,
  offset: bigint,
) {
  const read = actionReader(ctx);
  const key = [ctx.token, round, id];
  const page = [offset, 8n, false];
  if (typeof roster === 'bigint') {
    return read<[bigint[], bigint[], bigint]>('GroupJoin', 'memberAmountsByGroupId', [
      ...key,
      roster,
      ...page,
    ]);
  }
  const [ids, total] =
    roster === 'candidates'
      ? await read<Index>(executor, 'verifierCandidateIdsByRound', [...key, ...page])
      : roster === 'voters'
        ? await read<Index>('Vote', 'voterIdsByProposalId', [...key, ...page])
        : await read<Index>('LpExecutor', 'memberIdsByActionId', [...key, ...page]);
  const amounts =
    roster === 'candidates'
      ? await read<bigint[]>(executor, 'voteAmountsByVerifierIds', [...key, ids])
      : await Promise.all(
          ids.map((member) =>
            roster === 'voters'
              ? read<bigint>('Vote', 'voteAmountByMemberIdByProposalId', [
                  ctx.token,
                  round,
                  member,
                  id,
                ])
              : read<bigint>('LpExecutor', 'joinedAmountByMemberId', [...key, member]),
          ),
        );
  return [ids, amounts, total] as const;
}

export async function rosterPage(
  ctx: Snapshot,
  id: bigint,
  round: bigint,
  roster: Roster,
  offset: bigint,
) {
  const [ids, amounts, total] = await rosterAmounts(ctx, id, round, roster, offset);
  if (ids.length !== amounts.length || (!ids.length && offset < total))
    throw Error('Incomplete roster');
  const read = actionReader(ctx);
  const items = await Promise.all(
    ids.map(async (member, index) => ({
      member,
      name: await read<string>('MemberNFT', 'memberName', [member]),
      amount: amounts[index],
    })),
  );
  const end = offset + BigInt(items.length);
  return { items, next: end < total ? end : undefined };
}

export async function groupHistory(ctx: FeatureProps, id: bigint, round: bigint) {
  const read = actionReader(ctx);
  const key = [ctx.token, round, id];
  const [election, listed, participating, totalScore, verified, generated, total, [, count]] =
    await Promise.all([
      read<[bigint, bigint, number]>(executor, 'verifierElectionByRound', key),
      pages<bigint>((offset) =>
        read(executor, 'verificationGroupIdsByActionId', [...key, offset, 128n, false]),
      ),
      pages<bigint>((offset) =>
        read('GroupJoin', 'groupIdsByActionId', [...key, offset, 128n, false]),
      ),
      read<bigint>(executor, 'totalActionFinalScore', key),
      read<boolean>(executor, 'isRoundVerified', key),
      read<bigint>(executor, 'generatedActionReward', key),
      read<bigint>('GroupJoin', 'joinedAmountByActionId', key),
      read<Index>('GroupJoin', 'memberIdsByActionId', [...key, ...countOnly]),
    ]);
  // A deactivated group can retain positions. A failed exit callback can leave
  // an empty group on the verification list. Reconcile IDs, never just counts.
  const required = new Set(listed);
  const outside = participating.filter((group) => !required.has(group));
  const included = participating.filter((group) => required.has(group));
  const groups = [...listed, ...outside];
  return {
    election,
    required,
    groups,
    totalScore,
    verified,
    generated,
    blockNumber: ctx.blockNumber,
    blockHash: ctx.blockHash,
    participation: { total, count, outside, included, listed: listed.length },
  };
}

export type GroupHistory = Awaited<ReturnType<typeof groupHistory>>;

export async function dueMembers(
  ctx: Snapshot,
  id: bigint,
  round: bigint,
  data: GroupHistory['participation'],
) {
  const read = actionReader(ctx);
  const { outside, included, count } = data;
  const subtract = outside.length <= included.length;
  const groups = subtract ? outside : included;
  let sum = 0n;
  for (let i = 0; i < groups.length; i += 24) {
    const counts = await Promise.all(
      groups
        .slice(i, i + 24)
        .map((group) =>
          read<Index>('GroupJoin', 'memberIdsByGroupId', [
            ctx.token,
            round,
            id,
            group,
            ...countOnly,
          ]),
        ),
    );
    sum += counts.reduce((n, [, size]) => n + size, 0n);
  }
  return subtract ? count - sum : sum;
}

export async function groupRow(
  ctx: Snapshot,
  id: bigint,
  round: bigint,
  groupId: bigint,
  generated: bigint,
) {
  const read = actionReader(ctx);
  const key = [ctx.token, round, id, groupId];
  const [name, total, [, count], scores] = await Promise.all([
    read<string>('MemberNFT', 'memberName', [groupId]),
    read<bigint>('GroupJoin', 'joinedAmountByGroupId', key),
    read<Index>('GroupJoin', 'memberIdsByGroupId', [...key, ...countOnly]),
    // This view returns (0, 0) before the action generates a reward.
    generated
      ? read<[bigint, bigint]>(executor, 'providerScoreAtLayer', [...key, groupId, 0n])
      : undefined,
  ]);
  return { name, total, count, score: scores?.[1] };
}

const submitted = parseAbiItem(
  'event OriginScoresSubmitted(address indexed tokenAddress,uint256 indexed actionId,uint256 indexed groupId,uint256 round,uint256 verifierId,uint256 startIndex,uint256 totalActionFinalScore,uint256 verifiedGroupCount,bool roundVerified,bool groupVerified,uint256 submittedMemberCount)',
);

// Each batch is for one group. The change in the running action score gives
// the exact batch score, including partial batches and zero-point submissions.
export async function verificationProgress(
  ctx: Snapshot,
  id: bigint,
  round: bigint,
  history: GroupHistory,
) {
  const read = actionReader(ctx);
  const progress = new Map<bigint, { scored: bigint; score: bigint; done: boolean }>();
  let completed = 0;
  let score = 0n;
  const [start, length] = await read<[bigint, bigint]>('Phase', 'phaseInfo', [round + 2n]);
  const end = start + length - 1n < ctx.blockNumber ? start + length - 1n : ctx.blockNumber;
  for (let fromBlock = start; fromBlock <= end; fromBlock += 2000n) {
    const logs = await ctx.client.getLogs({
      address: ctx.addresses.GroupActionExecutor,
      event: submitted,
      args: { tokenAddress: ctx.token, actionId: id },
      strict: true,
      fromBlock,
      toBlock: fromBlock + 1999n < end ? fromBlock + 1999n : end,
    });
    logs.sort((a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex);
    for (const { args } of logs) {
      const { groupId, startIndex, submittedMemberCount, groupVerified, totalActionFinalScore } =
        args;
      const prior = progress.get(groupId);
      if (groupVerified) completed++;
      if (
        args.round !== round ||
        !history.required.has(groupId) ||
        prior?.done ||
        (prior?.scored ?? 0n) !== startIndex ||
        args.verifiedGroupCount !== BigInt(completed) ||
        totalActionFinalScore < score
      )
        throw Error('Incomplete verification events');
      progress.set(groupId, {
        scored: startIndex + submittedMemberCount,
        score: (prior?.score ?? 0n) + totalActionFinalScore - score,
        done: groupVerified,
      });
      score = totalActionFinalScore;
    }
  }
  if (score !== history.totalScore || (history.verified && completed !== history.required.size))
    throw Error('Incomplete verification events');
  return { progress, completed };
}

export async function groupMember(ctx: Snapshot, id: bigint, round: bigint, member: bigint) {
  const read = actionReader(ctx);
  const key = [ctx.token, round, id, member];
  const [name, position, fields, origin, final] = await Promise.all([
    read<string>('MemberNFT', 'memberName', [member]),
    read<Position>('GroupJoin', 'joinInfo', key),
    read<[string[], string[]]>('GroupJoin', 'verificationInfosByRound', key),
    read<[bigint, boolean]>('GroupActionExecutor', 'originScore', key),
    read<[bigint, boolean]>('GroupActionExecutor', 'finalScore', key),
  ]);
  return { name, position, fields, origin, final };
}

export async function lpHistory(ctx: Snapshot, id: bigint, round: bigint) {
  const read = actionReader(ctx);
  const key = [ctx.token, round, id];
  const [total, deduction, [, count]] = await Promise.all([
    read<bigint>('LpExecutor', 'joinedAmountByActionId', key),
    read<bigint>('LpExecutor', 'deductionByRound', key),
    read<Index>('LpExecutor', 'memberIdsByActionId', [...key, ...countOnly]),
  ]);
  return { total, deduction, count };
}

interface RecordEntry {
  amount: bigint;
  effectiveAmount: bigint;
  blockNumber: bigint;
  isJoin: boolean;
}
export async function lpMember(ctx: Snapshot, id: bigint, round: bigint, member: bigint) {
  const read = actionReader(ctx);
  const key = [ctx.token, round, id, member];
  const [name, amount, [deduction], records, [mint, burn, status]] = await Promise.all([
    read<string>('MemberNFT', 'memberName', [member]),
    read<bigint>('LpExecutor', 'joinedAmountByMemberId', key),
    read<[bigint, bigint[], bigint[]]>('LpExecutor', 'deduction', key),
    read<RecordEntry[]>('LpExecutor', 'participationHistory', key),
    read<[bigint, bigint, number]>('LpExecutor', 'rewardDetail', key),
  ]);
  return { name, amount, deduction, records, mint, burn, status };
}

interface Summary {
  pendingAmount: bigint;
  mintedAmount: bigint;
  status: number;
}
export async function serviceHistory(ctx: Snapshot, id: bigint, round: bigint) {
  const read = actionReader(ctx);
  const { token } = await serviceInfo(ctx, id);
  const [asset, ids, details] = await Promise.all([
    readAsset(ctx, token),
    pages<bigint>((offset) =>
      read('GroupActionExecutor', 'actionIdsWithGeneratedActionReward', [
        token,
        round,
        offset,
        32n,
        false,
      ]),
    ),
    ctx.memberId
      ? read<[Summary, Summary, Summary, Summary, bigint, bigint]>(
          'GroupServiceExecutor',
          'memberRewardDetail',
          [ctx.token, round, id, ctx.memberId],
        )
      : undefined,
  ]);
  const sources = await Promise.all(
    ids.map(async (sourceId) => {
      const [[proposal], amount] = await Promise.all([
        read<Proposal[]>('Submit', 'proposalInfosByProposalIds', [token, [sourceId]]),
        read<bigint>('GroupActionExecutor', 'generatedActionReward', [token, round, sourceId]),
      ]);
      return { sourceId, title: proposal.body.title, amount };
    }),
  );
  const roles = details && [details[0], details[1], details[2], details[3]];
  return { asset, sources, roles, beforeCap: details?.[5], afterCap: details?.[4] };
}
