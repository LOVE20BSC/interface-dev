import { hashKey, useQuery } from '@tanstack/react-query';
import { isAddressEqual, type Address } from 'viem';
import GroupChat from '../../../networks/abis/GroupChat.json';
import GroupAdmin from '../../../networks/abis/GroupAdmin.json';
import GroupChatBanList from '../../../networks/abis/GroupChatBanList.json';
import GroupMember from '../../../networks/abis/GroupMember.json';
import GroupMemberScopeSource from '../../../networks/abis/GroupMemberScopeSource.json';
import GroupJoinScopeSource from '../../../networks/abis/GroupJoinScopeSource.json';
import AdminBanSource from '../../../networks/abis/AdminBanSource.json';
import GovVotedBanSource from '../../../networks/abis/GovVotedBanSource.json';
import TokenGovManager from '../../../networks/abis/TokenGovManager.json';
import TokenMainManager from '../../../networks/abis/TokenMainManager.json';
import GroupActionMainManager from '../../../networks/abis/GroupActionMainManager.json';
import GroupActionGovManager from '../../../networks/abis/GroupActionGovManager.json';
import Stake from '../../../networks/abis/Stake.json';
import { deployment } from '../../../packages/chain/deployment';
import type { FeatureProps } from '../feature';
import { reader as snapshotReader, pages, readMessages, type Proposal } from '../overview/read';
import type { Message } from '../../../packages/protocol/chat';
import { copy } from './copy';

export const abis = {
  GroupChat,
  GroupAdmin,
  GroupChatBanList,
  GroupMember,
  GroupJoinScopeSource,
  GroupMemberScopeSource,
  AdminBanSource,
  GovVotedBanSource,
  TokenMainManager,
  TokenGovManager,
  GroupActionMainManager,
  GroupActionGovManager,
  Stake,
};
export type Contract = keyof typeof abis;
export type Page<T> = readonly [T[], bigint];
export function reader(ctx: FeatureProps) {
  return snapshotReader(ctx, abis);
}

export function scope(ctx: FeatureProps) {
  return [
    'chat',
    deployment.digest,
    ctx.addresses.GroupChat,
    ctx.token,
    ctx.account?.toLowerCase(),
    ctx.memberId,
  ].join(':');
}
export function chatOptions<T>(ctx: FeatureProps, parts: unknown[], queryFn: () => Promise<T>) {
  const key = hashKey([scope(ctx), ctx.client.uid, ctx.lang, ...parts]);
  return {
    queryKey: ['chat', key, String(ctx.blockNumber), ctx.blockHash],
    queryFn,
    staleTime: Infinity,
    gcTime: 30000,
  };
}
export function useChatQuery<T>(
  ctx: FeatureProps,
  parts: unknown[],
  queryFn: () => Promise<T>,
  enabled = true,
) {
  const options = chatOptions(ctx, parts, queryFn);
  return useQuery<T>({
    ...options,
    enabled,
    placeholderData: (previous, query) =>
      query &&
      query.queryKey[1] === options.queryKey[1] &&
      BigInt(String(query.queryKey[2])) < ctx.blockNumber
        ? previous
        : undefined,
  });
}

const managers = [
  'TokenMainManager',
  'TokenGovManager',
  'GroupActionMainManager',
  'GroupActionGovManager',
] as const;
export type Manager = (typeof managers)[number];
export type Room = {
  id: bigint;
  title: string;
  activated: boolean;
  manager?: Manager;
  action?: bigint;
  foreign?: boolean;
};
export type ChatInfo = {
  groupId: bigint;
  owner: Address;
  activated: boolean;
  postingAllowed: boolean;
  scopeSource: Address;
  banSource: Address;
  beforePostPlugin: Address;
  afterPostPlugin: Address;
};

export async function namesFor(ctx: FeatureProps, ids: bigint[]) {
  const read = reader(ctx);
  return new Map(
    await Promise.all(
      [...new Set(ids)].map(
        async (id) => [id, await read<string>('MemberNFT', 'memberName', [id])] as const,
      ),
    ),
  );
}

export async function roomFor(ctx: FeatureProps, id: bigint, info: ChatInfo): Promise<Room> {
  const t = copy[ctx.lang];
  const read = reader(ctx);
  const manager = managers.find((key) => isAddressEqual(ctx.addresses[key], info.owner));
  if (!manager) {
    const name = await read<string>('MemberNFT', 'memberName', [id]);
    return { id, title: name + ' · ' + t.chain, activated: info.activated };
  }
  const [token, action] = manager.startsWith('GroupAction')
    ? await read<[Address, bigint]>(manager, 'actionByGroupId', [id])
    : ([await read<Address>(manager, 'tokenAddressByGroupId', [id]), undefined] as const);
  const title = action
    ? (await read<Proposal[]>('Submit', 'proposalInfosByProposalIds', [token, [action]]))[0].body
        .title
    : await read<string>('LOVE20Token', 'symbol', [], token);
  return {
    id,
    manager,
    action,
    title: title + ' · ' + t[manager],
    activated: info.activated,
    foreign: !isAddressEqual(token, ctx.token),
  };
}

export async function memberRooms(ctx: FeatureProps) {
  const { memberId, token } = ctx;
  if (!memberId) return [];
  const read = reader(ctx);
  const ids = new Set([memberId]);
  const groups = await pages((offset) =>
    read<Page<bigint>>('GroupJoin', 'currentGroupIdsByMemberId', [memberId, offset, 32n, true]),
  );
  const eligible = await Promise.all(
    groups.map(async (id) => {
      const tokens = await pages((offset) =>
        read<Page<Address>>('GroupJoin', 'currentTokenAddressesByGroupIdByMemberId', [
          id,
          memberId,
          offset,
          32n,
          true,
        ]),
      );
      return tokens.some((address) => isAddressEqual(address, token));
    }),
  );
  groups.forEach((id, index) => {
    if (eligible[index]) ids.add(id);
  });
  const infos = await read<ChatInfo[]>('GroupChat', 'chatInfosByGroupIds', [[...ids]]);
  return Promise.all(
    infos
      .filter((info) => info.activated || info.groupId === memberId)
      .map((info) => roomFor(ctx, info.groupId, info)),
  );
}

async function recentVotes(ctx: FeatureProps) {
  const read = reader(ctx);
  const [round, span] = await Promise.all([
    read<bigint>('Vote', 'currentRound'),
    read<bigint>('GroupActionGovManager', 'RECENT_ROUNDS'),
  ]);
  const ids = new Set<bigint>();
  for (let i = 0n; i < span && i < round; i++) {
    const actions = await pages(async (offset) => {
      const [page, , count] = await read<[bigint[], bigint[], bigint]>(
        'Vote',
        'votedProposalIdsByMemberId',
        [ctx.token, round - i, ctx.memberId, offset, 32n, true],
      );
      return [page, count] as const;
    });
    actions.forEach((id) => ids.add(id));
  }
  return ids;
}

export async function managedId(ctx: FeatureProps, manager: Manager, action?: bigint) {
  const read = reader(ctx);
  return action
    ? read<bigint>(manager, 'groupIdByActionId', [ctx.token, action])
    : read<bigint>(manager, 'groupIdByTokenAddress', [ctx.token]);
}

async function joinedActions(ctx: FeatureProps) {
  const read = reader(ctx);
  const groups = await Promise.all(
    (['LpExecutor', 'GroupJoin'] as const).map((contract) =>
      pages((offset) =>
        read<Page<bigint>>(contract, 'currentActionIdsByMemberId', [
          ctx.token,
          ctx.memberId,
          offset,
          32n,
          true,
        ]),
      ),
    ),
  );
  return groups.flat();
}

export async function recommendations(ctx: FeatureProps, action?: bigint) {
  const t = copy[ctx.lang];
  const read = reader(ctx);
  const rooms: Promise<Room>[] = [];
  async function add(manager: Manager, title: string, action?: bigint) {
    const id = await managedId(ctx, manager, action);
    return { manager, title: title + ' · ' + t[manager], id, activated: !!id, action };
  }
  if (!action) {
    rooms.push(add('TokenMainManager', ctx.symbol));
    if (!ctx.memberId || !ctx.phase) return Promise.all(rooms);
  }
  const [gov, joined, voted] = action
    ? ([0n, [action], new Set([action])] as const)
    : await Promise.all([
        read<bigint>('Stake', 'govPower', [ctx.token, ctx.phase, ctx.memberId]),
        joinedActions(ctx),
        recentVotes(ctx),
      ]);
  if (gov) rooms.push(add('TokenGovManager', ctx.symbol));
  const ids = [...new Set([...joined, ...voted])];
  for (let i = 0; i < ids.length; i += 24) {
    const proposals = await read<Proposal[]>('Submit', 'proposalInfosByProposalIds', [
      ctx.token,
      ids.slice(i, i + 24),
    ]);
    for (const {
      head: { id },
      body,
    } of proposals) {
      if (body.executorMode !== 1) continue;
      if (joined.includes(id)) rooms.push(add('GroupActionMainManager', body.title, id));
      if (voted.has(id)) rooms.push(add('GroupActionGovManager', body.title, id));
    }
  }
  return Promise.all(rooms);
}

async function limitsFor(ctx: FeatureProps) {
  const read = reader(ctx);
  const [maxBytes, maxMentions, maxAdmins] = await Promise.all([
    read<bigint>('GroupChat', 'MAX_CONTENT_LENGTH'),
    read<bigint>('GroupChat', 'MAX_MENTIONED_SENDER_IDS'),
    read<bigint>('GroupAdmin', 'MAX_ADMIN_IDS'),
  ]);
  return { maxBytes, maxMentions, maxAdmins };
}

export async function checkChatBindings(ctx: FeatureProps) {
  const read = reader(ctx);
  const links = [
    ['GroupChat', 'GROUP_ADDRESS', 'MemberNFT'],
    ['GroupChat', 'GROUP_ADMIN_ADDRESS', 'GroupAdmin'],
    ['GroupAdmin', 'GROUP_ADDRESS', 'MemberNFT'],
    ['GroupMember', 'GROUP_ADMIN_ADDRESS', 'GroupAdmin'],
    ['GroupChatBanList', 'GROUP_ADMIN_ADDRESS', 'GroupAdmin'],
    ['AdminBanSource', 'GROUP_BAN_LIST_ADDRESS', 'GroupChatBanList'],
    ['GovVotedBanSource', 'GROUP_ADDRESS', 'MemberNFT'],
    ['GroupMemberScopeSource', 'GROUP_MEMBER_ADDRESS', 'GroupMember'],
    ['GroupJoinScopeSource', 'GROUP_MEMBER_ADDRESS', 'GroupMember'],
    ['GroupJoinScopeSource', 'GROUP_ACTION_EXECUTOR_ADDRESS', 'GroupActionExecutor'],
  ] as const;
  await Promise.all(
    links.map(async ([contract, getter, target]) => {
      if (!isAddressEqual(await read<Address>(contract, getter), ctx.addresses[target]))
        throw Error('changed');
    }),
  );
}

export async function roomState(ctx: FeatureProps, id: bigint) {
  const read = reader(ctx);
  const [info, [allowed, reason], admin, limits] = await Promise.all([
    read<ChatInfo>('GroupChat', 'chatInfo', [id]),
    read<[boolean, number]>('GroupChat', 'canPost', [id, ctx.memberId]),
    ctx.memberId ? read<boolean>('GroupAdmin', 'isAdminId', [id, ctx.memberId]) : false,
    limitsFor(ctx),
    checkChatBindings(ctx),
  ]);
  const room = await roomFor(ctx, id, info);
  const owner = ctx.memberId === id && !!ctx.account && isAddressEqual(ctx.account, info.owner);
  const operator = owner || admin;
  const listed = isAddressEqual(info.banSource, ctx.addresses.AdminBanSource);
  const governed =
    !!room.manager && isAddressEqual(info.banSource, ctx.addresses.GovVotedBanSource);
  return { id, room, info, owner, admin, operator, allowed, reason, listed, governed, ...limits };
}
export type RoomState = Awaited<ReturnType<typeof roomState>>;

export async function timeline(ctx: FeatureProps, id: bigint, focus?: bigint) {
  const read = reader(ctx);
  let messages: Message[];
  let count: bigint;
  const names = new Map<bigint, string>();
  if (focus) {
    const offset = focus > 5n ? focus - 5n : 0n;
    [messages, count] = await read<Page<Message>>('GroupChat', 'messages', [
      id,
      offset,
      12n,
      false,
    ]);
  } else {
    const recent = await readMessages(ctx, id, 0n);
    messages = recent.items.slice().reverse();
    count = recent.count;
    recent.items.forEach((item) => {
      if (item.sender) names.set(item.senderId, item.sender);
    });
  }
  const quotes = new Map(messages.map((item) => [item.messageId, item]));
  const missing = new Set(
    messages.map((item) => item.quotedMessageId).filter((quote) => quote && !quotes.has(quote)),
  );
  await Promise.all(
    [...missing].map(async (quote) =>
      quotes.set(quote, await read<Message>('GroupChat', 'message', [id, quote])),
    ),
  );
  const ids = messages
    .flatMap((item) => [item.senderId, ...item.mentionedSenderIds])
    .filter((sender) => !names.has(sender));
  (await namesFor(ctx, ids)).forEach((name, sender) => names.set(sender, name));
  return { messages, count, names, quotes };
}
