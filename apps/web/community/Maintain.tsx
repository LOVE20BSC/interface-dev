import { useState } from 'react';
import {
  getAddress,
  isAddress,
  isAddressEqual,
  maxUint256,
  zeroAddress,
  type Abi,
  type AbiFunction,
} from 'viem';
import type { FeatureProps } from '../feature';
import GroupActionExecutor from '../../../networks/abis/GroupActionExecutor.json';
import GroupServiceExecutor from '../../../networks/abis/GroupServiceExecutor.json';
import LpExecutor from '../../../networks/abis/LpExecutor.json';
import Phase from '../../../networks/abis/Phase.json';
import { registries, useCommand } from './shared';
import { AddressCopy } from '../ui/Shared';

const abis = { ...registries, GroupActionExecutor, GroupServiceExecutor, LpExecutor, Phase };
const commands = [
  ['Mint', 'cancelProposalReward', '取消提案激励', 'Cancel a proposal reward'],
  ['Mint', 'cancelUnusedBoostReward', '取消未使用的加速激励', 'Cancel unused boost'],
  ['Stake', 'settleFees', '结算质押手续费', 'Settle staking fees'],
  [
    'GroupActionExecutor',
    'prepareGeneratedGroupActionRewardStats',
    '准备链群服务来源统计',
    'Prepare group contributions',
  ],
  ['Phase', 'sync', '同步阶段观测', 'Sync the current phase'],
  [
    'GroupActionExecutor',
    'cancelProposalReward',
    '取消链群行动激励',
    'Cancel group action rewards',
  ],
  ['GroupServiceExecutor', 'cancelProposalReward', '取消链群服务激励', 'Cancel service rewards'],
  ['LpExecutor', 'cancelProposalReward', '取消 LP 行动激励', 'Cancel LP rewards'],
] as const;
const fields: Record<string, string> = {
  tokenAddress: '代币地址',
  round: '轮次',
  proposalId: '提案编号',
  actionId: '行动编号',
  providerId: '提供者编号',
  groupId: '链群编号',
  maxActions: '最多处理行动数',
};
function Form({ ctx, index }: { ctx: FeatureProps; index: number }) {
  const [target, method] = commands[index];
  const zh = ctx.lang === 'zh';
  const [values, setValues] = useState<Record<string, string>>({ tokenAddress: ctx.token });
  const abi = abis[target] as Abi;
  const fn = abi.find((f): f is AbiFunction => f.type === 'function' && f.name === method)!;
  const command = useCommand(ctx);
  const args = fn.inputs.map((input) => {
    const v = values[input.name!] ?? '';
    if (input.type === 'address')
      return isAddress(v) && !isAddressEqual(v, zeroAddress) ? getAddress(v) : undefined;
    if (/^\d{1,78}$/.test(v) && BigInt(v) <= maxUint256) return BigInt(v);
  });
  const address = ctx.addresses[target];
  return (
    <form
      className="card community-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (args.every((v) => v !== undefined)) void command.submit({ address, abi, method, args });
      }}
    >
      <b>
        {target}.<wbr />
        {method}
      </b>
      <AddressCopy lang={ctx.lang} value={address} />
      {fn.inputs.map(({ name, type }) => {
        const input = {
          disabled: command.pending,
          autoComplete: 'off',
          'data-testid': 'maintain-' + name,
          value: values[name!] ?? '',
        };
        function update(value: string) {
          setValues({ ...values, [name!]: value.trim() });
          command.reset();
        }
        return (
          <label key={name}>
            {zh ? fields[name!] + ' · ' : ''}
            {name} ({type})
            {type === 'address' ? (
              <textarea
                {...input}
                rows={2}
                className="encoded-value"
                spellCheck={false}
                autoCapitalize="none"
                onChange={(e) => update(e.target.value)}
              />
            ) : (
              <input {...input} inputMode="numeric" onChange={(e) => update(e.target.value)} />
            )}
          </label>
        );
      })}
      {command.feedback}
      <button
        className="cta"
        data-testid="maintain-send"
        disabled={command.pending || args.includes(undefined)}
      >
        {command.label(zh ? '发起交易' : 'Send transaction')}
      </button>
    </form>
  );
}
export default function Maintain(ctx: FeatureProps) {
  const [selected, setSelected] = useState<number>();
  return (
    <div className="community-flow">
      {selected === undefined ? (
        <div className="card">
          {commands.map(([name, fn, zh, en], i) => (
            <button
              className="sheet-row"
              data-testid={'maintain-' + name + '-' + fn}
              key={i}
              onClick={() => setSelected(i)}
            >
              <span>{ctx.lang === 'zh' ? zh : en}</span>
              <small>
                {name}.<wbr />
                {fn}
              </small>
            </button>
          ))}
        </div>
      ) : (
        <>
          <button className="link" onClick={() => setSelected(undefined)}>
            ‹ {ctx.lang === 'zh' ? '全部操作' : 'All operations'}
          </button>
          <h2>{commands[selected][ctx.lang === 'zh' ? 2 : 3]}</h2>
          <Form key={selected} ctx={ctx} index={selected} />
        </>
      )}
    </div>
  );
}
