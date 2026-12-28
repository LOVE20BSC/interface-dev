import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { maxUint256 } from 'viem';
import { useConfig } from 'wagmi';
import { getBlockNumber, readContract, readContracts } from 'wagmi/actions';
import { submitAbi, voteAbi } from '@/config/abis';
import { NETWORK, configuredAddress, type HexAddress } from '@/config/networks';
import { ROUND_PROPOSALS_PAGE_SIZE } from './use-round-proposals';

/** 每页只计入该身份投过票的轮次。 */
export const MY_VOTES_ROUNDS_PER_PAGE = 10;

interface VotesCursor {
  readonly offset: bigint;
  readonly blockNumber?: bigint;
}

const FIRST_PAGE: VotesCursor = { offset: 0n };

export type MyVotesStatus = 'unconfigured' | 'loading' | 'error' | 'ready';

export interface MyVoteEntry {
  readonly proposalId: bigint;
  readonly title: string;
  /** 我在这个提案上累计投出的票数。 */
  readonly myVotes: bigint;
  /** 这个提案在本轮收到的**总票数**（`Vote.voteAmountByProposalId`）——占比的分母。 */
  readonly proposalTotalVotes: bigint;
}

export interface MyVoteRound {
  readonly round: bigint;
  readonly entries: readonly MyVoteEntry[];
}

export interface MyVotes {
  readonly status: MyVotesStatus;
  readonly rounds: readonly MyVoteRound[];
  /** 已经翻过页、正在读下一页（页面保留上一页内容，不整块闪成骨架）。 */
  readonly isLoadingMore: boolean;
  readonly hasMore: boolean;
  readonly loadMore: () => void;
  readonly refetch: () => void;
}

export interface MyVotesOptions {
  readonly memberId: bigint | undefined;
  /** 只用于切轮时刷新，历史索引本身不依赖阶段时钟。 */
  readonly currentPhase: bigint | undefined;
  readonly pageSize?: number;
}

export function useMyVotes(tokenAddress: HexAddress | undefined, options: MyVotesOptions): MyVotes {
  const config = useConfig();
  const voteAddress = configuredAddress('vote');
  const submitAddress = configuredAddress('submit');
  const { memberId, currentPhase, pageSize = MY_VOTES_ROUNDS_PER_PAGE } = options;
  const configured =
    voteAddress !== undefined && submitAddress !== undefined && tokenAddress !== undefined;
  const enabled = configured && memberId !== undefined;
  const chainId = NETWORK.chainId;

  const history = useInfiniteQuery({
    queryKey: [
      'my-votes',
      chainId,
      voteAddress,
      submitAddress,
      tokenAddress,
      memberId?.toString(),
      pageSize,
    ],
    enabled,
    staleTime: 0,
    initialPageParam: FIRST_PAGE,
    queryFn: async ({ pageParam }) => {
      if (!enabled) throw new Error('Vote history requires a token and member');
      // 倒序分页时新的一票会改变后续页的偏移量。第一屏和后续页共用一个区块，刷新时重取。
      const blockNumber =
        pageParam.blockNumber ?? (await getBlockNumber(config, { chainId, cacheTime: 0 }));
      const vote = { address: voteAddress, abi: voteAbi, chainId } as const;
      const [rounds, total] = await readContract(config, {
        ...vote,
        blockNumber,
        functionName: 'votedRoundsByMemberId',
        args: [tokenAddress, memberId, pageParam.offset, BigInt(pageSize), true],
      });
      if (rounds.length === 0) return { rounds: [], nextPage: undefined };

      // Pagination.pageCount 按实际长度截取。单轮提案数由 Submit 限制，读全该轮的投票。
      const votes = await readContracts(config, {
        blockNumber,
        allowFailure: false,
        contracts: rounds.map((round) => ({
          ...vote,
          functionName: 'votedProposalIdsByMemberId' as const,
          args: [tokenAddress, round, memberId, 0n, maxUint256, false] as const,
        })),
      });
      const perRound = rounds.map((round, index) => {
        const record = votes[index];
        if (!record) throw new Error('Missing vote history for round');
        const [ids, amounts] = record;
        return { round, ids, amounts };
      });

      // 标题跨轮去重并分批读正文。占比分母按（轮次，提案）逐条读取。
      const ids = [...new Set(perRound.flatMap((record) => record.ids))];
      const batches = [];
      for (let i = 0; i < ids.length; i += ROUND_PROPOSALS_PAGE_SIZE) {
        batches.push(ids.slice(i, i + ROUND_PROPOSALS_PAGE_SIZE));
      }
      const [totals, infos] = await Promise.all([
        readContracts(config, {
          blockNumber,
          allowFailure: false,
          contracts: perRound.flatMap((record) =>
            record.ids.map((proposalId) => ({
              ...vote,
              functionName: 'voteAmountByProposalId' as const,
              args: [tokenAddress, record.round, proposalId] as const,
            })),
          ),
        }),
        Promise.all(
          batches.map((batch) =>
            readContract(config, {
              chainId,
              blockNumber,
              address: submitAddress,
              abi: submitAbi,
              functionName: 'proposalInfosByProposalIds',
              args: [tokenAddress, batch],
            }),
          ),
        ),
      ]);
      const titles = new Map(infos.flat().map((info) => [info.head.id, info.body.title]));
      let totalIndex = 0;
      const records = perRound.map(({ round, ids, amounts }): MyVoteRound => ({
        round,
        entries: ids.map((proposalId, index) => {
          const myVotes = amounts[index];
          const proposalTotalVotes = totals[totalIndex++];
          const title = titles.get(proposalId);
          if (myVotes === undefined || proposalTotalVotes === undefined || title === undefined) {
            throw new Error('Incomplete vote record');
          }
          return { proposalId, title, myVotes, proposalTotalVotes };
        }),
      }));
      const offset = pageParam.offset + BigInt(rounds.length);
      return { rounds: records, nextPage: offset < total ? { offset, blockNumber } : undefined };
    },
    getNextPageParam: (page) => page.nextPage,
  });

  // 时钟短暂读不到时记住上次轮次。等翻页完成再刷新，避免取消正在加载的下一页。
  const lastPhase = useRef(currentPhase);
  const { isFetching, refetch } = history;
  useEffect(() => {
    if (currentPhase === undefined || isFetching) return;
    const previous = lastPhase.current;
    lastPhase.current = currentPhase;
    if (enabled && previous !== undefined && previous !== currentPhase) void refetch();
  }, [currentPhase, enabled, isFetching, refetch]);

  const status: MyVotesStatus = !configured
    ? 'unconfigured'
    : history.isError || (history.isPaused && history.data === undefined)
      ? 'error'
      : history.isPending
        ? 'loading'
        : 'ready';

  return {
    status,
    rounds: history.data?.pages.flatMap((page) => page.rounds) ?? [],
    isLoadingMore: history.hasNextPage && isFetching,
    hasMore: history.hasNextPage,
    loadMore: () => {
      if (enabled && history.hasNextPage && !isFetching) void history.fetchNextPage();
    },
    refetch: () => {
      if (enabled) void refetch();
    },
  };
}
