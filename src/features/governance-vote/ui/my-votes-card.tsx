import { Link } from 'react-router-dom';
import type { HexAddress } from '@/config/networks';
import { VOTE_DECIMALS } from '@/domain/gov-core';
import { copy } from '@/shared/config/copy-pages';
import { formatTokenAmount } from '@/shared/lib/format';
import { Button, buttonStyles } from '@/shared/ui/button';
import { Card, CardDescription, CardTitle } from '@/shared/ui/card';
import { Skeleton } from '@/shared/ui/skeleton';
import { useMyVotes } from '@/entities/gov-core/model/use-my-votes';
import { useVoteQuota } from '@/entities/gov-core/model/use-vote-quota';
import { MyVoteRounds } from './my-vote-rounds';

/** 卡片只预览最近参与的两轮，完整记录在 `/vote/records`（owner 2026-11-21）。 */
const PREVIEW_ROUNDS = 2;

export interface MyVotesCardProps {
  readonly tokenAddress: HexAddress | undefined;
  readonly memberId: bigint | undefined;
  readonly round: bigint | undefined;
  readonly symbol: string;
}

/**
 * 治理首页「我的投票」卡（owner 2026-11-21：仿旧库 `MyVotingPanel` + `/vote/records`，
 * 布局重新设计）。
 *
 * owner 2026-11-22 去重：只剩「本轮已投」一个数字——
 * 「本轮可投」= 上面摘要卡的「有效治理权」（更早删掉），「未投」= 有效治理权 − 本轮已投，
 * 卡片头的「治理第 N 轮」又和记录行重复，三处都删了（详见下面卡片内的注释）。
 *
 * 内容对应关系：
 * - 一格「本轮已投」← 旧 `MyVotingPanel` 的「我的已投票数」；
 * - 主按钮「去投票」← 旧版同款入口（本轮投完变禁用，无治理权改引导句）；
 * - 记录区 ← 旧 `MyVotingPanel` 的右链接「我的投票记录 >>」+ `/vote/records` 的预览；
 *   卡片只给最近参与的两轮，完整列表在独立页 `/vote/records`。
 *
 * 读失败给「读不到 + 重试」，不把未知渲染成 0（硬规则 4）。
 */
export function MyVotesCard({ tokenAddress, memberId, round, symbol }: MyVotesCardProps) {
  const quota = useVoteQuota(tokenAddress, round, memberId);
  const votes = useMyVotes(tokenAddress, {
    memberId,
    currentPhase: round,
    pageSize: PREVIEW_ROUNDS,
  });

  const q = `?symbol=${encodeURIComponent(symbol)}`;
  const remaining = quota.remaining;
  const hasRecord = votes.rounds.length > 0;

  return (
    <Card data-testid="gov-my-votes-card">
      <CardTitle>{copy.gov.myVotes.title}</CardTitle>

      {/*
        owner 2026-11-22 去重：这里只剩「本轮已投」。
        - 「本轮可投」早已删掉：它等于上面摘要卡的「我的有效治理权」；
        - 「未投」同样删掉：它 = 有效治理权 − 本轮已投，两个数都在同一页上；
        - 卡片头右侧的「治理第 N 轮」也删掉：记录行本身带轮次，同轮会在同一张卡上出现两次。
        还有多少票可投由下面按钮承载（「去投票」/「本轮票已经投完」）。
      */}
      {quota.status === 'loading' || quota.status === 'error' ? null : (
        <div className="mt-3">
          <p className="text-xs text-muted">{copy.gov.myVotes.statVoted}</p>
          <p className="mt-1 text-base font-medium text-foreground" data-testid="gov-my-votes-used">
            {quota.usedVoteAmount === undefined
              ? copy.common.unknown
              : copy.gov.vote.count(formatTokenAmount(quota.usedVoteAmount, VOTE_DECIMALS))}
          </p>
        </div>
      )}

      <div className="mt-3">
        {quota.status === 'error' ? (
          <>
            <CardDescription>{copy.gov.vote.quotaReadFailed}</CardDescription>
            <Button variant="secondary" size="sm" className="mt-2" onClick={quota.refetch}>
              {copy.gov.vote.retry}
            </Button>
          </>
        ) : quota.status === 'loading' ? (
          <Skeleton className="h-10 w-full" />
        ) : quota.status === 'ready' && quota.maxVoteAmount === 0n ? (
          <p className="text-xs leading-5 text-muted" data-testid="gov-my-votes-no-power">
            {copy.gov.myVotes.noPower}
          </p>
        ) : remaining !== undefined && remaining > 0n ? (
          <Link
            to={`/vote${q}`}
            data-testid="gov-my-votes-go-vote"
            className={buttonStyles('secondary', 'md', 'w-full')}
          >
            {copy.gov.myVotes.goVote}
          </Link>
        ) : remaining === 0n ? (
          <Button type="button" variant="secondary" size="md" className="w-full" disabled>
            {copy.gov.myVotes.allVoted}
          </Button>
        ) : null}
      </div>

      <div className="mt-4 border-t border-line pt-3">
        <div className="flex items-baseline justify-between gap-2">
          <p className="text-xs font-medium text-muted">{copy.gov.myVotes.recordTitle}</p>
          <Link
            to={`/vote/records${q}`}
            data-testid="gov-my-votes-all-link"
            className="text-xs font-medium text-brand-strong"
          >
            {copy.gov.myVotes.previewLink}
            <span aria-hidden="true"> &gt;&gt;</span>
          </Link>
        </div>

        {votes.status === 'error' ? (
          <div className="mt-2" data-testid="gov-my-votes-error">
            <CardDescription>{copy.gov.myVotes.readFailed}</CardDescription>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="mt-2"
              onClick={votes.refetch}
            >
              {copy.gov.myVotes.retry}
            </Button>
          </div>
        ) : votes.status === 'loading' ? (
          <div className="mt-2 space-y-2" data-testid="gov-my-votes-loading">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-4 w-28" />
          </div>
        ) : hasRecord ? (
          <MyVoteRounds rounds={votes.rounds} testIdPrefix="gov-my-votes" />
        ) : (
          <div className="mt-2" data-testid="gov-my-votes-empty">
            <CardDescription>{copy.gov.myVotes.emptyRecord}</CardDescription>
            <p className="mt-1 text-xs leading-5 text-muted">{copy.gov.myVotes.emptyRecordHint}</p>
          </div>
        )}
      </div>
    </Card>
  );
}
