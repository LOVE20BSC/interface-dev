# 治理域 core 四页 三线校验（理论线 → 合约线 → 前端线）

> 任务来源：owner 2026-11-21 要求「完成治理激励铸币、提案、投票、提案铸币相关页面，先只覆盖 core 合约代码库；页面设计与交互参考旧库 LOVE20TKM，但不照搬，按新 core 的差异调整」。
>
> 初始验收覆盖 `/vote`、`/submit`、`/gov/rewards`、`/gov/proposal-rewards`，涉及 Core 的 `Vote`、`Submit`、`Mint`、`Phase` 和 `Stake`。12 月追加已知执行器的回调表单证据，行动域管理与参与页面仍是占位页。
>
> 三条线相互独立：§1 只用「§0 初始状态 + 页面输入 + core 合约的整数公式」手算；§2 只用 viem 直接打链（脚本不读前端任何计算结果）；§3 只读页面渲染出来的文字。同一用例的数值必须逐 wei 相等。
>
> **理论线的口径修正说明（如实记录）**：既有的治理·质押三线是「理论线写在前、实现按理论线写」；本轮是 owner 一个晚上的整体交付，理论线的公式与期望值**从 core 合约源码推导**（`Mint.sol:311-318 / 359-360 / 416-419`、`Submit.sol:76-99`、`Vote.sol:242-315`），**没有从实现反推**；但落盘时间与实现同批，不具备「先于实现」的时间戳证据。数值一致性由 §2（脚本独立打链）与 §3（spec 直读链、独立实现格式化规则）双向保证。

## §0 环境

| 项 | 值 |
| --- | --- |
| 验证链 | **专用本地链**（`chainId = 31337`）。下文复现示例使用 `8572`：`make -C ../anvil bootstrap PORT=8572`；地址、ABI 与 `coreParams` 通过 `ANVIL_EXPORT_DIR` 指向同一次部署 |
| 禁止 | **8545 人工链**（自动化永不触碰）、8555（e2e 套件自有链，跑前端线用）、8557（宿主保留链） |
| 地址簿 | `${ANVIL_EXPORT_DIR}/deployments/anvil31337_dev.json`；用 8572 示例时，`ANVIL_EXPORT_DIR=../anvil/.anvil/8572/export` |
| ABI | `${ANVIL_EXPORT_DIR}/abis/{Vote,Submit,Mint,Phase,Stake}.json` |
| 核心参数（dev） | `PRECISION = 1e18`、`SUBMIT_MIN_RATIO = 5e15`（0.5%）、`PROPOSAL_REWARD_MIN_VOTE_RATIO = 5e16`（5%）、`ROUND_REWARD_GOV_RATIO = ROUND_REWARD_PROPOSAL_RATIO = 5e14`（各 0.05%）、`VOTE_POOL_DIVISOR = 2`、`MAX_TITLE_LENGTH = MAX_DETAILS_LENGTH = 1024`、`MAX_CREATION_DATA_BYTES = 16384`、`SUBMIT_ROUND_LIMIT = 1000`（私有常量，界面不显示） |
| 历史合约基线 | core `f5707ce` 加上当时工作区的回调参数改动 |
| 历史部署地址 | `Vote 0x0DCd1Bf9A1b36cE34237eEaFef220932846BCD82`、`Submit 0xA51c1fc2f0D1a1b8494Ed1FE312d7C3a78Ed91C0`、`Mint 0x9A676e781A523b5d0C0e43731313A708CB607508`、`Phase 0xa513E6E4b8f2a923D98304ec87F64353C4D5C853`、`Stake 0xB7f8BC63BbcaD18155201308C8f3540b07f84F5e`、`MemberNFT 0x610178dA211FEF7D417bC0e6FeD39F05609AD788`、`TestLOVE20 0x8aCd85898458400f7Db866d53FCFF6f0D49741FF` |
| 操作账户 | anvil #0 `0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266`（= 身份 NFT #1、种子把**全部**流动性质押记在 memberId #1） |

2026-11-28 在从区块 0 部署的专用 8566 链复验，合约线 191/191。这是历史运行记录；复现时应另起专用端口，并让 `--rpc`、`ANVIL_EXPORT_DIR` 指向同一次部署。合约地址和来源查部署 JSON 的 `addresses`、`provenance`。当前脚本使用 `Stake.govPower`、`Stake.totalGovPower`。先前术语复验的临时链是 8567，回调参数复验的临时链是 8574，历史记录保留当时的接口名、块高和轮次。

## §1 理论线（先手算，再看链）

### §1.1 推举（`Submit`）

| 量 | 公式（合约行号） | 期望 |
| --- | --- | --- |
| 推举门槛 | `requiredGovPower = ceil(totalGovPower × SUBMIT_MIN_RATIO / PRECISION)`（`core/src/Submit.sol:83`） | `ceil(4472135954999579391818 × 5e15 / 1e18)` = **`22360679774997896960`**（页面 `22.3606`） |
| 能否推举 | `totalGovPower ≠ 0 且 govPower(member1) ≥ requiredGovPower`（`core/src/Submit.sol:67,90`） | `4472135954999579391818 ≥ 22360679774997896960` → **可以** |
| 正文上限 | `bytes(title) ≤ 1024`、`bytes(details) ≤ 1024`（`Submit.sol:278-284`） | 一个中文字 = 3 字节；页面按 UTF-8 字节计数 |
| 每轮名额 | 每个身份每轮 1 个（`MemberAlreadySubmitted`，`Submit.sol:334-344`） | 第二次推举必 revert |

### §1.1b 回调创建载荷（已知执行器插件）

提案执行地址命中地址簿里已注册的执行器时，`/submit/new` 固定使用回调模式，并按插件字段构造 `creationData`。合约要求 `abi.encode(结构体)` 的输出作为参数内容，字段顺序以 Solidity 接口为准。链群行动和链群服务的结构体各需要一个动态 tuple，当前页面仍按独立参数编码。LP 的结构体全部由静态字段组成，两种布局的字节相同。[ADR-0016](../../adr/0016-executor-payload-adapters.md#创建载荷的-abi)

**推举载荷固定 `0x`**：三个执行器的 `onProposalSubmitted` 都是 `ExecutorBase` 的空实现
（`ExecutorBase.sol:59-67`），所以已知执行器下页面不渲染「推举数据」，`submitData` 恒为 `0x`。

**回调的前置条件（页面先拦）**：`Submit._checkProposalBody` 对 Callback 只要求
`executor.code.length > 0`（`Submit.sol:296-299`，否则回滚 `CallbackExecutorNotContract`）。
页面因此对填完整的地址做一次 `eth_getCode`：`0x` = EOA → 红字 + 禁用主按钮；有代码 → 放行。
「有没有实现 `onProposalCreated`」合约不判（该函数 `onlySubmit`，也没有 ERC-165 / 能力位），前端无法确证，
仍由那次回调决定。

#### `LpExecutor.onProposalCreated`（`lpExecutor`）

| 量 | 公式（合约行号） | 期望 |
| --- | --- | --- |
| 载荷字段与顺序 | `LpCreationParams { address joinTokenAddress; uint256 govRatioMultiplier; uint256 minGovRatio; }`（`action/src/interfaces/ILpExecutor.sol:9-13`） | 页面三个字段按同一顺序编码 |
| 载荷长度 | `abi.encode(address,uint256,uint256)` = 3 × 32 = **96 字节**；合约常量 `CREATION_DATA_BYTES = 96`（`LpExecutor.sol:28`），长度不等直接 revert `InvalidCreationDataLength(length, 96)`（`:106`） | 填完三个字段后页面显示 `96 / 16,384 字节` |
| 期望编码 | 界面按「5 倍 / 0.03%」填，编码成 `abi.encode(pair, 5e18, 3e14)` = 地址右对齐左补零的 32 字节 + `5e18` + `3e14` | 与 viem `encodeAbiParameters` 逐字节相同（单测与 e2e 各自独立编码对拍） |
| 落链效果 | `_joinTokenAddressByActionId[token][actionId] = params.joinTokenAddress`（`LpExecutor.sol:124`），读取口 `joinTokenAddress(token, actionId)` | 读回**同一个**交易对地址 |
| 字段合法性（合约侧） | `joinTokenAddress ≠ 0`（`:114`）、必须由 `PAIR_FACTORY_ADDRESS` 部署（`:117`）、`minGovRatio ≤ 1e18`（`:120`）；`govRatioMultiplier` 无上限检查，`0` 表示行动激励不按治理权封顶（`:338-341`） | 页面只判格式与 `uint256` 范围，语义合法性由合约兜底（错误目录已映射这三条） |
| 投票附件 | `onProposalVoted` 对 `voteData.length != 0` revert `UnexpectedVoteData`（`LpExecutor.sol:147`） | 插件声明「不接受附件」：投票页不渲染填写框，只写一句说明（2026-12-06 二轮修正） |

#### `GroupActionExecutor.onProposalCreated`（`groupActionExecutor`）

| 量 | 公式（合约行号） | 期望 |
| --- | --- | --- |
| 载荷字段与顺序 | `GroupActionCreationParams { address joinTokenAddress; uint256 activationStakeAmount; uint256 maxJoinAmountRatio; uint256 activationMinGovRatio; uint256 verifierStakeAmount; uint256 verifierPunishmentRatio; uint256 providerTraceDepth; string[] verificationKeys; string[] verificationDescriptions; }`（`action/src/interfaces/IGroupActionExecutor.sol:12-22`） | 页面 9 个字段按同一顺序编码（7 个标量 + 2 个清单） |
| 期望编码 | `abi.encode(params)`。外层偏移 32 字节，结构体头 9 × 32 字节，随后是两个动态 `string[]` 的编码。两个清单均为空时总长 **384 字节**（`GroupActionManager.sol:62`） | 当前 G16 与单测对拍的是平铺参数，两个空清单时为 **352 字节**。正确布局见 ADR-0016 |
| 落链效果 | `joinTokenAddressByActionId` / `requiredGroupActivationStakeAmountByActionId` 等逐字段写入（`GroupActionManager.sol:86-99`），读取口 `joinTokenAddress(token, actionId)` | 浏览器写链读回待验收 |
| 跨字段规则（页面先拦） | `keys.length == descriptions.length`（`GroupActionManager.sol:191-200`），条数不一致回滚 `VerificationInfoLengthMismatch` | 页面把这条做成字段级报错（`list-length-mismatch`），按钮禁用 |
| 语义约束（合约兜底） | `providerTraceDepth ≤ MAX_PROVIDER_LAYERS = 7`，`joinTokenAddress` 非零且 `totalSupply()` 可读，`maxJoinAmountRatio` 与 `activationMinGovRatio` 均 ≤ `1e18`，`0 < verifierPunishmentRatio < 1e18`，验证项最多 16 条（`GroupActionManager.sol:63-86,191-200`） | 页面校验格式、列表元素和条数一致，合约校验业务限制 |
| 投票附件 | **可选**的 32 字节 `uint256 verifierId`（`GroupActionVerify.sol:450-465`）。空值表示不指定验证人，非空但长度 ≠ 32 时回滚 `InvalidVoteDataLength` | 投票页给一个可选的「投票给哪个验证人」输入，留空时不附带 `voteData` |

#### `GroupServiceExecutor.onProposalCreated`（`groupServiceExecutor`）

| 量 | 公式（合约行号） | 期望 |
| --- | --- | --- |
| 载荷字段与顺序 | `GroupServiceCreationParams { address actionTokenAddress; uint256 govRatioMultiplier; uint256 publicVerifierRatio; uint256[] providerIncentiveRatios; }`（`action/src/interfaces/IGroupServiceExecutor.sol:15-20`） | 结算来源、治理权倍数、公共验证人比例之后，是 Provider 激励比例数组 |
| 可见比例输入 | 固定显示第一层、第二层两个百分数输入框，初始值均为 `0`。`percent` 口径为 `20.5` → `205000000000000000`，`10` → `100000000000000000` | 两个输入按层顺序生成数组，`0` 表示该层不配置激励 |
| 数组规范化 | 从末尾删除值为 `0` 的层。`0/0 → []`、`20.5/0 → [205000000000000000]`、`20.5/10 → [205000000000000000, 100000000000000000]` | 页面预览、表单校验与交易 `creationData` 使用同一份规范化结果 |
| 跨层规则 | `第二层 > 0 ⇒ 第一层 > 0`。比较前把两个百分数精确换成 `uint256` 定点值，禁止用浮点数判断 | 第二层有值、第一层为 `0` 时在比例字段下提示并禁用推举；恢复第一层大于 `0` 后恢复提交 |
| 载荷长度 | 单个动态 tuple：外层偏移 32 字节；结构体头 128 字节（3 个静态字 + 动态数组偏移）；数组再占长度字 32 字节和每层 32 字节。总长 = **192 + 32 × 规范化后的层数** | 空数组 `0/0` = **192 字节**，满足 `CREATION_DATA_MIN_BYTES`；一层 `20.5/0` = **224 字节**；两层 `20.5/10` = **256 字节** |
| 期望编码 | `abi.encode(GroupServiceCreationParams(...))`，即 `encodeAbiParameters([{ type: 'tuple', components }], [params])` | 外层首个 32 字节字为 `0x20`。Contract line 与 G16 必须拒绝平铺四参数的旧布局 |
| 落链效果 | 可用 `actionTokenAddress`、`govRatioMultiplier`、`publicVerifierRatio`、`providerIncentiveRatios` 读回四项参数（`GroupServiceExecutor.sol:73-99,611-638`） | 每组输入提交后，`providerIncentiveRatios(token, proposalId)` 必须逐 wei 等于上面的规范化数组 |
| 语义约束（合约兜底） | `actionTokenAddress` 为本社区代币或其直接子币，`0 < publicVerifierRatio < 1e18`（`GroupServiceExecutor.sol:612-624`）。每层及比例合计均 ≤ `1e18`，最多 7 层（`:585-596`） | 页面校验格式与数组元素，合约检查比例上限和代币关系 |
| 投票附件 | `onProposalVoted` 对非空 `voteData` 回滚 `UnexpectedVoteData`（`GroupServiceExecutor.sol:642-652`） | 与 LP 行动相同，页面用一行提示说明附件限制 |

### §1.2 投票（`Vote`）

| 量 | 公式（合约行号） | 期望 |
| --- | --- | --- |
| 当轮累计票数上限 | `maxVoteAmount = Stake.govPower(token, currentPhase, member1)`（`core/src/Vote.sol:115,315`） | `4472135954999579391818`（当轮已投为 0 时，「还能投」为 `4,472.13`） |
| 累计检查 | `本轮已投 + 本次 ≤ 本次调用读取的 maxVoteAmount`，超出 revert `VoteLimitExceeded`（`core/src/Vote.sol:280-284`） | 用例投 100 票：`100e18 ≤ 4472135954999579391818` → 通过；投 `max+1` → revert |
| 单提案票数 | 同一提案可累加（`Vote.sol:286-289`） | 投 100 → `voteAmountByProposalId = 100e18` |
| 激励预留触发 | **本轮第一票**时 `Mint.reserveRoundReward`（`Vote.sol:302-305`） | 投完后 `Mint.govReward(round) > 0` |
| 加速份额 | 首次投票记录 `Stake.validBoostShares`；本次种子无加速质押 → 0（`Vote.sol:262-275`） | `voterBoost = 0`、`totalVoterBoost = 0` |

### §1.2b 治理首页「我的投票」卡

| 量 | 公式（合约行号） | 期望 |
| --- | --- | --- |
| 本轮已投 | `voteAmountByMemberId(token, round, member1)` | 投票后 `100e18`（卡片显示 `100`）。投票页用 `maxVoteAmount − 本轮已投` 计算「还能投」，本例为 `4372135954999579391818`（`4,372.13`）。 |
| 记录页 `/vote/records` | 同一组读数（`votedProposalIdsByMemberId` + `voteAmountByProposalId` + 标题），一页 10 轮 + 加载更多 | `治理第 R 轮`、`我的投票 100`、`占该提案票数 100%` |
| 按轮记录 | `votedProposalIdsByMemberId(token, round, member1, 0, 50, false)` → (提案 id 列表, 我在每个提案的票数, 总数)（`Vote.sol:183-197`） | 投票那一轮返回 `[1]`、`[100e18]`、`1` |
| 占该提案票数 | `myVoteSharePercent(我的票数, Vote.voteAmountByProposalId(round, 提案))` —— **分母是该提案的总票数**（owner 2026-11-21 更正；不是该轮总票数） | 本用例只有我投票 → `100e18 / 100e18` → `100%`；单测 `my-votes-share.test.ts` 用 100/400 证明分母不是轮总票数 |
| 标题 | `Submit.proposalInfosByProposalIds(token, [ids])` 的 `body.title`（`ISubmit.sol:157-160`） | 与提案标题逐字相同 |

### §1.3 治理激励（`Mint`）

设预留时刻 `available = MAX_SUPPLY − totalSupply − reservedAvailable`（`Mint.sol:421-428`；种子态 `available = 9000004500000900000090000003`）：

| 量 | 公式（合约行号） | 期望（wei） |
| --- | --- | --- |
| 本轮治理激励池 | `gov = floor(available × ROUND_REWARD_GOV_RATIO / PRECISION)`（`Mint.sol:114`） | `4500002250000450000045000` |
| 投票池 / 加速池 | `votePool = gov / 2`、`boostPool = gov − votePool`（`Mint.sol:359-360`） | `2250001125000225000022500` / `2250001125000225000022500` |
| 我的投票激励 | `floor(votePool × memberVotes / totalVotes)`（`Mint.sol:363`） | 只有 member1 投 100 票 → `2250001125000225000022500`（页面 `2,250,001`） |
| 我的加速激励 | `totalVoterBoost == 0 → 0`（`Mint.sol:365-367`） | `0` |
| 铸造条件 | 轮次已结束（`currentPhase > round`）、未铸、金额 > 0（`Mint.sol:468-510`） | 推一轮后可铸；重复铸 revert `MemberRewardAlreadyMinted` |
| 批量 | `mintGovRewards(rounds[])` 逐轮，任一失败整笔回滚（`Mint.sol:291-309`） | 只传确认可铸的轮次 |

### §1.4 提案激励（`Mint` 的提案侧）

| 量 | 公式（合约行号） | 期望 |
| --- | --- | --- |
| 本轮提案激励池 | `proposal = floor(available × ROUND_REWARD_PROPOSAL_RATIO / PRECISION)`（`Mint.sol:115`） | `4500002250000450000045000`（页面 `4,500,002`） |
| 门槛 | `minVoteAmount = ceil(totalVoteAmount × PROPOSAL_REWARD_MIN_VOTE_RATIO / PRECISION)`（`Mint.sol:416-419`） | 总票数 `100e18` → `ceil(100e18 × 5e16 / 1e18)` = `5e18`（页面 `5`） |
| 单个提案份额 | `floor(pool × proposalVotes / totalVotes)`（`Mint.sol:311-318`） | `100e18/100e18 = 1` → `4500002250000450000045000`（页面 `4,500,002`） |
| 是否达标 | `voteAmount > 0 且 ≥ minVoteAmount`（`Mint.sol:395-404`） | 100 ≥ 5 → **达标** |
| 谁能铸 | 只有提案的 **`executor`** 可以调用 `mintProposalReward`（`onlyProposalExecutor`）。调用时另行传入 `recipient` | 前端不给铸造按钮。执行地址与接收方分开描述 |
| 不达标怎么办 | 合约允许任何人调用 `burnProposalReward`。票数为 0 或已达到门槛时静默返回（`Mint.sol:152-191`）。页面只给 **NoCallback、未结算、票数 > 0 且低于本轮门槛**的行显示「销毁这部分」。票数为 0、已铸造、已销毁、Callback 与未知执行模式都不给销毁按钮。成功回执后，同一 Mint、社区代币、轮次和提案在页面会话内永久只读，无论事件中存在还是缺少 `ProposalRewardBurned`；精确匹配事件的真实金额优先于后到旧读 | 只有四条件同时满足的行提供销毁。Callback 与未知执行模式只读。达标 NoCallback 只写授权铸造地址和接收方。没有事件时保留正常读取状态但不恢复销毁入口 |

每一轮从零累计已投票数。治理权变化后，已经投出的票照原数计入结果。

## §2 合约线

> 脚本 `scripts/verify/gov-core-contract.mjs` 支持通过 `--rpc` 指定专用临时链，拒绝 8545、8555 和 8557。复现示例使用 8572。
> 无链预检：`node scripts/verify/gov-core-contract.mjs --offline`。它动态导入 Anvil 导出中的 ABI，编码关键调用并核对事件、错误与当前函数名，不建立 RPC 连接。
> 运行：另起专用链后，把 `ANVIL_EXPORT_DIR` 指向该端口的 `export`，再执行 `node scripts/verify/gov-core-contract.mjs --rpc <该链 RPC>`。地址、ABI 和 `coreParams` 必须取自同一次 Anvil 导出。

跑法：viem test client + `anvil_mine`；每组 `snapshot`/`revert`，跑完链状态逐 wei 回到跑前；先关 interval mining 再开 automine（顺序反了 anvil 会忽略 `setAutomine`），`finally` 恢复原值。

2026-12-11 新增用例组 C。脚本从同一份公开 Anvil 导出加载 `GroupServiceExecutor` ABI 和 `GROUP_SERVICE_EXECUTOR_ADDRESS`，在独立 snapshot 中先用成员 1 在三个连续阶段分别推举 `0/0`、`20.5/0`、`20.5/10` 的单个动态 tuple。每组同时断言 `ServiceActionCreated`、`actionTokenAddress`、`govRatioMultiplier`、`publicVerifierRatio`，并逐项读取 `providerIncentiveRatios`。专用 8566 独立验收结果为 **221/221 PASS**，三个比例输入分别读回 `[]`、`[205000000000000000]`、`[205000000000000000, 100000000000000000]`。

| 项 | 结果 |
| --- | --- |
| 2026-12-02 冻结导出 | Anvil export 提交 `3af1b728ac3f119271b1ae10a6431a1c65306775`（`3af1b72`），export tree `81897b8b28b17f52356519bf09fd10d816c4e1d9`。隔离 8582 使用 Anvil `bec04f8`、core `644aaeb`、Action `6f7259a`、Group Chat `25bf03c` 完成 pinned deployment。deployment JSON SHA-256 为 `44e2ef62aacba37549c1264a63551629695e73c2c6ad8d70b3905d34de2a0696`，`VERIFIED.md` SHA-256 为 `ce5474641ce9113fea47b5062b9f06b4993e0f477b544c02ab68393bc52a215d`，verification 为 36 个 runtime fingerprint 加 131 个附加检查，共 **167 行 PASS**。正式仓 `pnpm sync:anvil` 与 `pnpm abis:check` **PASS**，manifest SHA-256 为 `ff381a15c13ffe61a8b07ae733b3a161f400075fa1429724a46f1c47ff62b86f`，覆盖 21 个导出 ABI。`pnpm gen:errors --check` 为 248 个 selector。`--offline` **PASS**，编码 `Submit.submitNewProposal`、`Vote.vote`、`Mint.mintGovReward`、`Mint.mintProposalReward`、`Stake.stakeLiquidity`，核对事件、错误与 `Stake.govPower` / `totalGovPower`。`pnpm check` **PASS**（171 个测试文件、1,192 项）。正式 prod build **PASS**，build id `mx5w1m9r-0522133a`，首屏 159.7 kB gzip；E2E dev build 首屏 161.1 kB gzip，高于 161 kB dev 目标并触发 WARN，但低于 200 kB 硬上限。同一 pinned deployment 的 live core contract line 为 **191/191 PASS**，脚本内起始与结束均为区块 642、阶段 6 |
| 2026-12-11 8566 | 专用 Anvil 部署与前端开发地址簿一致。`scripts/verify/gov-core-contract.mjs --rpc http://127.0.0.1:8566` **221/221 PASS**。用例组 C 的 `0/0`、`20.5/0`、`20.5/10` 分别读回 `[]`、`[205000000000000000]`、`[205000000000000000, 100000000000000000]` |
| 历史 8566 | 起始区块 247、治理第 3 轮，**191/191 PASS**，各用例回滚后回到起始区块 |
| 历史 8574 | **191 PASS / 0 FAIL**。新增 `ProposalCreated.creationData` 读回断言，期望 `0x`，实际 `0x`。阶段依次推进 3→4→5→6，最后回到起始区块 296、治理第 3 轮 |

历史 8574 运行的分节记录如下。当时的接口名保留。

| 节 | PASS | 验证内容 |
| --- | --- | --- |
| §0 | 4 | `ownerOf(1)`、`ownerOf(5)`、无治理权成员 `canSubmit=false`、无 NFT 账户余额 0 |
| §1 | 7 | `SUBMIT_MIN_RATIO=5000000000000000`；`totalGovVotes=govVotes(1)=4472135954999579391818`；`required=ceil(total×ratio/1e18)=22360679774997896960`；`canSubmit(1)=true` |
| §2 | 16 | `proposalIds` 0→1、`ProposalCreated.proposalId=旧 count+1`、`authorId=1`、`creationData=0x`、`isSubmitted=true`、`proposalIdBySubmitterId=1`；同轮再推举回滚 `MemberAlreadySubmitted(0xc3487d0d)` 且三个参数逐个相等 |
| §3 | 23 | 投 `1e21` 后三个票数读数相等；`maxVoteAmount ≥ 累计`；`max+1` 回滚 `VoteLimitExceeded(0xb60c38d3)` 且参数逐字相等；`VoteCast` 4 项；`voterBoost=totalVoterBoost=1e21` |
| §4 | 30 | 投票前 `rewardAvailable=9000004500000900000090000003`、`govReward=0`；第一票后 `gov=proposal=4500002250000450000045000`（= `floor(available×5e14/1e18)`）；`totalRewardReserved` 增量 = `9000004500000900000090000`；`RoundRewardReserved` 逐字相等；预留后 `rewardAvailable` 恰好减少 `gov+proposal` |
| §5 | 11 | 按 `phaseInfo(next).startBlock − 当前块` 推进；`currentPhase` 恰 +1；`isRoundEnded(旧轮)=true`、`isRoundEnded(新轮)=false`（三轮各验） |
| §6 | 67 | 三轮 + 多投票人：`votePool+boostPool=gov`、`voteReward=floor(votePool×memberVotes/totalVotes)`、`boostReward=floor(boostPool×voterBoost/totalVoterBoost)` 与 `govRewardByMemberId` 三项逐一相等；`mintGovReward` 返回值/`balanceOf` 增量/`totalRewardMinted`/事件 4 项全等；重复铸回滚 `MemberRewardAlreadyMinted(0xc157061f)`；批量 `mintGovRewards` 返回数组与到账金额相等 |
| §7 | 28 | 双投票人：`totalVote=4695742752749558361458`、`minVoteAmount=ceil(total×5e16/1e18)=234787137637477918073`；达标提案 `settlement.amount=floor(pool×票/总票)=4285716428571857142855187`、未达标为 0/Unsettled；对未达标 `burnProposalReward` → `status=2`、金额 `214285821428592857189812`、事件逐字相等；**重复销毁不 revert 且不重复扣减** |
| §8 | 5 | `totalVoterBoost=0` 的轮次 `burnUnusedBoostReward` 销毁 `gov−gov/2 = 2250001125000225000022500`；重复调用不重复销毁 |

合约线发现的**口径注意事项**（写进规范/文档，不改变本轮页面）：

1. **`Phase.sync()` 会把下一阶段拉长**：automine 下出块远快于 1 秒/块，实测 620 / 744 / 756 块。任何跨阶段验证都不能按 `120×n` 算目标块，必须用 `phaseInfo(next).startBlock` 现算。前端页面不依赖固定阶段长度（只写「约 X 分钟」），无影响。
2. **两个池子各自 floor**：`gov+proposal == floor(available×(0.05%+0.05%))` 只在 `available mod 2000 < 1000` 时成立（本链 3 个抽样点恰好成立）；一般情形可能差 1 wei。页面不展示这个恒等式，无影响。
3. **奇数 `govReward`**：`votePool=floor(gov/2)`、`boostPool=gov−votePool`（多 1 wei 进加速池）——`domain/gov-core#govRewardPools` 与之一致。
4. **`validateProposalDraft` 没有建模 `CallbackExecutorNotContract`**：`executorMode=Callback` 时 `executor` 必须有代码。前端不预检字节码（要多一次 RPC，且用户改地址时输入框每敲一下都会触发读），由合约判定；`errors.generated.ts` 已把该 selector 映射成「回调执行地址不是合约」的中文文案，回滚时直接显示。

## §3 前端线

> 复现示例使用专用 `http://127.0.0.1:8572`，账户为种子身份 NFT #1 的持有人。不要用 8545 人工链或 8555 套件链做这条三线复验。

| 用例 | 覆盖 | 断言口径 |
| --- | --- | --- |
| G1 | `/vote` 空态 → `/submit/new` 填表推举 → `/vote/:id` 投 100 票 → 回执 → 返回 `/vote` | 回执是 `本次合计投出 100 票`。返回列表时显示 `我已投 100 票`、`该提案本轮共 100 票` 与本轮剩余额度，无需重载页面。`expectedAmount()` 独立实现格式化规则 |
| G2 | 推举和投票四档截图（`suspendMining` 冻结当轮再拍） | `gov-core-submit-submitted-*`、`gov-core-submit-history-*`、`gov-core-vote-voted-*`、`gov-core-vote-detail-*` 各四张（390×844 / 1280×800 × 浅/深） |
| G3 | `anvil_mine` 推一轮 → `/gov/rewards` 出现可铸造行 → 铸造（真实交易）→ 行变「已铸造」 | `1 轮可铸造` → `2,250,001` → `已铸造` / `0 轮可铸造` |
| G4 | `/gov/proposal-rewards` 默认上一轮 → 池 / 总票数 / 门槛 / 行金额 / 达标说明 → `prev` 到空轮 → `next` 回 | `4,500,002` / `100` / `5` / `100 / 5` / `待结算` |
| G5 | `/gov` 「我的投票」卡显示本轮已投、记录预览和完整记录入口 | 已投按当轮读回值校验，记录只预览两轮 |
| G6 | `/vote/records` 独立记录页：标题 + 「去投票」+ 按轮分组（轮次行 / 编号标题 / 我的投票 / 占该提案票数） | `治理第 R 轮`、`#1 …`、`我的投票 100`、`占该提案票数 100%` |
| G7 | 本轮分给两个提案 100 与 50 票 → 承诺解锁期从 1 提到 2 → 给第二个提案再加 50 票 → 切轮并重新推举 | 上限翻倍，已投仍为 150 票，加票回执为 `本次合计投出 50 票`。切轮后旧轮共 200 票，新轮已投 `0 票`、还能投 `8,944.27 票`。留在原详情页时，表单在新一轮重新推举成功后恢复，分别显示创建人和当轮推举人 |
| G8 | `/gov/proposal-rewards` 销毁未达门槛的提案激励 | 两个提案分别得 100 票、1 票，门槛为 5.05 票。为后者确认销毁后，页面收起销毁入口，链上销毁增量等于按 1 票分得的提案激励 |
| G9 | 加速质押并投票，下一轮在 `/gov/rewards` 查看治理激励 | 投票激励和加速激励分别按各自的池与占比核对，加速激励大于零，页面有铸造入口 |
| G12 | 资格不足、历史提案推举状态读取失败与恢复、同轮推举及切轮 | 两页资格不足时给质押入口。读失败时不给行内推举按钮。推举后显示 `本轮已推举`，留在原页切轮后恢复推举按钮 |
| G13 | `/vote` 和 `/vote/:id` 的阶段读取失败与恢复 | 两页给出「重试」，恢复后分别显示额度和提案 |
| G14 | `/vote` 和 `/vote/:id` 单独读不到提案总票数 | 额度和「我已投」仍可读，总票数显示 `—`，详情仍有投票入口。点对应「重试」后，列表恢复显示 `该提案本轮共 0 票`，详情显示 `0 票` |
| G15 | 链上夹具创建正常 Callback 提案 → `/vote` 列表「去投票」→ 详情可投票（该执行器不收附件） | 先处理 `Phase == 0` 的创世前哨兵：按 `ORIGIN_BLOCKS` 推到首个阶段并 `sync`，确认轮次大于 0 后才创建行动。使用已部署 `LpExecutor` 和有效 `pair`，创建接口为 `onProposalCreated(address,uint256,bytes)`，`creationData = abi.encode(pair, 1e18, 0)`，创建后 `joinTokenAddress` 返回同一 `pair`。列表给「去投票」入口，说明句是「这个提案执行地址不接受投票数据，直接投票就行」；详情渲染额度与票数输入，**不渲染投票数据填写框**（只给一句说明），且没有只读卡；用例不真的提交投票（`LpExecutor.onProposalVoted` 对非空载荷回滚 `UnexpectedVoteData`）。夹具快照后回滚 |
| G16 | `/submit/new` 依次填 `LpExecutor` / `GroupActionExecutor` / `GroupServiceExecutor` 三个地址 → 「按字段填」→ 检查编码和字节数 → 切「原始数据」再切回 → 检查 `?executor=` 深链、回调地址预检、字段错误 → 用 `LpExecutor` 真实推举 | 链群行动继续对拍既有平铺参数的预览字节，链群服务对拍单个动态 tuple 及两个可见输入。LP 分支显示 `96 / 16,384 字节`，提交后检查推举回执并通过 `LpExecutor.joinTokenAddress` 读回同一交易对。截图为 `gov-core-submit-structured-*` 与 `gov-core-submit-executor-picker-*` |
| G17 | `/submit/new` 选择链群服务 → 先验证 `0/10` 被拦、小于 100 的单框 `2,5` 被格式错误拦住且不生成隐藏层、清空层被拦，再恢复 `0/0` 真实推举；下一轮填 `20.5/10` 真实推举 | 两个可见比例输入默认都是 `0`。`0/0` 的单个动态 tuple 为 192 字节，读回空数组；`20.5/10` 为 256 字节，读回 `[205000000000000000, 100000000000000000]`。浏览器回归覆盖浅深主题与手机、桌面视口，并核对真实回执和链上数组读回 |

2026-12-11 更新 G17：链群服务页面、单测与 8566 脚本都按单个动态 tuple 实现。`E2E_ANVIL_RPC=http://127.0.0.1:8566 pnpm e2e e2e/gov-core-numbers.spec.ts --grep 'G16|G17'` 为 **2/2 PASS**，G17 的 `0/0` 与 `20.5/10` 两次真实推举均有回执和数组读回，并在手机与桌面视口、浅色与深色主题下覆盖页面状态。固定比例输入将 `2,5` 和 `2，5` 判为格式错误，G17 覆盖 `2,5` 错误提示、`0/0` 和两层比例的真实推举与数组读回。链群行动仍保留既有平铺编码，本轮没有改变它的表单路径或写入行为。[G16/G17 源码](../../../e2e/gov-core-numbers.spec.ts) · [ADR-0016 ABI 复核](../../adr/0016-executor-payload-adapters.md#创建载荷的-abi)

历史 8566 浏览器回归中，`gov-core-numbers.spec.ts` **12/12 通过**，不含本轮新增的 G15。当时验收截图覆盖投票列表和详情的浅色、深色、手机与桌面。 [投票列表](../screenshots/gov-core-vote-voted-dark-mobile.png) · [投票详情](../screenshots/gov-core-vote-detail-light-desktop.png)

2026-12-02 当前源码快照（前端 HEAD `0bf2fd5`）已增加 G15 及对应 UI 单测，离线测试也核对了 `Phase.ORIGIN_BLOCKS()`、`LpExecutor.onProposalCreated` 和 `joinTokenAddress` 的导出接口。新 Action pin `6f7259a` 的最终正式候选全量实测 **178/178 passed（15.9m，0 failed，0 skipped）**，G13/G14/G15 均通过，其中 G15 为第 73 项、用时 16.0s，流动性 spec 16/16。首轮曾因隔离 runner 漏放 sibling Dex 夹具 `out/WETH9Configurable.sol/WETH9Configurable.json`，在用例 114 进入页面操作前失败；补齐同 pin 夹具后该用例与全部 178 项均通过，日志为 `full-e2e-owned-20261202T092047Z.log`。

2026-12-06（本轮，ADR-0016）在 8555（复用链 + 复用 preview，build id `e2e-e5891c79de-b7f9ae2f0f`）实测 `e2e/gov-core-numbers.spec.ts` **14/14 passed（5.1m，EXIT 0）**；新增 **G16** 用时 11.4s（含 4 张 `gov-core-submit-structured-*` 截图与一次真实推举）。同一轮发现并修正 **G15 一条从未跑过的错断言**：`VoteDetailPanel#canSubmit` 要求票数输入合法，空输入时主按钮本就禁用，原断言直接要求可点；改为「空输入禁用 → 填 1 票后启用」（G15 不提交投票，因此不触碰 `LpExecutor.onProposalVoted` 的 `UnexpectedVoteData` 边界）。`gov-core-callback-detail-*` 四张按「已填 1 票」状态重拍。

当前 pin 已生成并登记 G15 截图：`docs/product/screenshots/gov-core-callback-list-{light,dark}-{mobile,desktop}.png` 与 `docs/product/screenshots/gov-core-callback-detail-{light,dark}-{mobile,desktop}.png`。八张均为 390×844（移动）或 1280×800（桌面），并已逐张检查列表只读说明、详情只读说明、主题和布局；它们来自最终 `178/178` 全量运行中的第 73 项。

独立执行命令与环境要求：

```bash
# 无链 ABI 预检；不需要 Anvil，也不应打开 socket
node scripts/verify/gov-core-contract.mjs --offline

# live contract line；复现示例使用专用 8566，并让导出目录与该链匹配
make -C ../anvil bootstrap PORT=8566
ANVIL_EXPORT_DIR=../anvil/.anvil/8566/export \
  node scripts/verify/gov-core-contract.mjs --rpc http://127.0.0.1:8566

# 前端线 G17。确认开发地址簿与 8566 部署一致，再运行用例。
pnpm exec playwright install chromium
E2E_ANVIL_RPC=http://127.0.0.1:8566 pnpm e2e e2e/gov-core-numbers.spec.ts --grep "用例 G17"
```

`E2E_ANVIL_RPC` 只选择 Playwright 访问的端点。前端地址仍来自 `src/config/network/anvil31337_dev/network.json`，所以必须先用同一次 Anvil 的导出运行 `pnpm sync:anvil`，让页面与测试端点使用同一部署。`ANVIL_EXPORT_DIR` 必须指向这份导出。

实跑（2026-11-21 07:30 前后，8555，复用链与 preview）：

```
Running 4 tests using 1 worker
  ✓ 1 用例 G1 · /submit 推举提案 → /vote 投 100 票（同一轮真实写链） (7.7s)
  ✓ 2 用例 G2 · 治理核心：推举 / 投票两态的验收截图 (7.5s)
  ✓ 3 用例 G3 · 推进阶段后 /gov/rewards 铸造治理激励 (10.4s)
  ✓ 4 用例 G4 · /gov/proposal-rewards 提案激励结算（上一轮） (4.2s)
  6 passed (1.5m)   EXIT=0     # 2026-11-21 增补 G5（我的投票卡）+ G6（/vote/records）
```

同一条 8555 链第二遍：`4 passed (49.1s) EXIT=0`；跑后回读 `automine=false`、`intervalMining=1`（挖矿模式未泄漏）。**8545 全程未被自动化触碰。**

历史回调参数复验使用 8574 临时链。G1–G6 均通过，G2 重拍了推举和投票成功状态的八张截图。

## §4 三线对照表

| 用例 | 理论值（wei） | 合约值（wei） | 前端值（页面字符串） | 结论 |
| --- | --- | --- | --- | --- |
| 推举门槛 | `22360679774997896960` | 同左（§1，ceil 定义式独立复算） | `22.3606`（`gov-submit-eligibility-threshold`） | ✅ |
| 推举成功 | `proposalId = 旧 count + 1`、`isSubmitted = true` | 同左（§2，15 条） | 回执 `提案 #1「…」已经推举进本轮。`；`gov-submit-submitted` | ✅ |
| 同轮再推举 | revert `MemberAlreadySubmitted` | `0xc3487d0d`，参数 `(token, round, 1)` | 不覆盖（页面只渲染一次表单；合约兜底） | ✅ |
| 投票（前端线） | `voteAmountByProposalId = voteAmountByMemberId = totalVoteAmount = 100e18` | 前端线场景的链上读数与理论值相等 | 回执 `提案 #1：100 票` / `本次合计投出 100 票`；页面 `我已投 100 票`、`该提案本轮共 100 票` | ✅ |
| 投票（合约线独立场景） | 该脚本独立使用 `1000e18` 输入并按同一公式核对三笔读数 | 三笔读数均等于 `1000e18` | 前端线不复用该场景 | ✅ |
| 超额投票 | revert `VoteLimitExceeded` | `0xb60c38d3`，参数与手算逐字相等 | 前端本地拦截（`validateVoteAllocation`），不发交易 | ✅ |
| 投票额度 | 未投票时，`maxVoteAmount = 4472135954999579391818` | 同左 | 「本轮已投」`0 票`，「还能投」`4,472.13 票`（`gov-vote-quota-used` / `gov-vote-quota-remaining`） | ✅ |
| 激励预留 | `gov = proposal = floor(9000004500000900000090000003 × 5e14/1e18) = 4500002250000450000045000` | 同左（§4，30 条；`RoundRewardReserved` 逐字相等） | 页面不展示池子（只在提案激励页展示提案池） | ✅ |
| 我的投票激励 | `2250001125000225000022500` | 同左（§6） | `2,250,001`（`gov-rewards-vote-<round>`） | ✅ |
| 我的加速激励 | `0`（种子无加速质押） | 同左 | `0` | ✅ |
| 铸造治理激励 | `voteReward+boostReward = 2250001125000225000022500` | 同左（`balanceOf` 增量、`totalRewardMinted`、事件全等） | 回执 `治理第 R 轮：2,250,001 TestLOVE20`，行变「已铸造」 | ✅ |
| 重复铸造 | revert `MemberRewardAlreadyMinted` | `0xc157061f` | 行按钮已消失（不可再点） | ✅ |
| 提案激励池 | `4500002250000450000045000` | 同左 | `4,500,002`（`gov-proposal-rewards-pool`） | ✅ |
| 提案门槛 | `ceil(100e18 × 5e16/1e18) = 5e18` | 同左（多投票人场景为 `234787137637477918073`） | `5`（`gov-proposal-rewards-threshold`）；行 `100 / 5` | ✅ |
| 达标提案份额 | `4500002250000450000045000` | 同左（§7：`floor(pool×票/总票)`） | `4,500,002` + 说明「票数已过门槛，由提案执行地址授权铸造并指定接收方。」 | ✅（历史页面数值）；当前静态文案由单测覆盖 |
| 未达标提案销毁 | `ceil` 门槛不足的份额 | 同左（`status=2`、`totalRewardBurned` 增量、事件逐字相等；重复销毁不 revert） | G8 覆盖从页面销毁低票提案激励 | ✅ |
| `burnUnusedBoostReward` | `gov − gov/2` | 同左（§8） | 前端线不覆盖（页面没有入口） | ✅（合约线覆盖） |
| 我的投票卡 · 本轮已投 | `voteAmountByMemberId` | 同左（§1.2b / §3 G5） | `100`（`gov-my-votes-used`，若当前轮已切换则为 `0`） | ✅ |
| 记录（卡片预览两轮 / `/vote/records` 全量） | `votedProposalIdsByMemberId` + `voteAmountByProposalId`（分母=提案总票数） | 同左（§3 G5/G6） | 卡片 `查看全部投票记录 >>`。记录页 `治理第 R 轮`、`#1 …`、`我的投票 100`、`占该提案票数 100%` | ✅ |
| 创建载荷长度（G16） | `abi.encode(address,uint256,uint256) = 96` 字节 | 同左：`LpExecutor.onProposalCreated` 按 96 字节解码 | `96 / 16,384 字节`（`gov-submit-creation-encoded-counter`） | ✅ |
| 创建载荷内容（G16） | `abi.encode(pair, 1e18, 0)` | 同左：`joinTokenAddress(token, id)` 读回 `pair` | 编码结果整串与 viem 独立编码相等（`gov-submit-creation-encoded`） | ✅ |
| 链群行动创建载荷（G16） | `abi.encode(GroupActionCreationParams(...))`，单个动态 tuple，两个清单为空时为 384 字节 | 合约按结构体解码，正确编码已离线对拍 | 当前 G16 比较平铺参数的预览字节 | tuple 对齐另案处理，当前输入路径与写行为未改 |
| 链群服务 `0/0` | 单个动态 tuple，空数组 **192 字节** | 8566 用例组 C 已写入 `0/0 → []` 的真实创建与读回 | G17 默认两个 `0`，检查 192 字节预览、空数组读回与四档截图 | ✅ |
| 链群服务 `20.5/0` | 单个动态 tuple，末尾 0 省略，**224 字节** | 8566 用例组 C 已写入 `[205000000000000000]` 并读取 | 编码单测覆盖一层结果；G16 的两层样例不替代此用例 | ✅（合约线 + 编码单测） |
| 链群服务 `20.5/10` | 单个动态 tuple，两层保留，**256 字节** | 8566 用例组 C 已写入 `[205000000000000000, 100000000000000000]` 并读取 | G17 真实推举、256 字节预览、数组读回与四档截图 | ✅ |
| 投票附件能力 | LP 和链群服务对非空 `voteData` 回滚 `UnexpectedVoteData`。链群行动接受空值或 32 字节验证人编号 | 三个回调的源码见 §1.1b | G15 检查 LP 隐藏附件框，组件单测核对另两个插件的可见性，注册表单测比较链群行动附件编码 | 前端展示与编码已覆盖 |

前端线按预期字符串精确校验，并独立实现格式化规则。部分旧用例用直连链的读数作为输入，§1 保留独立手算的数值基线。达标提案的 `mintProposalReward` 只能由提案的 `executor` 调用，`recipient` 是调用时另行指定的接收方；当前页面只展示状态。
