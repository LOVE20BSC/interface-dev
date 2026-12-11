# e2e — Playwright 套件

针对**套件自有的**本地 anvil（chain 31337，`http://127.0.0.1:8555`）跑生产构建产物（`vite preview`，ADR-0001 §3.4）。浏览器里注入 EIP-1193 stub，读写都走 anvil 的 unlocked 账户，测试里没有私钥。

> **两条链的硬边界（2026-11-11 事故后）**
>
> - `http://127.0.0.1:8545` = **人工链**：开发者浏览器钱包连着的链，自动化运行**永不触碰**。
> - `http://127.0.0.1:8555` = **自动化链**：`pnpm e2e` 自己启动 / bootstrap / 快照 / 回滚的链。
>
> **单 agent 开发时（owner 2026-11-19 / 2026-11-20 修订）**：一条时间只留一条空闲链——自动化验证轮次让 8555 起来后**保持运行并复用**（不要每轮 reset/bootstrap，细则见「快速回归」），人工验证轮次保留 8545；8566 只在跑合约线校验时临时起。8545 自动化永不触碰。
>
> 事故经过：套件原先直接跑在共享的 8545 上，每个 spec 文件做 `anvil_snapshot`/`anvil_revert`。产品负责人在浏览器里手工测 /mint 时，一次自动化运行在 8545 上重新 bootstrap/回滚，导致账户 #1（`0x70997970C51812dc3A010C7d01b50e0d17dc79C8`）的链上 nonce 从 68 变回 3，他签名的 `approve(...)`（tx `0x94071607…ec6cb1`）永远进不了块，页面卡在「确认中…」；期间 `anvil_getAutomine` 还一度被留成 `false`、块高从 943 回退到 936。**快照/回滚只保证「同一条链可重复」，并不能阻止自动化运行去动人工链**——隔离必须靠独立链。

## 运行

```bash
# 自给自足：确保 8555 上有一条 bootstrapped 链（首次启动 + bootstrap，之后复用），再跑 Playwright
pnpm e2e

# 同一条 8555 链连跑两遍（不需要中间 bootstrap；两遍都应全绿）
pnpm e2e && pnpm e2e

# 只确保/查看 e2e 链，不跑测试（给人工确认用）
pnpm e2e:ensure-chain

# 停掉 8555 并从 block 0 重新 bootstrap（链脏了、被强杀过、或改过部署脚本时用）
pnpm e2e:reset-chain
```

首次运行会执行 `make -C ../anvil bootstrap PORT=8555`（约 1 分钟，地址与提交的
`src/config/network/anvil31337_dev/network.json` 相同——clean bootstrap 从 deployer nonce 0 开始，
端口不影响地址）。之后每次 `pnpm e2e` 检测到 8555 已有完整部署就直接复用。

`playwright.config.ts` 的 `webServer` 会先跑 `pnpm build`（`VITE_ENV=dev`）再起 preview；它会把本次解析出的 RPC 作为 `VITE_ANVIL_RPC` 烘进构建，页面里的 viem 和 spec 的直连 RPC 因此永远指向同一条链。本地默认允许复用已有 preview，但复用前会先校验 build id（见下节「Harness guards」）；CI 总是重新构建，`E2E_REUSE_PREVIEW=0` 可强制重启本地 preview。其它可选环境变量：`E2E_PORT`（默认 4173）、`E2E_BASE_PATH`（默认 `/`）。

### 快速回归（细节改动，owner 2026-11-20）

细节调整（文案、样式、局部组件、不碰链上读写）**不要重新起链 / bootstrap / 强制重建 preview**：默认 `pnpm e2e` 就会复用健康 8555 与 build id 匹配的 preview，慢的是手动加 `E2E_REUSE_PREVIEW=0`、`e2e:reset-chain` 或每次都跑全量。

```bash
# 1) 确保/复用现有 8555（已运行时几乎零成本；不要每次 reset/bootstrap）
pnpm e2e:ensure-chain

# 2) 只跑受影响 spec：复用现有链 + 现有 preview
pnpm e2e e2e/gov-stake-numbers.spec.ts
pnpm e2e e2e/liquidity-numbers.spec.ts --grep "用例 E"

# 3) 连续改 → 跑同一轮：不要停链，也不要加 E2E_REUSE_PREVIEW=0
```

分级判据（A 细节 / B 共享 / C 高危）与例外见 `docs/engineering/frontend-standards.md` §7.12。全量 e2e 只在共享逻辑、链上读写、harness 改动或交付前才跑。

### Harness guards（2026-11-12）

- **Stale-build guard（`playwright.config.ts`）**：启动测试前请求已有 preview 的 `/build-id.json`，与本次即将构建的 `E2E_BUILD_ID`（源码 + 构建环境/端点指纹，`scripts/gen-build-id.mjs` 接受该值）比较。一致才 `reuseExistingServer`；不一致时只有 `lsof` + `ps` 证明监听者确实是该端口的 `vite preview` 才重启它，否则立即失败并打印 `:4173 上是旧构建（A ≠ B），拒绝复用`。绝不静默测试旧 bundle。
- **Wedged-chain guard（`scripts/e2e-chain.mjs`）**：bootstrap 前先用 3 s 超时发 `eth_chainId`。有应答视为链存活，继续校验 chain id、`cast code <memberNFT>` 与完整地址簿部署，而不是重新 bootstrap；端口被占用但不应答则立即 fatal，打印 `lsof -nP -iTCP:8555` 结果并提示 `pnpm e2e:reset-chain`。只在 pidfile + `ps` cmdline 同时证明是本套件的 anvil 时才停止它。`make` 另有 10 分钟上限，避免卡死到 15 分钟锁超时。
- **Chain doctor（`scripts/e2e-chain-doctor.mjs`，2026-11-18）**：长时间 interval mining 后 anvil 偶发「端口 LISTEN 但 HTTP 全超时」的假活状态（1.8.1 在 8555/8566 都复现过）。`node scripts/e2e-chain-doctor.mjs` 会探测 8555，假死就 kill 假活进程、用 `$E2E_ANVIL_STATE`（默认 `/tmp/state-8566-canonical.json`）重载并恢复 `automine=false + intervalMining=1`；`--check` 只探测，`--port`/`--state` 可换链与快照，硬拒绝 8545。跑全量前先跑它，避免跑十几分钟后整轮报废。
- **Retries（`playwright.config.ts`，2026-11-18）**：本地默认 0（flake 要暴露）；收尾跑一次全量时可设 `E2E_RETRIES=1` 让已知动画采样 flake 自愈，CI 仍默认 2。
- **Mining-mode restore（`e2e/chain.ts`，2026-11-16）**：`suspendMining()` / `restoreMining()` 成对使用，`restoreMining()` 回读 `anvil_getAutomine` + `anvil_getIntervalMining` 并在不一致时失败；`isolateChain()` 在取快照前与回滚后各恢复一次，见下文「挖矿模式」。`--grep "swap" --repeat-each=3` 用来验证不再泄漏。
- **Known flake fix（`e2e/tx-recovery.spec.ts`）**：连接后等待 pill 进入稳定态（`打开钱包与身份 NFT 菜单` 触发按钮可见、`网络不对，点此切换` 不存在），并在提交前断言注入钱包的 `eth_chainId` 等于 app chain（31337），避免偶发落到 wrong-network pill 后恢复卡断言超时。

### 覆盖端点 / 使用别人的链

`E2E_ANVIL_RPC` 显式设置时，脚本**不管理**该链（不启动、不 bootstrap），只做两件事：

1. 若解析出的端点指向本机 `:8545`，**立即硬失败**（`pnpm e2e` 和 `playwright.config.ts` 双层拦截，连请求都不会发）；退出信息会说明为什么（上面的 2026-11-11 事故）。
2. 检查端点可达且 `eth_chainId == 31337`，否则给出明确报错而不是让 spec 在浏览器里神秘超时。

```bash
# 例：手动起一条 8556 的链，然后让 e2e 用它（不会被套件管理）
make -C ../anvil bootstrap PORT=8556
E2E_ANVIL_RPC=http://127.0.0.1:8556 pnpm e2e
```

## 链上状态隔离

每个 spec 文件在 `beforeAll` 之前调用一次 `isolateChain()`（[`chain.ts`](chain.ts)）：

1. `anvil_snapshot` 取快照，拿到 id（anvil 1.8.1；`evm_snapshot` 是同义别名）；
2. 该文件的测试和 `beforeAll` 夹具照常改链（空投 claim、铸造、approve、swap、launch 子币、加流动性……）；
3. 文件最后一个测试结束后 `anvil_revert(id)`，把链恢复成文件开始前的状态（交易、余额、nonce、事件、区块头一起回滚）。

因此**每次运行结束后自动化链与运行前完全一致**：空投份额不会被耗尽，第二次 `pnpm e2e` 的 `beforeAll` 仍能找到未铸造的快照账户。快照/回滚现在只作用于套件自己的 8555 链，**与人工链无关**；保留它是为了同一环境内的可重复性，而不是为了「保护共享链」。

刻意选择**按文件**而不是按测试回滚：

- 文件内测试共享夹具（例如 `mint-identity.spec.ts` 先铸造、随后用同一收据去 my-nft 断言），按测试回滚会把下一个测试依赖的状态也抹掉；
- 快照/回滚作用于整条链，多个 worker 并发时 A 的回滚会覆盖 B 的写入。所以 `playwright.config.ts` 固定 `workers: 1`、`fullyParallel: false`，同一时刻只有一个文件在改链。

### 挖矿模式（interval mining）—— 必须恢复并回读断言

`make bootstrap` 在 `make verify` 之后把链切成 **1 s interval mining**（`ANVIL_BLOCK_TIME=1`，automine 关）。
这条链的绝大部分 spec 依赖它：没有出块，提交的交易永远不会上链，整片用例会一起超时。

少数 spec 需要「已广播但还没打包」的窗口，会临时 `anvil_setIntervalMining 0` + `anvil_setAutomine false`
（`swap-slow-wallet.spec.ts`、`transfer-recovery.spec.ts` 的 D1/D2）。**快照/回滚只恢复链上状态，
不恢复挖矿模式**（`anvil_snapshot` 不包含它），所以：

1. 需要冻结出块的 spec 用 [`chain.ts`](chain.ts) 的 `suspendMining()`；
2. `test.afterAll` 必须用 `try/finally` 调 `restoreMining()`，并在 `finally` 里用
   `readMiningMode()` **回读断言** `automine === SUITE_MINING.automine && intervalMining === SUITE_MINING.intervalMining`；
3. `isolateChain()` 在 `beforeAll`（取快照前）与 `afterAll`（回滚后）也会各自 `restoreMining()` 一次，
   所以即使某个文件的 `afterAll` 被跳过（worker 被杀、超时、异常退出），下一个文件仍会把链修回来。
4. **全局兜底只恢复、不判失败（2026-11-27）**：`isolateChain()` 注册的 `afterEach` 在每个用例结束后
   回读挖矿模式，不是套件基线就**先恢复、再 `console.warn`**（写明用例名、实际值与期望值），
   防止一个用例的遗留状态连坐整轮。它**刻意不断言失败**：本套件的 spec 允许在用例内
   `suspendMining()`、在 `afterAll` 才 `restoreMining()`（`swap-slow-wallet.spec.ts`、
   `transfer-recovery.spec.ts` 的 D1/D2 就是这么写的），逐用例判失败会把正常写法误报成泄漏。
   **归因仍由第 2 条负责**——新 spec 只要用了 `suspendMining()`，就必须自己
   `restoreMining()`（`afterAll` 的 `try/finally` 回读断言会红）；全局兜底只防连坐，
   不负责替你发现漏写。

2026-11-16 的两次全量 flake 就是这条泄漏：`afterAll` 里恢复 automine 的分支被跳过（或恢复成
automine=true 而不是套件默认的 interval mining），后续 spec 的交易再也没被打包。现在恢复失败会在
**泄漏的那个文件**里以 `[chain] mining mode not restored …` 失败，而不是让下一个文件神秘超时。
手工抢救：`pnpm e2e:reset-chain`（或 `cast rpc anvil_setIntervalMining 1 --rpc-url http://127.0.0.1:8555`）。

5. **改了 `e2e/chain.ts` 里的 hook 注册后，先跑 `pnpm exec playwright test --list`**（应报 177 条 / 23 文件）：
   Playwright 要求 `beforeEach` / `afterEach` 的**首参必须是对象解构**。把它改成 `_fixtures`
   之类的普通形参，整套 23 个 spec 会在**收集阶段**就变成 0 条（报 `First argument must use
the object destructuring pattern`），而 `tsc` / `eslint` / 单测全绿、发现不了
   （2026-11-27 复核时踩到）。`playwright test --list` 是这一步唯一可靠的检查。
   注意 `--list` 只证明「收集到了」不等于「会执行」：spec 内的 `test.skip` 仍计入总数。
   依赖短截止的 `tx-replaced.spec.ts` / `tx-recovery.spec.ts` 由 `playwright.config.ts`
   统一注入 `VITE_TX_DEADLINE_MS=4000`（与 `scripts/e2e-chain.mjs` 同值），所以
   `pnpm e2e` 和直接 `playwright test` 两个入口都会真跑它们（W-IF-07）。

不隔离的东西：浏览器 local storage（每个测试有独立 context）、`docs/product/screenshots/` 里的本地截图、构建产物、**挖矿模式**（靠上面的约定恢复，不靠快照）。截图是幂等覆盖写，不会跨运行累积。`.local/` 已被 Git 忽略。

## 同一时刻只跑一个 e2e 进程（文件锁）

`pnpm e2e` 在触碰链或启动 Playwright 前会先取排他锁（`../anvil/.anvil/8555/e2e.lock`，兄弟仓不存在时回退到系统临时目录），锁里写入 pid、启动时间与 cwd。后到的运行会打印 `[e2e-chain] waiting for another e2e run (pid N, started HH:MM:SS) …` 并每 2 秒轮询，最多等 15 分钟，持有者退出后自动继续；超时则给出可操作报错。原因：每个 spec 文件都在 `beforeAll` 对整条链 `anvil_snapshot`、`afterAll` `anvil_revert`，两个 run 并发会互相消费快照（`anvil_revert ... returned false`），把正常的代码报成假失败。正常结束、失败与 SIGINT/SIGTERM 都会释放锁；pid 已死或锁超过 30 分钟视为陈旧并自动接管（打印警告）。不要手动删除仍被存活运行持有的锁。

## 中断与脏链

- 正常失败/超时：Playwright 仍会执行 `afterAll`，链会回滚。
- 进程被强杀、8555 anvil 被重启或快照 id 失效：该文件的 `afterAll` 会报 `anvil_revert ... returned false`，链上可能留下该文件的写入。用 `pnpm e2e:reset-chain`（或 `make -C ../anvil stop PORT=8555 && make -C ../anvil bootstrap PORT=8555`）重建自动化链即可。
- **8555 被未知进程占用**：脚本拒绝 attach（没有 `.anvil/8555/anvil.pid` 证明这条链是本仓的），也不会 kill 它；报错会让人先停掉那个进程或改 `E2E_ANVIL_RPC`。
- **人工链（8545）自身重启过**：浏览器钱包缓存的 nonce 会失效，已签名未上链的交易可能永远 pending（2026-11-11 事故的另一半原因）。重启任何 anvil（包括 8545）后，先在钱包里「重置账户活动」/清掉 pending，再重新发交易。
- 手工验证快照可用（只对自动化链）：`cast rpc anvil_snapshot --rpc-url http://127.0.0.1:8555`，再 `cast rpc anvil_revert <id>`。

## 隔离验收记录（2026-11-11）

| 项                           | 命令                                                                          | 结果                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 第一遍                       | `pnpm e2e`                                                                    | **33 passed (1.3m)**；快照 `0x0`–`0x3` 全在 `http://127.0.0.1:8555`                       |
| 第二遍（同链，无 bootstrap） | `pnpm e2e`                                                                    | **33 passed (1.3m)**；快照 `0x4`–`0x7`（id 未重置 = 链未重启）                            |
| 自愈                         | `make -C ../anvil stop PORT=8555 && pnpm e2e`                                 | 自动 bootstrap 新链（pid 从 38606 变 46275），**33 passed (1.3m)**，快照重新从 `0x0` 开始 |
| 人工链不被触碰               | 两遍运行前后 `cast block-number` / `cast nonce 0x7099…` / `anvil_getAutomine` | 969 → 969、69 → 69、true → true（全程只读查询）；8545 pid 始终 13323                      |
| 8545 硬拒绝                  | `E2E_ANVIL_RPC=http://127.0.0.1:8545 pnpm e2e`                                | 立即 exit 1，`[e2e-chain] REFUSING TO RUN ...`，不发起任何 RPC                            |
| 发布包不泄漏自动化端点       | `unset E2E_ANVIL_RPC; pnpm build`                                             | 产物 grep `8555` = 0 命中（dev 变体构建同理）                                             |

## 产物

失败时 trace 在 `test-results/`；需要人工查看时，用例会把 390×844 截图写进 `docs/product/screenshots/`（该目录由 `.gitignore` 排除）。可重复运行的 Playwright 断言作为版本化回归证据。

空投的独立理论、合约线与前端线见 [空投三线校验](../docs/product/three-line/airdrop.md)：`scripts/verify/airdrop-contract.mjs` 与 `e2e/airdrop-numbers.spec.ts` 各覆盖 8 例，使用专用 8566 链；包括非整数金额、轮次/余额边界、重复铸造、真实失败回滚及本地快照零 Pages 请求。浏览器图片只作为本地排查产物。
