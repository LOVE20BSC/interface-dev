import { isAddressEqual, parseAbiItem, zeroAddress, type Address } from 'viem';
import Launch from '../../../networks/abis/Launch.json';
import Stake from '../../../networks/abis/Stake.json';
import Mint from '../../../networks/abis/Mint.json';
import UniswapV2Pair from '../../../networks/abis/UniswapV2Pair.json';
import UniswapV2Factory from '../../../networks/abis/UniswapV2Factory.json';
import { election, totals } from '../../../packages/protocol/verify';
import { availableVotes, threshold } from '../../../packages/protocol/voting';
import {
  category,
  pages,
  reader as snapshotReader,
  readList,
  type Proposal,
  type Row,
  type Snapshot,
} from '../overview/read';

export const reader = (ctx: Snapshot) =>
  snapshotReader(ctx, { Stake, Mint, Launch, UniswapV2Pair, UniswapV2Factory });

export function scope(ctx: Snapshot & { blockHash?: string }) {
  return [
    'governance',
    ctx.client.uid,
    ctx.addresses,
    ctx.token,
    String(ctx.memberId),
    String(ctx.blockNumber),
    ctx.blockHash,
  ];
}

type Ids = [bigint[], bigint];
type Amounts = [bigint[], bigint[], bigint];

export async function allowance(ctx: Snapshot, round: bigint) {
  const read = reader(ctx);
  const { memberId, token } = ctx;
  if (!memberId) return { limit: 0n, cast: 0n, available: 0n };
  const [limit, cast] = await Promise.all([
    read<bigint>('Vote', 'maxVoteAmount', [token, memberId]),
    read<bigint>('Vote', 'voteAmountByMemberId', [token, round, memberId]),
  ]);
  return { limit, cast, available: availableVotes(limit, cast) };
}

export async function submission(ctx: Snapshot, round: bigint) {
  const read = reader(ctx);
  const { token, memberId } = ctx;
  const [canSubmit, submitted, [, count]] = await Promise.all([
    memberId ? read<boolean>('Submit', 'canSubmit', [token, memberId]) : false,
    memberId ? read<bigint>('Submit', 'proposalIdBySubmitterId', [token, round, memberId]) : 0n,
    read<[unknown[], bigint]>('Submit', 'submitInfos', [token, round, 0n, 0n, false]),
  ]);
  return { canSubmit, submitted, full: count >= 200n };
}

export async function dashboard(ctx: Snapshot & { phase: bigint }) {
  const read = reader(ctx);
  const { token, phase, memberId } = ctx;
  const key = [token, phase];
  const [
    round,
    list,
    power,
    boost,
    govTotal,
    boostTotal,
    [, lp],
    ratio,
    submitRatio,
    balance,
    eligibility,
  ] = await Promise.all([
    read<bigint>('Vote', 'currentRound'),
    readList(ctx, 'governance'),
    memberId ? read<bigint>('Stake', 'govPower', [...key, memberId]) : 0n,
    memberId ? read<bigint>('Stake', 'boostPower', [...key, memberId]) : 0n,
    read<bigint>('Stake', 'totalGovPower', key),
    read<bigint>('Stake', 'totalBoostPower', key),
    read<bigint[]>('Stake', 'totalStake', [token]),
    read<bigint>('Mint', 'PROPOSAL_REWARD_MIN_VOTE_RATIO'),
    read<bigint>('Submit', 'SUBMIT_MIN_RATIO'),
    allowance(ctx, phase),
    submission(ctx, phase),
  ]);
  if (round !== phase || list.round !== phase) throw Error('changed');
  return {
    ...list,
    ...balance,
    ...eligibility,
    power,
    boost,
    govTotal,
    boostTotal,
    lp,
    ratio,
    submitRatio,
    reference: threshold(govTotal, ratio),
    submitPower: threshold(govTotal, submitRatio),
  };
}
export type Dashboard = Awaited<ReturnType<typeof dashboard>>;

export async function candidateStatus(ctx: Snapshot, round: bigint, id: bigint, verifier: bigint) {
  const read = reader(ctx);
  const [entry, status] = await Promise.all([
    read<[boolean, string]>('GroupActionExecutor', 'verifierCandidateByRound', [
      ctx.token,
      round,
      id,
      verifier,
    ]),
    read<{ failedRounds: bigint[]; stakeStartRound: bigint }>(
      'GroupActionExecutor',
      'verifierStakeWithdrawalStatus',
      [ctx.token, id, verifier],
    ),
  ]);
  const [listed, description] = entry;
  return { listed, description, ...status, accepts: listed && !status.failedRounds.length };
}

export async function readCandidates(ctx: Snapshot, round: bigint, id: bigint) {
  const read = reader(ctx);
  const key = [ctx.token, round, id];
  const index = (method: string) =>
    pages((offset) => read<Ids>('GroupActionExecutor', method, [...key, offset, 32n, false]));
  const [listed, voted, [winner, leadingVotes, status]] = await Promise.all([
    index('verifierCandidateIdsByRound'),
    index('votedVerifierIdsByRound'),
    read<[bigint, bigint, number]>('GroupActionExecutor', 'verifierElectionByRound', key),
  ]);
  const ids = [...new Set([...listed, ...voted])];
  const candidates = [];
  for (let offset = 0; offset < ids.length; offset += 20) {
    const batch = ids.slice(offset, offset + 20);
    const [amounts, members] = await Promise.all([
      read<bigint[]>('GroupActionExecutor', 'voteAmountsByVerifierIds', [...key, batch]),
      Promise.all(
        batch.map(async (verifier) => {
          const [name, status, power, stake] = await Promise.all([
            read<string>('MemberNFT', 'memberName', [verifier]),
            candidateStatus(ctx, round, id, verifier),
            read<bigint>('Stake', 'govPower', [ctx.token, round, verifier]),
            read<bigint>('GroupActionExecutor', 'verifierStake', [ctx.token, id, verifier]),
          ]);
          return { id: verifier, name, power, stake, ...status };
        }),
      ),
    ]);
    if (amounts.length !== batch.length) throw Error('Incomplete verifier list');
    candidates.push(...members.map((member, i) => ({ ...member, votes: amounts[i] })));
  }
  candidates.sort((a, b) =>
    a.id === winner ? -1 : b.id === winner ? 1 : a.votes > b.votes ? -1 : a.votes < b.votes ? 1 : 0,
  );
  return { candidates, status, leader: { id: winner, votes: leadingVotes } };
}
export type Candidate = Awaited<ReturnType<typeof readCandidates>>['candidates'][number];

async function groupProgress(ctx: Snapshot, round: bigint, action: bigint) {
  const read = reader(ctx);
  const key = [ctx.token, round, action];
  return pages(async (offset) => {
    const [groups, total] = await read<Ids>(
      'GroupActionExecutor',
      'verificationGroupIdsByActionId',
      [...key, offset, 24n, false],
    );
    const progress = await Promise.all(
      groups.map(async (group) => {
        const [verified, done, [, count]] = await Promise.all([
          read<bigint>('GroupActionExecutor', 'verifiedMemberCount', [...key, group]),
          read<boolean>('GroupActionExecutor', 'isGroupVerified', [...key, group]),
          read<Ids>('GroupJoin', 'memberIdsByGroupId', [...key, group, 0n, 0n, false]),
        ]);
        return { group, verified, done, count };
      }),
    );
    return [progress, total] as const;
  });
}

export async function recentDuties(ctx: Snapshot, round: bigint, action: bigint) {
  const read = reader(ctx);
  const rounds: bigint[] = [];
  for (let r = round - 1n; r > 0n && r >= round - 5n; r--) rounds.push(r);
  return Promise.all(
    rounds.map(async (r) => {
      const [id, , status] = await read<[bigint, bigint, number]>(
        'GroupActionExecutor',
        'verifierElectionByRound',
        [ctx.token, r, action],
      );
      const progress = id ? await groupProgress(ctx, r, action) : [];
      return { round: r, id, status, progress };
    }),
  );
}

export async function workload(ctx: Snapshot, phase: bigint, people: bigint[]) {
  const read = reader(ctx);
  const executor = ctx.addresses.GroupActionExecutor;
  async function assigned(round: bigint, verify: boolean) {
    if (round <= 0n) return [];
    return pages(async (offset) => {
      const [ids, count] = await read<Ids>('Vote', 'votedProposalIdsByExecutor', [
        ctx.token,
        round,
        executor,
        offset,
        24n,
        false,
      ]);
      const assignments = await Promise.all(
        ids.map(async (action) => {
          const [id, , status] = await read<[bigint, bigint, number]>(
            'GroupActionExecutor',
            'verifierElectionByRound',
            [ctx.token, round, action],
          );
          if (!verify || !people.includes(id) || status !== election.pending)
            return { id, remaining: 0n };
          const progress = totals(await groupProgress(ctx, round, action));
          return { id, remaining: progress.members - progress.scored };
        }),
      );
      return [assignments, count] as const;
    });
  }
  const [current, next] = await Promise.all([
    assigned(phase - 2n, true),
    assigned(phase - 1n, false),
  ]);
  return people.map((person) => ({
    remaining: current.reduce(
      (sum, entry) => (entry.id === person ? sum + entry.remaining : sum),
      0n,
    ),
    wins: next.filter((entry) => entry.id === person).length,
  }));
}

const joinedEvent = parseAbiItem(
  'event VerifierCandidateJoined(address indexed tokenAddress, uint256 indexed actionId, uint256 indexed verifierId, uint256 round, string description)',
);

// A same-round resumption keeps the original statement. Find the last full registration.
export async function joinedRound(
  ctx: Snapshot,
  actionId: bigint,
  verifierId: bigint,
  round: bigint,
  signal: AbortSignal,
) {
  const read = reader(ctx);
  const [[proposal], [next]] = await Promise.all([
    read<Proposal[]>('Submit', 'proposalInfosByProposalIds', [ctx.token, [actionId]]),
    read<[bigint, bigint]>('Phase', 'phaseInfo', [round + 1n]),
  ]);
  const lower = proposal.head.createAtBlock;
  if (lower === undefined) throw Error('Missing creation block');
  let end = next <= ctx.blockNumber ? next - 1n : ctx.blockNumber;
  while (end >= lower) {
    signal.throwIfAborted();
    const start = end - 1999n > lower ? end - 1999n : lower;
    const logs = await ctx.client.getLogs({
      address: ctx.addresses.GroupActionExecutor,
      event: joinedEvent,
      args: { tokenAddress: ctx.token, actionId, verifierId },
      fromBlock: start,
      toBlock: end,
      strict: true,
    });
    if (logs.length) return logs[logs.length - 1].args.round;
    end = start - 1n;
  }
  throw Error('Missing registration');
}

export async function voteSources(ctx: Snapshot, round: bigint, action: bigint, verifier: bigint) {
  const read = reader(ctx);
  return pages(async (offset) => {
    const [ids, amounts, count] = await read<Amounts>(
      'GroupActionExecutor',
      'voterIdsByVerifierId',
      [ctx.token, round, action, verifier, offset, 32n, false],
    );
    if (ids.length !== amounts.length) throw Error('Incomplete voters');
    return [ids.map((id, i) => ({ id, amount: amounts[i] })), count];
  });
}

async function loadRows(ctx: Snapshot, round: bigint, ids: bigint[]): Promise<Row[]> {
  if (!ids.length) return [];
  const read = reader(ctx);
  const key = [ctx.token, round];
  const [proposals, totals, myVotes, submitters] = await Promise.all([
    read<Proposal[]>('Submit', 'proposalInfosByProposalIds', [ctx.token, ids]),
    Promise.all(ids.map((id) => read<bigint>('Vote', 'voteAmountByProposalId', [...key, id]))),
    ctx.memberId
      ? read<bigint[]>('Vote', 'voteAmountsByMemberIdByProposalIds', [...key, ctx.memberId, ids])
      : undefined,
    Promise.all(ids.map((id) => read<bigint>('Submit', 'submitterIdByProposalId', [...key, id]))),
  ]);
  if (proposals.length !== ids.length || (myVotes && myVotes.length !== ids.length))
    throw Error('Incomplete index');
  return proposals.map((proposal, i) => {
    if (proposal.head.id !== ids[i]) throw Error('Unexpected proposal');
    return {
      ...proposal,
      kind: category(proposal.body, ctx.addresses),
      votes: totals[i],
      myVotes: myVotes?.[i],
      submitter: submitters[i],
    };
  });
}

export type Filter = 'waiting' | 'endorsed' | 'authored';
export const pageSize = 12n;
export async function browse(
  ctx: Snapshot,
  data: Dashboard,
  filter: Filter,
  offset: bigint,
  id?: bigint,
) {
  const read = reader(ctx);
  const authored = filter === 'authored' && !id;
  if (filter === 'endorsed' && !id) return { rows: data.rows, count: BigInt(data.rows.length) };
  if (authored && !ctx.memberId) return { rows: [], count: 0n };
  const [available, count] = await read<Ids>(
    'Submit',
    authored ? 'proposalIdsByAuthor' : 'proposalIds',
    [ctx.token, ...(authored ? [ctx.memberId] : []), offset, id ? 0n : pageSize, true],
  );
  const ids = id
    ? id <= count
      ? [id]
      : []
    : available.filter((value) => authored || !data.rows.some((row) => row.head.id === value));
  return { rows: await loadRows(ctx, data.round, ids), count };
}

export async function readHistory(ctx: Snapshot, round: bigint) {
  const read = reader(ctx);
  const { memberId, token } = ctx;
  const key = [token, round];
  const [cast, total, boost, totalBoost, submitted, voted, rounds] = await Promise.all([
    read<bigint>('Vote', 'voteAmountByMemberId', [...key, memberId]),
    read<bigint>('Vote', 'totalVoteAmount', key),
    read<bigint>('Vote', 'voterBoost', [...key, memberId]),
    read<bigint>('Vote', 'totalVoterBoost', key),
    read<bigint>('Submit', 'proposalIdBySubmitterId', [...key, memberId]),
    pages(async (offset) => {
      const [ids, , count] = await read<Amounts>('Vote', 'votedProposalIdsByMemberId', [
        ...key,
        memberId,
        offset,
        32n,
        false,
      ]);
      return [ids, count];
    }),
    pages((offset) =>
      read<Ids>('Vote', 'votedRoundsByMemberId', [token, memberId, offset, 32n, true]),
    ),
  ]);
  const ids = [...new Set(submitted ? [submitted, ...voted] : voted)];
  const rows: Row[] = [];
  for (let i = 0; i < ids.length; i += 24)
    rows.push(...(await loadRows(ctx, round, ids.slice(i, i + 24))));
  return { rows, rounds, cast, total, boost, totalBoost, submitted };
}

export async function commonAssets(ctx: Snapshot) {
  const read = reader(ctx);
  const { WETH9: wrapped, USDT: stable } = ctx.addresses;
  const [pair, wrappedSymbol, stableSymbol, stablePair] = await Promise.all([
    read<Address>('Stake', 'pairAddress', [ctx.token]),
    wrapped && read<string>('LOVE20Token', 'symbol', [], wrapped),
    stable && read<string>('LOVE20Token', 'symbol', [], stable),
    wrapped && stable && read<Address>('UniswapV2Factory', 'getPair', [wrapped, stable]),
  ]);
  return { pair, wrapped, wrappedSymbol, stable, stableSymbol, stablePair };
}

export async function checkServiceTarget(ctx: Snapshot, address: Address) {
  const read = reader(ctx);
  const [registered, parent] = await Promise.all([
    read<boolean>('Launch', 'isLOVE20Token', [address]),
    read<Address>('Launch', 'parentToken', [address]),
  ]);
  if (!registered || !(isAddressEqual(address, ctx.token) || isAddressEqual(parent, ctx.token))) {
    throw Error('invalidTarget');
  }
}

export async function tokenInfo(ctx: Snapshot, address: Address, lp: boolean) {
  const read = reader(ctx);
  const [code, name, symbol, decimals, supply] = await Promise.all([
    ctx.client.getCode({ address, blockNumber: ctx.blockNumber }),
    read<string>('LOVE20Token', 'name', [], address),
    read<string>('LOVE20Token', 'symbol', [], address),
    read<number>('LOVE20Token', 'decimals', [], address),
    read<bigint>('LOVE20Token', 'totalSupply', [], address),
  ]);
  if (!code || code === '0x') throw Error('invalidAsset');
  if (lp) {
    const [a, b, factory] = await Promise.all([
      read<Address>('UniswapV2Pair', 'token0', [], address),
      read<Address>('UniswapV2Pair', 'token1', [], address),
      read<Address>('LpExecutor', 'PAIR_FACTORY_ADDRESS'),
    ]);
    if (a === zeroAddress || b === zeroAddress || isAddressEqual(a, b)) throw Error('invalidAsset');
    const pair = await read<Address>('UniswapV2Factory', 'getPair', [a, b], factory);
    if (!isAddressEqual(pair, address)) throw Error('invalidAsset');
  }
  return { name, symbol, decimals, supply };
}
