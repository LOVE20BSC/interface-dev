# 当前状态与入口

> 本页只维护当前实现、主要未完成项和权威文档入口。历史交付记录、日期化验收报告与个人工作日志不在此维护。源码版本以 `git rev-parse HEAD` 核对，部署数据来源见 `src/config/abis/manifest.json`。

## 项目定位

本仓维护 LOVE20BSC 协议的纯静态、移动优先前端。页面直接读取 RPC，交易由注入式钱包签名。dev 变体连接本地 Anvil，chain ID 为 31337。

## 当前实现

- `/submit/new` 支持回调提案，以及 LP 行动、链群行动和链群服务的结构化创建表单。LP 为两个静态字段（64 字节）；链群行动含 `minJoinAmount` 等 9 个字段，与链群服务一样按单个动态 tuple 编码。链群服务表单显示两层 Provider 激励百分比，默认值均为 `0`。第二层非零时，第一层必须非零；末尾为 `0` 的层会省略。
- `/vote/:id` 支持向回调提案投票，投票数据按执行器能力填写。LP 行动和链群服务不接受投票附件，链群行动支持结构化验证人编号。
- LP 与链群服务表单的真实写链、合约读回、单测和浏览器回归覆盖见 [治理三线验收](product/three-line/gov-core.md#3-前端线) 与 [ADR-0016](adr/0016-executor-payload-adapters.md)。
- 行动参与、验证和链群专页仍为占位页。test/prod 地址簿仍为零地址占位值，尚未配置部署数据。
- 2026-12-19 已按 core `9bd2bb1` / action `6663093` / group-chat `31a20ba` 刷新 ABI 清单（Launch 增加 `distributorByTokenAddress`，GroupActionExecutor 增加 `isJoined`）；地址簿与 airdrop 快照不变，2026-12-17 已同步的 payload 与术语（提案激励「取消」、Stake `boostPower`、空投绝对起始可领取轮）保持有效。

## 未完成项

- 行动参与与验证页面仍未实现。
- test/prod 地址簿需在目标网络部署后同步。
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
| Core、Action 与链群合约开发规格 | [Core](https://github.com/LOVE20BSC/core/tree/main/docs/specs)、[Action](https://github.com/LOVE20BSC/action/tree/main/docs/specs)、[Group Chat](https://github.com/LOVE20BSC/group-chat/tree/main/docs/specs) |

## 验收记录策略

Playwright 断言和可重复运行的合约验证脚本是回归证据。测试运行时生成的 PNG 存放在本地忽略目录 `docs/product/screenshots/`，不作为 Git 交付物。历史截图、已闭环的日期化 QA / 走查报告、交付快照和 worklog 不在本仓维护。
