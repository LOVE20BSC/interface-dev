import type { ProposalExecutorPlugin } from '../plugin';

/**
 * 链群服务执行器。
 *
 * 创建载荷 = `abi.encode(GroupServiceCreationParams)`：`{ address actionTokenAddress;
 * uint256 govRatioMultiplier; uint256 publicVerifierRatio; uint256[] providerIncentiveRatios; }`
 * （`action/src/interfaces/IGroupServiceExecutor.sol:15-20`），长度至少 192 字节
 * （`GroupServiceExecutor.sol:29,603`）。
 *
 * 投票附件：**不接受**。`onProposalVoted` 对非空 `voteData` 直接回滚 `UnexpectedVoteData`
 * （`GroupServiceExecutor.sol:637-651`），所以投票页不给填写框。
 *
 * 比例数组**不是可选**：合约要求整段载荷至少 192 字节（`CREATION_DATA_MIN_BYTES`，
 * `GroupServiceExecutor.sol:29,603`），而 `(address,uint256,uint256,uint256[])` 的结构头
 * 已经是 128 字节、空数组只再占 32 字节长度字 = 160 字节 → 必然回滚。至少要有一层。
 */
export const GROUP_SERVICE_EXECUTOR_PLUGIN: ProposalExecutorPlugin = {
  id: 'group-service-executor',
  addressKey: 'groupServiceExecutor',
  creation: {
    fields: [
      { name: 'actionTokenAddress', kind: 'token' },
      { name: 'govRatioMultiplier', kind: 'multiplier' },
      { name: 'publicVerifierRatio', kind: 'percent' },
      { name: 'providerIncentiveRatios', kind: 'percent[]' },
    ],
  },
  submit: 'ignored',
  vote: { kind: 'none' },
};
