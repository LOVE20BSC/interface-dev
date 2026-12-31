import { isAddressEqual, type Address } from 'viem';
import {
  latestRound,
  serviceTotal,
  type Currency,
  type Kind,
  type ServiceAmounts,
  type Summary,
} from '../../../packages/protocol/reward';
import { actionReader, readAsset } from '../actions/read';
import { readMemberReward, type MemberReward } from '../actions/rewards';
import { category, pages, type Proposal, type Snapshot } from '../overview/read';
import type { Service } from '../partner/read';
import type { FeatureProps } from '../feature';

export const executors = {
  service: 'GroupServiceExecutor',
  group: 'GroupActionExecutor',
  lp: 'LpExecutor',
} as const;
interface Entry {
  currency: Currency;
  round: bigint;
  id: bigint;
  pending: bigint;
  minted: bigint;
  status: number;
  title: string;
  burn: bigint;
}
export interface GovEntry extends Entry {
  kind: 'gov';
  vote: bigint;
  boost: bigint;
}
export interface OtherEntry extends Entry {
  kind: 'other';
  cancelled: boolean;
  executor: Address;
}
export type ActionEntry = Entry & MemberReward & { kind: 'lp' | 'group' };
export type ServiceEntry = Entry &
  MemberReward & {
    kind: 'service';
    service: Service;
    source: Address;
    roles: ServiceAmounts;
    beforeCap: bigint;
    budget: bigint;
  };
export type Reward = GovEntry | OtherEntry | ActionEntry | ServiceEntry;
export type MemberEntry = ActionEntry | ServiceEntry;

async function governance(ctx: Snapshot, round: bigint, currency: Currency): Promise<GovEntry[]> {
  const [vote, boost, settled] = await actionReader(ctx)<[bigint, bigint, boolean]>(
    'Mint',
    'govRewardByMemberId',
    [ctx.token, round, ctx.memberId],
  );
  const amount = vote + boost;
  if (!amount) return [];
  return [
    {
      kind: 'gov',
      currency,
      round,
      id: 0n,
      title: '',
      vote,
      boost,
      pending: settled ? 0n : amount,
      minted: settled ? amount : 0n,
      status: settled ? 2 : 1,
      burn: 0n,
    },
  ];
}

async function voted(ctx: Snapshot, round: bigint, executor: Address) {
  const read = actionReader(ctx);
  const ids = await pages<bigint>((offset) =>
    read('Vote', 'votedProposalIdsByExecutor', [ctx.token, round, executor, offset, 32n, false]),
  );
  return proposalRows(ctx, executor, ids);
}

async function proposalRows(ctx: Snapshot, executor: Address, ids: bigint[]) {
  const read = actionReader(ctx);
  const rows: Proposal[] = [];
  for (let start = 0; start < ids.length; start += 24) {
    const batch = ids.slice(start, start + 24);
    const proposals = await read<Proposal[]>('Submit', 'proposalInfosByProposalIds', [
      ctx.token,
      batch,
    ]);
    if (
      proposals.length !== batch.length ||
      proposals.some((p, i) => p.head.id !== batch[i] || !isAddressEqual(p.body.executor, executor))
    )
      throw Error('changed');
    rows.push(...proposals);
  }
  return rows;
}

async function walletRewards(
  ctx: Snapshot,
  round: bigint,
  currency: Currency,
  executor: Address,
): Promise<OtherEntry[]> {
  const read = actionReader(ctx);
  const submissions = await pages<{ proposalId: bigint }>((offset) =>
    read('Submit', 'submitInfosByExecutor', [ctx.token, round, executor, offset, 32n, false]),
  );
  const proposals = await proposalRows(
    ctx,
    executor,
    submissions.map((item) => item.proposalId),
  );
  return Promise.all(
    proposals.map(async ({ head: { id }, body: { title } }): Promise<OtherEntry> => {
      const [amount, state] = await read<[bigint, number]>('Mint', 'proposalRewardSettlement', [
        ctx.token,
        round,
        id,
      ]);
      const pending = state === 0 ? amount : 0n;
      const minted = state === 1 ? amount : 0n;
      return {
        kind: 'other',
        id,
        title,
        executor,
        currency,
        round,
        pending,
        minted,
        burn: 0n,
        cancelled: state === 2,
        status: pending ? 1 : state ? 2 : 0,
      };
    }),
  );
}

async function actions(
  ctx: Snapshot,
  round: bigint,
  currency: Currency,
  kind: 'lp' | 'group',
): Promise<ActionEntry[]> {
  // Query the round's proposals rather than the current positions. A member
  // may have withdrawn everything since this round closed.
  const proposals = await voted(ctx, round, ctx.addresses[executors[kind]]);
  const eligible = proposals.filter((p) => category(p.body, ctx.addresses) === kind);
  const rows = await Promise.all(
    eligible.map(async ({ head: { id }, body: { title } }): Promise<ActionEntry> => {
      if (kind === 'lp') {
        const [amount, burn, status] = await actionReader(ctx)<[bigint, bigint, number]>(
          'LpExecutor',
          'rewardDetail',
          [ctx.token, round, id, ctx.memberId],
        );
        return {
          kind,
          token: ctx.token,
          memberId: ctx.memberId,
          currency,
          id,
          round,
          title,
          status,
          burn,
          pending: status === 1 ? amount : 0n,
          minted: status === 2 ? amount : 0n,
        };
      }
      return { ...(await readMemberReward(ctx, kind, round, id)), kind, title, currency, burn: 0n };
    }),
  );
  return rows.filter((row) => row.status !== 0);
}

export async function serviceAmounts(ctx: Snapshot, token: Address, round: bigint, id: bigint) {
  const [verifier, owner, partner, provider, budget, beforeCap] = await actionReader(ctx)<
    [Summary, Summary, Summary, Summary, bigint, bigint]
  >('GroupServiceExecutor', 'memberRewardDetail', [token, round, id, ctx.memberId]);
  const roles = { verifier, owner, partner, provider };
  return { ...serviceTotal(roles), roles, budget, beforeCap, burn: beforeCap - budget };
}

async function services(ctx: Snapshot, round: bigint, currency: Currency): Promise<ServiceEntry[]> {
  const read = actionReader(ctx);
  // An issuing community can sponsor another community. Also include inbound
  // services indexed by the action token, counting a local service only once.
  const [incoming, proposals] = await Promise.all([
    pages<Service>((offset) =>
      read('GroupServiceExecutor', 'votedServiceActionInfosByActionTokenAddress', [
        ctx.token,
        round,
        offset,
        32n,
        false,
      ]),
    ),
    voted(ctx, round, ctx.addresses.GroupServiceExecutor),
  ]);
  const local = new Map(
    proposals
      .filter((p) => category(p.body, ctx.addresses) === 'service')
      .map((p) => [p.head.id, p]),
  );
  const indexed = new Set(
    incoming
      .filter((s) => isAddressEqual(s.serviceTokenAddress, ctx.token))
      .map((s) => s.serviceActionId),
  );
  const sponsored = await Promise.all(
    [...local.keys()]
      .filter((id) => !indexed.has(id))
      .map(async (id) => {
        const [rewardAmount, state] = await read<[bigint, number]>(
          'Mint',
          'proposalRewardSettlement',
          [ctx.token, round, id],
        );
        return {
          serviceTokenAddress: ctx.token,
          serviceActionId: id,
          rewardAmount: state === 2 ? 0n : rewardAmount,
        };
      }),
  );
  const all = [...incoming, ...sponsored];
  const assets = new Map([[ctx.token.toLowerCase(), Promise.resolve(currency)]]);
  const entries = await Promise.all(
    all
      .filter((s) => s.rewardAmount > 0n)
      .map(async (service): Promise<ServiceEntry> => {
        const { serviceTokenAddress: token, serviceActionId: id } = service;
        const key = token.toLowerCase();
        if (!assets.has(key)) assets.set(key, readAsset(ctx, token));
        const own = isAddressEqual(token, ctx.token) && local.get(id);
        const [asset, proposal, source, amounts] = await Promise.all([
          assets.get(key)!,
          own ||
            read<Proposal[]>('Submit', 'proposalInfosByProposalIds', [token, [id]]).then(
              ([p]) => p,
            ),
          read<Address>('GroupServiceExecutor', 'actionTokenAddress', [token, id]),
          serviceAmounts(ctx, token, round, id),
        ]);
        if (
          proposal.head.id !== id ||
          category(proposal.body, ctx.addresses) !== 'service' ||
          (!own && !isAddressEqual(source, ctx.token))
        )
          throw Error('changed');
        return {
          kind: 'service',
          currency: asset,
          token,
          id,
          title: proposal.body.title,
          source,
          round,
          memberId: ctx.memberId,
          service,
          ...amounts,
        };
      }),
  );
  return entries.filter((row) => row.status !== 0);
}

export async function rewardSnapshot(ctx: FeatureProps) {
  const { blockNumber, hash: blockHash, phase } = await ctx.latestClock();
  if (phase !== ctx.phase) throw Error('changed');
  return { ...ctx, blockNumber, blockHash };
}

export function roundQuery(ctx: FeatureProps, kind: Kind, round: bigint) {
  // Executor settlements are shared by every NFT in this wallet.
  const identity = kind === 'other' ? ctx.account : String(ctx.memberId);
  const scope = [ctx.client.uid, ctx.addresses.Launch, ctx.token, identity, kind, round].join(':');
  return {
    queryKey: ['rewards', scope, String(ctx.blockNumber), ctx.blockHash, ctx.addresses],
    staleTime: Infinity,
    async queryFn(): Promise<Reward[]> {
      if (
        !round ||
        round > latestRound(ctx.phase, kind) ||
        !ctx.account ||
        (kind !== 'other' && !ctx.memberId)
      )
        return [];
      const currency = await readAsset(ctx, ctx.token);
      if (kind !== 'other' && kind !== 'gov' && round === latestRound(ctx.phase, kind)) {
        const current = await actionReader(ctx)<bigint>(executors[kind], 'currentMintRound');
        if (current !== round) throw Error('changed');
      }
      switch (kind) {
        case 'gov':
          return governance(ctx, round, currency);
        case 'other':
          return walletRewards(ctx, round, currency, ctx.account);
        case 'service':
          return services(ctx, round, currency);
        default:
          return actions(ctx, round, currency, kind);
      }
    },
  };
}
