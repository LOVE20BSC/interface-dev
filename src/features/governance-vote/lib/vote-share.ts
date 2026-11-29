import { formatUnits } from 'viem';
import { VOTE_DECIMALS } from '@/domain/gov-core';

/**
 * 「提案投票详情页」的快捷百分比（owner 2026-11-22）。
 *
 * 口径：百分比作用在**还能投的票数**（`Vote.maxVoteAmount − 本轮已投`）上，
 * 与 `domain/gov-core#remainingVotes` 同一个来源；不在组件里做减法。
 */
export const VOTE_QUICK_PERCENTS = [25, 50, 100] as const;
export type VoteQuickPercent = (typeof VOTE_QUICK_PERCENTS)[number];

/**
 * 百分比 → 票数（wei 级 `bigint`）。
 *
 * - 向下截断：合约按整数票记，多给的一点不能凭空出现（§4.5.1 一律截断）；
 * - 截断为 0 时返回 `undefined`：只有 25% 在「余量 < 4 wei」时会出现（例如 1–3 wei 的
 *   25% 整数除法为 0），页面据此禁用按钮；这里**不存在**「补 1 票」的兜底——补 1 票会
 *   超过用户声明的额度（合约只要求 `voteAmount > 0` wei 即可，不需要凑满 1 票）；
 * - 额度未知或为 0 时同样返回 `undefined`：页面据此禁用按钮，而不是显示「0 票」。
 */
export function votesForPercent(
  remaining: bigint | undefined,
  percent: VoteQuickPercent,
): bigint | undefined {
  if (remaining === undefined || remaining <= 0n) return undefined;
  const exact = (remaining * BigInt(percent)) / 100n;
  return exact > 0n ? exact : undefined;
}

/** 票数 → 输入框文本：整数不带小数点，小数去掉尾随 0（与页面其他金额输入同一形）。 */
export function votesToInputText(value: bigint, decimals = VOTE_DECIMALS): string {
  const text = formatUnits(value, decimals);
  if (!text.includes('.')) return text;
  return text.replace(/0+$/, '').replace(/\.$/, '');
}
