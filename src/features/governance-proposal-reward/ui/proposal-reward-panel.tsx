import type { HexAddress } from '@/config/networks';
import { minProposalVoteAmount, VOTE_DECIMALS } from '@/domain/gov-core';
import type {
  ProposalRewardRow,
  ProposalRewards,
} from '@/entities/gov-core/model/use-proposal-rewards';
import type { RoundProposals } from '@/entities/gov-core/model/use-round-proposals';
import { copy } from '@/shared/config/copy-pages';
import { cn } from '@/shared/lib/cn';
import { formatCount, formatTokenAmount } from '@/shared/lib/format';
import { Button } from '@/shared/ui/button';
import { Card, CardTitle } from '@/shared/ui/card';
import { ArrowLeft, ArrowRight } from '@/shared/ui/icons';
import { Sheet } from '@/shared/ui/sheet';
import { Skeleton } from '@/shared/ui/skeleton';
import { TxStuckHint } from '@/shared/ui/tx-stuck-hint';
import {
  proposalRewardRowAmount,
  proposalRewardRowView,
  type ProposalRewardTone,
} from '../lib/proposal-reward-row';
import type {
  ProposalRewardConfirmedCancel,
  ProposalRewardWrite,
} from '../model/use-proposal-reward-write';

const TONE_CLASS: Readonly<Record<ProposalRewardTone, string>> = {
  neutral: 'text-muted',
  success: 'text-success',
  danger: 'text-danger-strong',
};

/** 表头与行共用同一套列宽，窄屏下票数格允许换行（两个数各占一行）。 */
const COLUMNS = 'grid grid-cols-[minmax(0,1fr)_4.5rem_5rem_3.5rem] gap-2';

export interface ProposalRewardPanelProps {
  readonly tokenAddress: HexAddress;
  readonly mintAddress: HexAddress;
  readonly symbol: string;
  readonly decimals: number | undefined;
  /** 当前查看的轮次；阶段时钟还没回来 / 没有已结束轮次时为 undefined。 */
  readonly round: bigint | undefined;
  /** 最近一个已结束的轮次（`currentPhase - 1`），上界。 */
  readonly newestRound: bigint | undefined;
  readonly page: number;
  readonly totalPages: number | undefined;
  readonly pageCorrectionPending: boolean;
  readonly pageCorrectionPaused: boolean;
  readonly phaseReadFailed: boolean;
  readonly noSettledRound?: boolean;
  readonly proposals: RoundProposals;
  readonly rewards: ProposalRewards;
  readonly write: ProposalRewardWrite;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onProposalPageChange: (page: number) => void;
  readonly onRefetch: () => void;
}

/**
 * 提案激励结算面板：轮次选择 → 汇总 → 逐提案结算表 → 取消回执。
 *
 * 交互口径（UX spec §4 / 规范 §6.6.1）：
 * - 一页只有一个写操作：取消在途时所有写按钮禁用，只读分页保持可用，并在选择器下方写明当前阶段；
 * - 达标提案不给铸造按钮（`onlyProposalExecutor`，core 覆盖范围内铸不了），只写
 *   `eligibleHint`；票数 0 的提案不给取消按钮（合约静默无操作），只写 `noVoteHint`；
 * - Callback 与未知执行模式只保留票数和结算状态，不提供通用取消入口；
 * - 提案表每页 20 条，底部沿用「上一页 / 第 N / M 页 / 下一页」；切换轮次回到第一页；
 * - 数字走 `format.*`，未知值渲染「—」；回执金额只来自回执里的 `ProposalRewardCancelled`。
 */
export function ProposalRewardPanel({
  tokenAddress,
  mintAddress,
  symbol,
  decimals,
  round,
  newestRound,
  page,
  totalPages,
  pageCorrectionPending,
  pageCorrectionPaused,
  phaseReadFailed,
  noSettledRound = false,
  proposals,
  rewards,
  write,
  onPrev,
  onNext,
  onProposalPageChange,
  onRefetch,
}: ProposalRewardPanelProps) {
  const busy = write.stage !== 'idle';
  const roundText =
    round === undefined ? copy.common.unknown : copy.gov.vote.roundHint(formatCount(round));
  const prevLabel =
    round === undefined
      ? copy.gov.proposalRewards.roundHint
      : copy.gov.vote.roundHint(formatCount(round - 1n));
  const nextLabel =
    round === undefined
      ? copy.gov.proposalRewards.roundHint
      : copy.gov.vote.roundHint(formatCount(round + 1n));
  const canPrev = !busy && round !== undefined && round > 1n;
  const canNext = !busy && round !== undefined && newestRound !== undefined && round < newestRound;

  const reading =
    !phaseReadFailed &&
    !noSettledRound &&
    (round === undefined ||
      (pageCorrectionPending && !pageCorrectionPaused) ||
      proposals.status === 'loading' ||
      (proposals.isFetching && proposals.items.length === 0) ||
      rewards.status === 'loading');
  const failed =
    !phaseReadFailed &&
    !noSettledRound &&
    !reading &&
    !pageCorrectionPaused &&
    (proposals.status === 'error' ||
      proposals.status === 'paused' ||
      rewards.status === 'error' ||
      rewards.status === 'paused' ||
      proposals.items.length !== rewards.rows.length);
  const empty =
    !phaseReadFailed &&
    !noSettledRound &&
    !reading &&
    !failed &&
    !pageCorrectionPaused &&
    proposals.items.length === 0;

  const proposalMeta = new Map(
    proposals.items.map(
      (item) => [item.proposalId, { title: item.title, executorMode: item.executorMode }] as const,
    ),
  );
  const threshold =
    rewards.totalVoteAmount !== undefined && rewards.minVoteRatio !== undefined
      ? minProposalVoteAmount(rewards.totalVoteAmount, rewards.minVoteRatio)
      : rewards.rows[0]?.minVoteAmount;
  const activeRows =
    round === undefined ? [] : rewards.rows.map((row) => ({ row, activeRound: round }));

  const cancel = (proposalId: bigint): void => {
    if (round === undefined) return;
    write.submit({ mintAddress, tokenAddress, round, proposalId, symbol, decimals });
  };

  return (
    <div className="space-y-4">
      {phaseReadFailed ? (
        <Card data-testid="gov-proposal-rewards-clock-error">
          <CardTitle role="alert">{copy.gov.proposalRewards.phaseReadFailed}</CardTitle>
          <Button
            type="button"
            variant="secondary"
            size="md"
            className="mt-3"
            data-testid="gov-proposal-rewards-clock-retry"
            onClick={onRefetch}
          >
            {copy.gov.proposalRewards.retry}
          </Button>
        </Card>
      ) : noSettledRound ? (
        <Card data-testid="gov-proposal-rewards-not-started">
          <CardTitle>{copy.gov.proposalRewards.notStartedTitle}</CardTitle>
          <p className="mt-2 text-sm leading-6 text-muted">
            {copy.gov.proposalRewards.notStartedBody}
          </p>
        </Card>
      ) : (
        <Card>
          <div className="flex items-center justify-between gap-3">
            <Button
              type="button"
              variant="secondary"
              size="icon"
              aria-label={prevLabel}
              data-testid="gov-proposal-rewards-prev"
              disabled={!canPrev}
              onClick={onPrev}
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            </Button>
            <div className="min-w-0 text-center">
              <p className="text-xs text-muted">{copy.gov.proposalRewards.roundHint}</p>
              <p
                className="mt-1 text-sm font-semibold text-foreground"
                data-testid="gov-proposal-rewards-round"
              >
                {roundText}
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="icon"
              aria-label={nextLabel}
              data-testid="gov-proposal-rewards-next"
              disabled={!canNext}
              onClick={onNext}
            >
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </Card>
      )}

      {busy ? (
        <p className="text-xs leading-5 text-muted" data-testid="gov-proposal-rewards-busy">
          {write.stage === 'wallet'
            ? copy.gov.proposalRewards.waitingWallet
            : copy.gov.proposalRewards.pending}
        </p>
      ) : null}

      {phaseReadFailed || noSettledRound ? null : pageCorrectionPaused ? (
        <Card data-testid="gov-proposal-rewards-page-correction-error">
          <CardTitle role="alert">{copy.gov.proposalRewards.readFailed}</CardTitle>
          <Button
            type="button"
            variant="secondary"
            size="md"
            className="mt-3"
            data-testid="gov-proposal-rewards-page-correction-retry"
            onClick={onRefetch}
          >
            {copy.gov.proposalRewards.retry}
          </Button>
        </Card>
      ) : reading ? (
        <div className="space-y-3" data-testid="gov-proposal-rewards-loading" aria-busy="true">
          <span className="sr-only" role="status">
            {copy.gov.proposalRewards.loading}
          </span>
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : failed ? (
        <>
          <Card data-testid="gov-proposal-rewards-read-error">
            <CardTitle role="alert">{copy.gov.proposalRewards.readFailed}</CardTitle>
            <Button
              type="button"
              variant="secondary"
              size="md"
              className="mt-3"
              data-testid="gov-proposal-rewards-read-retry"
              onClick={onRefetch}
            >
              {copy.gov.proposalRewards.retry}
            </Button>
          </Card>
          {page > 1 ? (
            <ProposalRewardsPagination
              page={page}
              totalPages={totalPages}
              onChange={onProposalPageChange}
            />
          ) : null}
        </>
      ) : (
        <>
          <Card data-testid="gov-proposal-rewards-summary">
            <div className="grid grid-cols-3 gap-2">
              <SummaryStat
                label={copy.gov.proposalRewards.poolLabel}
                value={formatTokenAmount(rewards.roundPool, decimals)}
                testId="gov-proposal-rewards-pool"
              />
              <SummaryStat
                label={copy.gov.proposalRewards.totalVotesLabel}
                value={formatTokenAmount(rewards.totalVoteAmount, VOTE_DECIMALS)}
                testId="gov-proposal-rewards-total-votes"
              />
              <SummaryStat
                label={copy.gov.proposalRewards.thresholdLabel}
                value={formatTokenAmount(threshold, VOTE_DECIMALS)}
                testId="gov-proposal-rewards-threshold"
              />
            </div>
            {rewards.roundPool === 0n ? (
              <p
                className="mt-3 text-xs leading-5 text-muted"
                data-testid="gov-proposal-rewards-pool-empty"
              >
                {copy.gov.proposalRewards.poolEmpty}
              </p>
            ) : null}
          </Card>

          {empty ? (
            <div
              className="rounded-3xl border border-dashed border-line bg-surface/70 px-5 py-8 text-center"
              data-testid="gov-proposal-rewards-empty"
            >
              <h2 className="text-base font-semibold text-foreground">
                {copy.gov.proposalRewards.emptyTitle}
              </h2>
              <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-muted">
                {copy.gov.proposalRewards.emptyBody}
              </p>
            </div>
          ) : (
            <>
              <div
                className="overflow-hidden rounded-2xl border border-line bg-surface"
                data-testid="gov-proposal-rewards-list"
              >
                <div
                  className={cn(
                    COLUMNS,
                    'items-center bg-elevated px-3 py-1.5 text-[11px] font-medium text-muted',
                  )}
                >
                  <span>{copy.gov.proposalRewards.tableProposal}</span>
                  <span className="text-right">{copy.gov.proposalRewards.tableVotes}</span>
                  <span className="text-right">{copy.gov.proposalRewards.tableAmount}</span>
                  <span className="text-right">{copy.gov.proposalRewards.tableStatus}</span>
                </div>
                <ul className="divide-y divide-line">
                  {activeRows.map(({ row, activeRound }) => (
                    <ProposalRewardRowItem
                      key={row.proposalId.toString()}
                      row={row}
                      title={proposalMeta.get(row.proposalId)?.title ?? copy.common.unknown}
                      executorMode={proposalMeta.get(row.proposalId)?.executorMode}
                      pool={rewards.roundPool}
                      totalVoteAmount={rewards.totalVoteAmount}
                      decimals={decimals}
                      cancelling={
                        busy &&
                        write.activeCancel !== null &&
                        write.activeCancel.tokenAddress.toLowerCase() ===
                          tokenAddress.toLowerCase() &&
                        write.activeCancel.round === round &&
                        write.activeCancel.proposalId === row.proposalId
                      }
                      disabled={busy}
                      confirmedCancel={write.getConfirmedCancel({
                        mintAddress,
                        tokenAddress,
                        round: activeRound,
                        proposalId: row.proposalId,
                      })}
                      onCancel={cancel}
                      onRetry={onRefetch}
                    />
                  ))}
                </ul>
              </div>

              <ProposalRewardsPagination
                page={page}
                totalPages={totalPages}
                onChange={onProposalPageChange}
              />
            </>
          )}
        </>
      )}

      {write.error !== null ? (
        <p
          role="alert"
          data-testid="gov-proposal-rewards-error"
          className="text-sm text-danger-strong"
        >
          {write.error}
        </p>
      ) : null}

      <TxStuckHint watch={write.watch} />

      <Sheet
        open={write.receipt !== null}
        onOpenChange={(open) => {
          if (!open) write.closeReceipt();
        }}
        title={copy.gov.proposalRewards.receiptTitle}
      >
        <div className="space-y-3" data-testid="gov-proposal-rewards-receipt">
          {write.receipt !== null && write.receipt.amount !== null ? (
            <p
              className="text-sm leading-6 text-foreground"
              data-testid="gov-proposal-rewards-receipt-line"
            >
              {copy.gov.proposalRewards.receiptLine(
                write.receipt.proposalId.toString(),
                formatTokenAmount(write.receipt.amount, write.receipt.decimals),
                write.receipt.symbol,
              )}
            </p>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            size="md"
            className="w-full"
            data-testid="gov-proposal-rewards-receipt-close"
            onClick={write.closeReceipt}
          >
            {copy.gov.receipt.close}
          </Button>
        </div>
      </Sheet>
    </div>
  );
}

function ProposalRewardsPagination({
  page,
  totalPages,
  onChange,
}: {
  readonly page: number;
  readonly totalPages: number | undefined;
  readonly onChange: (page: number) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <Button
        type="button"
        variant="secondary"
        size="sm"
        data-testid="gov-proposal-rewards-page-prev"
        disabled={page <= 1}
        onClick={() => onChange(page - 1)}
      >
        {copy.gov.proposalRewards.pagePrev}
      </Button>
      <span className="text-[11px] text-muted" data-testid="gov-proposal-rewards-page">
        {copy.gov.proposalRewards.pageLabel(
          formatCount(page),
          totalPages === undefined ? copy.common.unknown : formatCount(totalPages),
        )}
      </span>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        data-testid="gov-proposal-rewards-page-next"
        disabled={totalPages === undefined || page >= totalPages}
        onClick={() => onChange(page + 1)}
      >
        {copy.gov.proposalRewards.pageNext}
      </Button>
    </div>
  );
}

function SummaryStat({
  label,
  value,
  testId,
}: {
  readonly label: string;
  readonly value: string;
  readonly testId: string;
}) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted">{label}</p>
      <p className="mt-1 break-words text-sm font-medium text-foreground" data-testid={testId}>
        {value}
      </p>
    </div>
  );
}

function ProposalRewardRowItem({
  row,
  title,
  executorMode,
  pool,
  totalVoteAmount,
  decimals,
  cancelling,
  disabled,
  confirmedCancel,
  onCancel,
  onRetry,
}: {
  readonly row: ProposalRewardRow;
  readonly title: string;
  readonly executorMode: number | undefined;
  readonly pool: bigint | undefined;
  readonly totalVoteAmount: bigint | undefined;
  readonly decimals: number | undefined;
  readonly cancelling: boolean;
  readonly disabled: boolean;
  readonly confirmedCancel: ProposalRewardConfirmedCancel | undefined;
  readonly onCancel: (proposalId: bigint) => void;
  readonly onRetry: () => void;
}) {
  const view = proposalRewardRowView(row, executorMode, confirmedCancel);
  const amount =
    confirmedCancel?.amount === null || confirmedCancel === undefined
      ? proposalRewardRowAmount(row, pool, totalVoteAmount)
      : confirmedCancel.amount;
  const id = row.proposalId.toString();
  return (
    <li
      data-testid={`gov-proposal-rewards-row-${id}`}
      className={cn(COLUMNS, 'items-start px-3 py-2.5')}
    >
      <span
        className="min-w-0 truncate text-xs font-medium text-foreground"
        data-testid={`gov-proposal-rewards-row-title-${id}`}
      >{`#${id} ${title}`}</span>
      <span
        className="break-words text-right font-mono text-[11px] leading-4 text-muted"
        data-testid={`gov-proposal-rewards-row-votes-${id}`}
      >
        {`${formatTokenAmount(row.voteAmount, VOTE_DECIMALS)} / ${formatTokenAmount(
          row.minVoteAmount,
          VOTE_DECIMALS,
        )}`}
      </span>
      <span
        className="truncate text-right font-mono text-[11px] leading-4 text-foreground"
        data-testid={`gov-proposal-rewards-row-amount-${id}`}
      >
        {formatTokenAmount(amount, decimals)}
      </span>
      <span
        className={cn('text-right text-[11px] font-medium leading-4', TONE_CLASS[view.tone])}
        data-testid={`gov-proposal-rewards-row-status-${id}`}
      >
        {view.status}
      </span>
      <div className="col-span-4">
        <p
          className="text-[11px] leading-4 text-muted"
          data-testid={`gov-proposal-rewards-row-hint-${id}`}
        >
          {view.hint}
        </p>
        {confirmedCancel !== undefined ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="mt-2"
            data-testid={`gov-proposal-rewards-reconcile-${id}`}
            disabled={disabled}
            onClick={onRetry}
          >
            {copy.gov.proposalRewards.reconcileRetry}
          </Button>
        ) : view.canCancel ? (
          <div className="mt-2">
            <Button
              type="button"
              variant="danger-outline"
              size="sm"
              data-testid={`gov-proposal-rewards-cancel-${id}`}
              disabled={disabled}
              onClick={() => onCancel(row.proposalId)}
            >
              {cancelling ? copy.gov.proposalRewards.cancelling : copy.gov.proposalRewards.cancel}
            </Button>
            <p
              className="mt-1.5 text-[11px] leading-4 text-muted"
              data-testid={`gov-proposal-rewards-cancel-note-${id}`}
            >
              {copy.gov.proposalRewards.cancelNote}
            </p>
          </div>
        ) : null}
      </div>
    </li>
  );
}
