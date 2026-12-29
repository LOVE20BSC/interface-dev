import {
  decodeErrorResult,
  encodeFunctionData,
  isAddressEqual,
  parseEventLogs,
  type Abi,
  type Address,
  type Hex,
  type Log,
} from 'viem';
import Submit from '../../../networks/abis/Submit.json';
import Vote from '../../../networks/abis/Vote.json';
import GroupActionExecutor from '../../../networks/abis/GroupActionExecutor.json';
import GroupServiceExecutor from '../../../networks/abis/GroupServiceExecutor.json';
import LpExecutor from '../../../networks/abis/LpExecutor.json';
import type { WriteRequest } from '../../../packages/chain/wallet';
import type { VoteItem } from '../../../packages/protocol/voting';
import { decodeConfig } from '../../../packages/protocol/voteProposal';
import { category, reader, type Snapshot } from '../overview/read';
import { allowance, candidateStatus, checkServiceTarget, submission, tokenInfo } from './read';

export interface ProposalBody {
  title: string;
  details: string;
  executor: Address;
  executorMode: 0 | 1;
  creationData: Hex;
}
export type Operation =
  | { type: 'vote'; items: VoteItem[] }
  | { type: 'submit'; id: bigint; data: Hex }
  | { type: 'create'; body: ProposalBody; data: Hex; assetDecimals?: number };

async function checkVote(ctx: Snapshot, round: bigint, items: VoteItem[]) {
  const read = reader(ctx);
  const [current, balance, valid] = await Promise.all([
    read<bigint>('Vote', 'currentRound'),
    allowance(ctx, round),
    Promise.all(
      items.map(async ({ id, verifier }) => {
        const [submitted, candidate] = await Promise.all([
          read<boolean>('Submit', 'isSubmitted', [ctx.token, round, id]),
          verifier ? candidateStatus(ctx, round, id, verifier) : undefined,
        ]);
        return { submitted, candidate };
      }),
    ),
  ]);
  if (current !== round) throw Error('roundChanged');
  if (
    !items.length ||
    items.some((item) => item.amount <= 0n) ||
    items.reduce((sum, item) => sum + item.amount, 0n) > balance.available
  )
    throw Error('insufficient');
  if (valid.some((item) => !item.submitted)) throw Error('changed');
  if (valid.some((item) => item.candidate && !item.candidate.accepts)) throw Error('unavailable');
}

async function checkSubmit(ctx: Snapshot, round: bigint, id?: bigint) {
  const read = reader(ctx);
  const [current, status, taken] = await Promise.all([
    read<bigint>('Submit', 'currentRound'),
    submission(ctx, round),
    id ? read<boolean>('Submit', 'isSubmitted', [ctx.token, round, id]) : false,
  ]);
  if (current !== round) throw Error('roundChanged');
  if (taken) throw Error('submitted');
  if (status.submitted) throw Error('used');
  if (status.full) throw Error('full');
  if (!status.canSubmit) throw Error('noPower');
}

async function checkCreation(ctx: Snapshot, op: Extract<Operation, { type: 'create' }>) {
  const { body } = op;
  if (!body.executorMode) return;
  const kind = category(body, ctx.addresses);
  if (kind === 'other') {
    const code = await ctx.client.getCode({ address: body.executor, blockNumber: ctx.blockNumber });
    if (!code || code === '0x') throw Error('invalidExecutor');
    return;
  }
  const config = decodeConfig(kind, body.creationData);
  if ('actionTokenAddress' in config) return checkServiceTarget(ctx, config.actionTokenAddress);
  const asset = await tokenInfo(ctx, config.joinTokenAddress, kind === 'lp');
  if (asset.decimals !== op.assetDecimals) throw Error('changed');
}

export function request(ctx: Snapshot, round: bigint, draft: Operation): WriteRequest {
  const op = structuredClone(draft);
  const { memberId, token } = ctx;
  const address = op.type === 'vote' ? ctx.addresses.Vote : ctx.addresses.Submit;
  const data =
    op.type === 'vote'
      ? encodeFunctionData({
          abi: Vote as Abi,
          functionName: 'vote',
          args: [
            token,
            memberId,
            op.items.map((item) => item.id),
            op.items.map((item) => item.amount),
            op.items.map((item) => item.data),
            round,
          ],
        })
      : encodeFunctionData({
          abi: Submit as Abi,
          functionName: op.type === 'create' ? 'submitNewProposal' : 'submit',
          args: [token, memberId, op.type === 'create' ? op.body : op.id, op.data, round],
        });
  return {
    address,
    data,
    memberId,
    async check(call) {
      if (
        !isAddressEqual(address, call.address) ||
        data !== call.data ||
        memberId !== call.memberId ||
        !memberId ||
        call.value
      )
        throw Error('changed');
      const blockNumber = await ctx.client.getBlockNumber({ cacheTime: 0 });
      const latest = { ...ctx, blockNumber };
      if (op.type === 'vote') await checkVote(latest, round, op.items);
      else await checkSubmit(latest, round, op.type === 'submit' ? op.id : undefined);
      if (op.type === 'create') await checkCreation(latest, op);
    },
  };
}

export function confirmLogs(ctx: Snapshot, round: bigint, op: Operation, logs: Log[]) {
  function events(abi: Abi, address: Address, eventName: string) {
    const filtered = logs.filter((log) => isAddressEqual(log.address, address));
    return parseEventLogs({ abi, logs: filtered, eventName, strict: true })
      .map((event) => event.args as Record<string, unknown>)
      .filter((args) => isAddressEqual(args.tokenAddress as Address, ctx.token));
  }
  const { memberId, addresses } = ctx;
  if (op.type === 'vote') {
    const cast = events(Vote as Abi, addresses.Vote, 'VoteCast').filter(
      (e) => e.round === round && e.voterId === memberId,
    );
    const assigned = events(
      GroupActionExecutor as Abi,
      addresses.GroupActionExecutor,
      'VerifierVoteRecorded',
    ).filter((e) => e.round === round && e.voterId === memberId);
    const expected = op.items.filter((item) => item.verifier);
    if (
      cast.length !== op.items.length ||
      assigned.length !== expected.length ||
      op.items.some(
        (item, i) => cast[i].proposalId !== item.id || cast[i].voteAmount !== item.amount,
      ) ||
      expected.some(
        (item, i) =>
          assigned[i].actionId !== item.id ||
          assigned[i].verifierId !== item.verifier ||
          assigned[i].voteAmountAdded !== item.amount,
      )
    )
      throw Error('unverified');
    return;
  }
  const sub = events(Submit as Abi, addresses.Submit, 'ProposalSubmitted').find(
    (e) => e.round === round && e.submitterId === memberId,
  );
  if (!sub || (op.type === 'submit' && sub.proposalId !== op.id)) throw Error('unverified');
  if (op.type === 'create') {
    const created = events(Submit as Abi, addresses.Submit, 'ProposalCreated').find(
      (e) => e.proposalId === sub.proposalId && e.authorId === memberId,
    );
    const { title, details, executor, executorMode, creationData } = op.body;
    if (
      !created ||
      created.title !== title ||
      created.details !== details ||
      !isAddressEqual(created.executor as Address, executor) ||
      created.executorMode !== executorMode ||
      created.creationData !== creationData.toLowerCase()
    )
      throw Error('unverified');
    const kind = category(op.body, addresses);
    if (kind !== 'other') {
      const definitions = {
        lp: [LpExecutor, 'LpActionCreated'],
        group: [GroupActionExecutor, 'GroupActionCreated'],
        service: [GroupServiceExecutor, 'ServiceActionCreated'],
      } as const;
      const [abi, name] = definitions[kind];
      const config = decodeConfig(kind, creationData);
      const action = events(abi as Abi, executor, name).find(
        (event) => event.actionId === sub.proposalId,
      );
      if (
        !action ||
        Object.entries(config).some(([key, expected]) => {
          const actual = action[key];
          if (!Array.isArray(expected)) return actual !== expected;
          return (
            !Array.isArray(actual) ||
            expected.length !== actual.length ||
            expected.some((value, index) => actual[index] !== value)
          );
        })
      )
        throw Error('unverified');
    }
  }
  return sub.proposalId as bigint;
}

const errors = [Vote, Submit, GroupActionExecutor, GroupServiceExecutor, LpExecutor]
  .flat()
  .filter((item) => item.type === 'error') as Abi;
export function revertReason(error: unknown) {
  let cause = error;
  while (cause && typeof cause === 'object') {
    if ('data' in cause && typeof cause.data === 'string' && cause.data.startsWith('0x')) {
      try {
        const { errorName, args } = decodeErrorResult({ abi: errors, data: cause.data as Hex });
        return errorName + '(' + (args ?? []).join(', ') + ')';
      } catch {
        return cause.data;
      }
    }
    cause = 'cause' in cause ? cause.cause : undefined;
  }
}
