# ADR-0016 · 已知执行器 = 一个插件：结构化载荷放在 `entities`，`domain` 只留口径

- 状态：Accepted
- 日期：2026-12-06
- 修订：2026-12-06 二轮 —— owner 要求把 LP 行动 / 链群行动 / 链群服务三个执行器一起支持，并按「一个执行器就是一个插件」组织代码（每一块能力都挂在对应页面上）。适配器从 `features/governance-submit/lib` 上移到 `entities/proposal-executor/lib`，能力从「只有创建数据」扩成「创建数据 + 投票附件」，字段类型加上两个清单类型。
- 关联：[ADR-0002](0002-three-environment-injection.md)（环境注入）、[ADR-0004](0004-anvil-local-chain.md)（anvil 地址簿）、
  [frontend-standards §2.3](../engineering/frontend-standards.md)（落层判据）、[§3.4](../engineering/frontend-standards.md)（`domain` 纯 TS）、
  [m0-ux-spec §3.15](../../product/m0-ux-spec.md)（治理四页）

## Context

治理页先用「通用 calldata」：`/submit/new` 的创建数据 / 推举数据、`/vote/:id` 的投票数据都由用户直接填 `0x…`。
`domain/executor-payload.ts` 里有 `ExecutorPayloadAdapter { id, fields, matches, encode }`、`PayloadDraft` 与唯一出口
`resolvePayload(draft, adapters)`，注册表当时是空数组。

现在要接三个已知执行器，而且**载荷结构差别很大**：

| 执行器 | 创建载荷 | 投票附件 |
| --- | --- | --- |
| `LpExecutor` | `(address, uint256, uint256)`，固定 96 字节 | **不接受**：非空 `voteData` 回滚 `UnexpectedVoteData`（`LpExecutor.sol:147`） |
| `GroupActionExecutor` | `(address, uint256 ×6, string[], string[])`，7 个标量 + 两个清单（`IGroupActionExecutor.sol:12-22`） | **可选** 32 字节验证人编号（`GroupActionVerify.sol:504-520`） |
| `GroupServiceExecutor` | `(address, uint256, uint256, uint256[])`，至少 192 字节（`IGroupServiceExecutor.sol:15-20`） | **不接受**（`GroupServiceExecutor.sol:637-651`） |

两个硬约束决定了代码放哪：

1. `domain` 是纯 TS（G3：ESLint + 架构测试双查），**不能 import viem**，而真实 ABI 编码只能来自 viem；
2. `features` 之间不能互引（硬规则 7）——创建数据在 `governance-submit`，投票附件在 `governance-vote`，
   两者共用同一份「这个执行器是什么」，所以这份知识必须待在 **`entities`**（可以同时被两个 feature import）。

另一条边界：中文只允许出现在 `copy.ts` / `copy-pages.ts`（硬规则 3，架构测试强制）。插件不能自带中文，
否则门禁直接红。文案只能按「插件 id + 字段名」放进 `copy-pages.ts`。

## Decision

**一个执行器 = 一个插件模块；插件只声明能力，注册表把它绑到本构建的地址簿；页面按能力渲染。**

```
src/domain/executor-payload.ts                 ← 纯口径：字段类型、字段级校验、resolvePayload 唯一出口
src/entities/proposal-executor/lib/
  plugin.ts                                    ← 插件类型：creation / vote / addressKey / id
  encode.ts                                    ← 唯一编码器（viem），字段声明 → calldata
  issue-copy.ts                                ← 判定码 → 中文（读 copy-pages，两个页面共用）
  registry.ts                                  ← 插件 × 地址簿 → 绑定；EXECUTOR_PAYLOAD_ADAPTERS / findProposalExecutor
  plugins/lp-executor.ts
  plugins/group-action-executor.ts
  plugins/group-service-executor.ts
src/shared/ui/executor-payload-field.tsx       ← 一个字段的渲染（按 kind 选单行 / 多行）
src/features/governance-submit/ui/creation-payload-fields.tsx   ← 创建数据字段组（按插件 fields 渲染）
src/features/governance-vote/ui/vote-detail-panel.tsx           ← 按 vote 能力三档渲染
```

插件的形状（`plugin.ts`）：

```ts
interface ProposalExecutorPlugin {
  id: string;                         // 草稿 adapterId、copy 的键、单测/e2e 锚点
  addressKey: ProposalExecutorAddressKey; // 地址簿槽位
  creation: PayloadFieldSpec;         // 创建数据：fields + 跨字段规则
  vote:
    | { kind: 'none' }                              // 不接受附件 → 页面收起填写框
    | { kind: 'fields'; spec: PayloadFieldSpec };   // 可选结构化附件 → 留空 = 不带数据
}
```

要点：

- **页面不认识执行器**：`/submit/new` 只问注册表「这个地址有插件吗」，有就按 `plugin.creation.fields` 渲染、
  按 `plugin.id` 取文案；`/vote/:id` 只问 `vote.kind`。加执行器不改页面。
- **地址不写死**：`createProposalExecutorBindings(addresses)` 接收地址表（生产由 `configuredAddress` 喂），
  没配置的执行器**直接不注册**，页面自动回落通用十六进制。
- **只有一处编码**：`encodeExecutorPayload(spec, values)`，字段声明推 ABI 类型，参数顺序 = 声明顺序。
- **判定分层**：`domain` 判「填得进去 / 编得出来」（地址格式、整数范围、清单元素、可选空值）；
  **语义约束留给合约**（比例上限、层数 / 条数上限、地址有没有代码、pair 是否 factory 注册），
  错误目录已有中文文案。唯一前端先拦的跨字段规则是「两个清单条数一致」——那是载荷结构，不是业务比例。
- **文案按 id 集中**：`copy.gov.executorPayload.{fields, voteFields, issues, voteNoneNote}`，
  键是插件 id + 字段名。插件本身零中文，门禁不破。

被否掉的方案：

- **domain 暴露注册函数、由 `app/bootstrap` 注入**：引入模块初始化顺序这一隐式状态，漏注入会静默退回
  通用输入且没有报错；单测要复现启动序列；`app` 层还会被迫知道执行器字段（违反硬规则 7 的意图）。
- **domain 只给「字段 + 描述符」，编码放到页面**：一条规则拆两层，校验与编码容易不同步；
  投票页还要再抄一遍编码。
- **每个插件自带 React 组件**：中文会被 CJK 门禁挡住，且同一份字段渲染写三遍；
  插件只描述数据，UI 用一份通用渲染器。

- **插件声明「哪些回调要数据」**：`creation`（字段）、`submit`（`ignored` / `raw`）、`vote`（`none` / 字段）。
  三个执行器的 `onProposalSubmitted` 都是 `ExecutorBase` 的空实现，所以 `submit: 'ignored'`：
  页面不渲染「推举数据」，提交固定 `0x`。将来某个执行器真的读它，只改插件声明，页面不用动。
- **深链 `?executor=0x…`**：`/submit/new` 接受执行地址；命中插件就渲染对应表单，普通地址预填到手动输入，
  非法值忽略。参数只影响填写，校验 / 编码 / 回调地址检查一条不变。

- **人话单位输入**（owner 2026-12-06）：`percent` / `percent[]` / `multiplier` / `token-amount` 四种字段类型，
  界面按 `%` / `倍` / 代币个数填，编码时才乘到 1e18 / 1e16 / 10^decimals；`token` 字段是从
  「当前社区代币 + 直接子币」里选（合约只接受这两种）。换算口径写进
  [前端规范 §4.10](../engineering/frontend-standards.md)。
- **示例按千分位写、输入认千分位**（owner 2026-12-07，[前端规范 §4.5.2](../engineering/frontend-standards.md)）：
  长数字的示例统一写 `100,000` 这种千分位形式，解析时先去掉半角 / 全角逗号再换算
  （`domain/executor-payload#stripGroupingSeparators`）——示例能被照抄，才不是在教用户报错。
  清单字段（`uint256[]` / `percent[]`）的逗号是列表分隔符，不受这条影响（各自内部不再分组）。
- **成对字段**：`pairedWith` 声明「这两列是同一件事的两面」（验证项名称 / 说明），
  UI 合成一行一项、可点加号继续加，编码仍是两个 `string[]`，跨字段条数校验不变。
- **原始数据只读**：命中已知执行器后创建数据只能由字段生成；「原始数据」页是只读的编码结果
  （不渲染成可编辑输入框），避免用户手填出与字段不一致的载荷。

## Consequences

- 接新执行器 = ① `plugins/<name>.ts` ② 加进 `PROPOSAL_EXECUTOR_PLUGINS` ③ `copy-pages.ts` 补该 id 的字段文案
  ④ 地址簿加槽位并 `pnpm sync:anvil`。页面、编码器、判定都不用动。
- `LpExecutor` / `GroupServiceExecutor` 的投票页不再出现「投票数据」输入框——它们以前会给出一个
  **必然回滚**的入口（`UnexpectedVoteData`），本轮按插件能力收起来并写明原因；不认识的执行器仍是通用十六进制。
- `GroupActionExecutor` 的投票页多一个可选的「投票给哪个验证人」：留空 = 普通投票，
  填了 = 32 字节 `verifierId`（合约要求该申请本轮正在收集票，否则 `NoActiveApplication`）。
- 字段类型新增 `uint256[]`（逗号/空白分隔）与 `string[]`（一行一条），是否允许留空写在字段的 `optional` 上。
  哪些能空由合约决定：链群行动的两个验证项清单元许 0 条（`GroupActionManager.sol:347` 只要求条数相等与上限），
  而链群服务的比例数组**不许为空**——`(address,uint256,uint256,uint256[])` 的结构头 128 字节 + 空数组 32 字节
  = 160 字节，低于 `CREATION_DATA_MIN_BYTES = 192`（`GroupServiceExecutor.sol:29,603`），至少要有 1 层。
- ABI 走同一条生成链：`scripts/lib/anvil-export.mjs` 的 `ABI_MODULES` 加三项，
  `pnpm sync:anvil` 生成 `src/config/abis/{lp,group-action,group-service}-executor.ts`。
  **页面不 import 整份 ABI**（编码不需要它，塞进懒加载 chunk 只换来用不上的字节），
  它由单测消费——核对三个 `onProposalCreated(address,uint256,bytes)` 与 `MAX_PROVIDER_LAYERS` 等读取口确实存在。
- **地址不用手填**：`/submit/new` 的「提案执行地址」是选择器 + 手动填写（`gov-submit-executor-picker`）。
  选项来自注册表里**本构建部署了**的插件（名字用 `copy.gov.executorPayload.executorNames`，不出现「执行器」这种内部词），
  选中即带上地址、自动切「回调」、按插件字段渲染；「手动填写地址」保留原输入框，手填命中也照样结构化。
  这没有引入新事实来源：真正参与校验 / 编码的仍然是 `draft.executor`，选择器只是帮用户填它。
- **已知执行器锁死回调**：地址命中插件时「提案类型」整块不渲染，`executorMode` 归一成 `Callback`
  （页面里只有一个 `effectiveDraft` 做这件事，校验 / 编码 / 提交都读它）。理由不是合约限制
  （`Submit` 两个模式都收），而是**这三个合约的存在意义就是接收回调**：选「不回调」后
  `onProposalCreated` 永远不会被调用，行动根本不会创建，用户只会得到一条「什么都没发生」的提案。
- **回调地址前置检查**：`/submit/new` 选「回调」后对填完整的地址做一次 `eth_getCode`，
  没有代码就红字 + 禁用主按钮。这一关和合约完全一致（`Submit.sol:296-299` 的
  `CallbackExecutorNotContract`），不引入新的业务规则；「接口是否真的实现」不在此列，
  因为 `onProposalCreated` 是 `onlySubmit` 且没有 ERC-165 / 能力位，前端确证不了。
- 已知边界（如实记录）：
  - 推举数据（`submitData`）仍不结构化：三个执行器的 `ExecutorBase.onProposalSubmitted` 都是空实现。
  - 结构化表单只判格式；比例 / 条数 / 层数的上限与合约语义由回滚 + 错误目录兜底，
    所以「字段看着合法、合约拒绝」是可能的，页面不预览这些语义。
  - 投票附件目前只有 `GroupActionExecutor` 一例（单个 `uint256`）；出现多字段 / 数组的投票载荷时，
    沿用同一个 `PayloadFieldSpec` 即可，不需要新机制。
