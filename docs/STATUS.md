# 当前状态与入口

> 本页只维护当前实现、主要未完成项和权威文档入口。当前源码版本可用 `git rev-parse HEAD` 核对。合约版本与本地部署数据的来源见 [ABI 清单](../src/config/abis/manifest.json)。

## 项目定位

本仓维护 LOVE20BSC 协议的纯静态、移动优先前端。页面直接读取 RPC，交易由注入式钱包签名。dev 变体连接本地 Anvil，chain ID 为 31337。

## 当前实现

- `/stake/liquid` 按当前池状态展示待结算的流动性凭证。社区费用由任意地址调用 `settleFees` 单独结算。
- 新建推举、历史推举和投票把页面读取的治理轮次写入交易。跨轮执行时，合约返回 `RoundNotCurrent`。即使切轮后表单关闭，页面仍会显示失败提示并提醒用户刷新后重试。
- 「我的投票」卡片预览最近参与的两轮。`/vote/records` 按身份实际投票的轮次倒序分页，每页 10 轮。读不到当前轮次时仍可查看和重试历史记录。
- `/submit/new` 支持创建回调提案。LP 行动、链群行动和链群服务都可以按字段填写创建参数。
- 链群服务默认以当前社区为行动社区，也可按符号选择 Launch 登记的其他社区。切换行动社区不改变提案在哪个社区创建。表单支持设置两层代币提供者激励比例。
- `/vote/:id` 支持向回调提案投票，投票数据按执行器能力填写。LP 行动和链群服务不接受投票附件，链群行动支持结构化验证人编号。
- 创建参数的编码规则见 [ADR-0016](adr/0016-executor-payload-adapters.md)。表单输入、链上写入和读回结果的核对方法见[治理三线验收](product/three-line/gov-core.md)。

## 未完成项

- 行动参与、验证和链群专页仍为占位页。
- test/prod 地址簿仍为零地址占位值，需在目标网络部署后同步。
- 发布到 `interface-test` 或生产环境前，需要按对应发布流程完成验收。

## 权威文档

| 内容 | 入口 |
| --- | --- |
| 人与 AI 的任务入口 | [AGENTS.md](../AGENTS.md) |
| 当前交互规格 | [m0-ux-spec.md](product/m0-ux-spec.md) |
| 术语与界面文案规范 | [UI-COPY-STANDARDS.md](../UI-COPY-STANDARDS.md) |
| 前端工程规范 | [frontend-standards.md](engineering/frontend-standards.md) |
| 当前架构取舍 | [ADR 目录](adr/) |
| 数值流程的理论、合约与前端验收 | [三线验收目录](product/three-line/) |
| 浏览器回归命令、链隔离和运行方式 | [e2e/README.md](../e2e/README.md) |
| Core、Action 与群聊合约开发规格 | [Core](https://love20bsc.github.io/core/specs/)、[Action](https://love20bsc.github.io/action/specs/)、[Group Chat](https://love20bsc.github.io/group-chat/specs/) |

## 验收记录策略

Playwright 断言和可重复运行的合约验证脚本是回归证据。测试运行时生成的 PNG 存放在本地忽略目录 `docs/product/screenshots/`，不作为 Git 交付物。历史截图、已闭环的日期化 QA / 走查报告、交付快照和 worklog 不在本仓维护。
