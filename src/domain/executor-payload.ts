/**
 * 回调载荷的统一入口 + 已知执行器的扩展点。
 *
 * 两种填法共用一套出口：
 * - **通用十六进制**：用户直接粘 `0x…`，由 `calldata.ts` 校验（认不出执行地址时的默认）。
 * - **结构化表单**：地址命中某个 `ExecutorPayloadAdapter` 时，按 `fields` 渲染字段，
 *   `encode(values)` 把表单值编成同一份 calldata。
 *
 * 适配器本身**不在本文件**：本文件是纯 TS（G3 禁 viem），真实编码与执行器插件在
 * `entities/proposal-executor/lib/`，由调用方显式传进来（插件化选型见 ADR-0016）。
 * 所以这里只留三样东西：接口、字段级校验口径、`resolvePayload`。
 *
 * 页面只调用 `resolvePayload(draft, adapters)` 拿结果，所以「换成结构化表单」不改写链参数。
 */

import { EMPTY_CALLDATA, parseCalldata, type CalldataIssue, type HexData } from './calldata';

/**
 * 结构化表单里一个字段的取值类型；UI 按它决定输入控件与本地校验。
 *
 * 金额 / 比例的输入口径（owner 2026-12-06，写进前端规范 §4.10）：**用户永远按人话单位填**，
 * 1e18 精度在编码时换算，不在界面上让用户数 0。
 * - `percent` / `percent[]`：按「百分比」填（`0.03` = 0.03% → 3e14），单值 / 逗号分隔；
 * - `multiplier`：按「倍数」填（`5` = 5 倍 → 5e18）；
 * - `token-amount`：按代币个数填（`100000` = 10 万枚 → 100000 × 10^decimals），精度取自社区代币；
 * - `token`：从「当前社区代币 + 它的子币」里选一个地址（合约只接受这两个来源）；
 * - `uint256[]`：逗号 / 空白分隔的一串整数（不需要单位换算的清单）；
 * - `string[]`：一行一条（验证项名称 / 说明这类字符串清单）。
 */
export type ExecutorPayloadFieldKind =
  | 'address'
  | 'uint256'
  | 'uint256[]'
  | 'string[]'
  | 'bytes'
  | 'percent'
  | 'percent[]'
  | 'multiplier'
  | 'token-amount'
  | 'token';

export interface ExecutorPayloadField {
  /** 表单值的键，也是 `encode(values)` 里取值的键。 */
  readonly name: string;
  readonly kind: ExecutorPayloadFieldKind;
  /**
   * 静态缺省值。用户没填且调用方没给 `context.defaults` 时使用；页面、校验和编码读同一个值。
   */
  readonly defaultValue?: string;
  /**
   * 允许留空。只用于**合约真的允许空值**的位置（例如链群行动的两个验证项清单可以 0 条）：
   * 留空时跳过 `required` 校验，编码成空数组 / 空载荷。链群服务有两层固定输入并把末尾
   * `0` 省掉，所以最终数组可以为空，但表单字段本身通过 `defaultValue` 保持为 `0,0`。
   */
  readonly optional?: boolean;
  /**
   * `percent[]` 的固定分层编辑器：页面同时显示 `count` 个百分数输入框。
   * `omitTrailingZeros` 控制编码时是否删除末尾为 `0` 的层。
   */
  readonly percentLayers?: {
    readonly count: number;
    readonly omitTrailingZeros: boolean;
  };
  /**
   * 与另一个字段**成对编辑**（例如验证项「名称 / 说明」两列）：UI 把它们渲染成一行两格、
   * 可以加号继续加，两个值仍各自存在自己的键下（编码不用知道这件事）。
   * 只有排在前面的那个字段需要声明，后面的靠 `pairedWith` 被合并进同一组。
   */
  readonly pairedWith?: string;
}

/**
 * 编码时才知道的运行期事实。目前只有一件：社区代币精度——`token-amount` 字段要把
 * 「100000」换成最小单位，而 decimals 只能读链。缺失时该字段判为「精度未知」并拦住提交。
 */
export interface ExecutorPayloadEncodeContext {
  readonly tokenDecimals: number | undefined;
  /**
   * 字段的**缺省值**（键 = 字段名）：用户没填时按它参与校验与编码。
   * 目前用于「结算来源的社区代币」——下拉默认是当前社区代币，用户不动也算填了。
   */
  readonly defaults?: Readonly<Record<string, string>> | undefined;
}

/** 字段的有效值：用户填了就用用户的，没填才回落到上下文的缺省值。 */
export function executorPayloadFieldValue(
  field: ExecutorPayloadField,
  values: Readonly<Record<string, string>>,
  context: ExecutorPayloadEncodeContext,
): string {
  const raw = values[field.name] ?? '';
  if (raw.trim() !== '') return raw;
  return context.defaults?.[field.name] ?? field.defaultValue ?? raw;
}

export interface ExecutorPayloadAdapter {
  /** 稳定标识：草稿里记住它，编码时按 id 找回同一个适配器。 */
  readonly id: string;
  readonly fields: readonly ExecutorPayloadField[];
  /** 执行地址是否由这个适配器接管（大小写不敏感）。 */
  matches(executor: string): boolean;
  /** 表单值 → calldata；`null` 表示值不合法，页面按 `adapter-invalid` 提示。 */
  encode(
    values: Readonly<Record<string, string>>,
    context?: ExecutorPayloadEncodeContext,
  ): HexData | null;
}

/**
 * 已注册的执行器适配器。**本层保持为空**：`domain` 不能 import viem，编不了 ABI，
 * 所以真正的注册表在 `entities/proposal-executor/lib/registry.ts`，由页面 / `buildSubmit`
 * 显式传入。这里的空表是「没有传适配器」时的默认值（= 通用填写）。
 */
export const EMPTY_EXECUTOR_PAYLOAD_ADAPTERS: readonly ExecutorPayloadAdapter[] = [];

/** 按执行地址找适配器；找不到就返回 undefined，页面回落到通用填写。 */
export function findExecutorPayloadAdapter(
  executor: string | undefined,
  adapters: readonly ExecutorPayloadAdapter[] = EMPTY_EXECUTOR_PAYLOAD_ADAPTERS,
): ExecutorPayloadAdapter | undefined {
  const target = executor?.trim().toLowerCase();
  if (target === undefined || target === '') return undefined;
  return adapters.find((adapter) => adapter.matches(target));
}

/** 字段值不通过的原因。文案在 `copy-pages.ts` 的 `gov.submit.payloadFieldIssues`。 */
export type ExecutorPayloadFieldIssue =
  /** 空值：必填字段没填（合约按固定长度解码）。 */
  | 'required'
  /** 不是 0x + 40 位十六进制。 */
  | 'address-invalid'
  /** 不是非负十进制整数（不接受小数点、正负号、科学计数法）。 */
  | 'uint256-invalid'
  /** 超过 `2^256 − 1`，ABI 编不进去。 */
  | 'uint256-too-large'
  /** `uint256[]` 里有一项不是非负十进制整数。 */
  | 'uint256-list-invalid'
  /** `bytes` 字段不是合法的十六进制字节串（口径同 `parseCalldata`）。 */
  | 'bytes-invalid'
  /** 百分比不是合法数字，或不在 0–100 之间。 */
  | 'percent-invalid'
  /** `percent[]` 里有一项不合法。 */
  | 'percent-list-invalid'
  /** 固定分层字段的某一个百分数输入不合法；逗号不会被解释成另一层。 */
  | 'percent-layer-invalid'
  /** 第二层投入了激励，但第一层为 0（按精确 1e18 定点值判断）。 */
  | 'percent-layer-order-invalid'
  /** 倍数不是合法数字（0 或正数，最多 18 位小数）。 */
  | 'multiplier-invalid'
  /** 代币数量不是合法数字，或小数位超过代币精度。 */
  | 'amount-invalid'
  /** 读不到社区代币精度，暂时换算不了代币数量。 */
  | 'decimals-unknown'
  /** 跨字段：两个清单的条数必须一致（键落在后一个清单上）。 */
  | 'list-length-mismatch'
  /** 兜底：没有更具体的判定时用它，避免组件里出现没翻译的码。 */
  | 'invalid';

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;
const UINT_DECIMAL_PATTERN = /^[0-9]+$/;
const UINT256_MAX = (1n << 256n) - 1n;
/** 100% 的 1e18 定点值；比例类字段的上限。 */
const PERCENT_FULL = 10n ** 18n;
const LIST_SEPARATOR = /[\s,]+/;
/** 千分位分隔符：半角逗号与全角逗号。 */
const GROUPING_SEPARATOR = /[,，]/g;

/**
 * 去掉千分位分隔符（owner 2026-12-07：输入框示例按 `100,000` 显示，用户照着填也要认）。
 *
 * 只服务**单值**数字字段；清单字段（`uint256[]` / `percent[]`）的半角逗号是列表分隔符，
 * 不能当千分位，那一类继续按逗号切分。
 */
export function stripGroupingSeparators(raw: string): string {
  return raw.replace(GROUPING_SEPARATOR, '');
}

/**
 * 十进制字符串 → 最小单位整数（**精确**，不做浮点）。
 *
 * - 只收 `123` / `0.03` 这类非负十进制；符号、科学计数法、空串一律 `null`；
 * - 千分位逗号先去掉（`100,000` 与 `100000` 等价，示例怎么写就怎么填）；
 * - 小数位超过 `decimals` 直接判非法（`reject-as-invalid`，与 `shared/lib/amount-input` 同一策略：
 *   静默截断等于悄悄改用户填的数）；
 * - 返回 `null` 时由调用方翻译成对应字段的判定码。
 */
export function parseDecimalToWei(raw: string, decimals: number): bigint | null {
  const trimmed = stripGroupingSeparators(raw).trim();
  if (!/^[0-9]+(?:\.[0-9]+)?$/.test(trimmed)) return null;
  const [integer = '', fraction = ''] = trimmed.split('.');
  if (fraction.length > decimals) return null;
  const digits = `${integer}${fraction.padEnd(decimals, '0')}`;
  return BigInt(digits === '' ? '0' : digits);
}

/** 百分比（`0.03` = 0.03%）→ 1e18 定点（`3e14`）。1% = 1e16。 */
export const PERCENT_WEI_DECIMALS = 16;

export function parsePercentToWei(raw: string): bigint | null {
  return parseDecimalToWei(raw, PERCENT_WEI_DECIMALS);
}

/**
 * 固定分层比例的单格值。这里刻意不接受千分位逗号：两格比例只允许 `0..100`，
 * `2,5` 应报格式错误，不能按单值百分数字段的口径静默变成 `25`。
 */
export function parseFixedPercentLayer(raw: string): bigint | null {
  if (/[,，]/.test(raw)) return null;
  const wei = parsePercentToWei(raw);
  return wei === null || wei > PERCENT_FULL ? null : wei;
}

/** 固定分层字段的明确内部表示：JSON 字符串数组，逗号只属于该输入框的文本。 */
export function serializePercentLayers(values: readonly string[]): string {
  return JSON.stringify(values);
}

/** 解析固定分层字段；长度或元素类型不对时返回 `null`，不把逗号当层分隔符。 */
export function parsePercentLayers(raw: string, expectedCount: number): readonly string[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !Array.isArray(parsed) ||
      parsed.length !== expectedCount ||
      !parsed.every((item): item is string => typeof item === 'string')
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** 倍数（`5` = 5 倍）→ 1e18 定点（`5e18`）。 */
export function parseMultiplierToWei(raw: string): bigint | null {
  return parseDecimalToWei(raw, 18);
}

/** `uint256[]` 字段的「一串十进制整数」：逗号或空白分隔，空项丢弃。 */
export function parseUint256List(raw: string): readonly bigint[] {
  return raw
    .split(LIST_SEPARATOR)
    .map((item) => item.trim())
    .filter((item) => item !== '')
    .map((item) => BigInt(item));
}

/** `string[]` 字段的「一行一条」：去掉首尾空白与空行，保持顺序。 */
export function parseStringList(raw: string): readonly string[] {
  return raw
    .split('\n')
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

/**
 * 单个字段的取值判定（纯口径，编码器与表单共用同一份）：
 * - `address`：只判格式，不判「是不是池子 / 有没有代码」——那要读链，由合约兜底；
 * - `uint256`：必须是十进制整数且不超过 2^256 − 1（用户按最小单位填，不替它换算小数）；
 * - `uint256[]`：每个元素同 `uint256`；
 * - `string[]`：一行一条，内容不限（合约自己校验长度与条数上限）；
 * - `bytes`：复用 `parseCalldata`，`0x` 前缀 + 成对十六进制。
 *
 * 语义约束（比例上限、清单条数上限、地址有没有代码）**不在这里**：它们要么需要读链，
 * 要么是合约常量，页面只判「填得进去 / 编得出来」，越界由合约回滚并按错误目录解释。
 */
export function validateExecutorPayloadField(
  field: ExecutorPayloadField,
  value: string,
  context: ExecutorPayloadEncodeContext = { tokenDecimals: undefined },
): ExecutorPayloadFieldIssue | null {
  const trimmed = value.trim();
  if (trimmed === '') return field.optional === true ? null : 'required';
  switch (field.kind) {
    case 'address':
      return ADDRESS_PATTERN.test(trimmed) ? null : 'address-invalid';
    case 'uint256': {
      // 千分位逗号先去掉：「1,000」与「1000」等价（示例按千分位写，用户照抄也要认）。
      const compact = stripGroupingSeparators(trimmed);
      if (!UINT_DECIMAL_PATTERN.test(compact)) return 'uint256-invalid';
      return BigInt(compact) > UINT256_MAX ? 'uint256-too-large' : null;
    }
    case 'uint256[]': {
      const items = trimmed.split(LIST_SEPARATOR).filter((item) => item !== '');
      if (items.length === 0) return field.optional === true ? null : 'required';
      for (const item of items) {
        if (!UINT_DECIMAL_PATTERN.test(item)) return 'uint256-list-invalid';
        if (BigInt(item) > UINT256_MAX) return 'uint256-too-large';
      }
      return null;
    }
    case 'string[]':
      return parseStringList(trimmed).length === 0 && field.optional !== true ? 'required' : null;
    case 'bytes':
      return parseCalldata(trimmed).kind === 'invalid' ? 'bytes-invalid' : null;
    case 'percent': {
      const wei = parsePercentToWei(trimmed);
      return wei === null || wei > PERCENT_FULL ? 'percent-invalid' : null;
    }
    case 'percent[]': {
      const fixedCount = field.percentLayers?.count;
      const fixedItems = fixedCount === undefined ? null : parsePercentLayers(trimmed, fixedCount);
      if (fixedCount !== undefined && fixedItems === null) return 'percent-layer-invalid';
      if (fixedItems !== null) {
        for (const item of fixedItems) {
          if (parseFixedPercentLayer(item) === null) return 'percent-layer-invalid';
        }
        return null;
      }
      const items = fixedItems ?? trimmed.split(LIST_SEPARATOR).filter((item) => item !== '');
      if (items.length === 0) return field.optional === true ? null : 'required';
      for (const item of items) {
        const wei = parsePercentToWei(item);
        if (wei === null || wei > PERCENT_FULL) return 'percent-list-invalid';
      }
      return null;
    }
    case 'multiplier':
      return parseMultiplierToWei(trimmed) === null ? 'multiplier-invalid' : null;
    case 'token-amount':
      if (context.tokenDecimals === undefined) return 'decimals-unknown';
      return parseDecimalToWei(trimmed, context.tokenDecimals) === null ? 'amount-invalid' : null;
    case 'token':
      return ADDRESS_PATTERN.test(trimmed) ? null : 'address-invalid';
  }
}

/** 一组字段的判定结果：只有出问题的字段出现在结果里（键 = `field.name`）。 */
export function findExecutorPayloadFieldIssues(
  fields: readonly ExecutorPayloadField[],
  values: Readonly<Record<string, string>>,
  context: ExecutorPayloadEncodeContext = { tokenDecimals: undefined },
): Readonly<Record<string, ExecutorPayloadFieldIssue>> {
  const issues: Record<string, ExecutorPayloadFieldIssue> = {};
  for (const field of fields) {
    const issue = validateExecutorPayloadField(
      field,
      executorPayloadFieldValue(field, values, context),
      context,
    );
    if (issue !== null) issues[field.name] = issue;
  }
  return issues;
}

/** 所有字段都通过校验才算「填完」；编码器与按钮禁用都问这一句。 */
export function isExecutorPayloadComplete(
  fields: readonly ExecutorPayloadField[],
  values: Readonly<Record<string, string>>,
  context: ExecutorPayloadEncodeContext = { tokenDecimals: undefined },
): boolean {
  return Object.keys(findExecutorPayloadFieldIssues(fields, values, context)).length === 0;
}

/**
 * 页面手上的载荷草稿：通用十六进制文本，或「命中已知执行器」时的结构化字段值。
 * 两种草稿走同一个 `resolvePayload`，所以页面骨架不用为「换成表单」改一次。
 */
export type PayloadDraft =
  | { readonly kind: 'raw'; readonly text: string }
  | {
      readonly kind: 'structured';
      readonly adapterId: string;
      readonly values: Readonly<Record<string, string>>;
    };

export type PayloadIssue = CalldataIssue | 'adapter-unknown' | 'adapter-invalid';

export type PayloadResolution =
  | { readonly kind: 'empty'; readonly value: HexData }
  | { readonly kind: 'invalid'; readonly issue: PayloadIssue }
  | { readonly kind: 'ok'; readonly value: HexData; readonly bytes: number };

/**
 * 草稿 → 合约参数。页面只认这一个出口：
 * - 通用文本走 `parseCalldata`（空输入 = 空载荷 `0x`）；
 * - 结构化值走适配器 `encode`，适配器丢了或编码失败都单独报，不静默传 `0x`。
 */
export function resolvePayload(
  draft: PayloadDraft,
  adapters: readonly ExecutorPayloadAdapter[] = EMPTY_EXECUTOR_PAYLOAD_ADAPTERS,
  context: ExecutorPayloadEncodeContext = { tokenDecimals: undefined },
): PayloadResolution {
  if (draft.kind === 'raw') {
    const parsed = parseCalldata(draft.text);
    if (parsed.kind === 'empty') return { kind: 'empty', value: EMPTY_CALLDATA };
    if (parsed.kind === 'invalid') return { kind: 'invalid', issue: parsed.issue };
    return { kind: 'ok', value: parsed.value, bytes: parsed.bytes };
  }

  const adapter = adapters.find((candidate) => candidate.id === draft.adapterId);
  if (adapter === undefined) return { kind: 'invalid', issue: 'adapter-unknown' };
  const encoded = adapter.encode(draft.values, context);
  if (encoded === null) return { kind: 'invalid', issue: 'adapter-invalid' };
  if (encoded === EMPTY_CALLDATA) return { kind: 'empty', value: EMPTY_CALLDATA };
  return { kind: 'ok', value: encoded, bytes: (encoded.length - 2) / 2 };
}
