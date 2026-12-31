import {
  decodeErrorResult,
  encodeFunctionData,
  isAddressEqual,
  parseEventLogs,
  type Abi,
  type Hex,
} from 'viem';
import GroupJoin from '../../../networks/abis/GroupJoin.json';
import GroupManager from '../../../networks/abis/GroupManager.json';
import LpExecutor from '../../../networks/abis/LpExecutor.json';
import { ensureAllowance } from '../../../packages/chain/allowance';
import {
  canWithdraw,
  sourceLimits,
  validField,
  type Quota,
} from '../../../packages/protocol/action';
import type { FeatureProps } from '../feature';
import { actionReader, readAction, groupParticipation, type Action } from './read';

export type Operation =
  | { kind: 'join'; amount: bigint; groupId: bigint; providerId: bigint; values: string[] }
  | { kind: 'withdraw'; amount: bigint }
  | { kind: 'exit' }
  | { kind: 'updateVerificationInfo'; values: string[] };

const sameFields = (left: string[], right: string[]) =>
  left.length === right.length && left.every((field, i) => field === right[i]);

async function validate(ctx: FeatureProps, action: Action, op: Operation) {
  const latest = { ...ctx, blockNumber: await ctx.client.getBlockNumber({ cacheTime: 0 }) };
  const { round, lp, id, position } = action;
  const read = actionReader(latest);
  const [now, [next], [executor, mode]] = await Promise.all([
    readAction(latest, id, lp, round, action.executor),
    read<[bigint, bigint]>('Phase', 'phaseInfo', [round + 2n]),
    read<[typeof action.executor, number]>('Submit', 'proposalExecutor', [ctx.token, id]),
  ]);
  if (next <= latest.blockNumber + 1n) throw Error('roundChanged');
  if (action.sharedJoin && !(await groupParticipation(latest, id, executor)))
    throw Error('changed');
  if (
    mode !== 1 ||
    !isAddressEqual(executor, action.executor) ||
    !isAddressEqual(now.address, action.address) ||
    !isAddressEqual(now.spender, action.spender) ||
    !isAddressEqual(ctx.token, action.token) ||
    ctx.memberId !== action.memberId ||
    now.position.ownAmount !== position.ownAmount ||
    now.position.providerAmount !== position.providerAmount ||
    now.position.providerId !== position.providerId ||
    now.position.groupId !== position.groupId ||
    !sameFields(now.fields, action.fields)
  )
    throw Error('changed');
  if (op.kind !== 'join' && !now.total) throw Error('changed');
  if ('values' in op) {
    const expected = op.kind === 'join' && now.total ? 0 : now.schema[0].length;
    if (op.values.length !== expected || !op.values.every(validField)) throw Error('invalidFields');
  }
  if (op.kind === 'withdraw' && !canWithdraw(position.ownAmount, op.amount, now.minimum))
    throw Error('withdrawMin');
  if (op.kind !== 'join') return;
  if (!lp) {
    if (position.groupId && op.groupId !== position.groupId) throw Error('otherGroup');
    if (!(await read<boolean>('GroupManager', 'isGroupActive', [ctx.token, id, op.groupId])))
      throw Error('inactive');
  }
  const quota = op.providerId
    ? await read<Quota>('GroupJoin', 'providerQuota', [
        now.address,
        op.groupId,
        op.providerId,
        ctx.memberId,
      ])
    : undefined;
  const { min, limit, reason } = sourceLimits(now, quota);
  if (reason) throw Error(reason);
  if (op.amount < min || op.amount > limit) throw Error('changed');
}

function argumentsFor(action: Action, op: Operation) {
  const { token, id, memberId } = action;
  if (op.kind === 'join' && !action.lp)
    return [token, id, op.groupId, memberId, op.amount, op.providerId, op.values];
  const base = [token, id, memberId];
  if (op.kind === 'updateVerificationInfo') return [...base, op.values];
  if (op.kind === 'exit') return base;
  return [...base, op.amount];
}

export async function submitAction(
  ctx: FeatureProps,
  action: Action,
  operation: Operation,
  signing: () => void,
) {
  const op = structuredClone(operation);
  const { memberId, lp, spender, address, token, id, round } = action;
  const abi = (lp ? LpExecutor : GroupJoin) as Abi;
  const data = encodeFunctionData({ abi, functionName: op.kind, args: argumentsFor(action, op) });
  const recheck = () => validate(ctx, action, op);
  if (op.kind === 'join' && !op.providerId) {
    await ensureAllowance(ctx, address, spender, op.amount, action.allowance, recheck);
  }
  signing();
  const hash = await ctx.send({
    address: spender,
    memberId,
    data,
    async check(call) {
      if (
        call.data !== data ||
        call.memberId !== memberId ||
        call.value ||
        !isAddressEqual(call.address, spender)
      )
        throw Error('changed');
      await recheck();
    },
  });
  const receipt = await ctx.client.getTransactionReceipt({ hash });
  const eventName =
    (lp ? 'Lp' : 'GroupAction') +
    (
      {
        join: 'Joined',
        withdraw: 'Withdrawn',
        exit: 'Exited',
        updateVerificationInfo: 'VerificationInfoUpdated',
      } as const
    )[op.kind];
  const events = parseEventLogs({
    abi,
    logs: receipt.logs.filter((log) => isAddressEqual(log.address, spender)),
    eventName,
  });
  const matched = events.some((event) => {
    const args = event.args as unknown as {
      tokenAddress: Hex;
      actionId: bigint;
      memberId: bigint;
      round: bigint;
      amount: bigint;
      groupId: bigint;
      providerId: bigint;
      verificationValues: string[];
    };
    return (
      isAddressEqual(args.tokenAddress, token) &&
      args.actionId === id &&
      args.memberId === memberId &&
      args.round === round &&
      (!('amount' in op) || args.amount === op.amount) &&
      (lp || !('values' in op) || sameFields(args.verificationValues, op.values)) &&
      (lp ||
        op.kind !== 'join' ||
        (args.groupId === op.groupId && args.providerId === op.providerId))
    );
  });
  return { hash, matched, blockNumber: receipt.blockNumber };
}

// viem wraps revert data differently for wallet, eth_call and multicall errors.
export function actionError(error: unknown): string {
  for (
    let item = error;
    item && typeof item === 'object';
    item = 'cause' in item ? item.cause : null
  ) {
    if ('errorName' in item && typeof item.errorName === 'string') return item.errorName;
    if ('data' in item && typeof item.data === 'string' && item.data.startsWith('0x')) {
      try {
        return decodeErrorResult({
          abi: [...GroupJoin, ...GroupManager, ...LpExecutor] as Abi,
          data: item.data as Hex,
        }).errorName;
      } catch {
        /* A wallet may use data for a non-ABI message. */
      }
    }
  }
  return error instanceof Error ? error.message : 'failed';
}
