import { isAddressEqual, type Abi, type Address, type PublicClient, type Hex } from 'viem';
import GroupActionExecutor from '../../../networks/abis/GroupActionExecutor.json';
import GroupChat from '../../../networks/abis/GroupChat.json';
import GroupJoin from '../../../networks/abis/GroupJoin.json';
import LOVE20Token from '../../../networks/abis/LOVE20Token.json';
import LpExecutor from '../../../networks/abis/LpExecutor.json';
import MemberNFT from '../../../networks/abis/MemberNFT.json';
import Phase from '../../../networks/abis/Phase.json';
import Submit from '../../../networks/abis/Submit.json';
import Vote from '../../../networks/abis/Vote.json';

const abis = {
  GroupActionExecutor,
  GroupChat,
  GroupJoin,
  LOVE20Token,
  LpExecutor,
  MemberNFT,
  Phase,
  Submit,
  Vote,
};
export interface Snapshot {
  client: PublicClient;
  addresses: Readonly<Record<string, Address>>;
  token: Address;
  memberId: bigint;
  blockNumber: bigint;
  remaining?: bigint;
}
export type Section = 'actions' | 'governance' | 'joined' | 'chats';
type Page<T> = readonly [readonly T[], bigint];
type Submission = { proposalId: bigint; submitterId: bigint };
export interface Proposal {
  head: { id: bigint; author: bigint; createAtBlock?: bigint };
  body: {
    title: string;
    details: string;
    executor: Address;
    executorMode: number;
    creationData?: Hex;
  };
}
export const categories = ['lp', 'group', 'service', 'other'] as const;
export type Category = (typeof categories)[number];
export interface Row extends Proposal {
  kind: Category;
  votes: bigint;
  myVotes?: bigint;
  joined?: boolean;
  submitter?: bigint;
}

export function reader<Extra extends Record<string, unknown> = Record<never, never>>(
  { client, addresses, blockNumber }: Snapshot,
  extra?: Extra,
) {
  const available: Record<string, unknown> = { ...abis, ...extra };
  return <T>(
    contract: keyof typeof abis | (keyof Extra & string),
    functionName: string,
    args: readonly unknown[] = [],
    address = addresses[contract],
  ) =>
    client.readContract({
      address,
      abi: available[contract] as Abi,
      functionName,
      args,
      blockNumber,
    }) as Promise<T>;
}

export async function pages<T>(fetch: (offset: bigint) => Promise<Page<T>>) {
  const result: T[] = [];
  for (;;) {
    const [items, count] = await fetch(BigInt(result.length));
    result.push(...items);
    if (BigInt(result.length) >= count) return result;
    if (!items.length) throw Error('Incomplete index');
  }
}

export function category(
  { executor, executorMode }: Proposal['body'],
  addresses: Snapshot['addresses'],
): Category {
  if (executorMode !== 1) return 'other';
  if (isAddressEqual(executor, addresses.LpExecutor)) return 'lp';
  if (isAddressEqual(executor, addresses.GroupActionExecutor)) return 'group';
  if (isAddressEqual(executor, addresses.GroupServiceExecutor)) return 'service';
  return 'other';
}

async function joinedIds(ctx: Snapshot) {
  if (!ctx.memberId) return undefined;
  const read = reader(ctx);
  const indexes = await Promise.all(
    (['LpExecutor', 'GroupJoin'] as const).map((contract) =>
      pages((offset) =>
        read<Page<bigint>>(contract, 'currentActionIdsByMemberId', [
          ctx.token,
          ctx.memberId,
          offset,
          32n,
          false,
        ]),
      ),
    ),
  );
  return new Set(indexes.flat());
}

export async function readList(ctx: Snapshot, section: Exclude<Section, 'chats'>) {
  const read = reader(ctx);
  const { token, memberId, addresses, blockNumber } = ctx;
  const phase = await read<bigint>('Phase', 'currentPhase');
  const joinRound = phase > 1n ? phase - 1n : 0n;
  const round = section === 'governance' ? phase : joinRound;
  const rows: Row[] = [];
  if (!round || (section === 'joined' && !memberId))
    return { round, joinRound, rows, blockNumber, remaining: undefined };
  const [submissions, voted, joined, totalVotes, remaining] = await Promise.all([
    section === 'governance'
      ? pages((offset) =>
          read<Page<Submission>>('Submit', 'submitInfos', [token, round, offset, 32n, false]),
        )
      : [],
    section === 'actions'
      ? pages((offset) =>
          read<Page<bigint>>('Vote', 'votedProposalIds', [token, round, offset, 32n, false]),
        )
      : [],
    joinRound ? joinedIds(ctx) : undefined,
    read<bigint>('Vote', 'totalVoteAmount', [token, round]),
    ctx.remaining ??
      read<[bigint, bigint]>('Phase', 'phaseInfo', [phase + 1n]).then(
        ([next]) => next - blockNumber,
      ),
  ]);
  const submitters = new Map(submissions.map((item) => [item.proposalId, item.submitterId]));
  // Long-lived positions can still be joined even when this round has no votes for them.
  const ids =
    section === 'joined'
      ? Array.from(joined ?? [])
      : section === 'actions'
        ? voted
        : [...submitters.keys()];
  for (let offset = 0; offset < ids.length; offset += 24) {
    const batch = ids.slice(offset, offset + 24);
    const [proposals, votes, myVotes] = await Promise.all([
      read<Proposal[]>('Submit', 'proposalInfosByProposalIds', [token, batch]),
      Promise.all(
        batch.map((id) => read<bigint>('Vote', 'voteAmountByProposalId', [token, round, id])),
      ),
      memberId
        ? read<bigint[]>('Vote', 'voteAmountsByMemberIdByProposalIds', [
            token,
            round,
            memberId,
            batch,
          ])
        : undefined,
    ]);
    if (proposals.length !== batch.length || (myVotes && myVotes.length !== batch.length))
      throw Error('Incomplete proposal page');
    proposals.forEach((proposal, index) => {
      const id = proposal.head.id;
      if (id !== batch[index]) throw Error('Unexpected proposal ID');
      rows.push({
        ...proposal,
        kind: category(proposal.body, addresses),
        votes: votes[index],
        myVotes: myVotes?.[index],
        joined: joined?.has(id),
        submitter: submitters.get(id),
      });
    });
  }
  rows.sort((a, b) => categories.indexOf(a.kind) - categories.indexOf(b.kind));
  return { round, joinRound, rows, totalVotes, blockNumber, remaining };
}

// A later block can reuse the last coherent list while it loads. At a phase
// boundary (or a chain rewind), even the meaning of a proposal row may change.
export function samePhase(previous: Awaited<ReturnType<typeof readList>>, next: Snapshot) {
  if (previous.remaining === undefined || next.blockNumber < previous.blockNumber) return false;
  const end = previous.blockNumber + previous.remaining;
  return (
    next.blockNumber < end &&
    (next.remaining === undefined || next.blockNumber + next.remaining === end)
  );
}

type Join = {
  groupId: bigint;
  joinedRound: bigint;
  ownAmount: bigint;
  providerId: bigint;
  providerAmount: bigint;
};

export async function readParticipation(
  ctx: Snapshot,
  row: Row,
  joinRound: bigint,
  includeFields = true,
) {
  const read = reader(ctx);
  const { memberId, token } = ctx;
  const id = row.head.id;
  const key = [token, joinRound, id, memberId];
  const lp = row.kind === 'lp';
  const [address, group, amount, fields] = await Promise.all([
    read<Address>(lp ? 'LpExecutor' : 'GroupJoin', 'joinTokenAddress', [token, id]),
    lp ? undefined : read<Join>('GroupJoin', 'joinInfo', key),
    lp ? read<bigint>('LpExecutor', 'joinedAmountByMemberId', key) : undefined,
    lp || !includeFields
      ? undefined
      : read<[string[], string[]]>('GroupJoin', 'verificationInfosByRound', key),
  ]);
  const [symbol, decimals] = await Promise.all([
    read<string>('LOVE20Token', 'symbol', [], address),
    read<number>('LOVE20Token', 'decimals', [], address),
  ]);
  const total = group ? group.ownAmount + group.providerAmount : amount;
  if (!total) throw Error('Participation index does not match balance');
  return { address, symbol, decimals, group, total, fields };
}

export async function readElection(ctx: Snapshot, row: Row, round: bigint) {
  const read = reader(ctx);
  const key = [ctx.token, round, row.head.id];
  const [id, votes, status] = await read<[bigint, bigint, number]>(
    'GroupActionExecutor',
    'verifierElectionByRound',
    key,
  );
  const name = id ? await read<string>('MemberNFT', 'memberName', [id]) : undefined;
  const choices: { id: bigint; name: string; votes: bigint }[] = [];
  // One voter can support several verifiers or vote for the action without choosing any.
  if (row.myVotes) {
    const verifierIds = await pages((offset) =>
      read<Page<bigint>>('GroupActionExecutor', 'votedVerifierIdsByRound', [
        ...key,
        offset,
        32n,
        false,
      ]),
    );
    for (const verifierId of verifierIds) {
      let offset = 0n;
      for (;;) {
        const [voters, amounts, count] = await read<[bigint[], bigint[], bigint]>(
          'GroupActionExecutor',
          'voterIdsByVerifierId',
          [...key, verifierId, offset, 64n, false],
        );
        const index = voters.indexOf(ctx.memberId);
        if (index >= 0) {
          const verifierName = await read<string>('MemberNFT', 'memberName', [verifierId]);
          choices.push({ id: verifierId, name: verifierName, votes: amounts[index] });
          break;
        }
        offset += BigInt(voters.length);
        if (offset >= count) break;
        if (!voters.length) throw Error('Incomplete voter index');
      }
    }
  }
  return { id, name, votes, status, choices };
}

interface Chat {
  groupId: bigint;
  postingAllowed: boolean;
}
interface Message {
  groupId: bigint;
  senderAddress: Address;
  blockNumber: bigint;
  mentionedSenderIds: bigint[];
  mentionAll: boolean;
  quotedMessageId: bigint;
  messageId: bigint;
  senderId: bigint;
  content: string;
  timestamp: bigint;
  phase: bigint;
}

export async function readChats(ctx: Snapshot, offset: bigint) {
  const read = reader(ctx);
  const [ids, count] = await read<Page<bigint>>('GroupChat', 'groupIds', [offset, 12n, true]);
  const [chats, names] = await Promise.all([
    read<Chat[]>('GroupChat', 'chatInfosByGroupIds', [ids]),
    Promise.all(ids.map((id) => read<string>('MemberNFT', 'memberName', [id]))),
  ]);
  return { items: chats.map((chat, index) => ({ ...chat, name: names[index] })), count };
}

export async function readMessages(ctx: Snapshot, groupId: bigint, offset: bigint) {
  const read = reader(ctx);
  const [messages, count] = await read<Page<Message>>('GroupChat', 'messages', [
    groupId,
    offset,
    20n,
    true,
  ]);
  const ids = [...new Set(messages.map((message) => message.senderId))];
  const names = new Map(
    await Promise.all(
      ids.map(async (id) => [id, await read<string>('MemberNFT', 'memberName', [id])] as const),
    ),
  );
  return {
    items: messages.map((message) => ({ ...message, sender: names.get(message.senderId) })),
    count,
  };
}
