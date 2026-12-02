import { useEffect, useState } from 'react';
import { configuredAddress } from '@/config/networks';
import { useCommunityToken } from '@/entities/community-token/model/use-community-token';
import { useGovAccess } from '@/entities/gov-core/model/use-gov-access';
import { useProposalRewards } from '@/entities/gov-core/model/use-proposal-rewards';
import {
  ROUND_PROPOSALS_PAGE_SIZE,
  useRoundProposals,
} from '@/entities/gov-core/model/use-round-proposals';
import { usePhaseClock } from '@/entities/phase/model/use-phase-clock';
import { useWalletConnection } from '@/features/connect-wallet/model/use-wallet-connection';
import { useProposalRewardWrite } from '@/features/governance-proposal-reward/model/use-proposal-reward-write';
import { ProposalRewardPanel } from '@/features/governance-proposal-reward/ui/proposal-reward-panel';
import { GOV_POLL_MS } from '@/features/governance-stake/model/use-gov-context';
import { useCommunityContext } from '@/features/switch-community/model/use-community-context';
import { copy } from '@/shared/config/copy-pages';
import { GovAccessGate } from '@/widgets/gov-access-gate/gov-access-gate';

const FIRST_ROUND = 1n;

/**
 * 治理·提案激励结算（core `Mint` 的提案侧）。
 *
 * 这一页只覆盖 core 范围内**能做的事**：看一轮已结束轮次的提案激励怎么分、以及把
 * 不达标提案那部分销毁掉。达标提案的激励只能由提案执行地址铸造
 * （`Mint.mintProposalReward` 的 `onlyProposalExecutor`），所以在 core 覆盖范围内没有
 * 铸造按钮，只写说明（`copy.gov.proposalRewards.eligibleHint`）。
 *
 * 轮次口径（`Mint._checkSettlementRound`）：只有**已结束**的轮次能结算，也就是
 * `1 ≤ round < currentPhase`。默认看最近一个已结束轮次（`currentPhase - 1`），
 * 上一轮 / 下一轮只能在 `[1, currentPhase - 1]` 里移动。
 */
export function ProposalRewardsPage() {
  const { symbol } = useCommunityContext();
  const token = useCommunityToken(symbol);
  const { isWrongChain } = useWalletConnection();
  const access = useGovAccess(token.address, ['mint', 'vote', 'submit', 'phase']);
  const clock = usePhaseClock({ refetchIntervalMs: GOV_POLL_MS });
  const mintAddress = configuredAddress('mint');
  const noSettledRound =
    clock.status === 'ready' &&
    clock.currentPhase !== undefined &&
    clock.currentPhase < FIRST_ROUND + 1n;

  const newestRound =
    clock.currentPhase !== undefined && clock.currentPhase > FIRST_ROUND
      ? clock.currentPhase - FIRST_ROUND
      : undefined;
  const queryScope = proposalRewardsQueryScope(token.address, access.memberId);
  const [savedQueryState, setSavedQueryState] = useState(() =>
    initialProposalRewardsQueryState(queryScope, newestRound),
  );
  const queryState = reconcileProposalRewardsQueryState(savedQueryState, queryScope, newestRound);
  if (queryState !== savedQueryState) setSavedQueryState(queryState);

  const round =
    newestRound === undefined
      ? undefined
      : queryState.selectedRound === null
        ? newestRound
        : clampRound(queryState.selectedRound, newestRound);
  const totalScope = proposalRewardsTotalScope(token.address, round);
  const [savedTotalState, setSavedTotalState] = useState(() =>
    initialProposalRewardsTotalState(totalScope),
  );
  const reconciledTotalState = reconcileProposalRewardsTotalState(savedTotalState, totalScope);
  if (reconciledTotalState !== savedTotalState) setSavedTotalState(reconciledTotalState);
  const proposals = useRoundProposals(token.address, {
    round,
    limit: ROUND_PROPOSALS_PAGE_SIZE,
    offset: (queryState.page - 1) * ROUND_PROPOSALS_PAGE_SIZE,
  });
  const refetchProposals = proposals.refetch;
  const observedTotalState = observeProposalRewardsTotal(reconciledTotalState, {
    status: proposals.status,
    total: proposals.total,
    updatedAt: proposals.totalUpdatedAt,
    isFetching: proposals.isFetching,
    fetchStatus: proposals.fetchStatus,
  });
  if (observedTotalState !== reconciledTotalState) setSavedTotalState(observedTotalState);
  const rewards = useProposalRewards(
    token.address,
    round,
    proposals.items.map((item) => item.proposalId),
  );
  const totalPages =
    observedTotalState.total === undefined
      ? undefined
      : Math.max(1, Math.ceil(Number(observedTotalState.total) / ROUND_PROPOSALS_PAGE_SIZE));
  const pageAfterSettledTotal =
    proposals.status === 'ready' && totalPages !== undefined
      ? Math.min(queryState.page, totalPages)
      : queryState.page;
  const targetTotalNeedsRefresh =
    proposals.status === 'ready' &&
    observedTotalState.total !== undefined &&
    (proposals.totalUpdatedAt < observedTotalState.updatedAt ||
      (proposals.totalUpdatedAt === observedTotalState.updatedAt &&
        proposals.total !== observedTotalState.total));
  const shouldRefetchTargetTotal =
    targetTotalNeedsRefresh && !proposals.isFetching && proposals.fetchStatus !== 'paused';
  const pageNeedsCorrection = pageAfterSettledTotal !== queryState.page;
  const pageCorrectionPending = pageNeedsCorrection || targetTotalNeedsRefresh;
  const pageCorrectionPaused = pageCorrectionPending && proposals.fetchStatus === 'paused';
  const displayedQueryState = !pageNeedsCorrection
    ? queryState
    : { ...queryState, page: pageAfterSettledTotal };
  if (displayedQueryState !== queryState) setSavedQueryState(displayedQueryState);
  useEffect(() => {
    if (shouldRefetchTargetTotal) refetchProposals();
  }, [refetchProposals, shouldRefetchTargetTotal]);

  const refetchAll = () => {
    proposals.refetch();
    // `useProposalRewards` 的重读没有自带 enabled 复检：轮次未就绪时 refetch 会用 undefined
    // 参数编码（规范 §5.2 的坑），所以这里只在轮次有效时重读。
    if (round !== undefined) rewards.refetch();
    clock.refetch();
    token.refetch();
    access.refetch();
  };

  const write = useProposalRewardWrite();

  const goPrev = () => {
    if (round === undefined || round <= FIRST_ROUND) return;
    const nextRound = round - FIRST_ROUND;
    setSavedQueryState((state) => ({
      ...state,
      selectedRound: nextRound,
      appliedRound: nextRound,
      page: 1,
    }));
  };
  const goNext = () => {
    if (round === undefined || newestRound === undefined || round >= newestRound) return;
    const nextRound = round + FIRST_ROUND;
    setSavedQueryState((state) => ({
      ...state,
      selectedRound: nextRound,
      appliedRound: nextRound,
      page: 1,
    }));
  };
  const goToProposalPage = (page: number) => {
    if (totalPages === undefined || page < 1 || page > totalPages) return;
    setSavedQueryState((state) => ({ ...state, page }));
  };

  return (
    <div className="space-y-4">
      <h1 className="text-lg font-bold text-foreground" data-testid="gov-proposal-rewards-title">
        {copy.gov.proposalRewards.title}
      </h1>
      <p className="text-sm leading-6 text-muted">{copy.gov.proposalRewards.intro}</p>
      <GovAccessGate access={access} isWrongChain={isWrongChain} symbol={symbol}>
        {token.address === undefined || mintAddress === undefined ? (
          <p className="text-sm text-muted" data-testid="gov-proposal-rewards-unavailable">
            {copy.gov.gates.unconfiguredBody}
          </p>
        ) : (
          <ProposalRewardPanel
            tokenAddress={token.address}
            mintAddress={mintAddress}
            symbol={token.symbol}
            decimals={token.decimals}
            round={round}
            newestRound={newestRound}
            page={displayedQueryState.page}
            totalPages={totalPages}
            pageCorrectionPending={pageCorrectionPending}
            pageCorrectionPaused={pageCorrectionPaused}
            phaseReadFailed={clock.status === 'error'}
            noSettledRound={noSettledRound}
            proposals={proposals}
            rewards={rewards}
            write={write}
            onPrev={goPrev}
            onNext={goNext}
            onProposalPageChange={goToProposalPage}
            onRefetch={refetchAll}
          />
        )}
      </GovAccessGate>
    </div>
  );
}

/**
 * 分页和显式轮次选择属于社区 + 身份上下文；默认选中跟随已结束轮次上界。
 * 状态在 render 期按当前查询上下文校准，再交给读取 hooks，所以社区 / 身份变化或默认
 * 轮次变化不会先把旧 offset 发出去，同时不会卸载页面的写链状态。
 */
interface ProposalRewardsQueryState {
  /** 社区地址 + 身份编号；变化时整份分页状态从第 1 页重新开始。 */
  readonly scope: string;
  /** `null` 表示跟随 newestRound；非 null 是用户明确选中的轮次。 */
  readonly selectedRound: bigint | null;
  /** 上一次应用分页状态的轮次，用来区分默认上界推进和显式轮次保持。 */
  readonly appliedRound: bigint | undefined;
  readonly page: number;
}

interface ProposalRewardsTotalState {
  /** 社区地址 + 轮次；跨社区或轮次不沿用旧 total。 */
  readonly scope: string;
  /** 已知最新的 `submitInfos.totalCount`。 */
  readonly total: bigint | undefined;
  /** 该 total 所属查询的 `dataUpdatedAt`。 */
  readonly updatedAt: number;
}

interface ProposalRewardsTotalObservation {
  readonly status: 'ready' | 'loading' | 'paused' | 'error' | 'unconfigured';
  readonly total: bigint | undefined;
  readonly updatedAt: number;
  readonly isFetching: boolean;
  readonly fetchStatus: 'fetching' | 'paused' | 'idle';
}

function proposalRewardsQueryScope(
  tokenAddress: string | undefined,
  memberId: bigint | undefined,
): string {
  return JSON.stringify([tokenAddress ?? null, memberId?.toString() ?? null]);
}

function initialProposalRewardsQueryState(
  scope: string,
  newestRound: bigint | undefined,
): ProposalRewardsQueryState {
  return {
    scope,
    selectedRound: null,
    appliedRound: newestRound,
    page: 1,
  };
}

function proposalRewardsTotalScope(
  tokenAddress: string | undefined,
  round: bigint | undefined,
): string {
  return JSON.stringify([tokenAddress ?? null, round?.toString() ?? null]);
}

function initialProposalRewardsTotalState(scope: string): ProposalRewardsTotalState {
  return { scope, total: undefined, updatedAt: 0 };
}

function reconcileProposalRewardsTotalState(
  state: ProposalRewardsTotalState,
  scope: string,
): ProposalRewardsTotalState {
  return state.scope === scope ? state : initialProposalRewardsTotalState(scope);
}

/**
 * 跨 offset 只接受最新一次成功落定的 total。分页切换可能命中较旧的目标页缓存，
 * 此时保留触发纠页的那次回落结果，直到目标页重新读取完成。
 */
function observeProposalRewardsTotal(
  state: ProposalRewardsTotalState,
  observation: ProposalRewardsTotalObservation,
): ProposalRewardsTotalState {
  if (
    observation.status !== 'ready' ||
    observation.isFetching ||
    observation.fetchStatus === 'paused' ||
    observation.total === undefined ||
    observation.updatedAt < state.updatedAt ||
    (observation.updatedAt === state.updatedAt && observation.total !== state.total)
  ) {
    return state;
  }
  if (observation.total === state.total && observation.updatedAt === state.updatedAt) return state;
  return {
    scope: state.scope,
    total: observation.total,
    updatedAt: observation.updatedAt,
  };
}

/**
 * 只在查询语义真的变化时调整状态：
 * - 社区 / 身份变化 → 默认轮次 + 第 1 页；
 * - 显式轮次仍合法 → 保留轮次和页码；
 * - 默认轮次变化，或显式轮次被新上界钳位 → 第 1 页。
 *
 * 阶段读取暂时不可用时保留原选择；有新的有效上界后再按上述规则校准。
 */
function reconcileProposalRewardsQueryState(
  state: ProposalRewardsQueryState,
  scope: string,
  newestRound: bigint | undefined,
): ProposalRewardsQueryState {
  if (state.scope !== scope) return initialProposalRewardsQueryState(scope, newestRound);
  if (newestRound === undefined) return state;

  const selectedRound =
    state.selectedRound === null ? null : clampSelectedRound(state.selectedRound, newestRound);
  const appliedRound = selectedRound ?? newestRound;
  if (state.selectedRound === selectedRound && state.appliedRound === appliedRound) {
    return state;
  }

  return {
    scope,
    selectedRound,
    appliedRound,
    page: 1,
  };
}

/**
 * 轮次选区：`1 ≤ round ≤ newestRound`（`newestRound = currentPhase - 1`）。
 * 用户没选过就跟随最近一个已结束轮次；链回滚 / 阶段推进让上界变化时也夹在同一区间，
 * 避免把「还没结束的轮次」发给合约（`RoundNotEnded`）。
 */
function clampRound(candidate: bigint | null, newestRound: bigint | undefined): bigint | undefined {
  if (newestRound === undefined) return undefined;
  if (candidate === null) return newestRound;
  return clampSelectedRound(candidate, newestRound);
}

function clampSelectedRound(candidate: bigint, newestRound: bigint): bigint {
  if (candidate < FIRST_ROUND) return FIRST_ROUND;
  if (candidate > newestRound) return newestRound;
  return candidate;
}
