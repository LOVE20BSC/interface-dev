import { useBytecode } from 'wagmi';
import type { HexAddress } from '@/config/networks';
import { isProposalExecutorValid } from '@/domain/gov-core';

/**
 * 回调模式下「提案执行地址是不是合约」的只读检查。
 *
 * 为什么是 `eth_getCode` 而不是更聪明的探测：`Submit._checkProposalBody` 对 Callback 的**唯一**
 * 前置条件就是 `executor.code.length > 0`（`Submit.sol:296-299`，否则回滚
 * `CallbackExecutorNotContract`）。再往上一层「有没有实现 `onProposalCreated`」合约本身不判、
 * 也没有 ERC-165 / 能力位可查（`onProposalCreated` 是 `onlySubmit`，只能被提交合约调用），
 * 所以前端能确证的到「有代码」为止；接口是否真的实现，仍由那次回调决定（没有该函数时整个
 * 推举会回滚）。已知执行器（地址簿里的 `lpExecutor` / `groupActionExecutor` /
 * `groupServiceExecutor`）另有结构化表单，那是不一样的信息。
 *
 * 只在「回调 + 地址格式合法」时发这一次 `eth_getCode`：地址没填完整（42 字符）时 query 关闭，
 * 不会每敲一个字符打一次 RPC。
 */
export type ExecutorCodeStatus =
  /** 不回调，或地址还没填完整：没有结论，也不该给用户看。 */
  | 'idle'
  /** 正在读代码。 */
  | 'checking'
  /** 有代码：合约层面「支持回调」这一关过了。 */
  | 'contract'
  /** 没有代码：EOA 或空地址，Callback 必然被合约回滚。 */
  | 'no-code'
  /** 读失败：结论未知，不拦提交（由合约最终判定）。 */
  | 'error';

export interface ExecutorCodeCheck {
  readonly status: ExecutorCodeStatus;
}

export function useExecutorCode(executor: string, enabled: boolean): ExecutorCodeCheck {
  const valid = isProposalExecutorValid(executor);
  const read = useBytecode({
    ...(valid ? { address: executor.trim() as HexAddress } : {}),
    query: { enabled: enabled && valid },
  });

  if (!enabled || !valid) return { status: 'idle' };
  if (read.isError) return { status: 'error' };
  // 关键：viem 的 `getCode` 在地址没有代码时**不返回 `'0x'`**（`getCode.js` 把 `'0x'` 归一成
  // `undefined`），wagmi 的 query 再把它存成 `null`。所以不能只判 `data === '0x'`，要按
  // 「查询成功但拿不到字节码」来判断 EOA，否则 EOA 会被当成有代码（2026-12-06 实翻过车）。
  if (!read.isSuccess) return { status: 'checking' };
  const code: string | null | undefined = read.data;
  return { status: code === undefined || code === null || code === '0x' ? 'no-code' : 'contract' };
}
