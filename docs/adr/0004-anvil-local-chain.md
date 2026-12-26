# 0004 本地链（Anvil）的可复现部署与集成夹具

- **Status**: Accepted
- **Date**: 2026-11-11

## Context

前端需要可复现的合约状态来验证身份、空投铸造、兑换和治理操作。曾经在已使用的链上重复部署，导致地址簿随部署者 nonce 改变。由 `anvil` 负责从全新链生成可核对的地址、ABI 和夹具，前端消费同一次部署的导出。[Anvil 操作说明](https://github.com/LOVE20BSC/anvil/blob/main/README.md)

## Decision

### 1. 仓库边界

Anvil 只读使用兄弟仓的合约源码和 `dex/build` 发布产物，负责本地链编排。协议行为的变更在所属合约仓完成。[外部输入](https://github.com/LOVE20BSC/anvil/blob/main/README.md#8-外部输入与本仓库的边界)

### 2. 从全新链部署

在空闲的独立端口运行 `make bootstrap PORT=8566`。部署前核对区块和部署者 nonce 均为 0，且 Multicall3 尚未部署。导出时再次核对广播记录中的 nonce 顺序。地址由实际部署产生，禁止手改地址或 nonce 来匹配旧地址簿。

部署及写入夹具时自动挖矿，导出后独立验证合约代码和绑定，再切换到定时出块。验证记录位于所选导出目录的 `VERIFIED.md`，供当次运行排查。

### 3. 初始数据

测试账户通过真实交易完成空投铸造、铸造 MemberNFT 和流动性质押。保留部分未铸造空投的账户，供页面验证不同状态。账户、金额与阶段以所选部署的夹具和链上值为准。

### 4. 空投分发

Core 先部署 Phase，再部署 AirdropDistributor，随后由 Launch 创建首币。首币在分发器构造期配置。使用该分发器发射子币时必须选择 `Callback` 并传入 Merkle Root 和起始轮，由 Launch 触发配置。[Core 空投规格](https://github.com/LOVE20BSC/core/blob/main/docs/specs/09-airdrop-distributor.md)

### 5. 端口隔离

8545 由开发者人工使用，禁止自动化在该端口启动、重建、停止、清理或回滚链。默认 `pnpm e2e` 管理 8555。独立联调使用其他空闲端口，运行文件和导出位于 `anvil/.anvil/<port>/`。显式设置 `E2E_ANVIL_RPC` 时由调用方准备对应的链。[E2E 运行说明](../../e2e/README.md)

### 6. Export 契约与单向同步

从同一导出目录的 `deployments/anvil31337_dev.json`、`abis/` 和快照同步。部署记录提供地址、区块和来源版本，前端清单记录 ABI 来源与校验值。文档中的示例地址仅用于说明。

- `pnpm sync:anvil` 默认读取 `../anvil/export`。独立链在同步和检查时均显式指定同一个 `ANVIL_EXPORT_DIR`，例如 `../anvil/.anvil/8566/export`。导出 JSON 的 `rpcUrl` 保留配置中的规范值，测试端点另由 `E2E_ANVIL_RPC` 指定。
- 本地草稿可用 `pnpm abis:check --allow-working-tree`，正式验收使用已提交源码的导出和 `pnpm abis:check`。导出目录缺失时检查会跳过生成物比对，验收时确认比对确已执行。[前端同步说明](../../README.md#配置与合约同步) · [跨仓联调示例](https://github.com/LOVE20BSC/matt-gov/blob/main/README.md#前端页面缺少函数时)

### 7. 阶段时长

治理轮与 Phase 编号相同。初始每阶段 120 块、每秒出一块时约两分钟。阶段按区块推进，校准可改变后续阶段长度。[Phase 规格](https://github.com/LOVE20BSC/core/blob/main/docs/specs/03-phase.md)

## Consequences

本地验收可以复现同一组初始状态。源码、参数或部署顺序变化时，需重新核对部署和前端生成物。浏览器可能阻止 HTTPS 页面访问回环 RPC，本地交互验收用能访问所选隔离链的本地服务。公开网络使用对应网络的部署记录。[环境与发布](0002-three-environment-injection.md)
