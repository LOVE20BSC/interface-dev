import { CircleHelp } from 'lucide-react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import type { FeatureProps } from '../feature';
import { Sheet } from '../ui/Shared';
import { copy } from './copy';

const zh = {
  type: [
    '组织成员参与和验证选链群行动，分配服务激励选链群服务，提供流动性选 LP 行动。普通提案默认只记录执行地址，需要合约回调时展开“高级选项”。',
    '核对类型、执行器和正文是否一致。例如要求成员提交资料的链群行动，应能看到参与门槛和验证规则。',
  ],
  title: [
    '用一句话写清对象和预期成果，例如“每周发布社区治理周报”。标题必填，最多 256 字节，中文通常每字占 3 字节。',
    '同名提案可能有不同规则。用编号确认原提案，再对照正文和执行参数。',
  ],
  details: [
    '写清谁来做、何时完成、提交什么、由谁验收。可附一条合格示例。正文最多 1,024 字节。',
    '试着按正文判断一次参与是否合格。核对正文承诺的资产、门槛和分配比例与下方参数是否一致。',
  ],
  address: [
    '填写负责执行普通提案的非零地址。自己负责可选“使用当前钱包”。普通模式不会调用执行器回调。',
    '向执行方核对完整地址，并确认谁会落实正文中的任务。',
  ],
  executor: [
    '选用内置行动时页面会匹配合约。外部执行器须填写当前网络中实现提案回调的合约地址。',
    '对照部署记录核对完整地址及合约用途。外部合约还要按其接口核验创建与推举数据。',
  ],
  creationData: [
    '这是随提案保存的创建参数。按执行器接口编码为 0x 开头的十六进制字节，最多 16,384 字节。无需参数时填 0x。',
    '再次推举沿用原参数。按对应合约接口解码，检查资产、金额和权限是否符合正文。',
  ],
  submitData: [
    '这是本次推举传给执行器的数据。按合约要求填写 0x 开头的十六进制，每两位表示一个字节。无需数据时填 0x。',
    '确认本轮和当前身份需要哪些数据。若包含轮次或有效期，请按本轮重新生成。',
  ],
  pair: [
    '选择社区 LP 或填写交易对合约地址。参与者需要持有该交易对的 LP 代币。',
    '核对交易对的两种资产、工厂和完整地址。相同币种在不同交易所的 LP 可能不同。',
  ],
  asset: [
    '选择成员参与时使用的代币，或填写代币合约地址。按页面读出的精度填写最低参与量。',
    '核对完整地址和代币单位，估算达到最低参与量的成本。相同符号可能对应不同资产。',
  ],
  actionToken: [
    '选择服务所对应的行动社区，可选本社区代币或已发射的直属子币。',
    '核对目标代币地址，确认要服务的链群行动确实在该社区开展。',
  ],
  multiplier: [
    copy.zh.helpMultiplier,
    '治理权占比为 2% 时，填 1.5 得到 3% 的激励占比上限。核对低治理权参与者在此限制下能获得多少激励。',
  ],
  verifierRatio: [
    copy.zh.helpRatio,
    '填 20 表示每 100 份服务激励中，20 份用于公共验证者，80 份进入链群部分。结合验证工作量判断分配是否合理。',
  ],
  providers: [
    copy.zh.helpLayers,
    '每层都以同一份链群可分配预算为基数。例如预算 80，第 1 层填 10、第 2 层填 5，分别预留 8 和 4。核对行动能追溯到哪些上游。',
  ],
  maxRatio: [
    copy.zh.helpCap + copy.zh.zeroCap,
    '例如参与资产供应量 10 万，填 5，行动得票占 20%，则单人上限为 10 万 × 5% × 20% = 1,000。按预期得票估算上限能否达到最低参与量。',
  ],
  minAmount: [
    copy.zh.helpAmount,
    '例如最低 10，首次自有 6 和资助 4 无法合并达标。核对普通成员能否独立达到门槛。',
  ],
  activation: [
    copy.zh.helpActivation,
    '例如填 100，群主需要为该行动准备 100 枚社区代币。结合目标群主能承担的质押量判断有多少链群可以参与。',
  ],
  deposit: [
    copy.zh.helpDeposit,
    '例如每项质押 100，参选两项需准备 200 枚社区代币。结合处罚比例估算一次失职的损失。',
  ],
  punishment: [
    copy.zh.helpPunishment,
    '质押 100、填 30 时，每次失职销毁 10，三次共 30。核对实际质押额，质押为 0 时没有可扣的代币。',
  ],
  layers: [
    copy.zh.helpDepth,
    '例如甲介绍乙、乙介绍丙，从丙追溯第 1 层是乙，第 2 层是甲。核对服务提案分配激励的层数是否能覆盖。',
  ],
  fields: [
    '最多设置 16 项公开资料。每项名称必填且唯一，说明选填，两者各限 1,024 字节。',
    '逐项检查验证者能否依据这些公开资料判断任务完成情况，并确认只要求公开必要的信息。',
  ],
  field: [
    '写明参与者要提交的内容，例如“作品链接”。每项名称须唯一，最多 1,024 字节。',
    '检查每个名称是否对应一个明确的验收条件，避免多项重复收集同一资料。',
  ],
  description: [
    '可写明格式、期限和合格示例，例如“填写本轮发布、无需登录即可查看的作品链接”。最多 1,024 字节。',
    '检查不同验证者能否依据同一说明得出一致结论。',
  ],
  author: [
    '这是创建原提案的成员 NFT 编号。重新推举会保留原提案人。',
    '核对提案编号和提案人，确认选中的是计划支持的版本。',
  ],
  createdAt: [
    '合约首次记录该提案时的区块高度。再次推举仍沿用此记录。',
    '较早创建的提案可能沿用旧参数，请核对资产、执行器和门槛是否仍适用。',
  ],
  submitter: [
    '这是本轮将提案送入投票的成员 NFT 编号，可以与提案人不同。',
    '已有本轮推举人时，可直接进入投票。',
  ],
  minimum: [
    '推举线由社区总治理权和推举比例决定。创建并推举与推举已有提案都需要达到这条线。',
    '对照当前身份的治理权。每个身份每轮只能推举一次，社区每轮最多推举 200 项。',
  ],
  power: [
    '这里显示当前成员 NFT 在本社区的治理权。创建前确认选中了计划使用的身份。',
    '与推举线比较，并检查这个身份本轮是否已经推举过提案。',
  ],
};
const en: typeof zh = {
  type: [
    'Choose group action for participation and verification, group service for service rewards, or LP for liquidity. Standard proposals record an execution address by default. Expand Advanced options for contract callbacks.',
    'Match the type and contract to the task. A group action should specify entry and verification rules.',
  ],
  title: [
    'Name the deliverable, such as “Publish a weekly governance report”. A title is required, up to 256 bytes.',
    'Check the ID and parameters. Several proposals can share a title.',
  ],
  details: [
    'Describe who does what, the deadline, evidence and acceptance criteria in up to 1,024 bytes.',
    'Try applying the criteria to a sample submission. Compare the promised assets, thresholds and shares with the parameters.',
  ],
  address: [
    'Enter the responsible party’s nonzero address. Choose your wallet if you will execute the task. Standard proposals skip contract callbacks by default.',
    'Confirm the full address with the party carrying out the work.',
  ],
  executor: [
    'Templates select the contract automatically. For an external executor, enter a contract on this network that implements proposal callbacks.',
    'Match the full address to the deployment and check both payloads against its interface.',
  ],
  creationData: [
    'The proposal stores these creation parameters. Encode them according to the contract as 0x-prefixed hex, up to 16,384 bytes. Use 0x for empty data.',
    'Future nominations reuse these bytes. Decode them with the executor interface and check assets, amounts and permissions.',
  ],
  submitData: [
    'This payload goes to the executor for this nomination. Use 0x followed by two hex digits per byte, or 0x for empty data.',
    'Check the required identity, round and expiry. Generate fresh data if it is round-specific.',
  ],
  pair: [
    'Select a community LP or enter a pair contract. Members need LP tokens for that pair.',
    'Check both assets, the factory and the pair address. Different exchanges can list the same assets.',
  ],
  asset: [
    'Choose the participation token or enter its contract. Use the displayed precision for the minimum.',
    'Check the address and cost of meeting the minimum. Token symbols can repeat.',
  ],
  actionToken: [
    'Choose the community whose actions receive service. Select this community or a launched direct child.',
    'Check the token address and confirm the intended groups operate there.',
  ],
  multiplier: [
    copy.en.helpMultiplier,
    'At 2% governance share, entering 1.5 caps the reward share at 3%. Estimate the impact on members with little governance power.',
  ],
  verifierRatio: [
    copy.en.helpRatio,
    'Entering 20 allocates 20 of every 100 units to verifiers and 80 to groups. Compare the split with verifier workload.',
  ],
  providers: [
    copy.en.helpLayers,
    'All layers use the same distributable group budget. With 80 units, entries of 10 and 5 reserve 8 and 4 units. Check the action’s tracing depth.',
  ],
  maxRatio: [
    copy.en.helpCap + ' ' + copy.en.zeroCap,
    'With 100,000 tokens, a setting of 5 and a 20% vote share, the cap is 100,000 × 5% × 20% = 1,000. Check it covers the minimum.',
  ],
  minAmount: [
    copy.en.helpAmount,
    'With a minimum of 10, an initial 6 personal and 4 sponsored tokens cannot be combined to qualify. Check affordability.',
  ],
  activation: [
    copy.en.helpActivation,
    'Entering 100 requires each owner to prepare 100 community tokens for this action. Estimate how many groups can afford it.',
  ],
  deposit: [
    copy.en.helpDeposit,
    'At 100 per action, two candidacies require 200 community tokens. Use the penalty rate to estimate the loss per missed duty.',
  ],
  punishment: [
    copy.en.helpPunishment,
    'With 100 staked and a setting of 30, each miss burns 10, up to 30 in total. A zero stake leaves nothing to burn.',
  ],
  layers: [
    copy.en.helpDepth,
    'If A introduced B and B introduced C, tracing from C reaches B first and A second. Compare the depth with funded service layers.',
  ],
  fields: [
    'Set up to 16 public fields. Each requires a unique name and can have a description, up to 1,024 bytes each.',
    'Check that the public evidence is sufficient for verification and only necessary information is requested.',
  ],
  field: [
    'Name the evidence, such as “Published work URL”. Each name must be unique and fit in 1,024 bytes.',
    'Check that each field serves a distinct verification criterion.',
  ],
  description: [
    'Optionally specify the format and deadline, such as “A public URL published this round”. Limit each description to 1,024 bytes.',
    'Check whether different verifiers could reach the same conclusion from the instructions.',
  ],
  author: [
    'The member NFT ID that created the proposal stays with it across rounds.',
    'Check the author and ID to identify the intended version.',
  ],
  createdAt: [
    'This block records the original creation, even after later nominations.',
    'Check that the original assets, executor and thresholds still apply.',
  ],
  submitter: [
    'The member NFT that nominated the proposal this round may differ from the author.',
    'Once nominated, the proposal is available for voting.',
  ],
  minimum: [
    'The community’s total governance power and nomination ratio determine this threshold for both new and existing proposals.',
    'Compare your power with the threshold. Each identity can nominate once per round, with 200 nominations per community.',
  ],
  power: [
    'This is the selected member NFT’s governance power in this community. Confirm your identity before creating.',
    'Compare it with the threshold and check whether this identity has already nominated this round.',
  ],
};
export type Topic = keyof typeof zh;
interface HelpProps {
  lang: FeatureProps['lang'];
  topic: Topic;
  label?: string;
}
function helpTitle({ lang, topic, label }: HelpProps) {
  return label ?? (topic === 'creationData' || topic === 'submitData' ? topic : copy[lang][topic]);
}
export function FieldLabel({ id, ...props }: HelpProps & { id: string }) {
  return (
    <div className="gov-label">
      <label htmlFor={id}>{helpTitle(props)}</label>
      <Help {...props} />
    </div>
  );
}
export function Help({ lang, topic, label }: HelpProps) {
  const [open, setOpen] = useState(false);
  const title = helpTitle({ lang, topic, label });
  const [guide, review] = (lang === 'zh' ? zh : en)[topic];
  return (
    <>
      <button
        type="button"
        className="gov-help"
        aria-label={title + ' ?'}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <CircleHelp size={17} />
      </button>
      {open &&
        createPortal(
          <Sheet lang={lang} title={title} close={() => setOpen(false)}>
            <div className="proposal-guide">
              <p>{guide}</p>
              <h3>{lang === 'zh' ? '推举前核对' : 'Before nominating'}</h3>
              <p>{review}</p>
            </div>
          </Sheet>,
          document.body,
        )}
    </>
  );
}
