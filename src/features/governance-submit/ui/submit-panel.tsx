import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { HexAddress } from '@/config/networks';
import { parseCalldata } from '@/domain/calldata';
import { resolvePayload } from '@/domain/executor-payload';
import { CALLBACK_EXECUTOR_MODE, NO_CALLBACK_EXECUTOR_MODE } from '@/domain/gov-core';
import { STAKE_DECIMALS } from '@/domain/gov-stake';
import { copy } from '@/shared/config/copy-pages';
import { cn } from '@/shared/lib/cn';
import { formatCount, formatTokenAmount, shortenAddress } from '@/shared/lib/format';
import { Button, buttonStyles } from '@/shared/ui/button';
import type {
  ExecutorPayloadTokenOption,
  ExecutorPayloadTokenPicker,
} from '@/shared/ui/executor-payload-field';
import { CalldataField } from '@/shared/ui/calldata-field';
import { CopyableAddress } from '@/shared/ui/copyable-address';
import { Card, CardDescription, CardTitle } from '@/shared/ui/card';
import { Sheet } from '@/shared/ui/sheet';
import { Skeleton } from '@/shared/ui/skeleton';
import { TxStuckHint } from '@/shared/ui/tx-stuck-hint';
import type { SubmitContext } from '@/entities/gov-core/model/use-submit-context';
import { executorPayloadIssues } from '@/entities/proposal-executor/lib/encode';
import {
  EXECUTOR_PAYLOAD_ADAPTERS,
  PROPOSAL_EXECUTOR_BINDINGS,
  findProposalExecutor,
} from '@/entities/proposal-executor/lib/registry';
import {
  EMPTY_SUBMIT_DRAFT,
  buildSubmit,
  creationPayloadDraft,
  creationPayloadMode,
  isCallbackDraft,
  measureSubmitDraft,
  parseProposalExecutor,
  submitRatioPercent,
  type PayloadInputMode,
  type SubmitDraft,
  type SubmitDraftIssue,
} from '../lib/submit-form';
import { useExecutorCode } from '../model/use-executor-code';
import type { SubmitWrite } from '../model/use-submit-write';
import { CreationPayloadFields } from './creation-payload-fields';

/**
 * 推举面板：资格 → 表单（标题 / 详情 / 提案执行地址 / 提案类型 / 回调载荷）→ 提交 → 回执。
 *
 * 交互口径（UX spec §4）：
 * - 提交前先做本地校验（`lib/submit-form#buildSubmit`，对应合约的
 *   `_checkProposalBody`），错误显示在按钮上方，不进钱包；
 * - 「提案类型」默认不回调；选回调才展开创建数据 / 推举数据两段载荷，不回调时它们固定传 `0x`；
 * - 创建数据有两种填法（ADR-0016）：提案执行地址命中已知执行器时默认「按字段填」并实时显示
 *   编码结果与字节数；两种方式共用同一条提交路径，「原始数据」永远保留为兜底；
 * - 一笔写操作在途时按钮禁用并写明原因，不做全屏遮罩；
 * - 回执的提案编号与标题只认链上 `ProposalCreated` 事件，解析不到就只显示提示；
 * - 本轮已经推举过（`proposalIdBySubmitterId` 非 0）时整张表单换成「本轮已经推举」。
 */

const INPUT_CLASS =
  'mt-1 h-11 w-full rounded-2xl border border-line bg-surface px-3 text-sm text-foreground outline-none placeholder:text-muted focus:border-brand-strong/40 focus:ring-2 focus:ring-brand-strong/20 disabled:opacity-60';

const TEXTAREA_CLASS =
  'mt-1 min-h-24 w-full resize-y rounded-2xl border border-line bg-surface px-3 py-2 text-sm leading-6 text-foreground outline-none placeholder:text-muted focus:border-brand-strong/40 focus:ring-2 focus:ring-brand-strong/20 disabled:opacity-60';

/**
 * 提案类型只有两个选项：不回调（默认，只做激励授权）与回调（载荷交给执行合约）。
 * 顺序固定，不按「高级 / 简单」重排——默认项永远在最左。
 */
const EXECUTOR_MODE_OPTIONS = [
  {
    mode: NO_CALLBACK_EXECUTOR_MODE,
    testId: 'no-callback',
    label: copy.gov.submit.executorModeNoCallback,
  },
  {
    mode: CALLBACK_EXECUTOR_MODE,
    testId: 'callback',
    label: copy.gov.submit.executorModeCallback,
  },
] as const;

/** 创建数据的两种填法：结构化字段在前（命中执行器时的默认），原始十六进制在后。 */
const PAYLOAD_MODE_OPTIONS: readonly { mode: PayloadInputMode; testId: string; label: string }[] = [
  { mode: 'structured', testId: 'structured', label: copy.gov.submit.payloadModeStructured },
  { mode: 'raw', testId: 'raw', label: copy.gov.submit.payloadModeRaw },
];

type SubmitLimits = NonNullable<SubmitContext['limits']>;

export interface SubmitPanelProps {
  readonly submitAddress: HexAddress;
  readonly symbol: string;
  readonly tokenAddress: HexAddress;
  readonly memberId: bigint;
  readonly context: SubmitContext;
  /** 本轮已推举提案的标题（链上读不到就是 undefined，卡片用「—」兜底）。 */
  readonly submittedTitle: string | undefined;
  readonly write: SubmitWrite;
  readonly onRefetch: () => void;
  /** `?executor=0x…`：页面从链接带进来的提案执行地址（不合法就忽略）。 */
  readonly initialExecutor?: string | undefined;
  /** 社区代币精度：`token-amount` 字段按它把「100000」换成最小单位。 */
  readonly tokenDecimals?: number | undefined;
  /** `token` 字段的候选选项（当前社区代币 + Launch 已登记代币）。 */
  readonly tokenOptions?: readonly ExecutorPayloadTokenOption[] | undefined;
  /** 可搜索、可加载更多的代币选择器状态；提供后 token 字段以选择器呈现。 */
  readonly tokenPicker?: ExecutorPayloadTokenPicker | undefined;
}

export function SubmitPanel({
  submitAddress,
  symbol,
  tokenAddress,
  memberId,
  context,
  submittedTitle,
  write,
  onRefetch,
  initialExecutor,
  tokenDecimals,
  tokenOptions = [],
  tokenPicker,
}: SubmitPanelProps) {
  /** 链接里带的执行地址：格式不对（或零地址）就当没传，不把脏值塞进表单。 */
  const linkedExecutor = parseProposalExecutor(initialExecutor ?? '');
  const [draft, setDraft] = useState<SubmitDraft>(() =>
    linkedExecutor === undefined
      ? EMPTY_SUBMIT_DRAFT
      : { ...EMPTY_SUBMIT_DRAFT, executor: linkedExecutor },
  );
  const [localError, setLocalError] = useState<string | null>(null);
  /**
   * 提案执行地址的来源：`manual` = 自己填，其它 = 从选择器选了一个已知执行器。
   * 只决定「显示输入框还是只读地址」；真正参与校验 / 编码的永远是 `draft.executor`。
   */
  const [executorSource, setExecutorSource] = useState<string>(
    () => findProposalExecutor(linkedExecutor)?.plugin.id ?? 'manual',
  );

  const limits = context.limits;
  /** 选择器选中了哪个已知执行器（只影响「显示输入框还是只读地址」）。 */
  const pickedExecutor =
    executorSource === 'manual'
      ? undefined
      : PROPOSAL_EXECUTOR_BINDINGS.find((known) => known.plugin.id === executorSource);
  const binding = findProposalExecutor(draft.executor);
  /**
   * 已知执行器**只能按回调提案处理**：这三个合约的存在意义就是接收回调，让用户自己选
   * 「不回调」只会选错（选了以后执行合约永远不会被调用，行动根本不会创建）。
   * 所以地址一旦命中已知执行器：类型开关不渲染，提交时强制 `Callback`。
   * 归一化只发生在这里，下面的校验 / 编码 / 提交都用 `effectiveDraft`。
   */
  const knownExecutor = binding !== undefined;
  /** 执行器声明「推举回调不读数据」时不渲染输入、提交固定 `0x`（三个执行器都是这样）。 */
  const submitDataIgnored = binding !== undefined && binding.plugin.submit === 'ignored';
  const effectiveDraft: SubmitDraft = {
    ...draft,
    ...(knownExecutor && draft.executorMode !== CALLBACK_EXECUTOR_MODE
      ? { executorMode: CALLBACK_EXECUTOR_MODE }
      : {}),
    ...(submitDataIgnored && draft.submitData !== '' ? { submitData: '' } : {}),
  };
  const plugin = binding?.plugin;
  const adapter = binding?.creationAdapter;
  const bytes = measureSubmitDraft(effectiveDraft);
  const callback = isCallbackDraft(effectiveDraft);
  const payloadMode = creationPayloadMode(effectiveDraft, adapter);
  /** 命中已知执行器时结构化字段是唯一数据来源；`payloadMode` 只决定看哪一页。 */
  const knownPayload = callback && adapter !== undefined;
  const structured = knownPayload && payloadMode === 'structured';
  /**
   * `token` 字段（行动社区代币）的**缺省值**：不写进 state，而是作为编码上下文的一部分。
   * 页面显示时用同一个缺省（选择器 `value` 为空就显示第一项），提交时按缺省编码，
   * 所以「用户没动过」和「用户选了当前社区」编出来是同一个地址。
   */
  const tokenFieldNames = (plugin?.creation.fields ?? [])
    .filter((field) => field.kind === 'token')
    .map((field) => field.name);
  const firstTokenOption = tokenOptions[0]?.value;
  const tokenDefaults =
    firstTokenOption === undefined
      ? {}
      : Object.fromEntries(tokenFieldNames.map((name) => [name, firstTokenOption]));
  const encodeContext = { tokenDecimals, defaults: tokenDefaults };
  const creation = callback
    ? resolvePayload(
        creationPayloadDraft(effectiveDraft, adapter),
        EXECUTOR_PAYLOAD_ADAPTERS,
        encodeContext,
      )
    : undefined;
  const creationBytes = creation?.kind === 'ok' ? creation.bytes : 0;
  const submitParsed = parseCalldata(effectiveDraft.submitData);
  /** 原始数据的格式错误标在字段下方；结构化模式的错误标在各个字段下方。 */
  const creationInvalid = callback && adapter === undefined && creation?.kind === 'invalid';
  const submitDataInvalid = callback && submitParsed.kind === 'invalid';
  /** 结构化字段：空值不标红，但「没填完」要挡住按钮，原因写在按钮下方。 */
  const fieldIssues =
    structured && plugin !== undefined
      ? executorPayloadIssues(plugin.creation, effectiveDraft.creationValues, encodeContext)
      : {};
  const structuredBlocked = structured && Object.keys(fieldIssues).length > 0;
  /**
   * 回调模式下前端能确认的那一关：提案执行地址是不是合约（`eth_getCode`）。
   * 没有代码时 Callback 必然被合约回滚（`CallbackExecutorNotContract`），所以直接禁用按钮。
   */
  const executorCode = useExecutorCode(effectiveDraft.executor, callback);
  const executorNotContract = callback && executorCode.status === 'no-code';
  const executorCodeHint =
    executorCode.status === 'idle'
      ? null
      : executorCode.status === 'checking'
        ? copy.gov.submit.executorCodeChecking
        : executorCode.status === 'contract'
          ? copy.gov.submit.executorCodeContract
          : executorCode.status === 'no-code'
            ? copy.gov.submit.executorCodeMissing
            : copy.gov.submit.executorCodeUnknown;
  /**
   * 按钮为什么按不动 / 该先改哪里：结构化字段没填完或没填对、原始数据格式不对，或回调地址不是合约。
   * 具体原因都标在对应字段下方，这里只说「先改标红的那一处」，不重复那一句。
   */
  const blockedReason = structuredBlocked
    ? Object.values(fieldIssues).every((issue) => issue === 'required')
      ? copy.gov.submit.payloadIncomplete
      : copy.gov.submit.payloadInvalid
    : creationInvalid || submitDataInvalid
      ? copy.gov.submit.payloadFixFields
      : executorNotContract
        ? copy.gov.submit.executorFixFields
        : null;
  const expectedRound = context.round?.number;
  const busy = write.stage !== 'idle' || write.receipt !== null;
  const submittedId = context.submittedProposalThisRound;
  const hasSubmitted = submittedId !== undefined && submittedId !== 0n;
  const canPress =
    !busy &&
    blockedReason === null &&
    limits !== undefined &&
    expectedRound !== undefined &&
    context.status === 'ready' &&
    context.canSubmit === true;
  const disabledReason = disabledReasonOf(write, context, limits, blockedReason);

  const update = (patch: Partial<SubmitDraft>): void => {
    setDraft((current) => ({ ...current, ...patch }));
    setLocalError(null);
  };

  /** 选中已知执行器：直接带上地址并把提案类型切成「回调」（它的载荷就是回调载荷）。 */
  const changeExecutorSource = (value: string): void => {
    setExecutorSource(value);
    setLocalError(null);
    if (value === 'manual') return;
    const known = PROPOSAL_EXECUTOR_BINDINGS.find((candidate) => candidate.plugin.id === value);
    if (known === undefined) return;
    setDraft((current) => ({
      ...current,
      executor: known.address,
      executorMode: CALLBACK_EXECUTOR_MODE,
    }));
  };

  const updateCreationField = (name: string, value: string): void => {
    setDraft((current) => ({
      ...current,
      creationValues: { ...current.creationValues, [name]: value },
    }));
    setLocalError(null);
  };

  const submit = (): void => {
    if (!canPress || limits === undefined || expectedRound === undefined) return;
    const built = buildSubmit(effectiveDraft, limits, EXECUTOR_PAYLOAD_ADAPTERS, encodeContext);
    if (built.kind === 'invalid') {
      // 载荷问题已经在字段下方标出来了，不在按钮上方再说一遍。
      setLocalError(
        built.issue === 'creation-data-invalid' || built.issue === 'submit-data-invalid'
          ? null
          : issueCopy(built.issue, limits),
      );
      return;
    }
    setLocalError(null);
    write.submit({
      submitAddress,
      tokenAddress,
      memberId,
      body: built.request.body,
      submitData: built.request.submitData,
      expectedRound,
    });
  };

  return (
    <div className="space-y-4">
      {hasSubmitted && submittedId !== undefined ? (
        <SubmittedCard id={submittedId} title={submittedTitle} />
      ) : (
        <>
          <EligibilityCard context={context} symbol={symbol} onRefetch={onRefetch} />
          <Card data-testid="gov-submit-form">
            <CardTitle>{copy.gov.submit.formTitle}</CardTitle>
            {limits === undefined ? (
              <div className="mt-3 space-y-2" data-testid="gov-submit-form-loading">
                <Skeleton className="h-4 w-56" />
                <Skeleton className="h-11 w-full" />
                <Skeleton className="h-24 w-full" />
              </div>
            ) : (
              <div className="mt-3 space-y-4">
                <p className="text-xs leading-5 text-muted" data-testid="gov-submit-limit">
                  {copy.gov.submit.limitTitle(
                    formatCount(limits.maxTitleLength),
                    formatCount(limits.maxDetailsLength),
                  )}
                </p>
                <label htmlFor="gov-submit-title" className="block">
                  <span className="text-xs font-medium text-muted">
                    {copy.gov.submit.titleLabel}
                  </span>
                  <input
                    id="gov-submit-title"
                    data-testid="gov-submit-title"
                    type="text"
                    className={INPUT_CLASS}
                    placeholder={copy.gov.submit.titlePlaceholder}
                    value={draft.title}
                    disabled={busy}
                    autoComplete="off"
                    onChange={(event) => update({ title: event.target.value })}
                  />
                  <span
                    className="mt-1 block text-[11px] leading-4 text-muted"
                    data-testid="gov-submit-title-counter"
                  >
                    {copy.gov.submit.counter(
                      formatCount(bytes.title),
                      formatCount(limits.maxTitleLength),
                    )}
                  </span>
                </label>
                <label htmlFor="gov-submit-details" className="block">
                  <span className="text-xs font-medium text-muted">
                    {copy.gov.submit.detailsLabel}
                  </span>
                  <textarea
                    id="gov-submit-details"
                    data-testid="gov-submit-details"
                    className={TEXTAREA_CLASS}
                    placeholder={copy.gov.submit.detailsPlaceholder}
                    value={draft.details}
                    rows={5}
                    disabled={busy}
                    autoComplete="off"
                    onChange={(event) => update({ details: event.target.value })}
                  />
                  <span
                    className="mt-1 block text-[11px] leading-4 text-muted"
                    data-testid="gov-submit-details-counter"
                  >
                    {copy.gov.submit.counter(
                      formatCount(bytes.details),
                      formatCount(limits.maxDetailsLength),
                    )}
                  </span>
                </label>
                <div>
                  <label htmlFor="gov-submit-executor-picker" className="block">
                    <span className="text-xs font-medium text-muted">
                      {copy.gov.submit.executorLabel}
                    </span>
                    <select
                      id="gov-submit-executor-picker"
                      data-testid="gov-submit-executor-picker"
                      value={executorSource}
                      disabled={busy}
                      onChange={(event) => changeExecutorSource(event.target.value)}
                      className="mt-1 h-11 w-full rounded-2xl border border-line bg-surface px-3 text-sm text-foreground outline-none focus:border-brand-strong/40 focus:ring-2 focus:ring-brand-strong/20 disabled:opacity-60"
                    >
                      <option value="manual">{copy.gov.submit.executorPickerManual}</option>
                      {PROPOSAL_EXECUTOR_BINDINGS.map((known) => (
                        <option key={known.plugin.id} value={known.plugin.id}>
                          {copy.gov.submit.executorPickerOption(
                            copy.gov.executorPayload.executorNames[known.plugin.id] ??
                              known.plugin.id,
                            shortenAddress(known.address),
                          )}
                        </option>
                      ))}
                    </select>
                  </label>
                  {pickedExecutor === undefined ? (
                    <input
                      id="gov-submit-executor"
                      data-testid="gov-submit-executor"
                      type="text"
                      aria-label={copy.gov.submit.executorLabel}
                      className={INPUT_CLASS}
                      placeholder={copy.gov.submit.executorPlaceholder}
                      value={draft.executor}
                      disabled={busy}
                      autoComplete="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      onChange={(event) => update({ executor: event.target.value })}
                    />
                  ) : (
                    <div className="mt-1 flex h-11 items-center rounded-2xl border border-line bg-elevated px-3">
                      <CopyableAddress
                        address={pickedExecutor.address}
                        label={copy.gov.submit.executorLabel}
                        testId="gov-submit-executor"
                      />
                    </div>
                  )}
                  <span className="mt-1 block text-[11px] leading-4 text-muted">
                    {copy.gov.submit.executorHint}
                  </span>
                  {knownExecutor ? (
                    <span
                      className="mt-1 block text-[11px] leading-4 text-muted"
                      data-testid="gov-submit-executor-callback-only"
                    >
                      {copy.gov.submit.executorCallbackOnly}
                    </span>
                  ) : null}
                  {executorCodeHint === null ? null : (
                    <span
                      className={
                        executorNotContract
                          ? 'mt-1 block text-[11px] leading-4 text-danger-strong'
                          : 'mt-1 block text-[11px] leading-4 text-muted'
                      }
                      data-testid="gov-submit-executor-code"
                    >
                      {executorCodeHint}
                    </span>
                  )}
                </div>
                {knownExecutor ? null : (
                  <div>
                    <span className="text-xs font-medium text-muted">
                      {copy.gov.submit.executorModeLabel}
                    </span>
                    <div
                      role="tablist"
                      aria-label={copy.gov.submit.executorModeLabel}
                      className="mt-1 grid grid-cols-2 gap-1 rounded-2xl border border-line bg-elevated p-1 text-xs"
                    >
                      {EXECUTOR_MODE_OPTIONS.map((option) => (
                        <button
                          key={option.mode}
                          type="button"
                          role="tab"
                          aria-selected={draft.executorMode === option.mode}
                          data-testid={`gov-submit-mode-${option.testId}`}
                          disabled={busy}
                          onClick={() => update({ executorMode: option.mode })}
                          className={cn(
                            'rounded-xl px-2 py-2 font-medium transition-colors disabled:opacity-60',
                            draft.executorMode === option.mode
                              ? 'bg-surface text-brand-strong shadow-soft'
                              : 'text-muted hover:text-foreground',
                          )}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                    <span className="mt-1 block text-[11px] leading-4 text-muted">
                      {copy.gov.submit.executorModeHint}
                    </span>
                  </div>
                )}
                {callback ? (
                  <>
                    {binding === undefined ? null : (
                      <p
                        className="text-xs leading-5 text-muted"
                        data-testid="gov-submit-payload-known"
                      >
                        {copy.gov.submit.payloadKnown}
                      </p>
                    )}
                    {binding === undefined ? null : (
                      <div>
                        <span className="text-xs font-medium text-muted">
                          {copy.gov.submit.payloadModeLabel}
                        </span>
                        <div
                          role="tablist"
                          aria-label={copy.gov.submit.payloadModeLabel}
                          className="mt-1 grid grid-cols-2 gap-1 rounded-2xl border border-line bg-elevated p-1 text-xs"
                        >
                          {PAYLOAD_MODE_OPTIONS.map((option) => (
                            <button
                              key={option.mode}
                              type="button"
                              role="tab"
                              aria-selected={payloadMode === option.mode}
                              data-testid={`gov-submit-payload-mode-${option.testId}`}
                              disabled={busy}
                              onClick={() => update({ creationMode: option.mode })}
                              className={cn(
                                'rounded-xl px-2 py-2 font-medium transition-colors disabled:opacity-60',
                                payloadMode === option.mode
                                  ? 'bg-surface text-brand-strong shadow-soft'
                                  : 'text-muted hover:text-foreground',
                              )}
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {structured && plugin !== undefined ? (
                      <>
                        <CreationPayloadFields
                          plugin={plugin}
                          values={draft.creationValues}
                          disabled={busy}
                          onChange={updateCreationField}
                          tokenSymbol={symbol}
                          tokenOptions={tokenOptions}
                          tokenPicker={tokenPicker}
                          encodeContext={encodeContext}
                        />
                        {creation?.kind === 'ok' ? (
                          <div
                            className="rounded-2xl border border-line bg-elevated px-3 py-2"
                            data-testid="gov-submit-creation-encoded"
                          >
                            <span className="block text-[11px] font-medium text-muted">
                              {copy.gov.submit.payloadEncodedLabel}
                            </span>
                            <code className="mt-1 block break-all font-mono text-xs leading-5 text-foreground">
                              {creation.value}
                            </code>
                            <span
                              className="mt-1 block text-[11px] leading-4 text-muted"
                              data-testid="gov-submit-creation-encoded-counter"
                            >
                              {copy.gov.submit.payloadEncodedBytes(
                                formatCount(creation.bytes),
                                formatCount(limits.maxCreationDataBytes),
                              )}
                            </span>
                          </div>
                        ) : null}
                      </>
                    ) : adapter === undefined ? (
                      <CalldataField
                        id="gov-submit-creation-data"
                        testId="gov-submit-creation-data"
                        label={copy.gov.submit.creationDataLabel}
                        hint={copy.gov.submit.creationDataHint}
                        placeholder={copy.gov.submit.creationDataPlaceholder}
                        value={draft.creationData}
                        disabled={busy}
                        counter={copy.gov.submit.creationDataCounter(
                          // 格式不合法时字节数没有意义：未知就写「—」，不渲染成 0。
                          creationInvalid ? copy.common.unknown : formatCount(creationBytes),
                          formatCount(limits.maxCreationDataBytes),
                        )}
                        error={creationInvalid ? copy.gov.submit.issueCreationDataInvalid : null}
                        onChange={(creationData) => update({ creationData })}
                      />
                    ) : (
                      <CalldataField
                        id="gov-submit-creation-data"
                        testId="gov-submit-creation-data"
                        label={copy.gov.submit.creationDataLabel}
                        hint={copy.gov.submit.creationDataRawHint}
                        placeholder={copy.gov.submit.creationDataPlaceholder}
                        // 只读展示「当前字段编出来的结果」；改字段会实时更新。
                        value={creation?.kind === 'ok' ? creation.value : ''}
                        disabled
                        counter={copy.gov.submit.creationDataCounter(
                          creation?.kind === 'ok'
                            ? formatCount(creation.bytes)
                            : copy.common.unknown,
                          formatCount(limits.maxCreationDataBytes),
                        )}
                        error={null}
                        onChange={() => {}}
                      />
                    )}
                    {submitDataIgnored ? null : (
                      <CalldataField
                        id="gov-submit-submit-data"
                        testId="gov-submit-submit-data"
                        label={copy.gov.submit.submitDataLabel}
                        hint={copy.gov.submit.submitDataHint}
                        placeholder={copy.gov.submit.submitDataPlaceholder}
                        value={draft.submitData}
                        disabled={busy}
                        error={submitDataInvalid ? copy.gov.submit.issueSubmitDataInvalid : null}
                        onChange={(submitData) => update({ submitData })}
                      />
                    )}
                    {submitDataIgnored && structured ? null : (
                      <p
                        className="text-xs leading-5 text-muted"
                        data-testid="gov-submit-callback-note"
                      >
                        {copy.gov.submit.callbackNote}
                      </p>
                    )}
                  </>
                ) : null}
              </div>
            )}
          </Card>

          {localError !== null ? (
            <p
              role="alert"
              data-testid="gov-submit-local-error"
              className="text-sm text-danger-strong"
            >
              {localError}
            </p>
          ) : null}
          {write.error !== null ? (
            <p role="alert" data-testid="gov-submit-error" className="text-sm text-danger-strong">
              {write.error}
            </p>
          ) : null}

          <div className="space-y-2">
            <Button
              type="button"
              variant="primary"
              size="lg"
              className="w-full"
              data-testid="gov-submit-submit"
              disabled={!canPress}
              onClick={submit}
            >
              {write.stage === 'wallet'
                ? copy.gov.submit.waitingWallet
                : write.stage === 'pending'
                  ? copy.gov.submit.submitting
                  : copy.gov.submit.submit}
            </Button>
            {!canPress && disabledReason !== null ? (
              <p className="text-xs text-muted" data-testid="gov-submit-disabled-reason">
                {disabledReason}
              </p>
            ) : null}
          </div>
        </>
      )}

      <TxStuckHint watch={write.watch} />

      <Sheet
        open={write.receipt !== null}
        onOpenChange={(open) => {
          if (!open) write.closeReceipt();
        }}
        title={copy.gov.submit.receiptTitle}
      >
        <div className="space-y-3" data-testid="gov-submit-receipt">
          {write.receipt !== null && write.receipt.proposalId !== null ? (
            <p className="text-sm text-foreground" data-testid="gov-submit-receipt-line">
              {copy.gov.submit.receiptLine(
                write.receipt.proposalId.toString(),
                write.receipt.title ?? copy.common.unknown,
              )}
            </p>
          ) : null}
          <p className="text-sm leading-6 text-muted">{copy.gov.submit.receiptHint}</p>
          <Button
            type="button"
            variant="secondary"
            size="md"
            className="w-full"
            data-testid="gov-submit-receipt-close"
            onClick={write.closeReceipt}
          >
            {copy.gov.receipt.close}
          </Button>
        </div>
      </Sheet>
    </div>
  );
}

function EligibilityCard({
  context,
  symbol,
  onRefetch,
}: {
  readonly context: SubmitContext;
  readonly symbol: string;
  readonly onRefetch: () => void;
}) {
  const requiredText = formatTokenAmount(context.requiredGovPower, STAKE_DECIMALS);
  return (
    <Card data-testid="gov-submit-eligibility">
      <CardTitle>{copy.gov.submit.eligibilityTitle}</CardTitle>
      {context.status === 'loading' ? (
        <div className="mt-3 space-y-2" data-testid="gov-submit-eligibility-loading">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-4 w-28" />
        </div>
      ) : context.status !== 'ready' ? (
        <div className="mt-3" data-testid="gov-submit-read-error">
          <CardDescription>{copy.common.readFailed}</CardDescription>
          <Button
            type="button"
            variant="secondary"
            size="md"
            className="mt-3"
            data-testid="gov-submit-retry"
            onClick={onRefetch}
          >
            {copy.gov.gates.retry}
          </Button>
        </div>
      ) : (
        <div className="mt-3 space-y-1">
          {context.canSubmit === true ? (
            <CardDescription>{copy.gov.submit.eligibilityCan}</CardDescription>
          ) : (
            <>
              <CardDescription>{copy.gov.submit.eligibilityCannot}</CardDescription>
              <CardDescription data-testid="gov-submit-eligibility-reason">
                {context.totalGovPower === 0n
                  ? copy.gov.submit.eligibilityNoCommunity
                  : copy.gov.submit.eligibilityReason(
                      formatTokenAmount(context.myGovPower, STAKE_DECIMALS),
                      requiredText,
                      submitRatioPercent(context.submitMinRatio) ?? copy.common.unknown,
                    )}
              </CardDescription>
              <Link
                to={`/stake/liquidity?symbol=${encodeURIComponent(symbol)}`}
                className={buttonStyles('secondary', 'md', 'mt-2')}
                data-testid="gov-submit-eligibility-stake"
              >
                {copy.gov.submit.stakeAction}
              </Link>
            </>
          )}
          {/* P2-5（走查 2026-11-21）：能推举时只给门槛数字；不能推举时原因句里已经
              包含门槛，不再重复第二行（规范 §4.7 同一内容不在同页出现两次）。 */}
          {context.canSubmit === true ? (
            <p
              className="text-xs leading-5 text-muted"
              data-testid="gov-submit-eligibility-threshold"
            >
              {copy.gov.submit.eligibilityThreshold(requiredText)}
            </p>
          ) : null}
        </div>
      )}
    </Card>
  );
}

function SubmittedCard({ id, title }: { readonly id: bigint; readonly title: string | undefined }) {
  return (
    <Card data-testid="gov-submit-submitted">
      <CardTitle>{copy.gov.submit.submittedTitle}</CardTitle>
      <CardDescription data-testid="gov-submit-submitted-body">
        {copy.gov.submit.submittedBody(id.toString(), title ?? copy.common.unknown)}
      </CardDescription>
    </Card>
  );
}

/** 按钮为什么按不动：一句可见文字，按「在途 → 读模型未就绪 → 没有资格 → 载荷没填好」的顺序给。 */
function disabledReasonOf(
  write: SubmitWrite,
  context: SubmitContext,
  limits: SubmitLimits | undefined,
  blockedReason: string | null,
): string | null {
  if (write.stage === 'wallet') return copy.gov.tx.wallet;
  if (write.stage === 'pending' || write.receipt !== null) return copy.gov.submit.pending;
  if (context.status === 'loading') return copy.common.loading;
  if (context.status !== 'ready' || context.round === undefined || limits === undefined)
    return copy.common.readFailed;
  if (context.canSubmit !== true) return copy.gov.submit.eligibilityCannot;
  return blockedReason;
}

/** 本地校验 issue → 页面文案；规则本身在 `domain/gov-core`，这里只做翻译。 */
function issueCopy(issue: SubmitDraftIssue, limits: SubmitLimits): string {
  switch (issue) {
    case 'title-empty':
      return copy.gov.submit.issueTitleEmpty;
    case 'title-too-long':
      return copy.gov.submit.issueTitleTooLong(formatCount(limits.maxTitleLength));
    case 'details-too-long':
      return copy.gov.submit.issueDetailsTooLong(formatCount(limits.maxDetailsLength));
    case 'executor-invalid':
      return copy.gov.submit.issueExecutorInvalid;
    case 'creation-data-invalid':
      return copy.gov.submit.issueCreationDataInvalid;
    case 'creation-data-too-large':
      return copy.gov.submit.issueCreationDataTooLarge(formatCount(limits.maxCreationDataBytes));
    case 'submit-data-invalid':
      return copy.gov.submit.issueSubmitDataInvalid;
  }
}
