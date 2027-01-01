import { type ServiceRole, providerShares, share } from '../../../packages/protocol/reward';
import { PRECISION } from '../../../packages/protocol/partnerReward';
import { actionReader, readAsset, serviceInfo } from '../actions/read';
import { pages, type Proposal, type Snapshot } from '../overview/read';
import {
  readContributions,
  reader,
  readProof,
  readReward,
  type PartnerConfiguration,
} from '../partner/read';
import type { ServiceEntry } from './read';

export type SourceRole = Extract<ServiceRole, 'partner' | 'provider'>;
export interface Source {
  groupId: bigint;
  actionId: bigint;
  groupName: string;
  title: string;
  amount: bigint;
  minted: boolean;
}

export function partnerConfig(
  row: ServiceEntry,
  source: Pick<Source, 'groupId' | 'actionId'>,
): PartnerConfiguration {
  return {
    token: row.source,
    round: row.round,
    actionId: source.actionId,
    groupId: source.groupId,
    partners: [],
  };
}
export async function sourceReward(
  ctx: Snapshot,
  row: ServiceEntry,
  role: SourceRole,
  source: Pick<Source, 'groupId' | 'actionId'>,
) {
  if (role === 'partner') return readReward(ctx, partnerConfig(row, source), row.service);
  const [amount, minted] = await actionReader(ctx)<[bigint, boolean]>(
    'GroupServiceExecutor',
    'providerRewardBySourceActionIdByGroupId',
    [row.token, row.round, row.id, source.actionId, source.groupId, ctx.memberId],
  );
  return { amount, minted };
}

export async function sources(ctx: Snapshot, row: ServiceEntry, role: SourceRole) {
  const read = actionReader(ctx);
  const name = role === 'partner' ? 'Partner' : 'Provider';
  const key = [row.token, row.round, row.id];
  const ids = await pages<bigint>((offset) =>
    read('GroupServiceExecutor', 'groupIdsWith' + name + 'RewardBy' + name + 'Id', [
      ...key,
      ctx.memberId,
      offset,
      32n,
      false,
    ]),
  );
  const result: Source[] = [];
  for (const groupId of ids) {
    const [groupName, actions] = await Promise.all([
      read<string>('MemberNFT', 'memberName', [groupId]),
      pages<bigint>((offset) =>
        read('GroupServiceExecutor', 'actionIdsWith' + name + 'RewardByGroupIdBy' + name + 'Id', [
          ...key,
          groupId,
          ctx.memberId,
          offset,
          32n,
          false,
        ]),
      ),
    ]);
    for (let start = 0; start < actions.length; start += 24) {
      const batch = actions.slice(start, start + 24);
      const [proposals, rewards] = await Promise.all([
        read<Proposal[]>('Submit', 'proposalInfosByProposalIds', [row.source, batch]),
        Promise.all(batch.map((actionId) => sourceReward(ctx, row, role, { actionId, groupId }))),
      ]);
      batch.forEach((actionId, i) => {
        if (proposals[i]?.head.id !== actionId) throw Error('changed');
        if (rewards[i].amount)
          result.push({
            groupId,
            actionId,
            groupName,
            title: proposals[i].body.title,
            ...rewards[i],
          });
      });
    }
  }
  return result;
}

export async function partnerProof(ctx: Snapshot, row: ServiceEntry, source: Source) {
  const ratio = await actionReader(ctx)<bigint>('GroupServiceExecutor', 'partnerRatio', [
    row.source,
    row.round,
    source.actionId,
    source.groupId,
    ctx.memberId,
  ]);
  return readProof({ ...ctx, token: row.source }, partnerConfig(row, source), row.service, ratio);
}

export async function providerProof(ctx: Snapshot, row: ServiceEntry, source: Source) {
  const read = actionReader(ctx);
  const { token, round, id } = row;
  const { groupId, actionId } = source;
  const [asset, groupWeight, [budget, beforeCap], ratios] = await Promise.all([
    readAsset(ctx, row.source),
    read<bigint>('GroupActionExecutor', 'totalGeneratedActionRewardByGroupId', [
      row.source,
      round,
      groupId,
    ]),
    read<[bigint, bigint]>('GroupServiceExecutor', 'groupOwnerRewardBudget', [
      token,
      round,
      id,
      groupId,
    ]),
    read<bigint[]>('GroupServiceExecutor', 'providerIncentiveRatios', [token, id]),
  ]);
  const contributions = await read<bigint[]>(
    'GroupActionExecutor',
    'providerGeneratedActionRewardsByGroupIdByLayers',
    [row.source, round, actionId, groupId, ctx.memberId, ratios.map((_, i) => BigInt(i))],
  );
  const layers = providerShares(budget, ratios, contributions, groupWeight);
  return {
    asset,
    groupWeight,
    budget,
    beforeCap,
    layers,
    matched: layers.reduce((sum, layer) => sum + layer.amount, 0n) === source.amount,
  };
}

async function ownerProof(ctx: Snapshot, row: ServiceEntry, ratios: bigint[], groupWeight: bigint) {
  const read = reader(ctx);
  const { source: token, round, memberId: groupId } = row;
  const [weights, actionIds] = await Promise.all([
    read<bigint[]>('GroupActionExecutor', 'totalProviderGeneratedActionRewardsByGroupIdByLayers', [
      token,
      round,
      groupId,
      groupId,
      ratios.map((_, i) => BigInt(i)),
    ]),
    pages<bigint>((offset) =>
      read('GroupServiceExecutor', 'actionIdsWithPartners', [
        token,
        groupId,
        round,
        offset,
        32n,
        false,
      ]),
    ),
  ]);
  // The owner receives the non-provider pool plus their own attribution
  // rounded once per layer. Partner deductions are rounded per source and NFT.
  const layers = providerShares(row.budget, ratios, weights, groupWeight);
  const providers = layers.reduce((sum, layer) => sum + layer.pool - layer.amount, 0n);
  const shares = await Promise.all(
    actionIds.map(async (actionId) => {
      const [partners, portions] = await read<[bigint[], bigint[]]>(
        'GroupServiceExecutor',
        'partners',
        [token, round, actionId, groupId],
      );
      const proof = await readProof(
        { ...ctx, token },
        partnerConfig(row, { groupId, actionId }),
        row.service,
        0n,
      );
      return partners.map((id, index) => ({
        actionId,
        id,
        ratio: portions[index],
        amount: share(proof.result.base, portions[index]),
      }));
    }),
  );
  const partners = shares.flat();
  const partnerAmount = partners.reduce((sum, p) => sum + p.amount, 0n);
  const amount = row.budget - providers - partnerAmount;
  return { layers, providers, partners, partnerAmount, amount };
}

export async function serviceProof(ctx: Snapshot, row: ServiceEntry) {
  const read = reader(ctx);
  const { source: token, round, memberId } = row;
  const snapshot = round + 2n;
  const [config, asset, contributions, totalWeight, groupWeight, verification, power, totalPower] =
    await Promise.all([
      serviceInfo({ ...ctx, token: row.token }, row.id),
      readAsset(ctx, token),
      readContributions({ ...ctx, token }, round, memberId),
      read<bigint>('GroupActionExecutor', 'totalGeneratedActionReward', [token, round]),
      read<bigint>('GroupActionExecutor', 'totalGeneratedActionRewardByGroupId', [
        token,
        round,
        memberId,
      ]),
      read<bigint>('GroupActionExecutor', 'totalGeneratedActionRewardByVerifierId', [
        token,
        round,
        memberId,
      ]),
      read<bigint>('Stake', 'govPower', [token, snapshot, memberId]),
      read<bigint>('Stake', 'totalGovPower', [token, snapshot]),
    ]);
  const [owner, actions] = await Promise.all([
    row.roles.owner.status ? ownerProof(ctx, row, config.layers, groupWeight) : undefined,
    Promise.all(
      contributions.rows.map(async (action) => {
        const [verifier] = await read<[bigint, bigint, number]>(
          'GroupActionExecutor',
          'verifierElectionByRound',
          [token, round, action.actionId],
        );
        return { ...action, verifier };
      }),
    ),
  ]);
  const amount = row.service.rewardAmount;
  const verifier = share(amount, config.verifier * verification, PRECISION * totalWeight);
  const beforeCap = share(
    amount,
    (PRECISION - config.verifier) * groupWeight,
    PRECISION * totalWeight,
  );
  const govRatio = share(PRECISION, power, totalPower);
  const cap = config.multiplier ? share(amount, share(govRatio, config.multiplier)) : null;
  const budget = cap !== null && cap < beforeCap ? cap : beforeCap;
  const { roles } = row;
  const matched =
    totalWeight === contributions.totalWeight &&
    groupWeight === contributions.groupWeight &&
    beforeCap === row.beforeCap &&
    budget === row.budget &&
    verifier === roles.verifier.pendingAmount + roles.verifier.mintedAmount &&
    (!owner || owner.amount === roles.owner.pendingAmount + roles.owner.mintedAmount);
  return {
    config,
    asset,
    actions,
    totalWeight,
    groupWeight,
    verification,
    govRatio,
    cap,
    owner,
    verifier,
    matched,
  };
}
