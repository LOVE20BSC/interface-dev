import { parseStringList } from '@/domain/executor-payload';
import type { ProposalExecutorPlugin } from '../plugin';

/**
 * 链群行动执行器。
 *
 * 创建载荷 = `abi.encode(GroupActionCreationParams)`：7 个标量 + 两个字符串清单
 * （`action/src/interfaces/IGroupActionExecutor.sol:12-22`）。合约要求两个清单**条数一致**
 * （`GroupActionManager.sol:347`），这是唯一在页面侧先拦的跨字段规则——它属于载荷结构，
 * 不是业务比例；比例 / 层数上限（`≤ 1e18`、层数 ≤ 7、条数 ≤ 16）交给合约回滚，
 * 错误目录已有中文文案。
 *
 * 投票附件：**可选** 32 字节验证人编号（`GroupActionVerify.sol:504-520`）。留空 = 普通投票；
 * 填了就是把票投给这位验证人候选人，合约要求该候选人本轮正在收集票（`VerifierNotCandidate`）。
 */
export const GROUP_ACTION_EXECUTOR_PLUGIN: ProposalExecutorPlugin = {
  id: 'group-action-executor',
  addressKey: 'groupActionExecutor',
  creation: {
    fields: [
      { name: 'joinTokenAddress', kind: 'address' },
      { name: 'activationStakeAmount', kind: 'token-amount' },
      { name: 'maxJoinAmountRatio', kind: 'percent' },
      { name: 'activationMinGovRatio', kind: 'percent' },
      { name: 'verifierStakeAmount', kind: 'token-amount' },
      { name: 'verifierPunishmentRatio', kind: 'percent' },
      { name: 'providerTraceDepth', kind: 'uint256' },
      {
        name: 'verificationKeys',
        kind: 'string[]',
        optional: true,
        pairedWith: 'verificationDescriptions',
      },
      { name: 'verificationDescriptions', kind: 'string[]', optional: true },
    ],
    crossFieldIssues: (values) => {
      const keys = parseStringList(values.verificationKeys ?? '').length;
      const descriptions = parseStringList(values.verificationDescriptions ?? '').length;
      return keys === descriptions ? {} : { verificationDescriptions: 'list-length-mismatch' };
    },
  },
  submit: 'ignored',
  vote: {
    kind: 'fields',
    spec: { fields: [{ name: 'verifierId', kind: 'uint256', optional: true }] },
  },
};
