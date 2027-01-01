import { getAbiItem, type Abi, type AbiEvent, type Address, type PublicClient } from 'viem';
import GroupActionExecutor from '../../../networks/abis/GroupActionExecutor.json';
import GroupJoin from '../../../networks/abis/GroupJoin.json';
import GroupManager from '../../../networks/abis/GroupManager.json';
import GroupServiceExecutor from '../../../networks/abis/GroupServiceExecutor.json';
import LOVE20Token from '../../../networks/abis/LOVE20Token.json';
import MemberNFT from '../../../networks/abis/MemberNFT.json';
import Mint from '../../../networks/abis/Mint.json';
import Phase from '../../../networks/abis/Phase.json';
import Stake from '../../../networks/abis/Stake.json';
import Submit from '../../../networks/abis/Submit.json';
import Vote from '../../../networks/abis/Vote.json';
import { calculateReward, type RewardInputs } from '../../../packages/protocol/partnerReward';

export const groupServiceAbi = GroupServiceExecutor as Abi;

const abis = {
  GroupActionExecutor,
  GroupJoin,
  GroupManager,
  GroupServiceExecutor,
  LOVE20Token,
  MemberNFT,
  Mint,
  Phase,
  Stake,
  Submit,
  Vote,
};

export interface ChainContext {
  client: PublicClient;
  addresses: Readonly<Record<string, Address>>;
  token: Address;
  memberId: bigint;
  blockNumber: bigint;
}

export interface PartnerConfiguration {
  token: Address;
  round: bigint;
  actionId: bigint;
  groupId: bigint;
  title?: string;
  groupName?: string;
  partners: readonly { memberId: bigint; ratio: bigint }[];
}

export interface PartnerMint {
  serviceTokenAddress: Address;
  round: bigint;
  serviceActionId: bigint;
  sourceActionId: bigint;
  groupId: bigint;
  partnerId: bigint;
  amount: bigint;
  currency?: { symbol: string; decimals: number };
}

export interface Service {
  serviceTokenAddress: Address;
  serviceActionId: bigint;
  rewardAmount: bigint;
}

type Page<T> = readonly [readonly T[], bigint];
type GroupActions = { groupId: bigint; actionIds: bigint[] };

export function reader({ client, addresses, blockNumber }: ChainContext) {
  return function read<T>(
    contract: keyof typeof abis,
    functionName: string,
    args: readonly unknown[] = [],
    address = addresses[contract],
  ) {
    return client.readContract({
      address,
      abi: abis[contract] as Abi,
      functionName,
      args,
      blockNumber,
    }) as Promise<T>;
  };
}

async function pages<T>(
  fetchPage: (offset: bigint, limit: bigint) => Promise<Page<T>>,
): Promise<T[]> {
  const values: T[] = [];
  for (;;) {
    const [items, total] = await fetchPage(BigInt(values.length), 32n);
    values.push(...items);
    if (BigInt(values.length) >= total) return values;
    if (items.length === 0) throw new Error('Incomplete index page');
  }
}

const partnersChanged = getAbiItem({ abi: groupServiceAbi, name: 'PartnersChanged' }) as AbiEvent;

// Without a voted service, use the end of the verification phase as the
// historical snapshot. Nodes without archive state can still serve events.
async function historicalGroups(ctx: ChainContext, round: bigint, signal?: AbortSignal) {
  const read = reader(ctx);
  const [[start], [nextRound]] = await Promise.all(
    [3n, round + 3n].map((phase) => read<[bigint, bigint]>('Phase', 'phaseInfo', [phase])),
  );
  const groups = new Map<bigint, Set<bigint>>();
  const end = ctx.blockNumber < nextRound ? ctx.blockNumber : nextRound - 1n;
  try {
    const historical = { ...ctx, blockNumber: end };
    const actualRound = await reader(historical)<bigint>(
      'GroupServiceExecutor',
      'currentVerifyRound',
    );
    if (actualRound === round) return await indexedGroups(historical, round);
  } catch {
    signal?.throwIfAborted();
  }
  for (let fromBlock = start; fromBlock <= end; fromBlock += 2000n) {
    signal?.throwIfAborted();
    const logs = await ctx.client.getLogs({
      address: ctx.addresses.GroupServiceExecutor,
      event: partnersChanged,
      args: { sourceTokenAddress: ctx.token },
      strict: true,
      fromBlock,
      toBlock: fromBlock + 1999n < end ? fromBlock + 1999n : end,
    });
    logs.sort((a, b) =>
      a.blockNumber === b.blockNumber
        ? a.logIndex - b.logIndex
        : a.blockNumber < b.blockNumber
          ? -1
          : 1,
    );
    for (const log of logs) {
      const {
        groupId,
        sourceActionId,
        partnerIds,
        round: changedRound,
      } = log.args as {
        groupId: bigint;
        sourceActionId: bigint;
        partnerIds: readonly bigint[];
        round: bigint;
      };
      if (changedRound > round) continue;
      if (partnerIds.includes(ctx.memberId)) {
        const actions = groups.get(groupId) ?? new Set<bigint>();
        actions.add(sourceActionId);
        groups.set(groupId, actions);
      } else {
        groups.get(groupId)?.delete(sourceActionId);
      }
    }
  }
  return Array.from(groups, ([groupId, actions]) => ({ groupId, actionIds: [...actions] })).filter(
    (group) => group.actionIds.length,
  );
}

async function ownedActions(ctx: ChainContext, round: bigint, current: boolean) {
  const read = reader(ctx);
  const { token, memberId } = ctx;
  const [configured, joined, active] = await Promise.all([
    pages((offset, limit) =>
      read<Page<bigint>>('GroupServiceExecutor', 'actionIdsWithPartners', [
        token,
        memberId,
        round,
        offset,
        limit,
        false,
      ]),
    ),
    pages((offset, limit) =>
      read<Page<bigint>>('GroupJoin', 'actionIdsByGroupId', [
        token,
        round,
        memberId,
        offset,
        limit,
        false,
      ]),
    ),
    current
      ? pages((offset, limit) =>
          read<Page<bigint>>('GroupManager', 'actionIdsByGroupId', [
            token,
            memberId,
            offset,
            limit,
            false,
          ]),
        )
      : [],
  ]);
  // GroupManager and GroupJoin may also host other executors.
  const unconfigured = [...new Set([...joined, ...active])].filter(
    (id) => !configured.includes(id),
  );
  const executors = await Promise.all(
    unconfigured.map((id) => read<Address>('GroupManager', 'actionExecutor', [token, id])),
  );
  const supported = unconfigured.filter(
    (_, index) =>
      executors[index].toLowerCase() === ctx.addresses.GroupActionExecutor.toLowerCase(),
  );
  return [...configured, ...supported];
}

async function indexedGroups(
  ctx: ChainContext,
  round: bigint,
  service?: Service,
): Promise<GroupActions[]> {
  const { token, memberId } = ctx;
  const read = reader(ctx);
  // Both historical reverse getters delegate to the same source-token index.
  // One voted service suffices, including when its own budget is zero.
  const prefix = service ? [service.serviceTokenAddress, round, service.serviceActionId] : [token];
  const groupIndex = service ? 'groupIdsWithPartnerRewardByPartnerId' : 'groupIdsByPartnerId';
  const actionIndex = service
    ? 'actionIdsWithPartnerRewardByGroupIdByPartnerId'
    : 'actionIdsByGroupIdByPartnerId';
  const groupIds = await pages((offset, limit) =>
    read<Page<bigint>>('GroupServiceExecutor', groupIndex, [
      ...prefix,
      memberId,
      offset,
      limit,
      false,
    ]),
  );
  return Promise.all(
    groupIds.map(async (groupId) => {
      const actionIds = await pages((offset, limit) =>
        read<Page<bigint>>('GroupServiceExecutor', actionIndex, [
          ...prefix,
          groupId,
          memberId,
          offset,
          limit,
          false,
        ]),
      );
      return { groupId, actionIds };
    }),
  );
}

export async function readRound(ctx: ChainContext, requested: bigint, signal?: AbortSignal) {
  const read = reader(ctx);
  const { token, blockNumber } = ctx;
  const phase = await read<bigint>('Phase', 'currentPhase');
  const verifyRound = phase > 2n ? phase - 2n : 0n;
  const round = requested > 0n && requested <= verifyRound ? requested : verifyRound;
  if (round === 0n) return { round, verifyRound, blockNumber, groups: [], owned: [], services: [] };
  const current = round === verifyRound;
  const services = pages((offset, limit) =>
    read<Page<Service>>('GroupServiceExecutor', 'votedServiceActionInfosByActionTokenAddress', [
      token,
      round,
      offset,
      limit,
      false,
    ]),
  );
  async function partneredGroups(): Promise<GroupActions[]> {
    if (current) return indexedGroups(ctx, round);
    const service = (await services)[0];
    return service ? indexedGroups(ctx, round, service) : historicalGroups(ctx, round, signal);
  }
  const [serviceList, groups, owned] = await Promise.allSettled([
    services,
    partneredGroups(),
    ownedActions(ctx, round, current),
  ]);
  signal?.throwIfAborted();
  return {
    round,
    verifyRound,
    blockNumber,
    services: serviceList.status === 'fulfilled' ? serviceList.value : null,
    groups: groups.status === 'fulfilled' ? groups.value : null,
    owned: owned.status === 'fulfilled' ? owned.value : null,
  };
}

export type RoundData = Awaited<ReturnType<typeof readRound>>;

async function titles(ctx: ChainContext, token: Address, ids: bigint[]) {
  const infos = await reader(ctx)<{ head: { id: bigint }; body: { title: string } }[]>(
    'Submit',
    'proposalInfosByProposalIds',
    [token, ids],
  );
  return new Map(infos.map((info) => [info.head.id, info.body.title]));
}

export async function readGroup(
  ctx: ChainContext,
  round: bigint,
  { groupId, actionIds }: GroupActions,
) {
  const read = reader(ctx);
  const { token, memberId } = ctx;
  const owner = memberId === groupId;
  const configs = await Promise.all(
    actionIds.map(async (actionId) => {
      const [ids, ratios] = await read<[bigint[], bigint[]]>('GroupServiceExecutor', 'partners', [
        token,
        round,
        actionId,
        groupId,
      ]);
      const partners = ids.map((id, index) => ({ memberId: id, ratio: ratios[index] }));
      return { token, groupId, actionId, round, partners };
    }),
  );
  const actions = configs.filter(
    (config) =>
      owner ||
      config.partners.some((partner) => partner.memberId === memberId && partner.ratio > 0n),
  );
  const ids = new Set([groupId]);
  if (owner) {
    for (const config of actions) for (const partner of config.partners) ids.add(partner.memberId);
  }
  const [actionNames, members] = await Promise.all([
    titles(
      ctx,
      token,
      actions.map((action) => action.actionId),
    ),
    Promise.all(
      [...ids].map(
        async (id) => [id, await read<string>('MemberNFT', 'memberName', [id])] as const,
      ),
    ),
  ]);
  return { actions, actionNames, names: new Map(members) };
}

async function currency(ctx: ChainContext, address: Address) {
  const read = reader(ctx);
  const [symbol, decimals] = await Promise.all([
    read<string>('LOVE20Token', 'symbol', [], address),
    read<number>('LOVE20Token', 'decimals', [], address),
  ]);
  return { symbol, decimals };
}

export async function readService(ctx: ChainContext, service: Service) {
  const { serviceTokenAddress, serviceActionId } = service;
  const [names, token] = await Promise.all([
    titles(ctx, serviceTokenAddress, [serviceActionId]),
    currency(ctx, serviceTokenAddress),
  ]);
  return { ...token, title: names.get(serviceActionId) };
}

export async function readReward(
  ctx: ChainContext,
  config: PartnerConfiguration,
  service: Service,
) {
  const [amount, minted] = await reader(ctx)<[bigint, boolean]>(
    'GroupServiceExecutor',
    'partnerRewardBySourceActionIdByGroupId',
    [
      service.serviceTokenAddress,
      config.round,
      service.serviceActionId,
      config.actionId,
      config.groupId,
      ctx.memberId,
    ],
  );
  return { amount, minted };
}

// Sum the already rounded per-action weights for the selected group and round.
export async function readContributions(
  ctx: ChainContext,
  round: bigint,
  groupId: bigint,
  signal?: AbortSignal,
) {
  const read = reader(ctx);
  const { token } = ctx;
  const rows = await pages(async (offset, limit) => {
    signal?.throwIfAborted();
    const [ids, total] = await read<[bigint[], bigint]>(
      'GroupActionExecutor',
      'actionIdsWithGeneratedActionReward',
      [token, round, offset, limit, false],
    );
    const [names, weights] = await Promise.all([
      titles(ctx, token, ids),
      Promise.all(
        ids.map(async (actionId) => {
          const key = [token, round, actionId];
          const [reward, groupReward] = await Promise.all([
            read<bigint>('GroupActionExecutor', 'generatedActionReward', key),
            read<bigint>('GroupActionExecutor', 'generatedActionRewardByGroupId', [
              ...key,
              groupId,
            ]),
          ]);
          return { actionId, reward, groupReward };
        }),
      ),
    ]);
    return [weights.map((row) => ({ ...row, title: names.get(row.actionId) })), total] as const;
  });
  return {
    rows,
    totalWeight: rows.reduce((sum, row) => sum + row.reward, 0n),
    groupWeight: rows.reduce((sum, row) => sum + row.groupReward, 0n),
  };
}

export async function readProof(
  ctx: ChainContext,
  config: PartnerConfiguration,
  service: Service,
  partnerRatio: bigint,
) {
  const read = reader(ctx);
  const { token, round, actionId, groupId } = config;
  const { serviceTokenAddress, serviceActionId } = service;
  const serviceKey = [serviceTokenAddress, serviceActionId];
  const proposalKey = [serviceTokenAddress, round, serviceActionId];
  const actionKey = [token, round, actionId];
  const snapshot = round + 2n;
  const [
    source,
    votes,
    totalVotes,
    voteThreshold,
    proposalPool,
    [, status],
    verifierRatio,
    multiplier,
    providerRatios,
    govPower,
    totalGovPower,
    verified,
    totalWeight,
    groupWeight,
    actionReward,
    totalScore,
    chainActionWeight,
    [chainBudget, chainBeforeCap],
  ] = await Promise.all([
    currency(ctx, token),
    read<bigint>('Vote', 'voteAmountByProposalId', proposalKey),
    read<bigint>('Vote', 'totalVoteAmount', [serviceTokenAddress, round]),
    read<bigint>('Mint', 'PROPOSAL_REWARD_MIN_VOTE_RATIO'),
    read<bigint>('Mint', 'proposalReward', [serviceTokenAddress, round]),
    read<[bigint, number]>('Mint', 'proposalRewardSettlement', proposalKey),
    read<bigint>('GroupServiceExecutor', 'publicVerifierRatio', serviceKey),
    read<bigint>('GroupServiceExecutor', 'govRatioMultiplier', serviceKey),
    read<bigint[]>('GroupServiceExecutor', 'providerIncentiveRatios', serviceKey),
    read<bigint>('Stake', 'govPower', [token, snapshot, groupId]),
    read<bigint>('Stake', 'totalGovPower', [token, snapshot]),
    read<boolean>('GroupActionExecutor', 'isRoundVerified', actionKey),
    read<bigint>('GroupActionExecutor', 'totalGeneratedActionReward', [token, round]),
    read<bigint>('GroupActionExecutor', 'totalGeneratedActionRewardByGroupId', [
      token,
      round,
      groupId,
    ]),
    read<bigint>('GroupActionExecutor', 'generatedActionReward', actionKey),
    read<bigint>('GroupActionExecutor', 'totalActionFinalScore', actionKey),
    read<bigint>('GroupActionExecutor', 'generatedActionRewardByGroupId', [...actionKey, groupId]),
    read<[bigint, bigint]>('GroupServiceExecutor', 'groupOwnerRewardBudget', [
      ...proposalKey,
      groupId,
    ]),
  ]);
  // The second return value gives the group score even if no provider layers were configured.
  const layers = providerRatios.map((_, index) => BigInt(index));
  const scope = [...actionKey, groupId, groupId];
  const [scores, chainContributions] = await Promise.all([
    Promise.all(
      (layers.length ? layers : [0n]).map((layer) =>
        read<[bigint, bigint]>('GroupActionExecutor', 'providerScoreAtLayer', [...scope, layer]),
      ),
    ),
    read<bigint[]>('GroupActionExecutor', 'providerGeneratedActionRewardsByGroupIdByLayers', [
      ...scope,
      layers,
    ]),
  ]);
  const inputs: RewardInputs = {
    votes,
    totalVotes,
    voteThreshold,
    proposalPool,
    cancelled: status === 2,
    verifierRatio,
    multiplier,
    govPower,
    totalGovPower,
    totalWeight,
    groupWeight,
    actionReward,
    totalScore,
    groupScore: scores[0][1],
    partnerRatio,
    layers: providerRatios.map((ratio, i) => ({ ratio, score: scores[i][0] })),
  };
  const result = calculateReward(inputs);
  const verifiedInputs =
    result.serviceReward === service.rewardAmount &&
    result.actionWeight === chainActionWeight &&
    result.layers.every((layer, i) => layer.contribution === chainContributions[i]);
  return {
    source,
    verified,
    inputs,
    result,
    chainActionWeight,
    chainBudget,
    chainBeforeCap,
    chainContributions,
    matched: verifiedInputs && result.beforeCap === chainBeforeCap && result.budget === chainBudget,
  };
}
