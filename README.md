# LOVE20 前端

面向 BNB Chain 上 LOVE20 协议的静态、移动优先前端。应用直接通过 RPC 读取链上数据，并由钱包签署交易，不设后端或索引器。所有开发工作，包括文档维护，都在 `LOVE20BSC/interface-dev` 中进行。test 与 production 仓库通过下文的发布流程接收相同提交。

已提交的 dev 地址簿包含本地 Anvil 部署。test 与 production 目前使用零地址占位符。依赖尚未配置的合约时，功能显示 `未配置`；尚未实现的功能显示 `未接入` 或 `即将上线`。

**开始写代码前先读 [AGENTS.md](AGENTS.md)**（人和 AI 代理的统一入口）：必读顺序、十条硬规则、
提交前命令、以及「遇到什么问题上哪份文档」。开发规范正文在
[docs/engineering/frontend-standards.md](docs/engineering/frontend-standards.md)。

## 当前实现

当前源码包含以下页面和交互流程。

| 区域           | 页面与功能                                                                                                                                                                                                                                                                                                        |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 新手引导与资产 | `/`、`/my-nft`、`/mint`、`/airdrop`、`/swap`、`/me` — 身份 NFT 管理、空投铸造、代币兑换、钱包余额与质押资产                                                                                                                                                                                                       |
| 应用工具       | `/apps`、`/transfer`、`/batch-transfer`、`/liquidity`、`/approvals`、`/theme`、`/about`                                                                                                                                                                                                                           |
| Core 治理      | `/gov`、`/stake/liquidity`、`/stake/staketoken`、`/stake/unstake`、`/stake/liquid`、`/vote`、`/vote/:id`、`/vote/records`、`/submit`、`/submit/new`、`/gov/rewards`、`/gov/proposal-rewards`                                                                                                                      |
| Executor 接入  | LP 提案创建已有链上回归覆盖（两个字段，64 字节）。GroupAction 与 GroupService 均按单个动态 tuple 编码：GroupAction 含 `minJoinAmount` 等 9 个字段，GroupService 保留两个固定的 Provider 激励输入框。G16/G17 覆盖结构化编码、真实推举与读回。[ADR-0016](docs/adr/0016-executor-payload-adapters.md#创建载荷的-abi) |
| 尚待实现       | `/act`、`/group`、`/verify/*`、`/acting/*`、`/action/*` 目前是行动参与、验证和链群功能的占位页。                                                                                                                                                                                                                  |

实际页面路由和治理入口的接线情况见 [page-routes.ts](src/app/router/page-routes.ts) 与 [gov-section.tsx](src/pages/gov/gov-section.tsx)。当前实现和未完成项见 [STATUS.md](docs/STATUS.md)。

当前用户交互要求维护在 [交互规格](docs/product/m0-ux-spec.md) 中。核对实现状态时，请查阅当前源码、测试和相关 ADR。

## 技术栈

React 19（固定为 19.1.0）、TypeScript strict mode、Vite 6、Tailwind CSS 4、wagmi v2、viem v2，
TanStack Query、react-router-dom 7（浏览器路由）、Radix UI primitives、lucide-react、clsx + tailwind-merge。使用 pnpm、Vitest + Testing Library 和 Playwright 运行浏览器回归测试。不使用 Next.js、MUI、WalletConnect/RainbowKit、PWA/service worker，也不调用第三方 API。钱包仅支持注入式连接（`window.ethereum`）。

## 常用命令

```bash
pnpm install
pnpm dev            # 本地开发服务器：http://127.0.0.1:5173
pnpm typecheck
pnpm lint
pnpm test
pnpm check          # 格式检查 + 类型检查 + lint + 测试（提交前钩子运行此命令）
pnpm build          # 类型检查 + vite build + 404.html + 包体门禁
pnpm preview        # 预览服务器：http://127.0.0.1:4173
pnpm e2e            # Playwright 浏览器回归测试；需要安装浏览器，并运行 `vite preview`
pnpm hooks:install  # 一次性：把 git 钩子指向仓库内的 .githooks/（见 §开发规范）
pnpm gen:errors     # 重新生成 src/config/errors.generated.ts
pnpm gen:errors --check # 对照注册表检查错误选择器和错误文案
pnpm abis:check     # 对照来源检查生成的部署产物
```

浏览器测试在 8555 端口自行管理 Anvil 链。8545 端口属于开发者手动测试环境。链的启动、复用和重置规则见 [e2e/README.md](e2e/README.md)。

**环境（W-IF-09）**：单测需要 Node < 25，或显式 `NODE_OPTIONS=--no-experimental-webstorage`——Node ≥ 25
自带的实验性 WebStorage 全局会遮蔽 jsdom 的 `localStorage`，默认跑会大面积红。`src/test/setup.ts`
已在 Node ≥ 25 时绑定内存版 DOM 存储兜底（Node 26.13.1 实测默认 `pnpm test` 全绿）；CI 固定 Node 24
不受影响。细节见 [ADR-0015](docs/adr/0015-test-strategy.md)。

## 开发规范（人或 AI 代理都从这里进）

规则只有一个出处：根目录 [AGENTS.md](AGENTS.md)（必读顺序 / 十条硬规则 / 命令 / 文档路由）
和规范正文 [docs/engineering/frontend-standards.md](docs/engineering/frontend-standards.md)
（分层与门禁 / 文案 / 数据与错误 / 组件与 UI / 测试 / 发布 / 已知坑）。
`CLAUDE.md`、`.github/copilot-instructions.md`、`.cursor/rules/love20.mdc` 是**只写指针的 shim**，
由 `src/architecture.test.ts` 强制（必须指向 `AGENTS.md` 且 ≤30 行），避免规则多处漂移。

| 主题                                                         | 文档                                                                                                                                                                                                           |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 协议公开说明                                                 | [LOVE20BSC Docs](https://love20bsc.github.io/docs/)                                                                                                                                                            |
| Core / Action / 链上群聊开发规格                             | [Core](https://github.com/LOVE20BSC/core/tree/main/docs/specs)、[Action](https://github.com/LOVE20BSC/action/tree/main/docs/specs)、[Group Chat](https://github.com/LOVE20BSC/group-chat/tree/main/docs/specs) |
| Docs 协议术语表                                              | [正式术语表](https://github.com/LOVE20BSC/docs/blob/main/GLOSSARY.md)                                                                                                                                          |
| 界面用语与中文规范                                           | [UI-COPY-STANDARDS.md](UI-COPY-STANDARDS.md)                                                                                                                                                                   |
| 交互规格（设计原则、授权流程、待确认交易状态、交易序号口径） | [docs/product/m0-ux-spec.md](docs/product/m0-ux-spec.md)                                                                                                                                                       |
| 三线校验（读取链上数值的页面必须具备）                       | [docs/product/three-line-verification.md](docs/product/three-line-verification.md)                                                                                                                             |
| 端到端测试的链隔离边界与测试驱动程序保护                     | [e2e/README.md](e2e/README.md)                                                                                                                                                                                 |
| 技术决策（不应随意撤销）                                     | [docs/adr/](docs/adr/)                                                                                                                                                                                         |
| 开发状态与验收情况                                           | [docs/STATUS.md](docs/STATUS.md)                                                                                                                                                                               |

### 提交前门禁

`pnpm hooks:install` 会把本 clone 的 `core.hooksPath` 指向仓库内的 `.githooks/`（Git 配置不入库，换机器后需重新运行）。钩子先运行 `abis:check --staged`。若能读取相邻 Anvil 导出，则继续运行**完整** `abis:check`（逐字节重建 ABI、manifest、地址簿和空投快照，可检测地址槽位互换；若没有相邻仓库，脚本会提示跳过并以 0 退出），随后运行 `pnpm check`（格式、类型、lint 和单元测试）。**不会运行** `pnpm build` 和 `pnpm e2e`，因为它们速度较慢且需要链。只改文档的提交会自动跳过；紧急跳过方式为 `SKIP_PRE_COMMIT=1 git commit …`（使用时请在提交信息中说明）。CI 仍是最终门禁，钩子用于提前反馈。

`pnpm build` 还会运行 `scripts/check-bundle.mjs`，执行以下检查：

- 汇总 `dist/index.html` 中 module 脚本及 modulepreload JavaScript 的 gzip 大小。
- 超过 **200 kB** 时失败，超过 **160 kB** 时警告（dev 构建上限为 161 kB，其中包含部署数据余量）。
- 已发布的任一代码分块包含 WalletConnect / AppKit / MetaMask SDK 字节时失败。

每次构建都会用 `scripts/check-bundle.mjs` 测量当前入口包体。浮层代码、所有次级路由（包括 mint / my-nft / airdrop / swap / 占位页 / 404）和构建版本提示都拆分加载，以确保首屏包体符合预算。悬停、聚焦或触摸时进行意图预加载，帮助延迟加载的页面保持响应速度。

## 目录结构

```
src/
  app/          provider、路由、深链恢复、页面外壳、导航、构建版本门禁
  pages/        路由页面（新手引导、资产、应用、治理、占位页）
  widgets/      连接状态栏与菜单、空状态、页面分区、占位页
  features/     连接钱包、切换社区、选择身份、铸造身份 NFT、
                空投铸造、代币兑换、治理和资产交易流程
  entities/     协议读取模型与 hooks、Proposal Executor 载荷插件
  shared/       UI 基础组件、lib（缓存、错误、格式、剪贴板）、config（文案）
  domain/       纯 TS：阶段和轮次轴（不依赖 React 或 window）
  config/       环境包、链、地址簿、ABI、生成的错误文案
```

依赖方向为 **app → pages → widgets → features → entities → shared**，`domain` 和 `config` 为叶子包。以下两项门禁共同强制这一方向：

- ESLint 在各层使用 `no-restricted-imports`（`eslint.config.js`）。
- `src/architecture.test.ts`。该测试还会在以下情况时报错：除 `src/shared/lib/cache.ts` 之外的文件引用 `localStorage` / `sessionStorage`；或 `src/domain` 导入 React/viem/wagmi，或使用浏览器全局对象。

## 环境注入（ADR-0002）

显式环境开关只有 `VITE_ENV`（`dev` | `test` | `prod`），未设置时回退到 Vite mode。CI 中默认环境由仓库名决定（包含 `dev` → dev；否则包含 `test` → test；否则为 prod；见 ADR-0002 §5），并可由 `vars.VITE_ENV` 覆盖。因此，名称含 `dev` 的 fork 会构建 dev，这是关键字规则的预期结果。`vite.config.ts` 会将 `@deployments` 指向下列配置中的一个：

| 环境   | 文件                                              | 链                                        |
| ------ | ------------------------------------------------- | ----------------------------------------- |
| `dev`  | `src/config/network/anvil31337_dev/network.json`  | 31337 (anvil)                             |
| `test` | `src/config/network/bscTestnet_test/network.json` | 97（占位值；ADR 尚未决定使用 97 还是 56） |
| `prod` | `src/config/network/bscMainnet_prod/network.json` | 56                                        |

dev 地址簿由本地链导出文件填充。已提交的 test 与 prod 地址簿保持零地址占位状态，等待相应网络的部署数据。地址簿为受支持的合约保留了明确字段（`tokenAddress`、`memberNFT`、`launch`、executors、group chat、WETH/factory/router、multicall3、airdrop 等），并包含 `phase`。

刷新 dev 地址簿时，请遵循 [ADR-0004](docs/adr/0004-anvil-local-chain.md) 中的 Anvil 设置和导出流程。开发者手动测试链与自动化测试 harness 使用相互隔离的链。获得目标部署导出后，`pnpm sync:anvil` 会从 `../anvil/export` 写入地址簿、`src/config/abis/*.ts`、`src/config/abis/manifest.json` 和 `src/config/network/anvil31337_dev/airdrop.json`。不要手动编辑这些生成文件，也不要为了匹配旧地址簿而调整部署者 nonce。`pnpm abis:check` 会将生成文件与相邻 Anvil 部署导出比较，并检查部署是否使用已提交的源码。使用工作树构建草稿时，运行 `pnpm abis:check --allow-working-tree`。manifest 会记录 Anvil 部署时捕获的源码版本或工作树指纹，以及每份导出 ABI 的 SHA-256。

使用 8566 等备用端口时，导出写入 `../anvil/.anvil/8566/export`。核对该部署时，`pnpm sync:anvil` 和 `pnpm abis:check` 都应设置 `ANVIL_EXPORT_DIR` 指向该目录。`isConfiguredAddress()` 会将缺失或为零的地址视为“尚未配置”。

每个 `src/config/network/<network>/` 目录包含 `network.json`（地址和公开参数），以及在可用时包含 `airdrop.json`。运行 `pnpm sync:network ../core/script/network/<network>`，可直接读取源公开参数、地址文件与快照。命令不会读取 `.account`，并会在写入任一前端文件前验证每一份 Merkle proof。上文的 Anvil 命令还会同步 ABI。

`sync:network` 维护公开 `params` 及其注释；`sync:anvil` 更新部署数据时会保留这些字段。两个命令都会写入 `airdrop.json`，两份来源必须逐字节一致：Anvil 导出快照与 Core 的 `script/network/<network>/airdrop.json` 是同一份 Merkle 测试数据，各自在写入前按对应链的 `merkleRoot` 验证。`abis:check` 会将已提交快照与 Anvil 导出快照（生成地址簿的本地部署快照）比较，因此只改 `sync:network` 的输出也必须与 Anvil 快照一致，否则门禁会失败。额外模块地址应写在 Core 网络目录的 `addresses.*.params` 中。

前端会按需载入打包在内的创世快照，并将其 root 与 `airdropInfo(token).merkleRoot` 比较。匹配时无需请求 GitHub Pages。若本地快照缺失、无效或 root 不匹配，则回退到链上 HTTP(S) URI；钱包 proof 仍使用 `claimableAmount` 验证。快照的 `sourceChainId` 表示来源链，可能与目标链不同。旧部署即使 URI 为空，只要本地快照匹配仍可使用。生成的配置变更应先提交到开发仓库审查，再晋升到相应部署仓库。

品牌与社区名称使用当前社区代币链上 `symbol()`（`entities/community-token`）。未选择或未知社区时，显示 `LOVE20协议`，表示协议名称，而非代币社区。已选择社区时沿用链上 `symbol()`：LOVE20 社区显示 `LOVE20`，其他社区显示各自的 symbol。`name()`（代码层的 `<child symbol>@<parent symbol>` 组合名称）只用于技术详情或调试，不作为社区名称显示。

## 社区上下文与身份

- `?symbol=` 是唯一事实来源（`features/switch-community/useCommunityContext`）。它从地址簿的 `defaultSymbol` 读取初始值并只执行一次 `replace`。切换社区时保留其他查询参数，使用 `replace` 且不重新载入页面。当前代币**不**持久化保存。
- 最近访问的社区保存在具命名空间的缓存中，作用范围由 launch / token 地址和钱包地址确定。
- MemberNFT 地址从 `config.addresses.memberNFT` 或任一种子 Core 合约的 `MEMBER_NFT_ADDRESS()` 解析。候选身份通过 `balanceOf` + `tokenOfOwnerByIndex` 枚举；选定的 token 会缓存，并在每次载入时用 `ownerOf` 重新验证。无效身份会被清除，并显示中性提示。
- 不读取 `tokenURI`、不获取头像、不读取事件日志、不使用索引器。

## 连接状态栏

页头只有一个入口，显示三种状态：未连接、错误链和已连接状态栏。

- 未连接：显示 `连接钱包`。未检测到 `window.ethereum` 约 3 秒后，点击会打开“没有钱包”面板，提供应用内浏览器指引和复制链接操作。
- 错误链：显示红色按钮；先调用 `wallet_switchEthereumChain`，在错误码 4902 时调用 `wallet_addEthereumChain`（参数来自环境包，符合 EIP-3085），然后再次切换。
- 已连接：显示一个带边框的状态栏，包含两个独立触发区：
  - 左侧标签 → 搜索社区 symbol、最近访问、父币 / 子币占位行和复制当前页链接操作。
  - 右侧地址与身份 → 完整地址及复制操作、身份行（查看 NFT / 未关联 NFT）、LOVE20 与原生币余额行、断开连接。
- 移动端与桌面端内容相同：`md:` 断点及以上使用 Radix Popover，以下使用 Radix Dialog 底部抽屉。**首次交互时才延迟载入浮层代码**，因此 Radix/Floating UI 不会进入入口包。

## 轮次轴（领域模型）

`src/domain/round-axis.ts` 包含前端的四类轮次显示模型。设 `currentPhase = p`，当前协议的时序如下表。GroupService 读取链群行动的加入轮次并复用验证结果，无需单独的加入或退出操作。

| 轮次类型     | 投票 | 加入                        | 验证                  | 铸造                        |
| ------------ | ---- | --------------------------- | --------------------- | --------------------------- |
| 治理         | `p`  | —                           | —                     | `p` 轮，仅在 `p` 阶段结束后 |
| LP           | `p`  | `p-1`                       | 无此阶段              | `p-2`                       |
| 链群行动     | `p`  | `p-1`                       | `p-2`                 | `p-3`                       |
| GroupService | `p`  | `p-1`（仅读取链群行动数据） | `p-2`（用户无需操作） | `p-3`                       |

计算结果小于 1 时，返回没有轮次哨兵值的**判别联合** `{ status: 'not-started', computedRound, opensAtPhase }`。`governanceMintWindow(p)` 返回可铸造的治理轮次（`p-1`），并用独立的 `awaiting-phase-end` 状态表示当前轮次尚待阶段结束。边界测试覆盖 `p = 1..4`、显示阶段、静默验证和无效阶段。开发 Action 时，请查阅当前的 [Action 轮次规格](https://github.com/LOVE20BSC/action/blob/main/docs/specs/01-executor-base.md) 和执行器接口。前端模型仍将 GroupService 的加入轮表示为加入阶段；实现该领域模型时，显示状态需体现服务只读参与视图。

## 存储与错误

- `shared/lib/cache.ts` 是唯一存储边界。缓存键格式为 `love20:v1:<chainId>:<contractAddress>:<wallet>:<businessKey>`（地址转换为小写）。提供 get/set/remove/clear-by-prefix/clear-scope/clear-all，能够自行修复格式错误的 JSON，并提供用于预加载恢复的一次性 session 标记。其他源码文件不得直接访问存储。
- `shared/lib/errors.ts` 将合约自定义错误选择器映射为中文句子。映射表从 `matt-gov/registry/errors.json` 生成到 `src/config/errors.generated.ts`，文件头记录注册表版本和内容哈希。若注册表不可用，生成器会使用少量手写的后备映射，并加入 `// TODO: regenerate`。原始 revert 数据、gas/allowance/nonce/revert 等词和库内部信息不会传递给用户。钱包层错误集中在 `features/connect-wallet/lib/wallet-errors.ts`，避免大型合约错误映射进入入口包。
- 新增合约错误时，要同步 `scripts/error-messages.zh.json`（这条中文文案就是界面用语），再跑
  `pnpm gen:errors` 重新生成 `src/config/errors.generated.ts`。`pnpm gen:errors --check` 可校验生成物是否与注册表来源和文案一致。
- 首屏界面文案由 `shared/config/copy.ts` 维护，延迟载入页面的文案由 `shared/config/copy-pages.ts` 维护。请遵循 Docs 术语表和本仓的界面文案规范。

## 国际化准备（先规范，后引入库）

所有用户可见文案集中在 `copy.ts`、`copy-pages.ts` 与生成的错误文案中。组件内禁止中文字面量，由测试门禁强制（`src/architecture.test.ts`
扫 `src/**` 的 CJK 字面量；ESLint 没有这条规则，见 [frontend-standards](docs/engineering/frontend-standards.md) §3）；
句子用参数化模板；格式化走 `format.*` 并显式传 locale。
具体来说，若 `src/**` 中的中文字符串字面量出现在 `shared/config/copy.ts`、`shared/config/copy-pages.ts` 和生成的错误注册表以外的位置，`src/architecture.test.ts` 就会使构建失败（测试文件除外）。可复用句子应使用参数化文案函数，不要通过 `+` 或模板字符串拼接。`shared/lib/format.ts` 中所有依赖地区设置的格式化函数都接收 `locale` 参数（默认 `zh-CN`），避免调用处硬编码浏览器地区设置。

## 静态托管

- `base` 在构建时由 `VITE_BASE` 写入。自定义域名使用 `/`，项目 Pages 使用 `/<repo>/`。所有资源都使用 Vite 的 `BASE_URL`，路由 basename 从该值派生。
- `scripts/postbuild.mjs` 会生成 `dist/404.html`（标准 `?/path` → `history.replaceState` 深链方案，路径段数从 base 派生）、`.nojekyll` 和 `build-id.json`。
- `src/app/router/restore-deep-link.ts` 会在 React 挂载前恢复实际 URL。
- 构建版本模块（`src/config/build-id.generated.ts`，由 Git 忽略并通过 `scripts/gen-build-id.mjs` 生成）会在页面载入或恢复显示时与 `build-id.json` 比较。版本不一致时显示阻断式“有新版本，请刷新”面板。`vite:preloadError` 每个标签页最多重新载入一次，然后回退到同一版本不匹配提示。
- 不使用 service worker、PWA manifest、运行时配置读取或自定义 headers。
- [.github/workflows/deploy.yml](.github/workflows/deploy.yml) 负责构建 → 上传 `dist` → 部署 Pages。环境从仓库名派生（包含 `dev` → dev；否则包含 `test` → test；否则为 prod）；仓库变量 `VITE_ENV`、`VITE_BASE`、`VITE_SITE_ORIGIN` 可覆盖该设置，且不使用 `__GH_OWNER__` / `__GH_REPO__` 占位符。Check job 会运行 `pnpm abis:check --sources-only`、类型检查、lint、格式检查、单元测试和构建。本地 `pnpm abis:check` 会在相邻 Anvil 导出可用时与之比较生成文件。

## 发布流程

所有变更都从 `interface-dev` 发起，包括文档和热修复。相关检查通过且该提交 SHA 的 CI 成功后，使用 `pnpm release-to-interface-test` 将该提交从开发仓晋升。`interface-test` 通过此流程接收更新，不应直接编辑。test 环境验收通过且部署准备就绪后，使用 `pnpm release-to-interface` 晋升到 production。

[发布辅助脚本](scripts/release-to.mjs)会检查工作树是否干净、同一提交的 CI 是否成功，以及目标 `main` 是否可以快进。推送 `HEAD:main` 前会要求确认。`pnpm release-to --dry-run interface-test` 运行发布前检查并打印计划，不会推送。工作流由 `main` 推送或手动触发。每个目标仓库在 `prepare` job 中选择自己的构建环境，检查通过后构建，再通过 Pages artifact 和部署 actions 发布 `dist`。完整发布规则见 [ADR-0002](docs/adr/0002-three-environment-injection.md)。

## M0 阶段实现说明

- **底栏中央标签**：五个标签采用相同的普通样式。原任务要求中央行动标签凸起，但 M0 的“行动”页面仍是占位页；突出显示主要操作会造成过度承诺，因此 owner 选择不凸起（与 `docs/product/m0-ux-spec.md` 一致）。
- **路由名称**：按任务使用 `/gov`、`/act`、`/group`、`/me`，没有采用交互规格中较长的 `/governance`、`/actions`、`/groups`。
- **React 版本固定**：固定使用 19.1.0，而非最新的 19.3.x，以满足首屏预算；类型定义仍使用 `@types/react` 19.3。升级时需重新测量包体。
- **Tailwind v4**：采用 CSS 优先的 `@theme`，不使用 `tailwind.config.js`；ADR 只规定使用 Tailwind。
- **测试链 ID 97**：作为 testnet 占位值；ADR-0002 尚未决定使用 97 还是 56。这是配置数据，替换文件并重新构建即可。
- **RPC 端点**：使用公开 BSC dataseed URL，明确设置主端点和备用端点，批量上限为 50。它们不是合约地址，只有配置地址后才会发出请求。
- **地址簿零值**：每个字段都明确存在并设为零，不省略，因此“未配置”是明确状态，也不会在不同环境之间泄漏旧地址。
- **浮层延迟载入**：为遵守 JavaScript 预算而采用，同时保留相同的 Radix 行为；触发按钮仍会立即渲染。
- **Vitest 测试环境**：固定 `VITE_ENV=dev`，让 `@deployments` 别名解析到本地 Anvil 网络配置。构建则从 `VITE_ENV` 或 Vite mode 决定环境。

## 不要修改的输入资料

`.research/` 是本地只读输入资料，并由 Git 忽略。`docs/` 和 `UI-COPY-STANDARDS.md` 是输入资料；只有收到明确指示时，才可向 `docs/` 追加内容。
