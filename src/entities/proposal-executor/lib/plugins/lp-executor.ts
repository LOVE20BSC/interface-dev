import type { ProposalExecutorPlugin } from '../plugin';

/**
 * LP 行动执行器。
 *
 * 创建载荷 = `abi.encode(LpCreationParams)`：`{ address joinTokenAddress; uint256 govRatioMultiplier;
 * uint256 minGovRatio; }`（`action/src/interfaces/ILpExecutor.sol:9-13`），合约固定按 96 字节解码
 * （`LpExecutor.sol:28,106`）。字段含义见 `docs/product/three-line/gov-core.md` §1.1b。
 *
 * 投票附件：**不接受**。`onProposalVoted` 对非空 `voteData` 直接回滚 `UnexpectedVoteData`
 * （`LpExecutor.sol:147`），所以投票页不给填写框。
 */
export const LP_EXECUTOR_PLUGIN: ProposalExecutorPlugin = {
  id: 'lp-executor',
  addressKey: 'lpExecutor',
  creation: {
    fields: [
      { name: 'joinTokenAddress', kind: 'address' },
      { name: 'govRatioMultiplier', kind: 'multiplier' },
      { name: 'minGovRatio', kind: 'percent' },
    ],
  },
  submit: 'ignored',
  vote: { kind: 'none' },
};
