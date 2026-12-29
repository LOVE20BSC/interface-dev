import type { Address } from 'viem';
import { pendingDuty, totals } from '../../../packages/protocol/verify';
import type { FeatureProps } from '../feature';
import { readAsset } from '../actions/read';
import { candidateStatus, reader } from '../governance/read';
import { category, pages, readElection, type Proposal, type Snapshot } from '../overview/read';

type Page<T> = [T[], bigint];
type Submission = { proposalId: bigint; submitterId: bigint };
const executor = 'GroupActionExecutor';

async function submitted(ctx: Snapshot, round: bigint) {
  const read = reader(ctx);
  const entries = await pages<Submission>((offset) =>
    read('Submit', 'submitInfosByExecutor', [
      ctx.token,
      round,
      ctx.addresses.GroupActionExecutor,
      offset,
      32n,
      false,
    ]),
  );
  return entries.map((item) => item.proposalId);
}

async function actions(ctx: Snapshot, ids: bigint[]) {
  const read = reader(ctx);
  const proposals: Proposal[] = [];
  for (let i = 0; i < ids.length; i += 24) {
    const batch = ids.slice(i, i + 24);
    const items = await read<Proposal[]>('Submit', 'proposalInfosByProposalIds', [
      ctx.token,
      batch,
    ]);
    if (items.length !== batch.length || items.some((item, index) => item.head.id !== batch[index]))
      throw Error('Incomplete proposal index');
    proposals.push(...items.filter((item) => category(item.body, ctx.addresses) === 'group'));
  }
  return proposals;
}

export async function readDuties(ctx: FeatureProps) {
  const read = reader(ctx);
  if (ctx.phase < 3n) return { round: 0n, rows: [] };
  const round = await read<bigint>(executor, 'currentVerifyRound');
  const proposals = await actions(ctx, await submitted(ctx, round));
  const rows = await Promise.all(
    proposals.map(async (proposal) => {
      const election = await readElection(ctx, { ...proposal, kind: 'group', votes: 0n }, round);
      const mine = !!ctx.memberId && election.id === ctx.memberId;
      const pending = pendingDuty(round, round, election.id, election.status, ctx.memberId);
      return { id: proposal.head.id, title: proposal.body.title, election, mine, pending };
    }),
  );
  rows.sort((a, b) => Number(b.pending) - Number(a.pending) || Number(b.mine) - Number(a.mine));
  return { round, rows };
}

async function myCandidacy(ctx: Snapshot, round: bigint, id: bigint) {
  if (!ctx.memberId) return;
  const read = reader(ctx);
  const [status, stake, [votes]] = await Promise.all([
    candidateStatus(ctx, round, id, ctx.memberId),
    read<bigint>(executor, 'verifierStake', [ctx.token, id, ctx.memberId]),
    read<bigint[]>(executor, 'voteAmountsByVerifierIds', [ctx.token, round, id, [ctx.memberId]]),
  ]);
  if (status.listed || status.stakeStartRound || votes) return { ...status, stake, votes };
}

export async function readBallots(ctx: FeatureProps) {
  const read = reader(ctx);
  const [round, voteRound, joinRound] = await Promise.all([
    read<bigint>(executor, 'currentVoteRound'),
    read<bigint>('Vote', 'currentRound'),
    ctx.phase > 1n ? read<bigint>(executor, 'currentJoinRound') : 0n,
  ]);
  if (round !== voteRound || round !== ctx.phase) throw Error('roundChanged');
  const [ids, stake] = await Promise.all([
    submitted(ctx, round),
    ctx.memberId && joinRound
      ? read<bigint>(executor, 'totalVerifierStakeByRoundByVerifierId', [
          ctx.token,
          joinRound,
          ctx.memberId,
        ])
      : undefined,
  ]);
  const proposals = await actions(ctx, ids);
  const rows = await Promise.all(
    proposals.map(async ({ head: { id }, body: { title } }) => {
      const [elected, me] = await Promise.all([
        read<[bigint, bigint, number]>(executor, 'verifierElectionByRound', [ctx.token, round, id]),
        myCandidacy(ctx, round, id),
      ]);
      return { id, title, me, leader: elected[0], votes: elected[1] };
    }),
  );
  rows.sort((a, b) => Number(!!b.me) - Number(!!a.me));
  return { round, stake, rows };
}

// A stake can outlive the last submission. Consult the executor's full index only
// when opening the personal list so even a zero-stake candidacy can be settled.
export async function readPersonal(ctx: FeatureProps) {
  const read = reader(ctx);
  const ids = await pages<bigint>((offset) =>
    read('Submit', 'proposalIdsByExecutor', [
      ctx.token,
      ctx.addresses.GroupActionExecutor,
      offset,
      32n,
      false,
    ]),
  );
  const result = [];
  for (let i = 0; i < ids.length; i += 20) {
    const proposals = await actions(ctx, ids.slice(i, i + 20));
    const rows = await Promise.all(
      proposals.map(async ({ head: { id }, body: { title } }) => {
        const me = await myCandidacy(ctx, ctx.phase, id);
        return { id, title, me };
      }),
    );
    result.push(...rows);
  }
  return result;
}

export async function progress(ctx: Snapshot, id: bigint, round: bigint, group: bigint) {
  const read = reader(ctx);
  const key = [ctx.token, round, id, group];
  const [verified, done, [, count]] = await Promise.all([
    read<bigint>(executor, 'verifiedMemberCount', key),
    read<boolean>(executor, 'isGroupVerified', key),
    read<Page<bigint>>('GroupJoin', 'memberIdsByGroupId', [...key, 0n, 0n, false]),
  ]);
  return { id: group, count, verified, done };
}

async function listedGroups(ctx: Snapshot, id: bigint, round: bigint) {
  const read = reader(ctx);
  return pages(async (offset) => {
    const [ids, total] = await read<Page<bigint>>(executor, 'verificationGroupIdsByActionId', [
      ctx.token,
      round,
      id,
      offset,
      24n,
      false,
    ]);
    const groups = await Promise.all(
      ids.map(async (group) => {
        const [status, name] = await Promise.all([
          progress(ctx, id, round, group),
          read<string>('MemberNFT', 'memberName', [group]),
        ]);
        return { ...status, name };
      }),
    );
    return [groups, total] as const;
  });
}
export type Group = Awaited<ReturnType<typeof listedGroups>>[number];

export async function readVerification(ctx: FeatureProps, id: bigint, requested?: bigint) {
  const read = reader(ctx);
  const [, count] = await read<Page<bigint>>('Submit', 'proposalIds', [ctx.token, 0n, 0n, false]);
  if (id > count) return null;
  const [[proposal], current, created] = await Promise.all([
    actions(ctx, [id]),
    ctx.phase >= 3n ? read<bigint>(executor, 'currentVerifyRound') : 0n,
    read<bigint>('Submit', 'proposalCreatedRound', [ctx.token, id]),
  ]);
  if (!proposal) return null;
  const round = requested ?? current;
  const active = !!round && round === current;
  const started = round >= created && round <= current;
  const key = [ctx.token, round, id];
  const [election, groups, complete, score, asset, schema, submittedNow] = await Promise.all([
    started ? readElection(ctx, { ...proposal, kind: 'group', votes: 0n }, round) : undefined,
    started ? listedGroups(ctx, id, round) : [],
    started ? read<boolean>(executor, 'isRoundVerified', key) : false,
    started ? read<bigint>(executor, 'totalActionFinalScore', key) : 0n,
    read<Address>('GroupJoin', 'joinTokenAddress', [ctx.token, id]).then((address) =>
      readAsset(ctx, address),
    ),
    read<[string[], string[]]>('GroupJoin', 'verificationSchema', [ctx.token, id]),
    read<boolean>('Submit', 'isSubmitted', [ctx.token, ctx.phase, id]),
  ]);
  const canScore =
    !!ctx.account &&
    !!election &&
    pendingDuty(current, round, election.id, election.status, ctx.memberId);
  return {
    id,
    proposal,
    created,
    current,
    round,
    active,
    election,
    complete,
    score,
    asset,
    groups,
    schema,
    submittedNow,
    canScore,
    ...totals(groups),
    blockNumber: ctx.blockNumber,
    blockHash: ctx.blockHash,
  };
}
export type Verification = NonNullable<Awaited<ReturnType<typeof readVerification>>>;

export async function readRoster(ctx: Snapshot, id: bigint, round: bigint, group: Group) {
  const read = reader(ctx);
  const ids = await pages<bigint>((offset) =>
    read('GroupJoin', 'memberIdsByGroupId', [ctx.token, round, id, group.id, offset, 64n, false]),
  );
  if (BigInt(ids.length) !== group.count) throw Error('Incomplete verification roster');
  return ids;
}
