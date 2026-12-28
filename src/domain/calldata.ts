/**
 * 回调载荷（calldata）的纯口径：把用户粘贴的十六进制文本收敛成合约能收的 `bytes`。
 *
 * 合约侧的口径：
 * - `Submit.submitNewProposal(..., ProposalBody proposalBody, bytes submitData, uint256 expectedRound)`；
 * - `Vote.vote(..., bytes[] voteData, uint256 expectedRound)`，长度要么是 0（不传），要么与提案数组等长。
 *
 * 这里只做「字符串 → 字节串」的判定，不碰 ABI 编码、不碰 React / viem：
 * 具体某个执行器要什么字段，由 `executor-payload.ts` 的适配器负责。
 */

/** 合约的 `bytes` 参数统一用 `0x` 前缀的十六进制字符串表示。 */
export type HexData = `0x${string}`;

/** 空载荷：`0x`。NoCallback 提案的 creationData / submitData 都传它。 */
export const EMPTY_CALLDATA: HexData = '0x';

export type CalldataIssue =
  /** 没有 `0x` 前缀（合约不接受裸十六进制）。 */
  | 'missing-prefix'
  /** 十六进制位数为奇数：半个字节编不出来。 */
  | 'odd-length'
  /** 出现 `0-9a-f` 之外的字符。 */
  | 'non-hex';

export type CalldataParse =
  | { readonly kind: 'empty' }
  | { readonly kind: 'invalid'; readonly issue: CalldataIssue }
  | { readonly kind: 'ok'; readonly value: HexData; readonly bytes: number };

const HEX_BODY = /^[0-9a-fA-F]*$/;

/**
 * 解析用户输入的载荷。
 *
 * 先去掉所有空白（从聊天窗口 / 文档粘贴时常带换行和空格，字节串本身不含空白），
 * 再按「前缀 → 字符集 → 偶数位」判。空输入和单独的 `0x` 都算空载荷，不算错误：
 * 合约允许 `bytes` 为空。
 */
export function parseCalldata(raw: string): CalldataParse {
  const compact = raw.replace(/\s+/g, '');
  if (compact === '') return { kind: 'empty' };
  if (!/^0x/i.test(compact)) return { kind: 'invalid', issue: 'missing-prefix' };

  const body = compact.slice(2);
  if (body === '') return { kind: 'empty' };
  if (!HEX_BODY.test(body)) return { kind: 'invalid', issue: 'non-hex' };
  if (body.length % 2 !== 0) return { kind: 'invalid', issue: 'odd-length' };

  return { kind: 'ok', value: `0x${body}` as HexData, bytes: body.length / 2 };
}

/** 已解析载荷的字节数；空载荷是 0。页面用它显示「X / 上限 字节」。 */
export function calldataByteLength(value: HexData): number {
  return Math.max(0, (value.length - 2) / 2);
}
