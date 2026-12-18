# LOVE20 前端

面向 LOVE20 协议的纯静态、移动优先前端，直接通过 RPC 读取链上数据，由注入式钱包签署交易。使用 React、TypeScript、Vite、wagmi 和 viem 开发。

所有开发和文档维护在本仓进行，测试版和正式版通过同一提交的发布流程接收更新。当前功能与未完成项见[开发状态](docs/STATUS.md)。协议介绍和参与规则见 [LOVE20 公开文档](https://love20bsc.github.io/docs/)。

## 开始开发

需要 Node.js ≥ 22.12.0 和 pnpm 11.5.1。CI 使用 Node.js 24，本地可采用同一版本。

```bash
pnpm install --frozen-lockfile
pnpm hooks:install
pnpm dev
```

开发服务器默认位于 <http://127.0.0.1:5173>。需要签署交易时，使用支持注入式连接的钱包，并确保目标部署及 RPC 可用。本地链的部署与导出见 [Anvil 开发环境](https://github.com/LOVE20BSC/anvil/blob/main/README.md)。

开发环境默认读取已提交的本地 Anvil 地址簿。测试版和正式版地址簿目前仍为零地址占位，等待相应网络部署后同步。

## 按任务查阅

| 开发任务                             | 入口                                                                                                                                                                                                                          |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 开始维护或使用 AI 辅助开发           | [协作入口](AGENTS.md)                                                                                                                                                                                                         |
| 确认功能现状和待接入部分             | [开发状态](docs/STATUS.md)                                                                                                                                                                                                    |
| 设计页面和交互流程                   | [交互规格](docs/product/m0-ux-spec.md)                                                                                                                                                                                        |
| 使用协议术语和编写中文界面文案       | [协议术语表](https://github.com/LOVE20BSC/docs/blob/main/GLOSSARY.md)、[界面文案规范](UI-COPY-STANDARDS.md)                                                                                                                   |
| 查分层、数据读取、错误处理和组件约定 | [前端工程规范](docs/engineering/frontend-standards.md)                                                                                                                                                                        |
| 核对链上数值及交易结果               | [三线校验](docs/product/three-line-verification.md)                                                                                                                                                                           |
| 运行浏览器回归                       | [端到端测试指南](e2e/README.md)                                                                                                                                                                                               |
| 理解架构取舍                         | [技术决策记录](docs/adr/)                                                                                                                                                                                                     |
| 核对合约行为                         | [Core 规格](https://github.com/LOVE20BSC/core/tree/main/docs/specs)、[Action 规格](https://github.com/LOVE20BSC/action/tree/main/docs/specs)、[Group Chat 规格](https://github.com/LOVE20BSC/group-chat/tree/main/docs/specs) |

## 验证改动

| 命令              | 用途                                                   |
| ----------------- | ------------------------------------------------------ |
| `pnpm check`      | 格式、类型、Lint 和单元测试                            |
| `pnpm build`      | 类型检查、静态构建、深链支持及包体检查                 |
| `pnpm e2e`        | Playwright 回归，自动管理 8555 测试链和预览服务        |
| `pnpm abis:check` | 检查 ABI 来源，并在相邻 Anvil 导出可用时比对部署生成物 |

需要预览本地开发环境的构建时，显式指定 `VITE_ENV=dev`。未指定环境的 `pnpm build` 默认构建正式版。

```bash
VITE_ENV=dev pnpm build
pnpm preview
```

预览服务器默认位于 <http://127.0.0.1:4173>。端到端测试的复用、重置及筛选命令见[端到端测试指南](e2e/README.md)。**8545 是人工测试链，自动化不得访问或重置。**

`pnpm hooks:install` 为当前 clone 安装提交钩子。源码或工具链改动会运行 ABI 检查和 `pnpm check`，纯文档提交自动跳过这些检查。构建和端到端测试需按改动范围另外执行。CI 的检查与 Pages 部署定义见[部署工作流](.github/workflows/deploy.yml)。

## 代码入口

| 目录                         | 职责                                      |
| ---------------------------- | ----------------------------------------- |
| `src/app/`                   | 应用外壳、路由、上下文和构建版本检查      |
| `src/pages/`、`src/widgets/` | 页面与组合界面                            |
| `src/features/`              | 钱包连接、身份选择、治理及资产操作        |
| `src/entities/`              | 协议读取模型、查询 hooks 和执行器载荷适配 |
| `src/shared/`                | 基础组件、文案、缓存、错误处理和格式化    |
| `src/domain/`                | 阶段与轮次等纯 TypeScript 模型            |
| `src/config/`                | 网络、ABI 和生成配置                      |
| `e2e/`、`scripts/`           | 浏览器回归及同步、校验、发布工具          |

依赖方向为 `app → pages → widgets → features → entities → shared`，`domain` 和 `config` 为叶子层。分层、存储和文案边界由 [ESLint](eslint.config.js) 与[架构测试](src/architecture.test.ts)检查。具体约定见前端工程规范。

## 配置与合约同步

构建环境由 `VITE_ENV=dev|test|prod` 选择，未设置时由 Vite mode 决定。环境映射维护在 [variant.ts](src/config/variant.ts)，每次构建只打包一个地址簿。钱包切换网络不会改变该地址簿，网络不匹配时页面会提示切换到配置的网络。

| 环境          | 配置目录                                               |
| ------------- | ------------------------------------------------------ |
| 开发版 `dev`  | [anvil31337_dev](src/config/network/anvil31337_dev/)   |
| 测试版 `test` | [bscTestnet_test](src/config/network/bscTestnet_test/) |
| 正式版 `prod` | [bscMainnet_prod](src/config/network/bscMainnet_prod/) |

合约或部署变化后，按来源同步并检查生成结果。

| 来源或变更          | 操作                                                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 本地 Anvil 部署导出 | `pnpm sync:anvil`，默认读取 `../anvil/export`，更新开发地址簿、ABI、来源清单和空投快照                            |
| 指定本地部署导出    | 为同步和 `pnpm abis:check` 设置相同的 `ANVIL_EXPORT_DIR`，指向该次部署的导出目录                                  |
| Core 网络目录       | `pnpm sync:network ../core/script/network/<network>`，更新对应地址簿、公开参数和空投快照，ABI 通过 Anvil 导出同步 |
| 合约错误文案        | 更新 `scripts/error-messages.zh.json`，运行 `pnpm gen:errors` 与 `pnpm gen:errors --check`                        |

网络同步要求前端已配置对应网络，且来源已有部署地址。两种部署同步都验证空投快照，来源须与相应部署的 Merkle root 一致。使用同一本地部署时，Core 网络目录与 Anvil 导出的快照也应一致。

错误生成器默认读取相邻的 `matt-gov/registry/errors.json`，也可用 `LOVE20_ERRORS_JSON` 指定来源。重新生成前应确保注册表可用，缺少来源时生成器会写入精简的后备映射。

ABI、地址簿和空投快照通过同步工具维护，错误映射和构建标识由各自生成器维护。部署来源及合约版本记录在 [ABI 来源清单](src/config/abis/manifest.json)。同步后检查差异并运行 `pnpm abis:check`，不手改生成物。

## 发布

所有变更从本仓进入测试版，再晋升正式版。使用同一提交，先确认对应 CI 成功，再运行发布辅助命令。`--dry-run` 只执行发布前检查并展示待推送的提交，不实际推送、构建或部署。

```bash
pnpm release-to --dry-run interface-test
pnpm release-to-interface-test
```

测试版验收完成且正式部署准备就绪后，使用 `pnpm release-to-interface` 晋升正式版。脚本检查工作区干净、当前提交的 CI 成功及目标分支可快进，推送前要求确认。发布机制见[环境与发布决策](docs/adr/0002-three-environment-injection.md)。

目标仓库的 [Pages 工作流](.github/workflows/deploy.yml)选择构建环境，仓库变量 `VITE_ENV`、`VITE_BASE` 和 `VITE_SITE_ORIGIN` 可覆盖默认值。项目 Pages 的 `VITE_BASE` 使用 `/<repo>/`，自定义域名通常使用 `/`。构建脚本会生成深链恢复所需的 `404.html` 及版本检查文件。
