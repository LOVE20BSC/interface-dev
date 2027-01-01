import { isAddressEqual, zeroAddress, type Address } from 'viem';
import GroupManager from '../../../networks/abis/GroupManager.json';
import GroupMemberRelation from '../../../networks/abis/GroupMemberRelation.json';
import Stake from '../../../networks/abis/Stake.json';
import { summarizeGrants, type Grant } from '../../../packages/protocol/groups';
import type { Position } from '../../../packages/protocol/action';
import { pages, reader, type Proposal } from '../overview/read';
import { readAsset } from '../actions/read';
import type { FeatureProps } from '../feature';

export const groupReader = (ctx: FeatureProps) =>
  reader(ctx, { GroupManager, GroupMemberRelation, Stake });
export type Asset = Awaited<ReturnType<typeof readAsset>>;
export type Member = { id: bigint; name: string };
export const page = (offset: bigint) => [offset, 32n, false];

export async function members(ctx: FeatureProps, ids: bigint[]) {
  const read = groupReader(ctx);
  return Promise.all(
    ids.map(async (id) => ({ id, name: await read<string>('MemberNFT', 'memberName', [id]) })),
  );
}

export async function proposal(ctx: FeatureProps, token: Address, id: bigint) {
  const [row] = await groupReader(ctx)<Proposal[]>('Submit', 'proposalInfosByProposalIds', [
    token,
    [id],
  ]);
  if (row?.head.id !== id) throw Error('changed');
  return { token, id, title: row.body.title, executor: row.body.executor };
}

export async function contributions(ctx: FeatureProps, round: bigint) {
  const { token, memberId } = ctx;
  const read = groupReader(ctx);
  const key = [token, round];
  const [external, owned, asset] = await Promise.all([
    pages<bigint>((offset) =>
      read('GroupActionExecutor', 'groupIdsWithProviderRewardByProviderId', [
        ...key,
        memberId,
        ...page(offset),
      ]),
    ),
    // The provider index only lists external providers. Include the owner's own group from the join snapshot.
    pages<bigint>((offset) =>
      read('GroupJoin', 'actionIdsByGroupId', [...key, memberId, ...page(offset)]),
    ),
    readAsset(ctx, token),
  ]);
  const groups = await members(ctx, owned.length ? [memberId, ...external] : external);
  const result = await Promise.all(
    groups.map(async (group) => {
      const owner = group.id === memberId;
      const scope = [...key, group.id, memberId];
      const [ids, recorded, groupReward] = await Promise.all([
        owner
          ? owned
          : pages<bigint>((offset) =>
              read('GroupActionExecutor', 'actionIdsWithProviderRewardByGroupIdByProviderId', [
                ...scope,
                ...page(offset),
              ]),
            ),
        read<bigint[]>(
          'GroupActionExecutor',
          'totalProviderGeneratedActionRewardsByGroupId',
          scope,
        ),
        owner
          ? read<bigint>('GroupActionExecutor', 'totalGeneratedActionRewardByGroupId', [
              ...key,
              group.id,
            ])
          : 0n,
      ]);
      // One extra owner row covers every layer beyond the deepest recorded path.
      const totals = owner ? [...recorded, groupReward] : recorded;
      const rewards = await Promise.all(
        ids.map(async (id) => {
          const [row, [depth, layers], fallback] = await Promise.all([
            proposal(ctx, token, id),
            read<[bigint, bigint[]]>(
              'GroupActionExecutor',
              'providerGeneratedActionRewardsByGroupId',
              [...key, id, group.id, memberId],
            ),
            owner
              ? read<bigint>('GroupActionExecutor', 'generatedActionRewardByGroupId', [
                  ...key,
                  id,
                  group.id,
                ])
              : 0n,
          ]);
          return {
            ...row,
            depth,
            layers: owner ? totals.map((_, i) => layers[i] ?? fallback) : layers,
          };
        }),
      );
      const actions = rewards.filter((action) => action.layers.some((value) => value > 0n));
      if (
        totals.some(
          (value, i) => value !== actions.reduce((sum, act) => sum + (act.layers[i] ?? 0n), 0n),
        )
      )
        throw Error('changed');
      if (!actions.length) return null;
      return {
        group,
        owner,
        actions,
        totals: totals.slice(0, Math.max(...actions.map((a) => a.layers.length))),
      };
    }),
  );
  return { asset, groups: result.filter((item) => item !== null) };
}

export async function accountAsset(ctx: FeatureProps, address: Address, spender: Address) {
  const read = groupReader(ctx);
  const [asset, balance, allowance] = await Promise.all([
    readAsset(ctx, address),
    read<bigint>('LOVE20Token', 'balanceOf', [ctx.account], address),
    read<bigint>('LOVE20Token', 'allowance', [ctx.account, spender], address),
  ]);
  return { ...asset, balance, allowance };
}

export async function ownerIndex(ctx: FeatureProps) {
  const { token, memberId } = ctx;
  const read = groupReader(ctx);
  const [active, locked, asset, [member]] = await Promise.all([
    pages<bigint>((offset) =>
      read('GroupManager', 'actionIdsByGroupId', [token, memberId, ...page(offset)]),
    ),
    read<bigint>('GroupManager', 'activationStakeByGroupId', [token, memberId]),
    readAsset(ctx, token),
    members(ctx, [memberId]),
  ]);
  const registered = await pages<bigint>(async (offset) => {
    const [ids, count] = await read<[bigint[], bigint]>('Submit', 'proposalIds', [
      token,
      ...page(offset),
    ]);
    return [ids, count];
  });
  // Include registered actions even when no group has activated yet or this round has no votes.
  const actions = [];
  for (let i = 0; i < registered.length; i += 32) {
    const rows = await Promise.all(
      registered.slice(i, i + 32).map(async (id) => {
        const executor = await read<Address>('GroupManager', 'actionExecutor', [token, id]);
        if (executor === zeroAddress) return null;
        const [row, stake] = await Promise.all([
          proposal(ctx, token, id),
          read<bigint>('GroupManager', 'requiredGroupActivationStakeAmount', [token, id]),
        ]);
        if (!isAddressEqual(executor, row.executor)) throw Error('changed');
        return { ...row, stake, active: active.includes(id) };
      }),
    );
    actions.push(...rows.filter((row) => row !== null));
  }
  actions.sort((a, b) => Number(b.active) - Number(a.active));
  return { actions, locked, asset, member };
}

export async function ownerState(ctx: FeatureProps, id: bigint) {
  const { token, memberId } = ctx;
  const read = groupReader(ctx);
  const key = [token, id];
  const groupKey = [...key, memberId];
  const executor = await read<Address>('GroupManager', 'actionExecutor', key);
  if (executor === zeroAddress) return null;
  const [
    row,
    asset,
    [member],
    stake,
    locked,
    description,
    [active, activated, deactivated],
    chat,
    joinAsset,
    created,
  ] = await Promise.all([
    proposal(ctx, token, id),
    accountAsset(ctx, token, ctx.addresses.GroupManager),
    members(ctx, [memberId]),
    read<bigint>('GroupManager', 'requiredGroupActivationStakeAmount', key),
    read<bigint>('GroupManager', 'activationStakeByGroupId', [token, memberId]),
    read<string>('GroupManager', 'groupDescription', groupKey),
    read<[boolean, bigint, bigint, Address]>('GroupManager', 'groupActivation', groupKey),
    read<{ activated: boolean }>('GroupChat', 'chatInfo', [memberId]),
    read<Address>('GroupJoin', 'joinTokenAddress', key),
    read<bigint>('Submit', 'proposalCreatedRound', key),
  ]);
  if (!isAddressEqual(row.executor, executor)) throw Error('changed');
  return {
    ...row,
    asset,
    member,
    stake,
    locked,
    description,
    active,
    activated,
    deactivated,
    chat: chat.activated,
    joinAsset,
    created,
    phase: ctx.phase,
  };
}
export type OwnerState = NonNullable<Awaited<ReturnType<typeof ownerState>>>;

export async function roster(ctx: FeatureProps, state: OwnerState) {
  const read = groupReader(ctx);
  const items = await pages<{ id: bigint; amount: bigint }>(async (offset) => {
    const [ids, amounts, count] = await read<[bigint[], bigint[], bigint]>(
      'GroupJoin',
      'memberAmountsByGroupId',
      [ctx.token, ctx.phase - 1n, state.id, ctx.memberId, ...page(offset)],
    );
    if (ids.length !== amounts.length) throw Error('changed');
    return [ids.map((id, i) => ({ id, amount: amounts[i] })), count];
  });
  const [people, asset] = await Promise.all([
    members(
      ctx,
      items.map((row) => row.id),
    ),
    readAsset(ctx, state.joinAsset),
  ]);
  return { asset, items: people.map((member, i) => ({ ...member, amount: items[i].amount })) };
}

export async function listedForVerification(
  ctx: FeatureProps,
  token: Address,
  id: bigint,
  groupId: bigint,
) {
  if (ctx.phase < 2n) return false;
  const read = groupReader(ctx);
  const executor = await read<Address>('GroupManager', 'actionExecutor', [token, id]);
  if (!isAddressEqual(executor, ctx.addresses.GroupActionExecutor)) return undefined;
  const groups = await pages<bigint>((offset) =>
    read('GroupActionExecutor', 'verificationGroupIdsByActionId', [
      token,
      ctx.phase - 1n,
      id,
      ...page(offset),
    ]),
  );
  return groups.includes(groupId);
}

export async function relationAddress(ctx: FeatureProps) {
  const address = await groupReader(ctx)<Address>('GroupJoin', 'GROUP_MEMBER_RELATION_ADDRESS');
  if (!isAddressEqual(address, ctx.addresses.GroupMemberRelation)) throw Error('changed');
  return address;
}

export async function checkRecipients(ctx: FeatureProps, groupId: bigint, ids: bigint[]) {
  const read = groupReader(ctx);
  const relation = await relationAddress(ctx);
  const known = await read<boolean>(
    'GroupMemberRelation',
    'hasRelation',
    [groupId, ctx.memberId],
    relation,
  );
  const people = await members(ctx, ids);
  return Promise.all(
    people.map(async (member) => {
      const allowed =
        known ||
        (await read<boolean>('GroupMemberRelation', 'hasRelation', [groupId, member.id], relation));
      const error = !member.name ? 'noMember' : !allowed ? 'unrelated' : undefined;
      return { ...member, error } as const;
    }),
  );
}

export async function singleGrant(
  ctx: FeatureProps,
  asset: Address,
  groupId: bigint,
  memberId: bigint,
) {
  return groupReader(ctx)<Grant>('GroupJoin', 'providerQuota', [
    asset,
    groupId,
    ctx.memberId,
    memberId,
  ]);
}

export async function currentPosition(ctx: FeatureProps, grant: Grant) {
  if (!grant.usedAmount) return undefined;
  const join = await groupReader(ctx)<Position>('GroupJoin', 'joinInfo', [
    grant.boundTokenAddress,
    ctx.phase - 1n,
    grant.boundActionId,
    grant.memberId,
  ]);
  if (
    join.providerId !== grant.providerId ||
    join.groupId !== grant.groupId ||
    join.providerAmount !== grant.usedAmount
  )
    throw Error('changed');
  return join;
}

export type NamedGrant = Grant & { name: string; binding?: Awaited<ReturnType<typeof proposal>> };
export interface Bucket {
  group: Member;
  asset: Asset;
  grants: NamedGrant[];
  sums: ReturnType<typeof summarizeGrants>;
}

async function quotaIndex(ctx: FeatureProps, side: 'MemberId' | 'ProviderId') {
  const read = groupReader(ctx);
  const { memberId } = ctx;
  const assets = await pages<Address>((offset) =>
    read('GroupJoin', 'quotaTokenAddressesBy' + side, [memberId, ...page(offset)]),
  );
  const groups = new Map<bigint, Bucket[]>();
  const people = new Set<bigint>();
  for (const address of assets) {
    const key = [memberId, address];
    const [asset, ids] = await Promise.all([
      readAsset(ctx, address),
      pages<bigint>((offset) =>
        read('GroupJoin', 'quotaGroupIdsBy' + side, [...key, ...page(offset)]),
      ),
    ]);
    for (const group of await members(ctx, ids)) {
      const items = await pages<Grant>((offset) =>
        read('GroupJoin', 'providerQuotasBy' + side, [...key, group.id, ...page(offset)]),
      );
      const grants = await Promise.all(
        items.map(async (grant) => {
          const other = side === 'ProviderId' ? grant.memberId : grant.providerId;
          if (
            !isAddressEqual(grant.quotaTokenAddress, address) ||
            grant.groupId !== group.id ||
            (side === 'ProviderId' ? grant.providerId : grant.memberId) !== ctx.memberId
          )
            throw Error('changed');
          people.add(other);
          const [name, binding] = await Promise.all([
            read<string>('MemberNFT', 'memberName', [other]),
            grant.usedAmount
              ? proposal(ctx, grant.boundTokenAddress, grant.boundActionId)
              : undefined,
          ]);
          return { ...grant, name, binding };
        }),
      );
      const rows = groups.get(group.id) ?? [];
      rows.push({ asset, group, grants, sums: summarizeGrants(grants) });
      groups.set(group.id, rows);
    }
  }
  return { groups, count: people.size };
}

export async function readBook(ctx: FeatureProps) {
  const [received, offered] = await Promise.all([
    quotaIndex(ctx, 'MemberId'),
    quotaIndex(ctx, 'ProviderId'),
  ]);
  return { received, offered };
}
export type Book = Awaited<ReturnType<typeof readBook>>;

export async function groupChoices(ctx: FeatureProps, id?: bigint, groupId?: bigint) {
  const { token, memberId } = ctx;
  const read = groupReader(ctx);
  const [selected] = groupId ? await members(ctx, [groupId]) : [];
  if (groupId && !selected?.name) return null;
  if (!id) return { selected, options: [] };
  const address = await read<Address>('GroupJoin', 'joinTokenAddress', [token, id]);
  if (address === zeroAddress) return null;
  const [action, asset, ids, position] = await Promise.all([
    proposal(ctx, token, id),
    readAsset(ctx, address),
    pages<bigint>((offset) => read('GroupManager', 'activeGroupIds', [token, id, ...page(offset)])),
    ctx.phase > 1n
      ? read<Position>('GroupJoin', 'joinInfo', [token, ctx.phase - 1n, id, memberId])
      : undefined,
  ]);
  const options = await members(ctx, ids);
  return {
    action,
    asset,
    options,
    selected: selected ?? options.find((group) => group.id === position?.groupId),
  };
}

// The active group index spans communities. GroupJoin's token record identifies eligible
// actions even when their executor differs from the community's default executor.
export async function compatibleActions(
  ctx: FeatureProps,
  groupId: bigint,
  asset: Address,
  memberId: bigint,
) {
  const read = groupReader(ctx);
  const tokens = await pages<Address>((offset) =>
    read('GroupManager', 'tokenAddressesByGroupId', [groupId, ...page(offset)]),
  );
  const results = await Promise.all(
    tokens.map(async (token) => {
      const ids = await pages<bigint>((offset) =>
        read('GroupManager', 'actionIdsByGroupId', [token, groupId, ...page(offset)]),
      );
      return Promise.all(
        ids.map(async (id) => {
          const key = [token, id];
          const joinedToken = await read<Address>('GroupJoin', 'joinTokenAddress', key);
          if (!isAddressEqual(joinedToken, asset)) return null;
          const [action, executor, minimum, created, community, position] = await Promise.all([
            proposal(ctx, token, id),
            read<Address>('GroupManager', 'actionExecutor', key),
            read<bigint>('GroupJoin', 'minJoinAmount', key),
            read<bigint>('Submit', 'proposalCreatedRound', key),
            read<string>('LOVE20Token', 'symbol', [], token),
            ctx.phase > 1n
              ? read<Position>('GroupJoin', 'joinInfo', [token, ctx.phase - 1n, id, memberId])
              : undefined,
          ]);
          if (!isAddressEqual(executor, action.executor)) return null;
          const join = await read<Address>(
            'GroupActionExecutor',
            'GROUP_JOIN_ADDRESS',
            [],
            executor,
          );
          if (!isAddressEqual(join, ctx.addresses.GroupJoin)) return null;
          const open = created < ctx.phase;
          const maximum = open
            ? await read<bigint>('GroupActionExecutor', 'maxJoinAmount', key, executor)
            : 0n;
          return {
            ...action,
            community,
            minimum,
            maximum,
            open,
            position: position ?? {
              joinedRound: 0n,
              ownAmount: 0n,
              providerAmount: 0n,
              providerId: 0n,
              groupId: 0n,
            },
          };
        }),
      );
    }),
  );
  return results.flat().filter((item) => item !== null);
}
export type Choice = Awaited<ReturnType<typeof compatibleActions>>[number];
