import { isAddressEqual, maxUint256, zeroAddress, type Address } from 'viem';
import GroupManager from '../../../networks/abis/GroupManager.json';
import GroupActionMainManager from '../../../networks/abis/GroupActionMainManager.json';
import GroupActionGovManager from '../../../networks/abis/GroupActionGovManager.json';
import GroupServiceExecutor from '../../../networks/abis/GroupServiceExecutor.json';
import Mint from '../../../networks/abis/Mint.json';
import UniswapV2Pair from '../../../networks/abis/UniswapV2Pair.json';
import { category, pages, reader, type Proposal, type Row, type Snapshot } from '../overview/read';
import {
  proposalBudget,
  voteThreshold,
  type Position,
  type Quota,
} from '../../../packages/protocol/action';

const extra = {
  GroupManager,
  GroupServiceExecutor,
  Mint,
  GroupActionMainManager,
  GroupActionGovManager,
  UniswapV2Pair,
};
export function actionReader(ctx: Snapshot) {
  return reader(ctx, extra);
}

// GroupJoin and GroupManager are independent of the reward and verification
// extensions. Require registration on both ledgers and the reverse binding.
export async function groupParticipation(ctx: Snapshot, id: bigint, executor: Address) {
  const read = actionReader(ctx);
  const key = [ctx.token, id];
  const [registered, asset] = await Promise.all([
    read<Address>('GroupManager', 'actionExecutor', key),
    read<Address>('GroupJoin', 'joinTokenAddress', key),
  ]);
  if (asset === zeroAddress || !isAddressEqual(registered, executor)) return false;
  return usesGroupJoin(ctx, executor);
}

export async function usesGroupJoin(ctx: Snapshot, executor: Address) {
  const participation = await actionReader(ctx)<Address>(
    'GroupActionExecutor',
    'GROUP_JOIN_ADDRESS',
    [],
    executor,
  );
  return isAddressEqual(participation, ctx.addresses.GroupJoin);
}

export async function roundStats(ctx: Snapshot, round: bigint) {
  const read = actionReader(ctx);
  const [totalVotes, pool, ratio] = await Promise.all([
    read<bigint>('Vote', 'totalVoteAmount', [ctx.token, round]),
    read<bigint>('Mint', 'proposalReward', [ctx.token, round]),
    read<bigint>('Mint', 'PROPOSAL_REWARD_MIN_VOTE_RATIO'),
  ]);
  return { totalVotes, pool, ratio, threshold: voteThreshold(totalVotes, ratio) };
}

export async function readProposal(ctx: Snapshot, id: bigint, round: bigint) {
  const read = actionReader(ctx);
  const { token, memberId } = ctx;
  const [[proposal], created, stats, votes, myVotes] = await Promise.all([
    read<Proposal[]>('Submit', 'proposalInfosByProposalIds', [token, [id]]),
    read<bigint>('Submit', 'proposalCreatedRound', [token, id]),
    roundStats(ctx, round),
    read<bigint>('Vote', 'voteAmountByProposalId', [token, round, id]),
    memberId
      ? read<bigint>('Vote', 'voteAmountByMemberIdByProposalId', [token, round, memberId, id])
      : undefined,
  ]);
  if (proposal.head.id !== id) throw Error('changed');
  const row: Row = { ...proposal, votes, myVotes, kind: category(proposal.body, ctx.addresses) };
  const budget = proposalBudget(stats.pool, votes, stats.totalVotes, stats.threshold);
  return { row, round, created, stats, budget };
}
export type ProposalData = Awaited<ReturnType<typeof readProposal>>;

export async function groupById(ctx: Snapshot, id: bigint, groupId: bigint) {
  const read = actionReader(ctx);
  const key = [ctx.token, id, groupId];
  const [name, active, description] = await Promise.all([
    read<string>('MemberNFT', 'memberName', [groupId]),
    read<boolean>('GroupManager', 'isGroupActive', key),
    read<string>('GroupManager', 'groupDescription', key),
  ]);
  return { groupId, name, active, description };
}
export type Group = Awaited<ReturnType<typeof groupById>>;

export async function findGroup(ctx: Snapshot, id: bigint, name: string) {
  const read = reader(ctx);
  if (new TextEncoder().encode(name).length > (await read<bigint>('MemberNFT', 'MAX_NAME_LENGTH')))
    return null;
  const groupId = await read<bigint>('MemberNFT', 'memberId', [name]);
  return groupId ? groupById(ctx, id, groupId) : null;
}

export async function readQuotas(ctx: Snapshot, asset: Address, groupId: bigint) {
  const read = reader(ctx);
  const grants = await pages<Quota>((offset) =>
    read('GroupJoin', 'providerQuotasByMemberId', [
      ctx.memberId,
      asset,
      groupId,
      offset,
      32n,
      false,
    ]),
  );
  return Promise.all(
    grants.map(async (quota) => ({
      ...quota,
      name: await read<string>('MemberNFT', 'memberName', [quota.providerId]),
    })),
  );
}

export async function readAsset(ctx: Snapshot, address: Address) {
  const read = reader(ctx);
  const [symbol, decimals] = await Promise.all([
    read<string>('LOVE20Token', 'symbol', [], address),
    read<number>('LOVE20Token', 'decimals', [], address),
  ]);
  return { symbol, decimals, address };
}

export async function pairInfo(ctx: Snapshot, pair: Address) {
  const read = actionReader(ctx);
  const [token0, token1, [reserve0, reserve1], supply] = await Promise.all([
    read<Address>('UniswapV2Pair', 'token0', [], pair),
    read<Address>('UniswapV2Pair', 'token1', [], pair),
    read<[bigint, bigint, number]>('UniswapV2Pair', 'getReserves', [], pair),
    read<bigint>('LOVE20Token', 'totalSupply', [], pair),
  ]);
  const [first, second] = await Promise.all([readAsset(ctx, token0), readAsset(ctx, token1)]);
  const reserve = isAddressEqual(token0, ctx.token)
    ? reserve0
    : isAddressEqual(token1, ctx.token)
      ? reserve1
      : undefined;
  return { first, second, reserve0, reserve1, reserve, supply };
}

const empty: Position = {
  groupId: 0n,
  providerId: 0n,
  providerAmount: 0n,
  ownAmount: 0n,
  joinedRound: 0n,
};

export async function readAction(
  ctx: Snapshot & { account?: Address },
  id: bigint,
  lp: boolean,
  round: bigint,
  executor: Address,
) {
  const { token, memberId, account } = ctx;
  const read = actionReader(ctx);
  const contract = lp ? 'LpExecutor' : 'GroupJoin';
  const key = [token, id];
  const positionKey = [token, round, id, memberId];
  const sharedJoin = !lp && !isAddressEqual(executor, ctx.addresses.GroupActionExecutor);
  const [current, address, minimum, maximum, schema, position, fields, ownActive] =
    await Promise.all([
      read<bigint>(contract, 'currentJoinRound'),
      read<Address>(contract, 'joinTokenAddress', key),
      lp ? 1n : read<bigint>('GroupJoin', 'minJoinAmount', key),
      lp ? maxUint256 : read<bigint>('GroupActionExecutor', 'maxJoinAmount', key, executor),
      lp
        ? ([[], []] as [string[], string[]])
        : read<[string[], string[]]>('GroupJoin', 'verificationSchema', key),
      !memberId
        ? empty
        : lp
          ? read<bigint>('LpExecutor', 'joinedAmountByMemberId', positionKey).then((ownAmount) => ({
              ...empty,
              ownAmount,
            }))
          : read<Position>('GroupJoin', 'joinInfo', positionKey),
      lp || !memberId
        ? []
        : read<[string[], string[]]>('GroupJoin', 'verificationInfosByRound', positionKey).then(
            ([, values]) => values,
          ),
      !lp && !!memberId && read<boolean>('GroupManager', 'isGroupActive', [token, id, memberId]),
    ]);
  if (current !== round) throw Error('roundChanged');
  const spender = ctx.addresses[contract];
  const [asset, balance, allowance, group, pair] = await Promise.all([
    readAsset(ctx, address),
    account ? read<bigint>('LOVE20Token', 'balanceOf', [account], address) : 0n,
    account ? read<bigint>('LOVE20Token', 'allowance', [account, spender], address) : 0n,
    position.groupId ? groupById(ctx, id, position.groupId) : undefined,
    lp ? pairInfo(ctx, address) : undefined,
  ]);
  const total = position.ownAmount + position.providerAmount;
  const symbol = pair ? pair.first.symbol + '/' + pair.second.symbol + ' LP' : asset.symbol;
  return {
    id,
    token,
    memberId,
    lp,
    sharedJoin,
    executor,
    round,
    position,
    group,
    ownActive,
    fields,
    schema,
    minimum,
    maximum,
    total,
    ...asset,
    symbol,
    pair,
    balance,
    allowance,
    spender,
    blockNumber: ctx.blockNumber,
  };
}
export type Action = Awaited<ReturnType<typeof readAction>>;

export async function serviceInfo(ctx: Snapshot, id: bigint) {
  const read = actionReader(ctx);
  const key = [ctx.token, id];
  const [token, verifier, multiplier, layers] = await Promise.all([
    read<Address>('GroupServiceExecutor', 'actionTokenAddress', key),
    read<bigint>('GroupServiceExecutor', 'publicVerifierRatio', key),
    read<bigint>('GroupServiceExecutor', 'govRatioMultiplier', key),
    read<bigint[]>('GroupServiceExecutor', 'providerIncentiveRatios', key),
  ]);
  return { token, symbol: (await readAsset(ctx, token)).symbol, verifier, multiplier, layers };
}
