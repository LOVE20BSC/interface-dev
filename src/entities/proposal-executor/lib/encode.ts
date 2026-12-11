import { encodeAbiParameters, type AbiParameter } from 'viem';
import { EMPTY_CALLDATA, type HexData } from '@/domain/calldata';
import {
  executorPayloadFieldValue,
  findExecutorPayloadFieldIssues,
  parseDecimalToWei,
  parseFixedPercentLayer,
  parseMultiplierToWei,
  parsePercentLayers,
  parsePercentToWei,
  parseStringList,
  parseUint256List,
  stripGroupingSeparators,
  type ExecutorPayloadEncodeContext,
  type ExecutorPayloadField,
} from '@/domain/executor-payload';
import type { PayloadFieldIssues, PayloadFieldSpec } from './plugin';

/**
 * 结构化载荷的**唯一编码器**（ADR-0016）：插件的字段声明 → calldata。
 *
 * 放在 `entities` 而不是 `domain`：`domain` 禁 viem（G3），而 ABI 编码只能交给 viem。
 * 字段级校验仍走 `domain/executor-payload#validateExecutorPayloadField`，两边同一份口径，
 * 所以「表单说合法、编码却炸」这种分叉不会出现。
 *
 * 人话单位 → 链上整数的换算也在这里（百分比 / 倍数 / 代币数量），规则本身在 domain：
 * 用户按 `0.03`（%）、`5`（倍）、`100000`（枚）填，编码前才乘到 1e18 / 1e16 / 10^decimals。
 */

/** 字段类型 → ABI 参数类型；字段声明就是唯一事实源，不另抄一份手写 ABI。 */
const ABI_TYPE_BY_KIND: Readonly<Record<ExecutorPayloadField['kind'], AbiParameter['type']>> = {
  address: 'address',
  uint256: 'uint256',
  'uint256[]': 'uint256[]',
  'string[]': 'string[]',
  bytes: 'bytes',
  percent: 'uint256',
  'percent[]': 'uint256[]',
  multiplier: 'uint256',
  'token-amount': 'uint256',
  token: 'address',
};

function isBlank(field: ExecutorPayloadField, values: Readonly<Record<string, string>>): boolean {
  return (values[field.name] ?? '').trim() === '';
}

/** 已经通过校验的字段值 → 编码器要的 JS 值（比例 / 金额在这里换算成人话单位）。 */
function abiValueOf(
  field: ExecutorPayloadField,
  raw: string,
  context: ExecutorPayloadEncodeContext,
): unknown {
  const value = raw.trim();
  switch (field.kind) {
    case 'address':
    case 'token':
      // 合约按地址的 20 字节比较，大小写不携带信息；但 viem 编码 address 时会做 EIP-55
      // 校验和检查，大小写混错（例如从表格里粘来的全大写）会直接抛 InvalidAddressError。
      // 统一小写再编码：既不改变链上含义，也不会让 render 期抛错打到错误边界。
      return value.toLowerCase() as `0x${string}`;
    case 'uint256':
      // 校验时已去掉千分位逗号，编码也必须用同一份口径，否则 `BigInt('1,000')` 会抛。
      return BigInt(stripGroupingSeparators(value).trim());
    case 'uint256[]':
      return parseUint256List(value);
    case 'string[]':
      return parseStringList(value);
    case 'bytes': {
      // 与 `validateExecutorPayloadField` 同一口径：粘贴来的十六进制可能带换行 / 空格，
      // 校验时去掉了空白，编码也必须去掉，否则会把空格当成一个字节编进去（viem 不报错）。
      const compact = value.replace(/\s+/g, '');
      return compact === EMPTY_CALLDATA ? EMPTY_CALLDATA : (compact as HexData);
    }
    case 'percent':
      return parsePercentToWei(value);
    case 'percent[]': {
      const fixedItems =
        field.percentLayers === undefined
          ? null
          : parsePercentLayers(value, field.percentLayers.count);
      const ratios =
        fixedItems === null
          ? value
              .split(/[\s,]+/)
              .map((item) => item.trim())
              .filter((item) => item !== '')
              .map((item) => parsePercentToWei(item))
          : fixedItems.map((item) => parseFixedPercentLayer(item));
      if (field.percentLayers?.omitTrailingZeros === true) {
        while (ratios.length > 0 && ratios[ratios.length - 1] === 0n) ratios.pop();
      }
      return ratios;
    }
    case 'multiplier':
      return parseMultiplierToWei(value);
    case 'token-amount':
      // 精度未知时校验已经拦住（`decimals-unknown`），这里只是兜底。
      return context.tokenDecimals === undefined
        ? null
        : parseDecimalToWei(value, context.tokenDecimals);
  }
}

/**
 * 字段级 + 跨字段的判定结果。空值与错误都只落在对应字段上，顺序与 `fields` 无关。
 * UI 用它标红，编码器用同一份结果决定「能不能编」。
 */
export function executorPayloadIssues(
  spec: PayloadFieldSpec,
  values: Readonly<Record<string, string>>,
  context: ExecutorPayloadEncodeContext = { tokenDecimals: undefined },
): PayloadFieldIssues {
  const effectiveValues = Object.fromEntries(
    spec.fields.map((field) => [field.name, executorPayloadFieldValue(field, values, context)]),
  );
  return {
    ...findExecutorPayloadFieldIssues(spec.fields, values, context),
    ...(spec.crossFieldIssues?.(effectiveValues) ?? {}),
  };
}

/**
 * 字段值 → calldata。任一字段不合法就返回 `null`（页面按 `adapter-invalid` 处理，不静默传 `0x`）。
 *
 * 全部字段都是可选且留空时返回空载荷 `0x`：这是「可选附件」的合法形态（例如投票时不指定
 * 验证人，就是把票投给提案本身）。
 */
export function encodeExecutorPayload(
  spec: PayloadFieldSpec,
  values: Readonly<Record<string, string>>,
  context: ExecutorPayloadEncodeContext = { tokenDecimals: undefined },
): HexData | null {
  if (Object.keys(executorPayloadIssues(spec, values, context)).length > 0) return null;
  if (spec.fields.every((field) => field.optional === true && isBlank(field, values))) {
    return EMPTY_CALLDATA;
  }
  const parameters: readonly AbiParameter[] = spec.fields.map((field) => ({
    type: ABI_TYPE_BY_KIND[field.kind],
  }));
  const encoded = spec.fields.map((field) =>
    abiValueOf(field, executorPayloadFieldValue(field, values, context), context),
  );
  if (spec.abiEncoding === 'tuple') {
    return encodeAbiParameters([{ type: 'tuple', components: [...parameters] }], [encoded]);
  }
  return encodeAbiParameters(parameters, encoded);
}
