# LOVE20 移动客户端

浏览器直接调用链上合约。Vite 生成可放在任意子目录的静态文件，使用 Hash 路由。每位维护者都可以从自己的源码和部署清单构建、托管、接入钱包及 RPC。

客户端提供简体中文、英文和五套主题。首次打开进入「我的」。本机场景默认选择行动者 #2，右上角可切换社区、钱包和当前身份 NFT。公链版本由用户选择自己的钱包和成员身份。

## 运行

需要 Node.js 22.12+ 和 pnpm 11.5.1。持续集成使用 Node.js 24。已具备匹配节点时，客户端只需要本仓的公开清单和依赖。

```sh
pnpm install --frozen-lockfile
pnpm dev --port 5190 --strictPort
```

默认 RPC 为 `http://127.0.0.1:8571`。浏览器从本机读取。工作站可用 [我的](http://127.0.0.1:5190/#/mine)、[合伙分账](http://127.0.0.1:5190/#/partner)、[阶段控制](http://127.0.0.1:5190/#/phase) 和 [语言与主题](http://127.0.0.1:5190/#/appearance) 直接进入各页。区块高度、节点、部署摘要、合约地址和最近交易从「应用 → 社区与数据」查看。

### 在独立端口准备六种身份

在同一父目录下准备 `anvil` 及其使用的 `core`、`action`、`group-chat`、`libs`、`dex`、`periphery`、`tools` 仓。Anvil 复用这些仓的合约源码、Core 部署逻辑与 DEX 构建产物，按依赖顺序在同一条链部署，再统一输出地址、ABI 和参数。准备好 Foundry、Python 3、子模块和 DEX 产物后，在 `anvil` 仓运行。详见 [Anvil 的准备与部署](https://github.com/LOVE20BSC/anvil#readme)。

```sh
make bootstrap PORT=8571
make scenarios scenarios-chat PORT=8571
make scenarios-check PORT=8571
```

`bootstrap` 适用于空闲端口。已有部署及场景时，可直接执行最后一行核对。若要在新克隆中复现固定版本，先执行 `make pin`，第一行使用 `make bootstrap PINNED=1 PORT=8571`。该模式以 `anvil/siblings.lock` 选择七个来源仓的提交。

在本仓同步新部署，然后启动或重启开发服务。使用其他隔离端口时，将导出路径和 `LOVE20_RPC` 一同替换。仅开发版可同步 Anvil。8545 留给开发者手动操作。

```sh
pnpm install --frozen-lockfile
pnpm sync:anvil -- ../anvil/.anvil/8571/export
pnpm dev --port 5190 --strictPort
```

### 试用路径

| 身份 | 可以验证的操作 |
| --- | --- |
| #2 行动者 | 从「我的」打开社群内容共创和新成员答疑，核对 100 枚体验代币和 80 枚自有代币。可追加、修改验证资料或取回本金 |
| #1 链群主 | 维护链群与群聊，按 NFT 编号或完整名称选合伙人，设置分成并回查历史比例 |
| #3 体验代币提供者 | 核对每名成员的额度与已用数量，查看历史贡献。在合伙分账中查看一笔已铸造和一笔待铸造的服务激励 |
| #4 合伙人 | 从「待处理」进入所属链群，核对行动 #1 的分成，展开两项服务复算，分别铸造 |
| #5 治理者 | 在「推举提案」阅读原文、创建或推举。在「批量投票」分配可用票数，逐项选择公共验证者，再查我的治理记录 |
| #6 公共验证者 | 从待验证进入当前轮，按群逐人输入或批量粘贴，提交后检查下一位待验成员。在公示页回查往期结果 |

角色快捷方式选择测试账户和 NFT。操作使用本机 Anvil 的真实交易，切换身份后可从另一方核对状态。合约返回的名称、提案原文与群聊消息保留原语言。当前场景的社区代币、原生币和封装币分别为 TestLOVE20、ETH 和 TestWETH。票数门槛取自本次部署。测试轮期短，参考 APY 年化结果会很大，页面设有显示上限。[合伙分账核验](docs/product/three-line/partner.md)

「应用」按类别列出全部入口。激励铸造先按类型查询当前可铸轮次，选择历史轮次可补铸。资产页区分钱包、治理质押、链群行动质押和行动参与。代币转账支持单笔与批量、钱包与成员 NFT。交易历史提供回执和实际入块的交易哈希。

### 控制阶段

「阶段控制」只在本机打开的开发版提供。需要从容填表时选择「有交易才出块」，交易正常入块，空闲时保持阶段。完全暂停后可挖一块，或点「下一阶段」直接停在下一阶段首块。继续操作时切回「有交易才出块」。定时出块可设置每块秒数。模拟校准会推进测试链并发送真实的 `Phase.sync()`，适合观察同步记录和下一阶段长度。

命令行在 `anvil` 仓执行。浏览器和命令行轮流控制同一台矿工。期间由当前测试独占该端口。

```sh
make phase PORT=8571
make phase-next PORT=8571
make phase-auto PORT=8571
make phase-speed PORT=8571 SECONDS_PER_BLOCK=3
make phase-sample PORT=8571 SECONDS_PER_BLOCK=2
make phase-auto PORT=8571
```

## 开发与检查

| 路径 | 职责 |
| --- | --- |
| `apps/web` | 移动端会话、主题、语言、地址及身份控件。业务查询、适配器和展示按页面目录组织 |
| `packages/protocol` | 提案与执行器、行动与验证、分成和激励、质押、兑换、转账等领域规则与整数运算 |
| `packages/chain` | 绑定检查、区块快照、社区、钱包、预演、广播和回执 |
| `tooling/catalog.mjs` 和 `networks` | 选取目标网络，锁定部署清单及 ABI，导入场景的公开字段 |
| `e2e` | Playwright 手机操作、独立计算与合约读取、事件与错误核对、按案例保留证据 |

每个业务模块按所选部署、社区、成员和区块查询。新增执行器或分发器时，先把 ABI 和实例纳入目标清单，再提供业务读取、参数编码、操作资格和回执复核。外部提案可以查阅原文和投票，按需传入回调数据。另一执行器共用 GroupJoin 时，客户端核对提案的执行器、参与代币和 GroupJoin 绑定，确认后开放通用参与和退出。合伙交易与回执复核见 [transactions.ts](apps/web/partner/transactions.ts)，通用发送路径见 [wallet.ts](packages/chain/wallet.ts)。

客户端把读取名单时的验证轮作为 `submitOriginScores` 的最后一个参数 `expectedRound`，评分和空群确认都绑定这一轮。签名前客户端重新检查当前验证轮、当选身份、群成员顺序、起始位置和下一块的截止条件。交易跨轮入块时，合约以 `RoundNotCurrent` 回滚，验证者需查看新一轮名单后重新提交。交易成功后，客户端核对回执中的轮次、成员数、群进度和链上得分。[评分交易实现](apps/web/verify/transactions.ts)

### 独立验收链

在 `anvil` 仓为自动化单独准备空闲的 8614 端口。保留 8571 给手动体验。部署与场景和本仓清单一致时，可直接复用已有的 8614 实例。

```sh
make bootstrap PORT=8614
make scenarios scenarios-chat PORT=8614
make scenarios-check PORT=8614
```

回到客户端仓。若使用不同部署，先通过 `pnpm sync:anvil -- ../anvil/.anvil/8614/export` 导入对应版本。其他独立端口可用 `LOVE20_RPC` 指定。

```sh
pnpm check
pnpm build
pnpm exec playwright install chromium
pnpm e2e
```

`check` 包含清单、格式、ESLint、TypeScript 和单元测试。`e2e` 在 5191 启动前端，串行访问 8614 的初始场景。写入用例执行前创建快照，结束后核对区块、状态根、交易池和出块模式。注入钱包用于模拟拒签、账户变化和替换交易等操作，交易、状态和回执由真实的本机节点提供。

每次运行在 `test-results/5191/<用例>/` 保存 `chain-and-ui.json` 和 `trace.zip`。再次运行同端口会刷新结果。可用 `pnpm exec playwright show-trace <trace.zip 路径>` 回放手机操作。调整 `E2E_PORT` 可为单独复查保留另一套输出。[证据采集与校验](e2e/evidence.ts)

| 核对项 | 如何定位 |
| --- | --- |
| 逻辑与数值 | 按 `source` 和 `line` 找到测试里的预期值、整数取整和前后差额断言 |
| 合约 | 用 `deploymentLock` 确定部署，按 `order` 对照浏览器的 `calls` 与独立客户端的 `references` |
| 事件与错误 | 从回执查看实际合约地址、交易哈希和日志。预演回退、拒签或只读路径核对错误、余额或未发生写入的事实 |
| 手机界面 | 对照 `routes` 和 trace 中的点击、输入、页面快照及结果，检查 `pageErrors` 和用例附件 |

## 构建与发布

`pnpm build` 默认选择 `dev`，产物在 `dist/`。在本机可用 `pnpm preview` 查看。工作流根据完整仓名选目标，推送 `main` 后运行检查和构建，再将静态文件交给 Pages。请将仓库的 Pages 来源设为 GitHub Actions。其他仓库通过仓库变量 `LOVE20_TARGET` 明确选择目标。[Pages 工作流](.github/workflows/deploy.yml)

| 仓库 | 构建目标 | 输入 |
| --- | --- | --- |
| LOVE20BSC/interface-dev | dev | `networks/dev/` 的清单、锁和场景，`networks/abis/` 的开发 ABI |
| LOVE20BSC/interface-test | test | `networks/test/` 的清单、锁和 `abis/` |
| LOVE20BSC/interface | prod | `networks/prod/` 的清单、锁和 `abis/` |

同一代码版本按开发、公测、正式的顺序单向晋级。各仓自行构建。当前已提供开发部署。公测和正式需各自准备 `manifest.json`、`lock.json`、`abis/*.json`，分别用 `LOVE20_TARGET=test pnpm build`、`LOVE20_TARGET=prod pnpm build` 核对。公开清单提供网络名、链 ID、合约与库地址、部署区块、ABI 摘要和公开的 HTTPS RPC。部署锁记录 `profile` 与原始清单文件的 `manifestSha256`。缺任何必需文件或摘要不符时终止构建。公链产物剔除测试角色和出块控制。开发版 Pages 指向浏览者本机节点，本地调试入口请用本机开发站。
