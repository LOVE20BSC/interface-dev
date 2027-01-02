# LOVE20 移动客户端

浏览器通过 RPC 直接读写合约。客户端支持简体中文、英文和五套主题。Vite 生成静态文件，使用 Hash 路由，可部署在任意子目录。

## 运行

需要 Node.js 22.12+ 和 pnpm 11.5.1。CI 使用 Node.js 24。首次搭建先在同一父目录准备 `anvil` 和各合约仓、子模块、DEX 构建产物及 Foundry 工具。[本机环境要求](https://github.com/LOVE20BSC/anvil/blob/main/README.md#1-快速开始)

```sh
pnpm install --frozen-lockfile
pnpm local:start
```

打开[我的](http://127.0.0.1:5190/#/mine)。开发版默认连接浏览器所在机器的 `http://127.0.0.1:8571`。在「应用 → 社区与数据」核对节点、区块和部署信息。

### 连接钱包

在运行 Anvil 的电脑上打开 [Pages 开发版](https://love20bsc.github.io/interface-dev/)，允许浏览器访问本地网络，点右上角的钱包图标。连接后可直接查看或铸造成员 NFT、转账、兑换和管理授权。参与行动或治理时再选择身份。同一标签刷新后会重新核验账户、网络和已选 NFT 的归属。

- **连接钱包**。在 MetaMask 中确认账户。前端会请求切换网络，钱包缺少目标网络时会自动填好添加参数。开发版使用 LOVE20 Anvil、链 ID `31337`、币种 ETH。若钱包已有同链 ID 的其他节点，在钱包的网络设置里将 RPC 切到 `http://127.0.0.1:8571` 后重连。
- **确认交易**。创建提案等写操作需要在钱包中确认，客户端核对链上回执后才显示成功。仅 Playwright 专用服务支持直接使用 Anvil 测试账户。

在右上角「切换身份 → 检查钱包节点」可只读比对钱包与页面的区块。若 MetaMask 提示暂停访问 RPC，按提示等待后点「重新检查节点」。持续失败时点「重新配置网络」，并在 MetaMask 的 LOVE20 Anvil 网络详情中确认默认 RPC 为 `http://127.0.0.1:8571`。已有同链 ID 的网络可能需要手动选择默认 RPC。核对成功后由你重新提交交易。

### 在独立端口准备六种身份

`pnpm local:start` 首次在 8571 部署合约，准备六种身份和群聊，核对导出后启动 5190。体验链默认每 3 秒自动出一块，空闲时也会推进阶段。每阶段初始为 99 块，约 4 分 57 秒。再次执行时会复用已有场景。若链已暂停或仅在交易时出块，会恢复 Anvil 配置的定时间隔。已有的定时间隔会保留。8545 留给人工链。[场景说明](https://github.com/LOVE20BSC/anvil/blob/main/README.md#链群行动与合伙分账)

| 命令 | 用途 |
| --- | --- |
| `pnpm local:status` | 查看页面地址、节点、区块、阶段、出块模式和部署状态 |
| `pnpm local:sync` | 从当前链导出同步开发版配置和 ABI，重启已托管的前端。同步后用 `git diff -- networks` 检查变更 |
| `pnpm local:stop` | 停止本工具启动的前端和链。链停止后内存中的交易记录会丢失 |
| `pnpm local:reset --yes` | 重建体验链和六种身份，再启动前端 |

自选端口时，以上命令和启动命令都带上同一组参数，例如 `pnpm local:start --port 8624 --web-port 5192`。若提示部署有差异，核对后运行 `pnpm local:sync`，再执行 `pnpm local:start`。前端日志在 `.local/web-<端口>/web.log`。

### 试用路径

首次进入请连接 MetaMask，选择该账户持有的成员 NFT。右上角可切换社区、钱包和身份 NFT。六个身份均由 Anvil 账户 #0（`0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266`）直接铸造。连接一次后，在「切换身份」选择对应的 NFT。六个身份共用钱包余额和代币授权。

| 身份 | 可以验证的操作 |
| --- | --- |
| #1 链群主 | 管理链群和群聊，设置合伙人并回查历史比例 |
| #2 行动者 | 在「我的」核对两项行动的参与量，追加、修改验证资料或取回本金 |
| #3 体验代币提供者 | 核对额度、用量、历史贡献和合伙激励 |
| #4 合伙人 | 从「待处理」进入[合伙分账](http://127.0.0.1:5190/#/partner)，逐项复算并铸造 |
| #5 治理者 | 推举提案、分配票数、选择公共验证者并核对治理记录 |
| #6 公共验证者 | 逐群评分或确认空群。跨轮回滚时，重新读取名单再提交 |

### 控制阶段

在本机开发版打开[阶段控制](http://127.0.0.1:5190/#/phase)。「下一阶段」会停在下一阶段首块。同步或模拟校准前请连接钱包。「模拟校准」会推进区块，最多需要确认两笔同步交易。取消签名后，已推进的区块和已完成的同步会保留。手动推进或同步后，选择「定时出块」恢复计时，再继续交易。[命令行控制](https://github.com/LOVE20BSC/anvil/blob/main/PHASE.md)

## 开发与检查

| 任务 | 入口 |
| --- | --- |
| 查看原型设计 | [六角色交互原型](docs/product/prototype/love20-roles-prototype.html) · 在浏览器中直接打开本地 HTML，使用模拟数据切换场景 |
| 查页面、会话和语言 | [移动客户端](apps/web/) · [语言与主题](http://127.0.0.1:5190/#/appearance) |
| 核对业务规则和取整方式 | [协议计算](packages/protocol/) · [合伙分账核验](docs/product/three-line/partner.md) |
| 查区块快照、钱包、交易和回执 | [链上读写](packages/chain/) · [交易发送](packages/chain/wallet.ts) |
| 接入执行器 | [部署清单与 ABI 校验](tooling/catalog.mjs) · [链群参与绑定](apps/web/actions/read.ts) |
| 查跨轮评分回滚 | [得分验证规则](https://github.com/LOVE20BSC/action/blob/main/docs/specs/05-group-action-executor.md#得分验证) · [评分交易](apps/web/verify/transactions.ts) |

查询按部署、社区、成员身份和区块区分。新增执行器或分发器时，先将实例和 ABI 纳入目标清单，再接入读取、交易和回执核验。

`pnpm check` 检查部署清单、格式、ESLint、类型和单元测试。`pnpm build` 构建到 `dist/`，本机预览用 `pnpm preview`。

### 独立验收链

`pnpm local:test` 在空闲端口 8614 创建独立场景，依次执行 `pnpm check`、`pnpm build` 和 `pnpm e2e`，结束后停止验收链。首次运行先安装 Chromium。

```sh
pnpm exec playwright install chromium
pnpm local:test
```

验收链默认收到交易时自动出块，空闲时区块高度固定。需要跨阶段时由测试脚本推进。Playwright 在 5191 启动前端，串行运行用例。写入前创建快照，结束后恢复并核对交易池和出块模式。关闭定时出块时，还会核对区块和状态根。

每个用例的 `chain-and-ui.json` 和 `trace.zip` 保存在 `test-results/5191/<用例>/`。同端口重跑会刷新结果。自选端口可用 `pnpm local:test --test-port 8726 --e2e-port 5296`。

| 核验内容 | [证据文件](e2e/evidence.ts)中的字段 |
| --- | --- |
| 预期值和取整 | 按 `source`、`line` 查对应的[用例](e2e/)和断言 |
| 合约与事件 | 用 `deploymentLock` 确认部署，按 `order` 对照浏览器 `calls`、独立读取 `references` 和回执日志 |
| 页面与错误 | 用 `pnpm exec playwright show-trace <trace.zip 路径>` 回放操作，对照 `routes` 和 `pageErrors` |

## 构建与发布

收藏 Pages 首页即可。打开或刷新时，页面会获取当前发布的 `release.json` 并核验启动资源。已打开的标签发现新版后会提示「刷新更新」，可先完成手头操作。在「应用 → 社区与数据 → 前端版本」可手动检查更新。

同一版本依次发布到开发、公测和正式环境。各仓将 Pages 来源设为 GitHub Actions，推送 `main` 后由 [Pages 工作流](.github/workflows/deploy.yml)按仓名选择目标、检查并构建。其他仓库需设置变量 `LOVE20_TARGET`。

| 仓库 | 目标 | 输入 |
| --- | --- | --- |
| LOVE20BSC/interface-dev | `dev`（本地默认） | [开发清单与场景](networks/dev/) · [ABI](networks/abis/) |
| LOVE20BSC/interface-test | `test` | `networks/test/` |
| LOVE20BSC/interface | `prod` | `networks/prod/` |

公测和正式环境分别提供 `manifest.json`、`lock.json` 和 `abis/`。清单使用公开的 HTTPS RPC，锁文件记录 `profile` 和 `manifestSha256`。

本地按目标设置 `LOVE20_TARGET`，例如 `LOVE20_TARGET=test pnpm build`。构建会校验清单和 ABI 摘要，公链版本会剔除测试身份与阶段控制。
