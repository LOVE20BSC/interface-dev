import { useMemo } from 'react';
import { useReadContract, useReadContracts } from 'wagmi';
import { mintAbi, voteAbi } from '@/config/abis';
import { configuredAddress, type HexAddress } from '@/config/networks';
import { isProposalRewardEligible, minProposalVoteAmount } from '@/domain/gov-core';

/**
 * 一轮的**提案激励**结算读模型。
 *
 * 合约口径（`Mint.sol`）：
 * - 奖励池 `proposalReward(round)` 在**本轮第一次投票**时由 `Vote` 触发预留
 *   （`Vote.sol:304-307` → `Mint.reserveRoundReward`），没人投票的轮次池子为 0；
 * - 单个提案的激励 = `floor(pool * 提案票数 / 本轮总票数)`（`Mint.sol:311-318`）；
 * - 门槛 = `ceil(本轮总票数 * PROPOSAL_REWARD_MIN_VOTE_RATIO)`（`Mint.sol:416-419`），
 *   票数不到门槛的提案**铸不出来**，只能被任何人**取消**（`cancelProposalReward`，
 *   `Mint.sol:152-191`）；
 * - **只有提案执行地址**能授权铸造，接收方由它在调用 `mintProposalReward` 时另行指定
 *   （`Mint.sol:207-217`）——所以在 core 覆盖范围内，这一页只做
 *   「看结算状态 + 清理不达标」。
 */

export type ProposalRewardsStatus = 'unconfigured' | 'loading' | 'paused' | 'error' | 'ready';
export type ProposalRewardsFetchStatus = 'idle' | 'fetching' | 'paused';

export interface ProposalRewardRow {
  readonly proposalId: bigint;
  /** 本轮该提案收到的票数。 */
  readonly voteAmount: bigint;
  /** 本轮过门槛所需的最小票数。 */
  readonly minVoteAmount: bigint;
  /** 结算金额（`Mint.proposalRewardSettlement` 的 amount；不达标且未取消时为 0）。 */
  readonly amount: bigint;
  /** 0 = 未结算，1 = 已铸造，2 = 已取消（`IMint.ProposalRewardStatus`）。 */
  readonly settlement: number;
  readonly eligible: boolean;
}

export interface ProposalRewards {
  readonly status: ProposalRewardsStatus;
  readonly roundPool: bigint | undefined;
  readonly totalVoteAmount: bigint | undefined;
  readonly minVoteRatio: bigint | undefined;
  readonly rows: readonly ProposalRewardRow[];
  /** 逐提案结算批次最近一次成功返回的时间，用于取消后的可信复核。 */
  readonly settlementUpdatedAt: number;
  readonly settlementFetchStatus: ProposalRewardsFetchStatus;
  readonly refetch: () => void;
}

export function useProposalRewards(
  tokenAddress: HexAddress | undefined,
  round: bigint | undefined,
  proposalIds: readonly bigint[],
): ProposalRewards {
  const mintAddress = configuredAddress('mint');
  const voteAddress = configuredAddress('vote');
  const configured =
    mintAddress !== undefined && voteAddress !== undefined && tokenAddress !== undefined;
  const roundEnabled = configured && round !== undefined;
  const perProposalEnabled = roundEnabled && proposalIds.length > 0;

  const pool = useReadContract({
    address: mintAddress,
    abi: mintAbi,
    functionName: 'proposalReward',
    args: roundEnabled && round !== undefined ? [tokenAddress, round] : undefined,
    query: { enabled: roundEnabled },
  });
  const totalVotes = useReadContract({
    address: voteAddress,
    abi: voteAbi,
    functionName: 'totalVoteAmount',
    args: roundEnabled && round !== undefined ? [tokenAddress, round] : undefined,
    query: { enabled: roundEnabled },
  });
  const minRatio = useReadContract({
    address: mintAddress,
    abi: mintAbi,
    functionName: 'PROPOSAL_REWARD_MIN_VOTE_RATIO',
    query: { enabled: roundEnabled },
  });

  const perProposal = useReadContracts({
    contracts: perProposalEnabled
      ? proposalIds.flatMap((proposalId) => [
          {
            address: mintAddress,
            abi: mintAbi,
            functionName: 'proposalRewardSettlement' as const,
            args: [tokenAddress, round, proposalId] as const,
          },
          {
            address: voteAddress,
            abi: voteAbi,
            functionName: 'voteAmountByProposalId' as const,
            args: [tokenAddress, round, proposalId] as const,
          },
        ])
      : [],
    query: { enabled: perProposalEnabled },
  });

  const roundPool = roundEnabled && typeof pool.data === 'bigint' ? pool.data : undefined;
  const totalVoteAmount =
    roundEnabled && typeof totalVotes.data === 'bigint' ? totalVotes.data : undefined;
  const minVoteRatio =
    roundEnabled && typeof minRatio.data === 'bigint' ? minRatio.data : undefined;

  const rows = useMemo(() => {
    const data = perProposal.data;
    if (
      !perProposalEnabled ||
      data === undefined ||
      totalVoteAmount === undefined ||
      minVoteRatio === undefined
    ) {
      return [] as ProposalRewardRow[];
    }
    const minVoteAmount = minProposalVoteAmount(totalVoteAmount, minVoteRatio);
    const result: ProposalRewardRow[] = [];
    proposalIds.forEach((proposalId, index) => {
      const settlement = data[index * 2]?.result;
      const voteAmount = data[index * 2 + 1]?.result;
      if (settlement === undefined || typeof voteAmount !== 'bigint') return;
      const [amount, status] = settlement as readonly [bigint, number];
      result.push({
        proposalId,
        voteAmount,
        minVoteAmount,
        amount,
        settlement: Number(status),
        eligible: isProposalRewardEligible(voteAmount, minVoteAmount),
      });
    });
    return result;
  }, [perProposal.data, perProposalEnabled, proposalIds, totalVoteAmount, minVoteRatio]);

  const roundReads = [pool, totalVotes, minRatio] as const;
  const isError =
    (roundEnabled && roundReads.some((read) => read.isError)) ||
    (perProposalEnabled && perProposal.isError);
  const pausedWithoutData =
    (roundEnabled &&
      roundReads.some((read) => read.fetchStatus === 'paused' && read.data === undefined)) ||
    (perProposalEnabled && perProposal.fetchStatus === 'paused' && perProposal.data === undefined);
  const isLoading =
    (roundEnabled && roundReads.some((read) => read.isLoading)) ||
    (perProposalEnabled && perProposal.isLoading);
  const activeFetchStatuses = [
    ...(roundEnabled ? roundReads.map((read) => read.fetchStatus) : []),
    ...(perProposalEnabled ? [perProposal.fetchStatus] : []),
  ];
  const settlementFetchStatus: ProposalRewardsFetchStatus = activeFetchStatuses.includes('paused')
    ? 'paused'
    : activeFetchStatuses.includes('fetching')
      ? 'fetching'
      : 'idle';
  const status: ProposalRewardsStatus = !configured
    ? 'unconfigured'
    : isError
      ? 'error'
      : pausedWithoutData
        ? 'paused'
        : isLoading
          ? 'loading'
          : 'ready';

  return {
    status,
    roundPool,
    totalVoteAmount,
    minVoteRatio,
    rows,
    settlementUpdatedAt: perProposalEnabled ? perProposal.dataUpdatedAt : 0,
    settlementFetchStatus,
    refetch: () => {
      if (!roundEnabled) return;
      void pool.refetch();
      void totalVotes.refetch();
      void minRatio.refetch();
      if (perProposalEnabled) void perProposal.refetch();
    },
  };
}
