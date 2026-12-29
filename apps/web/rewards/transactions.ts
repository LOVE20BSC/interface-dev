import {
  encodeFunctionData,
  isAddress,
  isAddressEqual,
  parseEventLogs,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
} from 'viem';
import GroupActionExecutor from '../../../networks/abis/GroupActionExecutor.json';
import LpExecutor from '../../../networks/abis/LpExecutor.json';
import GroupServiceExecutor from '../../../networks/abis/GroupServiceExecutor.json';
import Mint from '../../../networks/abis/Mint.json';
import type { ServiceRole } from '../../../packages/protocol/reward';
import { actionReader } from '../actions/read';
import { mintMemberReward, readMemberReward } from '../actions/rewards';
import type { FeatureProps } from '../feature';
import { planTransaction, verifyResult, type Operation } from '../partner/transactions';
import {
  executors,
  serviceAmounts,
  type GovEntry,
  type OtherEntry,
  type MemberEntry,
  type ServiceEntry,
} from './read';
import { sourceReward, type Source, type SourceRole } from './service';

const contracts = { Mint, GroupActionExecutor, LpExecutor, GroupServiceExecutor };
type Contract = keyof typeof contracts;
export type Claim =
  | { kind: 'gov'; row: GovEntry }
  | { kind: 'other'; row: OtherEntry; recipient: Address }
  | { kind: 'members'; rows: MemberEntry[] }
  | { kind: 'role'; row: ServiceEntry; role: ServiceRole }
  | { kind: 'sources'; row: ServiceEntry; role: SourceRole; sources: Source[] };

function ensure(ok: unknown): asserts ok {
  if (!ok) throw Error('changed');
}

export function validRecipient(value: string): value is Address {
  return isAddress(value) && !isAddressEqual(value, zeroAddress);
}

async function send(
  ctx: FeatureProps,
  contract: Contract,
  functionName: string,
  args: unknown[],
  validate: (latest: FeatureProps) => Promise<void>,
) {
  const address = ctx.addresses[contract];
  const data = encodeFunctionData({ abi: contracts[contract] as Abi, functionName, args });
  return ctx.send({
    address,
    data,
    memberId: ctx.memberId,
    async check(call) {
      ensure(
        call.data === data &&
          !call.value &&
          isAddressEqual(call.address, address) &&
          call.memberId === ctx.memberId,
      );
      const blockNumber = await ctx.client.getBlockNumber({ cacheTime: 0 });
      await validate({ ...ctx, blockNumber });
    },
  });
}

async function core(ctx: FeatureProps, claim: Extract<Claim, { kind: 'gov' | 'other' }>) {
  const { round, id, pending, currency } = claim.row;
  const key = [ctx.token, round];
  ensure(ctx.account && pending > 0n && isAddressEqual(ctx.token, currency.address));
  if (claim.kind === 'gov') {
    ensure(ctx.memberId);
    return send(
      ctx,
      'Mint',
      'mintGovReward',
      [...key, ctx.memberId, ctx.account],
      async (latest) => {
        const read = actionReader(latest);
        const [[vote, boost, minted], ended] = await Promise.all([
          read<[bigint, bigint, boolean]>('Mint', 'govRewardByMemberId', [...key, ctx.memberId]),
          read<boolean>('Vote', 'isRoundEnded', [round]),
        ]);
        ensure(
          ended &&
            !minted &&
            vote === claim.row.vote &&
            boost === claim.row.boost &&
            vote + boost === pending,
        );
      },
    );
  }
  ensure(validRecipient(claim.recipient) && isAddressEqual(ctx.account, claim.row.executor));
  return send(ctx, 'Mint', 'mintProposalReward', [...key, id, claim.recipient], async (latest) => {
    const read = actionReader(latest);
    const [[amount, status], [executor], ended] = await Promise.all([
      read<[bigint, number]>('Mint', 'proposalRewardSettlement', [...key, id]),
      read<[Address, number]>('Submit', 'proposalExecutor', [ctx.token, id]),
      read<boolean>('Vote', 'isRoundEnded', [round]),
    ]);
    ensure(ended && !status && amount === pending && isAddressEqual(executor, claim.row.executor));
  });
}

async function members(ctx: FeatureProps, rows: MemberEntry[]) {
  ensure(rows.length && rows.length <= 4 && ctx.memberId);
  const { token, kind, round } = rows[0];
  const contract = executors[kind];
  const ids = rows.map((row) => row.id);
  ensure(
    new Set(ids).size === ids.length &&
      rows.every(
        (row) =>
          row.kind === kind &&
          row.round === round &&
          isAddressEqual(token, row.token) &&
          row.memberId === ctx.memberId &&
          row.status === 1,
      ),
  );
  if (rows.length === 1) {
    const receipt = await mintMemberReward({ ...ctx, token }, rows[0]);
    return receipt.hash;
  }
  return send(
    ctx,
    contract,
    'mintMemberRewards',
    [token, rows.map((row) => row.round), ids, ctx.memberId],
    async (latest) => {
      await Promise.all(
        rows.map(async (row) => {
          const [reward, [executor, mode]] = await Promise.all([
            readMemberReward({ ...latest, token }, kind, round, row.id),
            actionReader(latest)<[Address, number]>('Submit', 'proposalExecutor', [token, row.id]),
          ]);
          ensure(
            mode === 1 &&
              isAddressEqual(executor, ctx.addresses[contract]) &&
              reward.status === 1 &&
              reward.pending === row.pending &&
              reward.minted === row.minted,
          );
        }),
      );
    },
  );
}

const methods = {
  verifier: 'mintVerifierReward',
  owner: 'mintGroupOwnerReward',
  partner: 'mintPartnerReward',
  provider: 'mintProviderReward',
};
async function service(ctx: FeatureProps, claim: Extract<Claim, { kind: 'role' | 'sources' }>) {
  const { row, role } = claim;
  const { token, id, round, memberId, roles } = row;
  const key = [token, round, id];
  ensure(memberId && memberId === ctx.memberId && roles[role].status === 1);
  if (claim.kind === 'sources' && role === 'partner' && claim.sources.length === 1) {
    const [source] = claim.sources;
    const operation: Operation = {
      kind: 'mint',
      request: {
        serviceTokenAddress: token,
        round,
        serviceActionId: id,
        sourceActionId: source.actionId,
        groupId: source.groupId,
        partnerId: memberId,
        amount: source.amount,
      },
    };
    const sourceContext = { ...ctx, token: row.source };
    const hash = await ctx.send(planTransaction(sourceContext, operation));
    ensure(await verifyResult(sourceContext, operation, hash));
    return hash;
  }
  let method = methods[role];
  let args: unknown[] = [...key, memberId];
  if (claim.kind === 'sources') {
    const { sources } = claim;
    ensure(
      sources.length > 0 &&
        sources.length <= 32 &&
        new Set(sources.map((source) => [source.actionId, source.groupId].join(':'))).size ===
          sources.length,
    );
    if (sources.length === 1) {
      method = 'mintProviderRewardBySourceActionIdByGroupId';
      args = [...key, sources[0].actionId, sources[0].groupId, memberId];
    } else {
      method = role === 'partner' ? 'mintPartnerRewards' : 'mintProviderRewards';
      args.push(
        sources.map((source) => source.actionId),
        sources.map((source) => source.groupId),
      );
    }
  }
  return send(ctx, 'GroupServiceExecutor', method, args, async (latest) => {
    const read = actionReader(latest);
    const [[executor, mode], source, amounts] = await Promise.all([
      read<[Address, number]>('Submit', 'proposalExecutor', [token, id]),
      read<Address>('GroupServiceExecutor', 'actionTokenAddress', [token, id]),
      serviceAmounts(latest, token, round, id),
    ]);
    ensure(
      mode === 1 &&
        isAddressEqual(executor, ctx.addresses.GroupServiceExecutor) &&
        isAddressEqual(source, row.source),
    );
    const current = amounts.roles[role];
    ensure(
      current.status === 1 &&
        current.pendingAmount === roles[role].pendingAmount &&
        current.mintedAmount === roles[role].mintedAmount &&
        amounts.burn === row.burn,
    );
    if (claim.kind === 'sources')
      await Promise.all(
        claim.sources.map(async (item) => {
          const payout = await sourceReward(latest, row, claim.role, item);
          ensure(!payout.minted && payout.amount > 0n && payout.amount === item.amount);
        }),
      );
  });
}

export function pendingBurn(row: MemberEntry) {
  return row.kind === 'service' && row.roles.owner.status !== 1 ? 0n : row.burn;
}

async function confirmed(ctx: FeatureProps, claim: Claim, hash: Hex) {
  const receipt = await ctx.client.getTransactionReceipt({ hash });
  const contract =
    claim.kind === 'gov' || claim.kind === 'other'
      ? 'Mint'
      : claim.kind === 'members'
        ? executors[claim.rows[0].kind]
        : 'GroupServiceExecutor';
  const events = parseEventLogs({
    abi: contracts[contract] as Abi,
    logs: receipt.logs.filter((log) => isAddressEqual(log.address, ctx.addresses[contract])),
  });
  function matches(name: string, fields: Record<string, unknown>) {
    return events.some((event) => {
      if (event.eventName !== name) return false;
      const args = event.args as unknown as Record<string, unknown>;
      return Object.entries(fields).every(([field, value]) =>
        isAddress(String(value))
          ? isAddressEqual(args[field] as Address, value as Address)
          : args[field] === value,
      );
    });
  }
  if (receipt.status !== 'success') return false;
  if (claim.kind === 'members')
    return claim.rows.every((row) =>
      matches('MemberRewardMinted', {
        tokenAddress: row.token,
        round: row.round,
        actionId: row.id,
        memberId: ctx.memberId,
        mintAmount: row.pending,
        burnAmount: pendingBurn(row),
      }),
    );
  const { row } = claim;
  const { round, id, pending } = row;
  const { memberId } = ctx;
  if (claim.kind === 'gov')
    return matches('GovRewardMinted', {
      tokenAddress: ctx.token,
      round,
      memberId,
      voteReward: claim.row.vote,
      boostReward: claim.row.boost,
    });
  if (claim.kind === 'other')
    return matches('ProposalRewardMinted', {
      tokenAddress: ctx.token,
      round,
      proposalId: id,
      recipient: claim.recipient,
      amount: pending,
    });
  const { role } = claim;
  const { token, source, roles } = claim.row;
  const service = { serviceTokenAddress: token, serviceActionId: id, round };
  const amount = roles[role].pendingAmount;
  if (role === 'owner' || role === 'verifier') {
    const burn = role === 'owner' ? claim.row.burn : 0n;
    return (
      matches('ServiceRewardsDistributed', {
        ...service,
        actionTokenAddress: source,
        memberId,
        verifierReward: role === 'verifier' ? amount : 0n,
        ownerRemaining: role === 'owner' ? amount : 0n,
      }) &&
      (!burn ||
        matches('ServiceOwnerRewardBurned', { ...service, groupId: memberId, amount: burn }))
    );
  }
  const name = role === 'partner' ? 'PartnerPaid' : 'ProviderPaid';
  if (claim.kind === 'sources')
    return claim.sources.every((item) =>
      matches(name, {
        ...service,
        sourceTokenAddress: source,
        [role + 'Id']: memberId,
        sourceActionId: item.actionId,
        groupId: item.groupId,
        amount: item.amount,
      }),
    );
  const paid = events
    .filter((e) => e.eventName === name)
    .map((e) => e.args as unknown as { amount: bigint });
  const result = await serviceAmounts(
    { ...ctx, blockNumber: receipt.blockNumber },
    token,
    round,
    id,
  );
  return (
    result.roles[role].status === 2 &&
    result.roles[role].mintedAmount === roles[role].mintedAmount + amount &&
    paid.reduce((sum, p) => sum + p.amount, 0n) === amount
  );
}

export async function mint(ctx: FeatureProps, claim: Claim) {
  let hash: Hex | undefined;
  const target = {
    ...ctx,
    async send(request: Parameters<FeatureProps['send']>[0]) {
      hash = await ctx.send(request);
      return hash;
    },
  };
  try {
    if (claim.kind === 'members') hash = await members(target, claim.rows);
    else if (claim.kind === 'role' || claim.kind === 'sources') hash = await service(target, claim);
    else hash = await core(target, claim);
    return { hash, matched: await confirmed(ctx, claim, hash) };
  } catch (error) {
    if (hash) return { hash, matched: false };
    throw error;
  }
}
