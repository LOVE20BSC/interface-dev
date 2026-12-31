import { encodeFunctionData, isAddressEqual, parseEventLogs, type Abi, type Hex } from 'viem';
import GroupManager from '../../../networks/abis/GroupManager.json';
import GroupJoin from '../../../networks/abis/GroupJoin.json';
import { ensureAllowance } from '../../../packages/chain/allowance';
import { sameGrant, type Grant, type Allocation } from '../../../packages/protocol/groups';
import type { Position } from '../../../packages/protocol/action';
import type { FeatureProps } from '../feature';
import {
  accountAsset,
  checkRecipients,
  currentPosition,
  groupReader,
  listedForVerification,
  ownerState,
  singleGrant,
  type OwnerState,
  type Asset,
} from './read';

export type GroupOperation = 'activateGroup' | 'setGroupDescription' | 'deactivateGroup';
export type QuotaOperation =
  'addProviderQuotas' | 'withdrawProviderQuotas' | 'removeProviderQuotas';
export interface Confirmation {
  hash: Hex;
  verified: boolean;
  callbackFailed?: boolean;
  listed?: boolean;
  balance?: bigint;
}
type Event = { eventName: string; args: Record<string, unknown> };
interface Plan {
  contract: 'GroupManager' | 'GroupJoin';
  functionName: GroupOperation | QuotaOperation;
  args: unknown[];
  asset: Asset & { allowance: bigint };
  deposit: bigint;
  validate: (now: FeatureProps) => Promise<void>;
  confirm: (now: FeatureProps, events: Event[]) => Promise<Omit<Confirmation, 'hash'>>;
}

async function execute(ctx: FeatureProps, plan: Plan): Promise<Confirmation> {
  const { contract, functionName, args, asset, deposit, validate, confirm } = plan;
  const { client, memberId } = ctx;
  const address = ctx.addresses[contract];
  const abi = (contract === 'GroupManager' ? GroupManager : GroupJoin) as Abi;
  const data = encodeFunctionData({ abi, functionName, args });
  async function recheck() {
    const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
    const latest = { ...ctx, blockNumber };
    const read = groupReader(latest);
    const [phase, [next]] = await Promise.all([
      read<bigint>('Phase', 'currentPhase'),
      read<[bigint, bigint]>('Phase', 'phaseInfo', [ctx.phase + 1n]),
    ]);
    if (phase !== ctx.phase || blockNumber + 1n >= next) throw Error('roundChanged');
    await validate(latest);
  }
  if (deposit)
    await ensureAllowance(ctx, asset.address, address, deposit, asset.allowance, recheck);
  const hash = await ctx.send({
    address,
    memberId,
    data,
    async check(call) {
      if (
        call.memberId !== memberId ||
        call.data !== data ||
        call.value ||
        !isAddressEqual(call.address, address)
      )
        throw Error('changed');
      await recheck();
    },
  });
  try {
    const receipt = await client.getTransactionReceipt({ hash });
    const events = parseEventLogs({
      abi,
      logs: receipt.logs.filter((log) => isAddressEqual(log.address, address)),
    }) as unknown as Event[];
    const now = { ...ctx, blockNumber: receipt.blockNumber };
    const phase = await groupReader(now)<bigint>('Phase', 'currentPhase');
    const state = await confirm({ ...now, phase }, events);
    return {
      hash,
      ...state,
      callbackFailed: events.some(
        (e) =>
          e.eventName === 'GroupJoinCallbackFailed' ||
          e.eventName === 'GroupDeactivationCallbackFailed',
      ),
    };
  } catch {
    // send has already confirmed the transaction. A later read failure must not invite resubmission.
    return { hash, verified: false };
  }
}

export async function submitGroup(
  ctx: FeatureProps,
  state: OwnerState,
  kind: GroupOperation,
  description: string,
) {
  const { token, memberId } = ctx;
  const { id, stake } = state;
  const args: unknown[] = [token, id, memberId];
  const deactivate = kind === 'deactivateGroup';
  const activate = kind === 'activateGroup';
  const deposit = activate ? stake : 0n;
  if (!deactivate) args.push(description);
  return execute(ctx, {
    contract: 'GroupManager',
    functionName: kind,
    args,
    asset: state.asset,
    deposit,
    async validate(now) {
      const latest = await ownerState(now, id);
      if (
        !latest ||
        latest.active !== state.active ||
        latest.active === activate ||
        latest.activated !== state.activated ||
        latest.description !== state.description ||
        latest.stake !== stake ||
        latest.asset.balance < deposit ||
        !isAddressEqual(latest.executor, state.executor) ||
        state.member.id !== memberId ||
        !isAddressEqual(state.token, token) ||
        state.phase !== now.phase ||
        (deactivate && now.phase <= latest.activated)
      )
        throw Error('changed');
    },
    async confirm(now, events) {
      const event = activate
        ? 'GroupActivated'
        : deactivate
          ? 'GroupDeactivated'
          : 'GroupDescriptionChanged';
      const matched = events.some(
        ({ eventName, args: a }) =>
          eventName === event &&
          a.tokenAddress === token &&
          a.actionId === id &&
          a.groupId === memberId &&
          a.phase === now.phase &&
          (deactivate || a.description === description) &&
          (activate || deactivate
            ? a.stakeAmount === stake
            : a.prevDescription === state.description),
      );
      const [result, listed] = await Promise.all([
        ownerState(now, id),
        listedForVerification(now, token, id, memberId),
      ]);
      const verified =
        matched &&
        !!result &&
        result.active === !deactivate &&
        (deactivate || result.description === description);
      return { verified, listed, balance: result?.asset.balance };
    },
  });
}

export interface AllocationRequest {
  kind: QuotaOperation;
  asset: Asset & { allowance: bigint };
  groupId: bigint;
  rows: Allocation[];
  prior: Grant[];
  own?: bigint;
}
export async function submitQuota(ctx: FeatureProps, request: AllocationRequest) {
  const { memberId: provider } = ctx;
  const { kind, asset, groupId, rows, prior, own } = structuredClone(request);
  const address = asset.address;
  const ids = rows.map((row) => row.memberId);
  const amounts = rows.map((row) => row.amount);
  const adding = kind === 'addProviderQuotas';
  const revoke = kind === 'removeProviderQuotas';
  const args: unknown[] = [address, groupId, provider, ids];
  if (!revoke) args.push(amounts);
  const deposit = adding ? amounts.reduce((sum, amount) => sum + amount, 0n) : 0n;
  if (
    !ids.length ||
    new Set(ids).size !== ids.length ||
    amounts.some((amount) => amount <= 0n) ||
    (!adding && ids.length !== prior.length)
  )
    throw Error('changed');
  const readGrants = (now: FeatureProps) =>
    Promise.all(ids.map((id) => singleGrant(now, address, groupId, id)));
  let before: Grant[] = [];
  return execute(ctx, {
    contract: 'GroupJoin',
    functionName: kind,
    args,
    asset,
    deposit,
    async validate(now) {
      const [wallet, grants, recipients] = await Promise.all([
        accountAsset(now, address, ctx.addresses.GroupJoin),
        readGrants(now),
        adding ? checkRecipients(now, groupId, ids) : [],
      ]);
      if (
        wallet.decimals !== asset.decimals ||
        wallet.balance < deposit ||
        recipients.some((r) => r.error || r.id === provider || r.id === groupId)
      )
        throw Error('changed');
      if (prior.length && prior.some((item, i) => !sameGrant(item, grants[i])))
        throw Error('changed');
      if (revoke) {
        if (
          (await currentPosition(now, grants[0]))?.ownAmount !== own ||
          amounts[0] !== grants[0].quotaAmount
        )
          throw Error('changed');
      } else if (!adding && amounts.some((amount, i) => amount > grants[i].unusedAmount))
        throw Error('changed');
      before = grants;
    },
    async confirm(now, events) {
      const [wallet, grants] = await Promise.all([
        accountAsset(now, address, ctx.addresses.GroupJoin),
        readGrants(now),
      ]);
      const name = adding ? 'ProviderQuotaAdded' : 'ProviderQuotaRemoved';
      let verified = grants.every((grant, i) => {
        const { memberId, amount } = rows[i];
        const total = before[i].quotaAmount + (adding ? amount : -amount);
        return (
          grant.quotaAmount === total &&
          grant.usedAmount === (revoke ? 0n : before[i].usedAmount) &&
          events.some((e) => {
            const a = e.args;
            return (
              e.eventName === name &&
              a.quotaTokenAddress === address &&
              a.groupId === groupId &&
              a.providerId === provider &&
              a.memberId === memberId &&
              a.amount === amount &&
              a.quotaAmount === total
            );
          })
        );
      });
      const old = before[0];
      let listed;
      if (revoke && old.usedAmount) {
        const { boundTokenAddress: token, boundActionId: id, memberId } = old;
        const position = await groupReader(now)<Position>('GroupJoin', 'joinInfo', [
          token,
          now.phase - 1n,
          id,
          memberId,
        ]);
        listed = await listedForVerification(now, token, id, groupId);
        const removed = events.filter(
          ({ args: a }) =>
            a.tokenAddress === token &&
            a.actionId === id &&
            a.groupId === groupId &&
            a.memberId === memberId,
        );
        verified =
          verified &&
          position.ownAmount === own &&
          position.providerAmount === 0n &&
          position.groupId === (own ? groupId : 0n) &&
          removed.some(
            (e) =>
              e.eventName === 'GroupActionWithdrawn' &&
              e.args.providerId === provider &&
              e.args.amount === old.usedAmount,
          ) &&
          removed.some((e) => e.eventName === 'GroupActionExited') === !own;
      }
      return { verified, listed, balance: wallet.balance };
    },
  });
}
