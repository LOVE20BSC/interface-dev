import type { HexAddress } from '@/config/networks';
import { EMPTY_CALLDATA, calldataByteLength, type HexData } from '@/domain/calldata';
import {
  EMPTY_EXECUTOR_PAYLOAD_ADAPTERS,
  findExecutorPayloadAdapter,
  resolvePayload,
  type ExecutorPayloadAdapter,
  type ExecutorPayloadEncodeContext,
  type PayloadDraft,
} from '@/domain/executor-payload';
import {
  CALLBACK_EXECUTOR_MODE,
  NO_CALLBACK_EXECUTOR_MODE,
  isProposalExecutorValid,
  utf8ByteLength,
  validateProposalDraft,
  type ProposalLimits,
} from '@/domain/gov-core';
import { formatPercent } from '@/shared/lib/format-rates';

/**
 * 推举表单的纯口径：字节计数、正文校验、`ProposalBody` 组装、门槛比例格式化。
 *
 * 页面只收集输入（标题 / 详情 / 提案执行地址 / 执行模式 / 两段回调载荷），合约要的是
 * `ProposalBody` + `submitData`（`Submit._checkProposalBody`，`Submit.sol:284-302`），
 * 这一层负责把用户输入翻成合约口径：不碰 React、不碰写链状态机，方便页面与写链共用
 * 同一份判断。
 *
 * 回调载荷（`creationData` / `submitData`）走 `domain/executor-payload#resolvePayload`：
 * 创建数据可以是通用十六进制，也可以是「命中已知执行器」时的结构化字段（ADR-0016），
 * 两种填法在这里汇成同一份 calldata；推举数据仍是通用十六进制。
 */

/** `SUBMIT_MIN_RATIO` 是 18 位定点比例（1e18 = 100%），除它得到百分数。 */
const RATIO_PERCENT_DIVISOR = 1e16;

/** 创建数据的填写方式：命中已知执行器时默认结构化，用户可切回手填。 */
export type PayloadInputMode = 'structured' | 'raw';

export interface SubmitDraft {
  readonly title: string;
  readonly details: string;
  readonly executor: string;
  /** `ExecutorMode`：0 不回调，1 回调。 */
  readonly executorMode: number;
  /** 创建数据的通用十六进制文本；切到结构化表单时也一直保留，切回手填不用重打。 */
  readonly creationData: string;
  /** 创建数据的填写方式；执行地址没命中适配器时一律按手填（见 `creationPayloadMode`）。 */
  readonly creationMode: PayloadInputMode;
  /** 结构化字段值（键 = 适配器 `fields[].name`）。 */
  readonly creationValues: Readonly<Record<string, string>>;
  /** 推举数据的通用十六进制文本；只有回调模式才会发给合约。 */
  readonly submitData: string;
}

export const EMPTY_SUBMIT_DRAFT: SubmitDraft = {
  title: '',
  details: '',
  executor: '',
  executorMode: NO_CALLBACK_EXECUTOR_MODE,
  creationData: '',
  creationMode: 'structured',
  creationValues: {},
  submitData: '',
};

/** 回调模式才需要填两段载荷；不回调时它们固定传 `0x`。 */
export function isCallbackDraft(draft: SubmitDraft): boolean {
  return draft.executorMode === CALLBACK_EXECUTOR_MODE;
}

/**
 * 创建数据这次按哪种方式取：**执行地址命中适配器**才允许结构化，否则一律手填。
 *
 * 派生而不是在 state 里再存一份「当前模式」的快照：用户改了提案执行地址，结构化表单会
 * 自动让位给手填（也不会把上一个地址的字段值编码出去），改回来时草稿还在。
 */
export function creationPayloadMode(
  draft: SubmitDraft,
  adapter: ExecutorPayloadAdapter | undefined,
): PayloadInputMode {
  return adapter === undefined ? 'raw' : draft.creationMode;
}

/** 把草稿里的创建数据翻译成 `resolvePayload` 的草稿（页面与 `buildSubmit` 共用）。 */
export function creationPayloadDraft(
  draft: SubmitDraft,
  adapter: ExecutorPayloadAdapter | undefined,
): PayloadDraft {
  // 命中已知执行器时**只认字段**：`creationMode` 只决定「看字段还是看编码结果」，
  // 不再决定提交哪一份（原始数据那一页是只读的编码结果，owner 2026-12-06）。
  if (adapter !== undefined) {
    return { kind: 'structured', adapterId: adapter.id, values: draft.creationValues };
  }
  return { kind: 'raw', text: draft.creationData };
}

export interface SubmitDraftBytes {
  readonly title: number;
  readonly details: number;
}

/**
 * 标题 / 详情的 UTF-8 字节数。合约按 `bytes(...).length` 计（`Submit.sol:285,289`），
 * 一个中文字 3 字节，不能用 `string.length` 顶替，所以统一走 `utf8ByteLength`。
 */
export function measureSubmitDraft(draft: SubmitDraft): SubmitDraftBytes {
  return { title: utf8ByteLength(draft.title), details: utf8ByteLength(draft.details) };
}

export type SubmitDraftIssue =
  | 'title-empty'
  | 'title-too-long'
  | 'details-too-long'
  | 'executor-invalid'
  | 'creation-data-invalid'
  | 'creation-data-too-large'
  | 'submit-data-invalid';

/** 提案执行地址：去掉首尾空白后必须是 0x + 40 位十六进制，且不能是零地址。 */
export function parseProposalExecutor(raw: string): HexAddress | undefined {
  const trimmed = raw.trim();
  return isProposalExecutorValid(trimmed) ? (trimmed as HexAddress) : undefined;
}

export interface ProposalBodyInput {
  readonly title: string;
  readonly details: string;
  readonly executor: HexAddress;
  readonly executorMode: number;
  readonly creationData: HexData;
}

/** 一次「推举新提案」的完整参数：合约的 `ProposalBody` + 首次推举的 `submitData`。 */
export interface SubmitRequest {
  readonly body: ProposalBodyInput;
  readonly submitData: HexData;
}

export type SubmitBuild =
  | { readonly kind: 'ok'; readonly request: SubmitRequest }
  | { readonly kind: 'invalid'; readonly issue: SubmitDraftIssue };

/**
 * 组装合约要的参数。返回第一个不通过的项（正文问题优先于载荷格式问题，与用户
 * 填表顺序一致）；地址不合法时不会把未校验的字符串断言成地址。
 *
 * `adapters` 决定创建数据能不能用结构化表单：地址没命中任何适配器时一律按手填解析。
 * 默认是 `domain` 的空表（= 通用填写），页面必须显式传本构建的注册表。
 */
export function buildSubmit(
  draft: SubmitDraft,
  limits: ProposalLimits,
  adapters: readonly ExecutorPayloadAdapter[] = EMPTY_EXECUTOR_PAYLOAD_ADAPTERS,
  context: ExecutorPayloadEncodeContext = { tokenDecimals: undefined },
): SubmitBuild {
  const callback = isCallbackDraft(draft);

  const creation = callback
    ? resolvePayload(
        creationPayloadDraft(draft, findExecutorPayloadAdapter(draft.executor, adapters)),
        adapters,
        context,
      )
    : ({ kind: 'empty', value: EMPTY_CALLDATA } as const);
  const submission = callback
    ? resolvePayload({ kind: 'raw', text: draft.submitData })
    : ({ kind: 'empty', value: EMPTY_CALLDATA } as const);

  // 只有解析成功才用解析值；空与非法都先按空载荷算（非法在下面单独报）。
  const creationData = creation.kind === 'ok' ? creation.value : EMPTY_CALLDATA;
  const submitData = submission.kind === 'ok' ? submission.value : EMPTY_CALLDATA;

  const issue = validateProposalDraft(
    {
      title: draft.title,
      details: draft.details,
      executor: draft.executor,
      creationDataBytes: calldataByteLength(creationData),
    },
    limits,
  );
  if (issue !== null) return { kind: 'invalid', issue };
  if (creation.kind === 'invalid') return { kind: 'invalid', issue: 'creation-data-invalid' };
  if (submission.kind === 'invalid') return { kind: 'invalid', issue: 'submit-data-invalid' };

  const executor = parseProposalExecutor(draft.executor);
  if (executor === undefined) return { kind: 'invalid', issue: 'executor-invalid' };

  return {
    kind: 'ok',
    request: {
      body: {
        title: draft.title,
        details: draft.details,
        executor,
        executorMode: callback ? CALLBACK_EXECUTOR_MODE : NO_CALLBACK_EXECUTOR_MODE,
        creationData,
      },
      submitData,
    },
  };
}

/**
 * 推举门槛占社区总治理权的比例（`SUBMIT_MIN_RATIO`，1e18 定点）→ 带 `%` 的百分数文案。
 *
 * 走查 2026-11-21 发现过这个坑：`formatPercent()` 的约定是**不带百分号**（由调用方补），
 * 但资格句直接把返回值插进「社区总治理权的 ${ratio}」里，渲染成「0.5」——读起来像
 * 「0.5 倍 = 50%」，与真实门槛（0.5%）差 100 倍。所以这里直接返回 `0.5%`，
 * 调用方只负责「读不到 → —」。
 */
export function submitRatioPercent(ratio: bigint | undefined): string | undefined {
  if (ratio === undefined) return undefined;
  const text = formatPercent(Number(ratio) / RATIO_PERCENT_DIVISOR);
  return `${text}%`;
}
