import {
  parseFixedPercentLayer,
  parsePercentLayers,
  serializePercentLayers,
} from '@/domain/executor-payload';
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
 * 两个 Provider 比例输入固定显示并以 `0,0` 起步。编码前只删除**末尾**为 0 的层：
 * `0/0 → []`、`20.5%/0 → [20.5%]`、`20.5%/10% → [20.5%, 10%]`。单个动态 tuple
 * 即使数组为空也有 192 字节，满足 `CREATION_DATA_MIN_BYTES`。
 */
export const GROUP_SERVICE_EXECUTOR_PLUGIN: ProposalExecutorPlugin = {
  id: 'group-service-executor',
  addressKey: 'groupServiceExecutor',
  creation: {
    abiEncoding: 'tuple',
    fields: [
      { name: 'actionTokenAddress', kind: 'token' },
      { name: 'govRatioMultiplier', kind: 'multiplier' },
      { name: 'publicVerifierRatio', kind: 'percent' },
      {
        name: 'providerIncentiveRatios',
        kind: 'percent[]',
        defaultValue: serializePercentLayers(['0', '0']),
        percentLayers: { count: 2, omitTrailingZeros: true },
      },
    ],
    crossFieldIssues(values) {
      const layers = parsePercentLayers(values.providerIncentiveRatios ?? '', 2);
      if (layers === null) return {};
      const [firstRaw = '', secondRaw = ''] = layers;
      const first = parseFixedPercentLayer(firstRaw);
      const second = parseFixedPercentLayer(secondRaw);
      if (first === null || second === null) return {};
      return first === 0n && second > 0n
        ? { providerIncentiveRatios: 'percent-layer-order-invalid' }
        : {};
    },
  },
  submit: 'ignored',
  vote: { kind: 'none' },
};
