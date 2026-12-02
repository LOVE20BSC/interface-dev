import { useCallback } from 'react';
import { useReadContract } from 'wagmi';
import { submitAbi } from '@/config/abis';
import { configuredAddress, type HexAddress } from '@/config/networks';

/**
 * 一轮里**已被推举**的提案（`Submit.submitInfos`），再批量补上正文
 * （`Submit.proposalInfosByProposalIds`）。
 *
 * 为什么要两次读：`submitInfos` 只返回 `{submitterId, proposalId}`，标题/详情/执行地址要去
 * `ProposalInfo` 里拿；链上没有「按轮拿到提案正文」的合并 view，只能分两步。
 *
 * 语义提醒（与合约一致，页面不要自行假设）：
 * - 列表是**推举顺序**（`Submit._recordSubmission` 的 push 顺序），合约不排序；
 * - `totalCount` 是这一轮的推举总数，分页按 `offset/limit`；
 * - 提案使用哪个执行地址与模式（`executor` / `executorMode`）只有正文里才有，所以
 *   投票页要等第二步读完才能判断该提案能否在通用治理页投票。
 */

export const ROUND_PROPOSALS_PAGE_SIZE = 20;

export type RoundProposalsStatus = 'unconfigured' | 'loading' | 'paused' | 'error' | 'ready';
export type RoundProposalsFetchStatus = 'fetching' | 'paused' | 'idle';

export interface RoundProposal {
  readonly proposalId: bigint;
  readonly authorId: bigint;
  readonly title: string;
  readonly details: string;
  readonly executor: HexAddress;
  /** 0 = NoCallback，1 = Callback（`ISubmit.ExecutorMode`）。 */
  readonly executorMode: number;
}

export interface RoundProposals {
  readonly status: RoundProposalsStatus;
  readonly items: readonly RoundProposal[];
  readonly total: bigint | undefined;
  /** `total` 所属 `submitInfos` 读数的更新时间，用于跨 offset 排除旧缓存。 */
  readonly totalUpdatedAt: number;
  /** 当前页查询（含正文回读）仍在刷新；此时 total / items 不用于修正页码。 */
  readonly isFetching: boolean;
  /** TanStack 的实际抓取状态。离线时可能是 `paused`，此时 `isFetching` 为 false。 */
  readonly fetchStatus: RoundProposalsFetchStatus;
  readonly refetch: () => void;
}

export interface RoundProposalsOptions {
  /** 轮次 / 阶段号；未就绪时传 undefined，hook 不发请求。 */
  readonly round: bigint | undefined;
  readonly limit?: number;
  readonly offset?: number;
}

export function useRoundProposals(
  tokenAddress: HexAddress | undefined,
  options: RoundProposalsOptions,
): RoundProposals {
  const submitAddress = configuredAddress('submit');
  const { round, limit = ROUND_PROPOSALS_PAGE_SIZE, offset = 0 } = options;
  const enabled = submitAddress !== undefined && tokenAddress !== undefined && round !== undefined;

  const submits = useReadContract({
    address: submitAddress,
    abi: submitAbi,
    functionName: 'submitInfos',
    args:
      tokenAddress !== undefined && round !== undefined
        ? [tokenAddress, round, BigInt(offset), BigInt(limit), false]
        : undefined,
    query: { enabled },
  });

  const submitInfoList = enabled ? submits.data?.[0] : undefined;
  const total = enabled ? submits.data?.[1] : undefined;
  const proposalIds = submitInfoList?.map((info) => info.proposalId) ?? [];
  const idsReady = proposalIds.length > 0;
  const infosEnabled = enabled && idsReady;

  const infos = useReadContract({
    address: submitAddress,
    abi: submitAbi,
    functionName: 'proposalInfosByProposalIds',
    args: tokenAddress !== undefined && infosEnabled ? [tokenAddress, proposalIds] : undefined,
    query: { enabled: infosEnabled },
  });

  const items: RoundProposal[] = [];
  if (submitInfoList !== undefined && infos.data !== undefined) {
    const byId = new Map<bigint, (typeof infos.data)[number]>();
    for (const info of infos.data) byId.set(info.head.id, info);
    for (const submitted of submitInfoList) {
      const info = byId.get(submitted.proposalId);
      // 正文还没回来时不编造占位行：列表等第二步读齐再渲染，避免闪一行空标题。
      if (info === undefined) continue;
      items.push({
        proposalId: submitted.proposalId,
        authorId: info.head.author,
        title: info.body.title,
        details: info.body.details,
        executor: info.body.executor,
        executorMode: Number(info.body.executorMode),
      });
    }
  }

  const isFetching = (enabled && submits.isFetching) || (infosEnabled && infos.isFetching);
  const fetchStatus: RoundProposalsFetchStatus = !enabled
    ? 'idle'
    : submits.fetchStatus === 'paused' || (infosEnabled && infos.fetchStatus === 'paused')
      ? 'paused'
      : submits.fetchStatus === 'fetching' || (infosEnabled && infos.fetchStatus === 'fetching')
        ? 'fetching'
        : 'idle';
  const pausedWithoutData =
    enabled &&
    fetchStatus === 'paused' &&
    (submits.data === undefined || (infosEnabled && infos.data === undefined));
  const status: RoundProposalsStatus =
    submitAddress === undefined || tokenAddress === undefined
      ? 'unconfigured'
      : enabled && (submits.isError || (infosEnabled && infos.isError))
        ? 'error'
        : enabled && (submits.isLoading || (infosEnabled && infos.isLoading))
          ? 'loading'
          : pausedWithoutData
            ? 'paused'
            : 'ready';
  const refetchSubmits = submits.refetch;
  const refetchInfos = infos.refetch;
  const refetch = useCallback(() => {
    if (!enabled) return;
    void refetchSubmits();
    if (infosEnabled) void refetchInfos();
  }, [enabled, infosEnabled, refetchInfos, refetchSubmits]);

  return {
    status,
    items,
    total,
    totalUpdatedAt: enabled ? submits.dataUpdatedAt : 0,
    isFetching,
    fetchStatus,
    refetch,
  };
}
