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
import { ensureAllowance } from '../../../packages/chain/allowance';
import { reader } from '../overview/read';
import type { FeatureProps } from '../feature';
import {
  abis,
  dashboard,
  quote,
  readPosition,
  type Dashboard,
  type Deposit,
  type MemberStake,
} from './read';

const errors = [...abis.Stake, ...abis.LOVE20Hub].filter(
  (fragment) => fragment.type === 'error',
) as Abi;

export function stakeFailure(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  if (
    message === 'cancelled' ||
    message === 'changed' ||
    message === 'insufficient' ||
    message === 'paused'
  )
    return message;
  if (message === 'pending') return 'awaiting';
  for (let e = error; e && typeof e === 'object'; e = 'cause' in e ? e.cause : undefined) {
    if (!('data' in e) || typeof e.data !== 'string' || !e.data.startsWith('0x')) continue;
    try {
      const { errorName } = decodeErrorResult({ abi: errors, data: e.data as Hex });
      if (errorName === 'DeadlineExpired') return 'expired';
      if (errorName === 'BoostCapExceeded') return 'overCap';
      if (
        errorName === 'InsufficientLiquidityShares' ||
        errorName === 'UnstakeAlreadyRequested' ||
        errorName === 'NotMemberOwner'
      )
        return 'changed';
      if (errorName === 'MergeWaitingPeriodNotElapsed') return 'tooEarly';
      if (errorName === 'TargetPromisedWaitingPhasesTooShort') return 'shortPeriod';
      if (errorName === 'ZeroLiquidityMinted' || errorName === 'ZeroSwapOutput') return 'tooSmall';
    } catch {
      return 'failed';
    }
  }
  return 'failed';
}

export type Operation =
  | ({ type: 'liquidity'; minimum: bigint; expected: bigint } & Deposit)
  | { type: 'boost'; amount: bigint }
  | { type: 'extend'; period: bigint }
  | { type: 'merge'; target: MemberStake }
  | { type: 'abandonBoost' | 'abandonLiquidity' | 'unlock' | 'withdraw' };

const events = {
  liquidity: 'LiquidityStaked',
  boost: 'BoostStaked',
  extend: 'PromisedWaitingPhasesIncreased',
  unlock: 'Unstaked',
  withdraw: 'StakeWithdrawn',
  merge: 'StakesMerged',
  abandonBoost: 'BoostStakeAbandoned',
  abandonLiquidity: 'LiquidityStakeAbandoned',
};

function sameMember(expected: MemberStake | undefined, actual: MemberStake | undefined) {
  return (
    !!expected &&
    !!actual &&
    expected.id === actual.id &&
    isAddressEqual(expected.holder, actual.holder) &&
    expected.shares === actual.shares &&
    expected.boost === actual.boost &&
    expected.period === actual.period &&
    expected.requested === actual.requested
  );
}

async function recheck(ctx: FeatureProps, original: Dashboard, op: Operation) {
  const block = await ctx.client.getBlock({ blockTag: 'latest' });
  const latest = { ...ctx, blockNumber: block.number, blockHash: block.hash };
  const phase = await reader(latest)<bigint>('Phase', 'currentPhase');
  if (!phase || phase !== original.phase) throw Error('changed');
  const [data, target] = await Promise.all([
    dashboard(latest),
    op.type === 'merge' ? readPosition(latest, op.target.id) : undefined,
  ]);
  const { member } = data;
  if (
    !member ||
    !ctx.account ||
    !isAddressEqual(member.holder, ctx.account) ||
    !sameMember(original.member, member) ||
    !isAddressEqual(original.parent, data.parent) ||
    original.pair !== data.pair
  )
    throw Error('changed');
  if (op.type === 'withdraw') {
    if (!data.canWithdraw) throw Error('changed');
    return;
  }
  if (member.requested || (!member.shares && op.type !== 'liquidity')) throw Error('changed');
  switch (op.type) {
    case 'liquidity': {
      if (
        op.period < data.min ||
        op.period > data.max ||
        (member.period && op.period !== member.period) ||
        !data.pool ||
        (!data.hub && op.route !== 'direct')
      )
        throw Error('changed');
      const native = op.route === 'native';
      if (native && (!data.nativeSymbol || !op.parentAmount)) throw Error('changed');
      if (
        op.amount > data.balance ||
        op.parentAmount > (native ? data.nativeBalance : data.parentBalance)
      )
        throw Error('insufficient');
      const current = await quote(latest, data, op);
      if (
        !current.shares ||
        current.shares < op.minimum ||
        (op.route === 'direct' && current.shares !== op.expected)
      )
        throw Error('changed');
      break;
    }
    case 'boost':
      if (!op.amount || op.amount > data.maximum) throw Error('changed');
      break;
    case 'extend':
      if (op.period <= member.period || op.period > data.max) throw Error('changed');
      break;
    case 'merge':
      if (
        !target ||
        target.id === member.id ||
        !sameMember(op.target, target) ||
        target.requested ||
        (target.shares && target.period < member.period) ||
        data.voted ||
        data.submitted ||
        phase <= data.major + member.period
      )
        throw Error('changed');
      break;
    case 'abandonBoost':
      if (!member.boost) throw Error('changed');
      break;
    case 'abandonLiquidity':
      if (member.boost || data.memberLp !== original.memberLp) throw Error('changed');
      break;
  }
}

function encodeStake(ctx: FeatureProps, op: Operation, period: bigint, deadline: bigint) {
  const { token, memberId } = ctx;
  const direct = (functionName: string, args: unknown[]) =>
    encodeFunctionData({ abi: abis.Stake as Abi, functionName, args });
  const key = [token, memberId];
  switch (op.type) {
    case 'liquidity': {
      if (op.route === 'direct')
        return direct('stakeLiquidity', [
          token,
          op.amount,
          op.parentAmount,
          op.period,
          memberId,
          deadline,
        ]);
      const native = op.route === 'native';
      const params = {
        tokenAddress: token,
        tokenAmountDesired: op.amount,
        ...(native ? {} : { parentTokenAmountDesired: op.parentAmount }),
        minLiquidityShares: op.minimum,
        promisedWaitingPhases: op.period,
        memberId,
        deadline,
      };
      return encodeFunctionData({
        abi: abis.LOVE20Hub as Abi,
        functionName: native ? 'stakeLiquidityWithNative' : 'stakeLiquidityWithToken',
        args: [params],
      });
    }
    case 'boost':
      return direct('stakeBoost', [token, op.amount, period, memberId, deadline]);
    case 'extend':
      return direct('increasePromisedWaitingPhases', [...key, op.period]);
    case 'merge':
      return direct('mergeStake', [...key, op.target.id]);
    case 'unlock':
      return direct('unstake', key);
    case 'withdraw':
      return direct('withdraw', [...key, deadline]);
    case 'abandonBoost':
      return direct('abandonBoostStake', key);
    case 'abandonLiquidity':
      return direct('abandonLiquidityStake', key);
  }
}

export async function submit(
  ctx: FeatureProps,
  original: Dashboard,
  op: Operation,
  onApproval: (hash: Hex, symbol: string) => void,
) {
  const { addresses, memberId, client } = ctx;
  if (!memberId || !original.member) throw Error('changed');
  const hub = op.type === 'liquidity' && op.route !== 'direct';
  const address = hub ? addresses.LOVE20Hub : addresses.Stake;
  const validate = () => recheck(ctx, original, op);
  async function approve(token: Address, symbol: string, amount: bigint) {
    await ensureAllowance(
      {
        ...ctx,
        async send(request) {
          const hash = await ctx.send(request);
          onApproval(hash, symbol);
          await ctx.refresh();
          return hash;
        },
      },
      token,
      address,
      amount,
      validate,
    );
  }
  if (op.type === 'liquidity' || op.type === 'boost')
    await approve(ctx.token, ctx.symbol, op.amount);
  if (op.type === 'liquidity' && op.route !== 'native')
    await approve(original.parent, original.parentSymbol, op.parentAmount);
  const value = op.type === 'liquidity' && op.route === 'native' ? op.parentAmount : undefined;
  const deadline = (await client.getBlock({ blockTag: 'latest' })).timestamp + 1200n;
  const data = encodeStake(ctx, op, original.member.period, deadline);
  return ctx.send({
    address,
    data,
    memberId,
    value,
    async check(call) {
      if (
        !isAddressEqual(call.address, address) ||
        call.memberId !== memberId ||
        call.data !== data ||
        call.value !== value
      )
        throw Error('changed');
      await validate();
    },
  });
}

export function confirmed(ctx: FeatureProps, op: Operation, logs: Log[]) {
  const eventsOfStake = parseEventLogs({
    abi: abis.Stake as Abi,
    eventName: events[op.type],
    strict: true,
    logs: logs.filter((log) => isAddressEqual(log.address, ctx.addresses.Stake)),
  });
  const event = eventsOfStake[0]?.args as Record<string, bigint | Address> | undefined;
  if (
    !event ||
    !isAddressEqual(event.tokenAddress as Address, ctx.token) ||
    (event.memberId ?? event.sourceMemberId) !== ctx.memberId
  )
    throw Error('unverified');
  if (op.type === 'merge' && event.targetMemberId !== op.target.id) throw Error('unverified');
  if (op.type === 'boost' && event.boostAmount !== op.amount) throw Error('unverified');
  if (
    op.type === 'liquidity' &&
    (typeof event.liquiditySharesAdded !== 'bigint' ||
      event.liquiditySharesAdded < op.minimum ||
      event.promisedWaitingPhases !== op.period)
  )
    throw Error('unverified');
  return { type: op.type, values: event as Record<string, bigint> };
}
