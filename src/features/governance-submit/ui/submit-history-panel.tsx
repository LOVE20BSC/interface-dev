import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { HexAddress } from '@/config/networks';
import { EMPTY_CALLDATA } from '@/domain/calldata';
import { resolvePayload } from '@/domain/executor-payload';
import { classifyExecutorMode } from '@/domain/gov-core';
import { findProposalExecutor } from '@/entities/proposal-executor/lib/registry';
import { copy } from '@/shared/config/copy-pages';
import { formatCount } from '@/shared/lib/format';
import { Button, buttonStyles } from '@/shared/ui/button';
import { CalldataField } from '@/shared/ui/calldata-field';
import { Card, CardDescription, CardTitle } from '@/shared/ui/card';
import { Sheet } from '@/shared/ui/sheet';
import { Skeleton } from '@/shared/ui/skeleton';
import { TxStuckHint } from '@/shared/ui/tx-stuck-hint';
import type { ProposalHistory } from '@/entities/gov-core/model/use-proposal-history';
import type { SubmitContext } from '@/entities/gov-core/model/use-submit-context';
import type { SubmitExistingWrite } from '../model/use-submit-existing';

export interface SubmitHistoryPanelProps {
  readonly submitAddress: HexAddress;
  readonly symbol: string;
  readonly tokenAddress: HexAddress;
  readonly memberId: bigint;
  readonly context: SubmitContext;
  /** 当前页（页码从 1 开始由页面换算成 offset）。 */
  readonly page: number;
  readonly totalPages: number | undefined;
  readonly history: ProposalHistory;
  readonly write: SubmitExistingWrite;
  readonly onRefetch: () => void;
  readonly onPageChange: (page: number) => void;
}

/**
 * `/submit` 的历史提案列表（owner 2026-11-22：这一页默认就是列表，创建表单在 `/submit/new`）。
 *
 * - 行：`#编号 标题` + `提案人 #id`，右侧「推举」；回调提案点「推举」先开抽屉填推举数据，
 *   不回调的提案一键推举（载荷固定 `0x`），未知执行模式只读；
 * - 分页：每页 10 条（`Submit.proposalIds` 倒序 + `proposalInfosByProposalIds`），
 *   底部「上一页 / 第 N / M 页 / 下一页」；
 * - 右上「推举新提案」进创建页；本轮已经推举过（同一身份每轮一个）时整段只读：
 *   顶部给说明、行内状态文字、右上按钮收起。
 */
export function SubmitHistoryPanel({
  submitAddress,
  symbol,
  tokenAddress,
  memberId,
  context,
  page,
  totalPages,
  history,
  write,
  onRefetch,
  onPageChange,
}: SubmitHistoryPanelProps) {
  const expectedRound = context.round?.number;
  const busy = write.stage !== 'idle' || write.receipt !== null;
  const submittedThisRoundId = context.submittedProposalThisRound;
  const alreadySubmitted = submittedThisRoundId !== undefined && submittedThisRoundId !== 0n;
  const canSubmit =
    expectedRound !== undefined &&
    context.status === 'ready' &&
    context.canSubmit === true &&
    !alreadySubmitted;
  const canGoPrev = page > 1;
  const canGoNext = totalPages !== undefined && page < totalPages;

  /** 回调提案要填推举数据，所以先开抽屉；不回调的提案仍是一键推举。 */
  const [callbackTarget, setCallbackTarget] = useState<{
    readonly proposalId: bigint;
    readonly expectedRound: bigint;
    readonly title: string;
  } | null>(null);
  const [payloadText, setPayloadText] = useState('');
  const payloadParsed = resolvePayload({ kind: 'raw', text: payloadText });
  const payloadInvalid = payloadParsed.kind === 'invalid';
  const callbackOpen = callbackTarget !== null && callbackTarget.expectedRound === expectedRound;

  const closeCallbackSheet = (): void => {
    setCallbackTarget(null);
    setPayloadText('');
  };

  const confirmCallbackSubmit = (): void => {
    if (!callbackOpen || !canSubmit || busy || payloadParsed.kind === 'invalid') return;
    write.submit({
      submitAddress,
      tokenAddress,
      memberId,
      proposalId: callbackTarget.proposalId,
      submitData: payloadParsed.kind === 'empty' ? EMPTY_CALLDATA : payloadParsed.value,
      expectedRound: callbackTarget.expectedRound,
    });
    closeCallbackSheet();
  };

  return (
    <Card data-testid="gov-submit-history">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <CardTitle>{copy.gov.submit.listTitle}</CardTitle>
          <CardDescription className="mt-1">{copy.gov.submit.listIntro}</CardDescription>
        </div>
        {canSubmit ? (
          <Link
            to={`/submit/new?symbol=${encodeURIComponent(symbol)}`}
            data-testid="gov-submit-history-new"
            className="inline-flex h-9 shrink-0 items-center justify-center rounded-2xl border border-line bg-surface px-3 text-xs font-medium text-foreground hover:bg-elevated"
          >
            {copy.gov.submit.newAction}
          </Link>
        ) : null}
      </div>

      {alreadySubmitted ? (
        <p
          className="mt-3 rounded-2xl border border-line bg-elevated px-3 py-2 text-xs leading-5 text-muted"
          data-testid="gov-submit-history-blocked"
        >
          {copy.gov.submit.historyBlockedSubmitted(submittedThisRoundId.toString())}
        </p>
      ) : context.status === 'loading' ? (
        <Skeleton className="mt-3 h-5 w-40" />
      ) : context.status !== 'ready' ? (
        <div className="mt-3">
          <p role="alert" className="text-sm text-danger-strong">
            {copy.common.readFailed}
          </p>
          <Button type="button" variant="secondary" size="md" className="mt-2" onClick={onRefetch}>
            {copy.gov.gates.retry}
          </Button>
        </div>
      ) : context.canSubmit === false ? (
        <div className="mt-3 rounded-2xl border border-line bg-elevated px-3 py-2 text-xs leading-5 text-muted">
          <p data-testid="gov-submit-history-blocked">{copy.gov.submit.historyBlockedNoPower}</p>
          <Link
            to={`/stake/liquidity?symbol=${encodeURIComponent(symbol)}`}
            className={buttonStyles('secondary', 'md', 'mt-2')}
            data-testid="gov-submit-history-stake"
          >
            {copy.gov.submit.stakeAction}
          </Link>
        </div>
      ) : null}

      {history.status === 'loading' ? (
        <div aria-busy="true" className="mt-3 space-y-2" data-testid="gov-submit-history-loading">
          <span className="sr-only">{copy.common.loading}</span>
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-4 w-28" />
        </div>
      ) : history.status === 'error' ? (
        <div className="mt-3" data-testid="gov-submit-history-error">
          <p role="alert" className="text-sm text-danger-strong">
            {copy.gov.submit.historyReadFailed}
          </p>
          <Button
            type="button"
            variant="secondary"
            size="md"
            className="mt-2"
            data-testid="gov-submit-history-retry"
            onClick={onRefetch}
          >
            {copy.gov.submit.historyRetry}
          </Button>
        </div>
      ) : history.items.length === 0 ? (
        <p className="mt-3 text-sm text-muted" data-testid="gov-submit-history-empty">
          {copy.gov.submit.historyEmpty}
        </p>
      ) : (
        <>
          <ul className="mt-3 space-y-2" data-testid="gov-submit-history-list">
            {history.items.map((proposal) => {
              const id = proposal.proposalId.toString();
              const executorMode = classifyExecutorMode(proposal.executorMode);
              const blocked = !canSubmit || proposal.submittedThisRound || busy;
              return (
                <li
                  key={id}
                  data-testid={`gov-submit-history-row-${id}`}
                  className="flex items-start justify-between gap-3 rounded-2xl border border-line/70 bg-surface px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-foreground">
                      <span className="font-mono text-xs text-muted">#{id}</span> {proposal.title}
                    </p>
                    {/* 「本轮已推举」只由右侧状态列表达，行内不再重复一遍（owner 2026-11-22 去重口径）。 */}
                    <p className="mt-0.5 text-[11px] leading-4 text-muted">
                      {copy.gov.vote.detail.authorLabel} #{proposal.authorId.toString()}
                    </p>
                  </div>
                  {executorMode === 'unsupported' ? (
                    <span
                      data-testid={`gov-submit-history-action-${id}`}
                      className="shrink-0 text-[11px] leading-4 text-muted"
                    >
                      {copy.gov.executorMode.unsupportedReadOnly}
                    </span>
                  ) : alreadySubmitted ? (
                    <span
                      data-testid={`gov-submit-history-action-${id}`}
                      className="shrink-0 text-[11px] leading-4 text-muted"
                    >
                      {proposal.submittedThisRound
                        ? copy.gov.submit.historySubmittedBadge
                        : copy.gov.submit.historyNextRoundBadge}
                    </span>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="shrink-0"
                      data-testid={`gov-submit-history-action-${id}`}
                      disabled={blocked}
                      onClick={() => {
                        if (blocked || expectedRound === undefined) return;
                        // 已知执行器的推举回调不读数据（`ExecutorBase.onProposalSubmitted` 是空实现），
                        // 直接一键推举、载荷固定 0x；只有不认识的执行器才需要手填推举数据。
                        const known = findProposalExecutor(proposal.executor);
                        const needsSubmitData =
                          known === undefined || known.plugin.submit === 'raw';
                        if (executorMode === 'callback' && needsSubmitData) {
                          setCallbackTarget({
                            proposalId: proposal.proposalId,
                            expectedRound,
                            title: proposal.title,
                          });
                          setPayloadText('');
                          return;
                        }
                        write.submit({
                          submitAddress,
                          tokenAddress,
                          memberId,
                          proposalId: proposal.proposalId,
                          submitData: EMPTY_CALLDATA,
                          expectedRound,
                        });
                      }}
                    >
                      {proposal.submittedThisRound
                        ? copy.gov.submit.historySubmittedBadge
                        : copy.gov.submit.historyAction}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>

          <div className="mt-3 flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="gov-submit-history-prev"
              disabled={!canGoPrev || history.status !== 'ready'}
              onClick={() => onPageChange(page - 1)}
            >
              {copy.gov.submit.pagePrev}
            </Button>
            <span className="text-[11px] text-muted" data-testid="gov-submit-history-page">
              {totalPages === undefined
                ? copy.common.unknown
                : copy.gov.submit.pageLabel(formatCount(page), formatCount(totalPages))}
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="gov-submit-history-next"
              disabled={!canGoNext || history.status !== 'ready'}
              onClick={() => onPageChange(page + 1)}
            >
              {copy.gov.submit.pageNext}
            </Button>
          </div>
          {history.total !== undefined ? (
            <p className="mt-2 text-[11px] text-muted" data-testid="gov-submit-history-total">
              {copy.gov.submit.historyTotal(formatCount(history.total))}
            </p>
          ) : null}
        </>
      )}

      {write.error !== null ? (
        <p
          role="alert"
          className="mt-2 text-sm text-danger-strong"
          data-testid="gov-submit-history-error-text"
        >
          {write.error}
        </p>
      ) : null}

      <TxStuckHint watch={write.watch} />

      <Sheet
        open={callbackOpen}
        onOpenChange={(open) => {
          if (!open) closeCallbackSheet();
        }}
        title={copy.gov.submit.historyCallbackSheetTitle}
      >
        <div className="space-y-3" data-testid="gov-submit-history-callback">
          <p className="text-sm leading-6 text-muted">
            {callbackTarget === null
              ? null
              : copy.gov.submit.historyCallbackSheetBody(
                  callbackTarget.proposalId.toString(),
                  callbackTarget.title,
                )}
          </p>
          <CalldataField
            id="gov-submit-history-data"
            testId="gov-submit-history-data"
            label={copy.gov.submit.submitDataLabel}
            hint={copy.gov.submit.submitDataHint}
            placeholder={copy.gov.submit.submitDataPlaceholder}
            value={payloadText}
            disabled={busy}
            error={payloadInvalid ? copy.gov.submit.issueSubmitDataInvalid : null}
            onChange={setPayloadText}
          />
          <Button
            type="button"
            variant="primary"
            size="md"
            className="w-full"
            data-testid="gov-submit-history-callback-confirm"
            disabled={!canSubmit || busy || payloadInvalid}
            onClick={confirmCallbackSubmit}
          >
            {copy.gov.submit.historyCallbackConfirm}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="md"
            className="w-full"
            data-testid="gov-submit-history-callback-cancel"
            onClick={closeCallbackSheet}
          >
            {copy.gov.submit.historyCallbackCancel}
          </Button>
        </div>
      </Sheet>

      <Sheet
        open={write.receipt !== null}
        onOpenChange={(open) => {
          if (!open) write.closeReceipt();
        }}
        title={copy.gov.submit.historyReceiptTitle}
      >
        <div className="space-y-3" data-testid="gov-submit-history-receipt">
          <p className="text-sm text-foreground">
            {write.receipt === null
              ? copy.common.unknown
              : copy.gov.submit.historyReceiptLine(
                  write.receipt.proposalId?.toString() ?? copy.common.unknown,
                  write.receipt.round === undefined
                    ? copy.common.unknown
                    : formatCount(write.receipt.round),
                )}
          </p>
          <Button
            type="button"
            variant="secondary"
            size="md"
            className="w-full"
            data-testid="gov-submit-history-receipt-close"
            onClick={write.closeReceipt}
          >
            {copy.gov.receipt.close}
          </Button>
        </div>
      </Sheet>
    </Card>
  );
}
