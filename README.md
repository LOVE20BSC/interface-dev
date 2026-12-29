# LOVE20 移动客户端

浏览器直接调用链上合约。Vite 生成可放在任意子目录的静态文件，使用 Hash 路由。每位维护者都可以从自己的源码和部署清单构建、托管、接入钱包及 RPC。

客户端提供简体中文和英文，以及五套主题。首次打开进入「我的」。本机场景默认选择合伙人 #4，右上角可切换成员 NFT、社区和钱包。公链版本由用户选择自己的钱包和成员身份。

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
| #4 合伙人 | 从「待处理」进入所属链群，核对行动 #1 的分成，展开两项服务复算，分别铸造 |
| #1 链群主 | 在当前验证轮维护合伙名单，按 NFT 编号或完整名称选人，回查往期比例 |
| #2 行动者 | 查看体验代币参与的 100 枚和自有代币参与的 80 枚 |
| #3 体验代币提供者 | 在合伙人视角查看一笔已铸造和一笔待铸造的服务激励 |
| #5 治理者 | 查看各提案本轮投票与指定的公共验证者 |
| #6 公共验证者 | 对照治理资格、投票结果和个人参与情况 |

场景由真实本地交易生成，角色仅用于快速选择账户和 NFT。数据、权限、金额和交易结果从合约读取。群聊、行动和治理目前支持浏览和展开详情。合伙分账支持群主设置和合伙人铸造。合约返回的名称、提案原文与群聊消息保留原语言。[合伙分账核验](docs/product/three-line/partner.md)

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
| `packages/protocol` | 不依赖浏览器的整数分成计算、精度与比例检查 |
| `packages/chain` | 绑定检查、区块快照、社区、钱包、预演、广播和回执 |
| `tooling/catalog.mjs` 和 `networks` | 选取目标网络，锁定部署清单及 ABI，导入场景的公开字段 |
| `e2e` | 用真实节点核对角色、合伙交易、阶段变化，使用模拟注入钱包测试拒签与账户变化 |

每个业务模块按所选部署、社区、成员和区块查询。新增执行器或分发器时，先把 ABI 和实例纳入目标清单，再提供其业务读取、参数编码、操作资格和回执复核。未识别的行动按普通提案展示。合伙模块的交易准备与回执复核见 [transactions.ts](apps/web/partner/transactions.ts)，通用发送路径见 [wallet.ts](packages/chain/wallet.ts)。

```sh
pnpm check
pnpm build
pnpm exec playwright install chromium
pnpm e2e
```

`check` 包含清单、格式、ESLint、TypeScript 和单元测试。`e2e` 在 5191 启动前端，串行访问独立链。请使用已写入六个角色与群聊的初始场景。手动铸造或推进阶段后，可在另一个空闲端口新建场景并同步。写入用例执行前创建快照，结束后恢复状态和出块模式。

## 构建与发布

`pnpm build` 默认选择 `dev`，产物在 `dist/`。在本机可用 `pnpm preview` 查看。工作流根据完整仓名选目标，推送 `main` 后运行检查和构建，再将静态文件交给 Pages。请将仓库的 Pages 来源设为 GitHub Actions。其他仓库通过仓库变量 `LOVE20_TARGET` 明确选择目标。[Pages 工作流](.github/workflows/deploy.yml)

| 仓库 | 构建目标 | 输入 |
| --- | --- | --- |
| LOVE20BSC/interface-dev | dev | `networks/dev/` 的清单、锁和场景，`networks/abis/` 的开发 ABI |
| LOVE20BSC/interface-test | test | `networks/test/` 的清单、锁和 `abis/` |
| LOVE20BSC/interface | prod | `networks/prod/` 的清单、锁和 `abis/` |

同一代码版本按开发、公测、正式的顺序单向晋级。各仓自行构建。当前已提供开发部署。公测和正式需各自准备 `manifest.json`、`lock.json`、`abis/*.json`，分别用 `LOVE20_TARGET=test pnpm build`、`LOVE20_TARGET=prod pnpm build` 核对。公开清单提供网络名、链 ID、合约与库地址、部署区块、ABI 摘要和公开的 HTTPS RPC。部署锁记录 `profile` 与原始清单文件的 `manifestSha256`。缺任何必需文件或摘要不符时终止构建。公链产物剔除测试角色和出块控制。开发版 Pages 指向浏览者本机节点，本地调试入口请用本机开发站。
