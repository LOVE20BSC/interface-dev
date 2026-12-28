import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  formatUnits,
  http,
  parseAbi,
  parseUnits,
  toFunctionSelector,
} from 'viem';
import {
  ANVIL_RPC,
  anvilRpc,
  isolateChain,
  restoreMining,
  revertChain,
  snapshotChain,
  suspendMining,
} from './chain';
import { failReadsWithSelector } from './rpc-read-failure';
import { ACCOUNTS, connect, installWallet, seedIdentity, shortAddress } from './wallet-stub';

/**
 * 治理域（core：推举 / 投票 / 治理激励 / 提案激励）前端线。
 *
 * 这一轮的四组页面（路由表在 `src/pages/gov/gov-section.tsx`）不再是占位页：
 * - `/submit`                提案（core `Submit`）
 * - `/vote`                  投票（core `Vote`）
 * - `/gov/rewards`           治理激励铸造（core `Mint.mintGovReward*`）
 * - `/gov/proposal-rewards`  提案激励结算（core `Mint.proposalRewardSettlement` / `cancelProposalReward`）
 *
 * 本文件跑的是**真实写链**回归：钱包是注入的 EIP-1193 stub（`e2e/wallet-stub.ts`），
 * 交易真的打进 8555 自动化链，页面上的数字全部来自链上读数——没有 mock、没有夹具数字。
 *
 * ## 链的硬边界（e2e/README.md 顶部事故记录）
 *
 * 全部读写只发生在套件自有的 8555 链上（`ANVIL_RPC` 已经过 `e2e/chain.ts` 的 8545 硬拒绝）。
 * 文件级 `isolateChain()` 取快照 / 结束回滚；本文件额外用 `anvil_mine` 推进阶段——这只允许
 * 发生在自动化链上，人工链 8545 永不触碰。
 *
 * ## 阶段时钟：为什么必须自己控制出块
 *
 * 8555 是 `intervalMining: 1`（1 块/秒），`Phase.phaseBlocks` 当前 120——**约 2 分钟就换一轮**。
 * 而 `Vote._vote` 只允许投「本轮被推举的提案」（`Submit.isSubmitted(token, round, proposalId)`，
 * `round = Phase.currentPhase()`），推举也记在当前轮。所以：
 *
 * 1. `settleFreshPhase()`：进页面之前先看本阶段还剩多少块，剩得少就 `anvil_mine` 到**下一个
 *    阶段的第 1 个块**，让推举 + 投票有完整的一轮可用（~120 s）；
 * 2. 截图段用 `suspendMining()` 冻住出块（读页面不需要出块），拍完 `restoreMining()` 回读断言，
 *    否则连拍 4 档视口/主题的时间里阶段就翻篇了，「本轮已经推举」「本轮提案」这些**当轮**状态
 *    会消失；
 * 3. 治理激励只能在**已结束**的轮次铸造（`Mint._checkSettlementRound`：`round < currentPhase`），
 *    所以投票之后必须 `mineToNextPhase()` 再打开 `/gov/rewards`。
 *
 * ## 断言纪律（规范 §7.10）
 *
 * 数值一律 `toHaveText` 整串精确相等，禁用 `toContainText` 断数字；`toContainText` 只用在
 * 状态标签 / 说明句这类非数值文案上。期望值**不手抄常量**：
 *
 * - 票数 / 治理权 / 激励金额一律用 `publicClient.readContract` 从同一条链读回，
 *   再按页面的显示规则渲染成期望字符串；
 * - 显示规则（owner 2026-11-19，`src/shared/lib/format.ts#formatTokenAmount`）：18 位小数，
 *   小数位按数量级自适应——|值| < 1 → 6 位、1–999 → 4 位、1e3–1e6 → 2 位、≥1e6 → 0 位，
 *   一律**截断不四舍五入**，整数部分千分位分组。`expectedAmount()` 是本文件里对这条规则的
 *   独立实现（故意不复用 `src/` 的格式化函数：页面格式化写错了，测试才会红）。
 * - `ceil` 口径一样从合约抄：推举门槛 `ceil(totalGovPower * SUBMIT_MIN_RATIO / 1e18)`、
 *   提案激励门槛 `ceil(totalVoteAmount * PROPOSAL_REWARD_MIN_VOTE_RATIO / 1e18)`。
 *
 * ## 夹具
 *
 * - 操作账户 = `ACCOUNTS.withIdentity`（anvil #1 `0xf39F…2266`），它持有身份 NFT #1；
 *   种子里流动性质押记在 memberId 1 上（`SEED_LIQUIDITY_MEMBER_INDEX=0`），所以这个身份
 *   一开始就有 4,472.1359 治理权，够推举门槛（社区总治理权的 0.5%）。
 * - `seedIdentity` 直接写身份选择缓存（不依赖页面点选），`connect` 走真实的钱包连接。
 * - 提案执行地址用部署地址簿里的 `weth`（非零地址；NoCallback 不要求它有代码）。
 *
 * ## 截图（`docs/product/screenshots/`）
 *
 * 5 个状态 × 390×844 / 1280×800 × 浅色/深色 = 20 张视口图（`page.screenshot` 不带 fullPage）：
 * `gov-core-submit-submitted-*`、`gov-core-vote-voted-*`、`gov-core-rewards-mintable-*`、
 * `gov-core-rewards-minted-*`、`gov-core-proposal-rewards-eligible-*`。
 *
 * ## 没覆盖到的部分（写在这里而不是留一个假断言）
 *
 * - `gov-proposal-rewards-cancel-<id>` / `gov-proposal-rewards-receipt-close`：取消只对
 *   「未结算 + 票数 > 0 + 票数 < 门槛」的提案开放（`Mint.cancelProposalReward`，票数 0 或达标时
 *   合约静默返回）。本轮只有一个提案、且它是唯一被投票的提案，票数占比 100% 必然达标，
 *   所以这一页在我们的链上状态下**结构性地**没有取消按钮。要覆盖它需要同一轮里第二个
 *   提案 + 第二个有治理权的身份（另做质押夹具），超出本 spec 的夹具范围。
 * - `gov-rewards-load-more`：分页按钮只在「已加载轮次 > 20」时出现，要连推 20 个阶段才能触发；
 *   这里的链只推进一轮，footer 是 `gov-rewards-exhausted`（已断言）。
 * - `gov-rewards-empty`：`useGovRewards` 从 `currentPhase - 1` 往回扫，只要当前阶段 > 1 就至少
 *   有一行，所以空态在这条链上不可达（round 0 不存在）。
 */
const SHOTS = resolve(process.cwd(), 'docs/product/screenshots');
const SYMBOL = 'TestLOVE20';
const QUERY = `?symbol=${SYMBOL}`;
/** 治理权与治理票都精确到 18 位小数。 */
const VOTE_DECIMALS = 18;
/** 合约里的 `PRECISION`（`Submit.sol:17`、`Mint.sol:14`）。 */
const PRECISION = 10n ** 18n;
/** anvil 固定账户 #1：memberId 1 的 owner。 */
const ACCOUNT = ACCOUNTS.withIdentity;
const MEMBER_ID = '1';
/** 本用例投出的票数（页面输入「票」，18 位小数展开）。 */
const VOTE_AMOUNT = 100n * 10n ** BigInt(VOTE_DECIMALS);
/** G7 里第二个提案先收到的票数。 */
const HALF_VOTE_AMOUNT = 50n * 10n ** BigInt(VOTE_DECIMALS);
/**
 * G7/G8 需要第二个有治理权的身份：8555 上只种了 member 1–5，其中 #4 持 memberId 5。
 * member5 原本没有质押 → 没有推举权，夹具里先给它一笔最小流动性质押（1 WETH + 2,000 代币，
 * 与池子 2000:1 精确配平），治理权 ≈ 44.7 ≥ 推举门槛（≈ 22.6）。
 */
const SECOND_ACCOUNT = '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65' as const;
const SECOND_MEMBER_ID = 5n;
/** 推举的提案正文（标题的 UTF-8 字节数由 `utf8Bytes` 现算，断言计数器）。 */
const TITLE = '治理核心回归提案';
const DETAILS = '推举与投票的真实写链回归，用来核对提案 / 投票 / 激励三页的链上口径。';

const deployment = JSON.parse(
  readFileSync(resolve(process.cwd(), 'src/config/network/anvil31337_dev/network.json'), 'utf8'),
) as {
  addresses: {
    tokenAddress: `0x${string}`;
    stake: `0x${string}`;
    vote: `0x${string}`;
    submit: `0x${string}`;
    mint: `0x${string}`;
    phase: `0x${string}`;
    weth: `0x${string}`;
    launch: `0x${string}`;
    lpExecutor: `0x${string}`;
    groupActionExecutor: `0x${string}`;
    groupServiceExecutor: `0x${string}`;
    pair: `0x${string}`;
  };
};

const {
  tokenAddress,
  stake,
  vote,
  submit,
  mint,
  phase,
  weth,
  launch,
  lpExecutor,
  groupActionExecutor,
  groupServiceExecutor,
  pair,
} = deployment.addresses;

/**
 * 只读客户端直连同一条链（`ANVIL_RPC` 与页面里烘焙的 `VITE_ANVIL_RPC` 是同一个端点，
 * 由 `playwright.config.ts` 保证）。期望值全部从这里读回来派生。
 */
const client = createPublicClient({ transport: http(ANVIL_RPC) });
const wallet = createWalletClient({ transport: http(ANVIL_RPC) });

/** 以 anvil 未锁账户直接发一笔交易（页面外的确定性夹具：第二提案、加速质押、批量投票）。 */
async function sendAs(from: `0x${string}`, to: `0x${string}`, data: `0x${string}`, value?: bigint) {
  const hash = await wallet.sendTransaction({
    account: from,
    to,
    data,
    chain: null,
    ...(value !== undefined ? { value } : {}),
  });
  return client.waitForTransactionReceipt({ hash });
}

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as const;

const LAUNCH_ABI = parseAbi([
  'function addLaunchCount(address tokenAddress, uint256 memberId, uint256 count)',
  'function launchToken(string tokenSymbol, address parentTokenAddress, uint256 memberId, address distributor, uint8 distributorMode, bytes distributorData) returns (address tokenAddress)',
  'function isLOVE20Token(address tokenAddress) view returns (bool)',
  'function parentToken(address tokenAddress) view returns (address)',
  'function tokenAddressBySymbol(string symbol) view returns (address)',
]);

/**
 * 通过真实 Launch 发行一个社区代币。`addLaunchCount` 只允许 Mint 调用，所以先按
 * 既有 e2e 夹具的做法模拟 Mint；发行交易本身仍由 member #1 的 owner 账户发起。
 */
async function launchCommunity(
  inputSymbol: string,
  parentTokenAddress: `0x${string}`,
): Promise<{ readonly address: `0x${string}`; readonly symbol: string }> {
  const symbol = `Test${inputSymbol}`;
  const existing = await client.readContract({
    address: launch,
    abi: LAUNCH_ABI,
    functionName: 'tokenAddressBySymbol',
    args: [symbol],
  });
  if (existing !== ZERO_ADDRESS) return { address: existing, symbol };

  await anvilRpc('anvil_setBalance', [mint, '0xde0b6b3a7640000']);
  await anvilRpc('anvil_impersonateAccount', [mint]);
  try {
    const addCount = await sendAs(
      mint,
      launch,
      encodeFunctionData({
        abi: LAUNCH_ABI,
        functionName: 'addLaunchCount',
        args: [parentTokenAddress, BigInt(MEMBER_ID), 1n],
      }),
    );
    expect(addCount.status, 'Mint 模拟账户应成功登记一次发行额度').toBe('success');
  } finally {
    await anvilRpc('anvil_stopImpersonatingAccount', [mint]);
  }

  const launched = await sendAs(
    ACCOUNT,
    launch,
    encodeFunctionData({
      abi: LAUNCH_ABI,
      functionName: 'launchToken',
      args: [inputSymbol, parentTokenAddress, BigInt(MEMBER_ID), ACCOUNT, 0, '0x'],
    }),
  );
  expect(launched.status, '真实 Launch 应成功发行社区代币').toBe('success');

  const address = await client.readContract({
    address: launch,
    abi: LAUNCH_ABI,
    functionName: 'tokenAddressBySymbol',
    args: [symbol],
  });
  expect(address, '发行后按最终符号应能读回真实社区代币地址').not.toBe(ZERO_ADDRESS);
  return { address, symbol };
}

const PHASE_ABI = parseAbi([
  'function ORIGIN_BLOCKS() view returns (uint256)',
  'function sync() returns (bool, uint256)',
  'function currentPhase() view returns (uint256)',
  'function phaseInfo(uint256 phaseNumber) view returns (uint256 startBlock, uint256 phaseBlocks)',
]);
const STAKE_ABI = parseAbi([
  'function stakeLiquidity(address tokenAddress, uint256 tokenAmount, uint256 parentTokenAmount, uint256 promisedWaitingPhases, uint256 memberId, uint256 deadline) returns (uint256, uint256)',
  'function increasePromisedWaitingPhases(address tokenAddress, uint256 memberId, uint256 promisedWaitingPhases) returns (uint256)',
  'function stakeBoost(address tokenAddress, uint256 boostAmount, uint256 promisedWaitingPhases, uint256 memberId, uint256 deadline) returns (uint256)',
  'function memberStake(address tokenAddress, uint256 memberId) view returns (uint256 liquidityShares, uint256 boostShares, uint256 promisedWaitingPhases, uint256 unlockRequestPhase, uint256 tokenAmountForLiquidity, uint256 parentTokenAmountForLiquidity, uint256 firstGovPowerRound)',
  'function boostStakeCap(address tokenAddress, uint256 memberId) view returns (uint256 memberCap, uint256 memberUsed)',
  'function govPower(address tokenAddress, uint256 round, uint256 memberId) view returns (uint256)',
  'function totalGovPower(address tokenAddress, uint256 round) view returns (uint256)',
]);
const VOTE_ABI = parseAbi([
  'function voterBoost(address tokenAddress, uint256 round, uint256 memberId) view returns (uint256)',
  'function totalVoterBoost(address tokenAddress, uint256 round) view returns (uint256)',
  'function vote(address tokenAddress, uint256 memberId, uint256[] proposalIds, uint256[] voteAmounts, bytes[] voteData, uint256 expectedRound)',
  'function maxVoteAmount(address tokenAddress, uint256 memberId) view returns (uint256)',
  'function voteAmountByMemberId(address tokenAddress, uint256 round, uint256 memberId) view returns (uint256)',
  'function voteAmountByProposalId(address tokenAddress, uint256 round, uint256 proposalId) view returns (uint256)',
  'function totalVoteAmount(address tokenAddress, uint256 round) view returns (uint256)',
]);
const SUBMIT_ABI = parseAbi([
  'function isSubmitted(address tokenAddress, uint256 round, uint256 proposalId) view returns (bool)',
  'function submit(address tokenAddress, uint256 memberId, uint256 proposalId, bytes submitData, uint256 expectedRound)',
  'function proposalIds(address tokenAddress, uint256 offset, uint256 limit, bool reverse) view returns (uint256[] proposalIdList, uint256 totalCount)',
  'function submitNewProposal(address tokenAddress, uint256 memberId, (string title, string details, address executor, uint8 executorMode, bytes creationData) proposalBody, bytes submitData, uint256 expectedRound) returns (uint256)',
  'function canSubmit(address tokenAddress, uint256 memberId) view returns (bool)',
  'function MAX_TITLE_LENGTH() view returns (uint256)',
  'function MAX_CREATION_DATA_BYTES() view returns (uint256)',
  'function SUBMIT_MIN_RATIO() view returns (uint256)',
  'function proposalIdBySubmitterId(address tokenAddress, uint256 round, uint256 memberId) view returns (uint256)',
  'function submitInfos(address tokenAddress, uint256 round, uint256 offset, uint256 limit, bool reverse) view returns ((uint256 proposalId, uint256 submitterId)[] infos, uint256 totalCount)',
]);
const MINT_ABI = parseAbi([
  'function totalRewardCancelled(address tokenAddress) view returns (uint256)',
  'function govReward(address tokenAddress, uint256 round) view returns (uint256)',
  'function govRewardByMemberId(address tokenAddress, uint256 round, uint256 memberId) view returns (uint256 voteReward, uint256 boostReward, bool minted)',
  'function proposalReward(address tokenAddress, uint256 round) view returns (uint256)',
  'function proposalRewardSettlement(address tokenAddress, uint256 round, uint256 proposalId) view returns (uint256 amount, uint8 status)',
  'function PROPOSAL_REWARD_MIN_VOTE_RATIO() view returns (uint256)',
]);
const TOKEN_ABI = parseAbi([
  'function approve(address spender, uint256 amount) returns (bool)',
  'function balanceOf(address account) view returns (uint256)',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
]);
const LP_EXECUTOR_ABI = parseAbi([
  'function joinTokenAddress(address tokenAddress, uint256 actionId) view returns (address joinedTokenAddress)',
]);
const GROUP_SERVICE_EXECUTOR_ABI = parseAbi([
  'function actionTokenAddress(address serviceTokenAddress, uint256 serviceActionId) view returns (address)',
  'function govRatioMultiplier(address serviceTokenAddress, uint256 serviceActionId) view returns (uint256)',
  'function publicVerifierRatio(address serviceTokenAddress, uint256 serviceActionId) view returns (uint256)',
  'function providerIncentiveRatios(address serviceTokenAddress, uint256 serviceActionId) view returns (uint256[])',
]);

/**
 * 本文件跨用例共享的链上事实（`test.describe.configure({ mode: 'serial' })`：同一个 worker、
 * 同一个文件、同一个快照内串行）。
 *
 * - `round`：推举 + 投票实际发生的那一轮（`Phase.currentPhase()` 的读数）；
 * - `proposalId`：链上回执 / `Submit.submitInfos` 记下的提案编号（不拿表单输入冒充）；
 * - `proposalTitle`：回执里链上记下的标题。
 */
let round = 0n;
let proposalId = 0n;
let maxVoteAmount = 0n;

test.use({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 1,
  isMobile: true,
  hasTouch: true,
  actionTimeout: 30_000,
});

test.describe.configure({ mode: 'serial', timeout: 900_000 });
isolateChain();

// ---------------------------------------------------------------------------------------------
// 期望值派生（从链上读回 + 页面的显示规则）
// ---------------------------------------------------------------------------------------------

/**
 * `formatTokenAmount` 的数量级规则（owner 2026-11-19）：整数部分决定最多保留几位小数，
 * 截断不四舍五入，整数部分千分位分组。
 */
function fractionDigitsFor(whole: bigint): number {
  if (whole >= 1_000_000n) return 0;
  if (whole >= 1_000n) return 2;
  if (whole >= 1n) return 4;
  return 6;
}

/**
 * 页面上一个 18 位小数金额的期望字符串。
 *
 * 与 `src/shared/lib/format.ts#formatTokenAmount` 同一套规则，但这里是**独立实现**：
 * 复用页面的格式化函数会让「格式化本身写错」的回归静默通过。
 */
function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) return 0n;
  const quotient = numerator / denominator;
  return numerator % denominator === 0n ? quotient : quotient + 1n;
}

function expectedAmount(value: bigint, decimals = VOTE_DECIMALS): string {
  if (value === 0n) return '0';
  const absolute = value < 0n ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = absolute / base;
  const fractionText = (absolute % base).toString().padStart(decimals, '0');
  let digits = fractionDigitsFor(whole);
  // 极小非零金额：显示到「第一个有效位 + 2 位」，绝不让 1 wei 显示成 0。
  if (absolute < base) {
    const first = fractionText.search(/[1-9]/) + 1;
    if (first > digits) digits = Math.min(decimals, first + 2);
  }
  const fraction = fractionText.slice(0, digits).replace(/0+$/, '');
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fraction.length > 0 ? `${grouped}.${fraction}` : grouped;
}

/** `ceil(a * b / denominator)`：两个合约门槛（推举 / 提案激励）都是向上取整的 mulDiv。 */
function ceilMulDiv(a: bigint, b: bigint, denominator: bigint): bigint {
  if (denominator === 0n) return 0n;
  const product = a * b;
  const quotient = product / denominator;
  return product % denominator === 0n ? quotient : quotient + 1n;
}

/** 全站千分位（前端规范 §4.5.2）：e2e 独立算一遍，不复用 `src/` 的格式化函数。 */
function grouped(value: bigint | number): string {
  return value.toLocaleString('en-US');
}

/** UTF-8 字节数：推举页的标题计数器按字节算（一个中文字 3 字节，`Submit.sol:264`）。 */
function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** 页面上的轮次文案（`copy.gov.vote.roundHint`）。 */
function roundLabelOf(value: bigint): string {
  // 轮次是数量不是编号：页面按全站千分位显示（规范 §4.5.2），本地链的轮次已经上千。
  return `治理第 ${grouped(value)} 轮`;
}

// ---------------------------------------------------------------------------------------------
// 链上读
// ---------------------------------------------------------------------------------------------

async function readPhase(): Promise<bigint> {
  return client.readContract({ address: phase, abi: PHASE_ABI, functionName: 'currentPhase' });
}

async function readPhaseOrigin(): Promise<bigint> {
  return client.readContract({ address: phase, abi: PHASE_ABI, functionName: 'ORIGIN_BLOCKS' });
}

async function readPhaseInfo(target: bigint): Promise<{ startBlock: bigint; phaseBlocks: bigint }> {
  const [startBlock, phaseBlocks] = await client.readContract({
    address: phase,
    abi: PHASE_ABI,
    functionName: 'phaseInfo',
    args: [target],
  });
  return { startBlock, phaseBlocks };
}

async function readGovPower(target: bigint): Promise<bigint> {
  return client.readContract({
    address: stake,
    abi: STAKE_ABI,
    functionName: 'govPower',
    args: [tokenAddress, target, BigInt(MEMBER_ID)],
  });
}

async function readTotalGovPower(target: bigint): Promise<bigint> {
  return client.readContract({
    address: stake,
    abi: STAKE_ABI,
    functionName: 'totalGovPower',
    args: [tokenAddress, target],
  });
}

async function readMaxVoteAmount(): Promise<bigint> {
  return client.readContract({
    address: vote,
    abi: VOTE_ABI,
    functionName: 'maxVoteAmount',
    args: [tokenAddress, BigInt(MEMBER_ID)],
  });
}

async function readVoteByMember(target: bigint): Promise<bigint> {
  return client.readContract({
    address: vote,
    abi: VOTE_ABI,
    functionName: 'voteAmountByMemberId',
    args: [tokenAddress, target, BigInt(MEMBER_ID)],
  });
}

async function readVoteByProposal(target: bigint, id: bigint): Promise<bigint> {
  return client.readContract({
    address: vote,
    abi: VOTE_ABI,
    functionName: 'voteAmountByProposalId',
    args: [tokenAddress, target, id],
  });
}

async function readTotalVoteAmount(target: bigint): Promise<bigint> {
  return client.readContract({
    address: vote,
    abi: VOTE_ABI,
    functionName: 'totalVoteAmount',
    args: [tokenAddress, target],
  });
}

/**
 * 找出「这 100 票记在哪一轮」：从当前阶段往回最多找 3 轮。
 *
 * 阶段是活的时钟（1 块/秒），极端情况下收票与读数之间可能已经换轮；按链上票数反查比
 * 「假设当前阶段就是投票那一轮」稳，也不会把一次正常的阶段推进报成页面缺陷。
 */
async function votedRound(): Promise<bigint> {
  const current = await readPhase();
  for (let candidate = current; candidate > 0n && candidate + 3n > current; candidate -= 1n) {
    if ((await readVoteByMember(candidate)) === VOTE_AMOUNT) return candidate;
  }
  throw new Error(`[gov-core] 链上找不到记着 ${expectedAmount(VOTE_AMOUNT)} 票的那一轮`);
}

async function readCanSubmit(): Promise<boolean> {
  return client.readContract({
    address: submit,
    abi: SUBMIT_ABI,
    functionName: 'canSubmit',
    args: [tokenAddress, BigInt(MEMBER_ID)],
  });
}

async function readMaxTitleLength(): Promise<bigint> {
  return client.readContract({
    address: submit,
    abi: SUBMIT_ABI,
    functionName: 'MAX_TITLE_LENGTH',
  });
}

async function readMaxCreationDataBytes(): Promise<bigint> {
  return client.readContract({
    address: submit,
    abi: SUBMIT_ABI,
    functionName: 'MAX_CREATION_DATA_BYTES',
  });
}

async function readSubmitMinRatio(): Promise<bigint> {
  return client.readContract({
    address: submit,
    abi: SUBMIT_ABI,
    functionName: 'SUBMIT_MIN_RATIO',
  });
}

async function readIsSubmitted(round: bigint, proposalId: bigint): Promise<boolean> {
  return client.readContract({
    address: submit,
    abi: SUBMIT_ABI,
    functionName: 'isSubmitted',
    args: [tokenAddress, round, proposalId],
  });
}

async function readSubmittedProposalId(target: bigint): Promise<bigint> {
  return client.readContract({
    address: submit,
    abi: SUBMIT_ABI,
    functionName: 'proposalIdBySubmitterId',
    args: [tokenAddress, target, BigInt(MEMBER_ID)],
  });
}

/** 本轮已被推举的提案（推举顺序，合约不排序）。期望值从这里取，不手抄编号。 */
async function readRoundProposalIds(target: bigint): Promise<readonly bigint[]> {
  const [infos] = await client.readContract({
    address: submit,
    abi: SUBMIT_ABI,
    functionName: 'submitInfos',
    args: [tokenAddress, target, 0n, 20n, false],
  });
  return infos.map((info) => info.proposalId);
}

async function readGovReward(target: bigint): Promise<bigint> {
  return client.readContract({
    address: mint,
    abi: MINT_ABI,
    functionName: 'govReward',
    args: [tokenAddress, target],
  });
}

async function readGovRewardByMember(
  target: bigint,
): Promise<{ voteReward: bigint; boostReward: bigint; minted: boolean }> {
  const [voteReward, boostReward, minted] = await client.readContract({
    address: mint,
    abi: MINT_ABI,
    functionName: 'govRewardByMemberId',
    args: [tokenAddress, target, BigInt(MEMBER_ID)],
  });
  return { voteReward, boostReward, minted };
}

async function readProposalReward(target: bigint): Promise<bigint> {
  return client.readContract({
    address: mint,
    abi: MINT_ABI,
    functionName: 'proposalReward',
    args: [tokenAddress, target],
  });
}

async function readProposalSettlement(
  target: bigint,
  id: bigint,
): Promise<{ amount: bigint; status: number }> {
  const [amount, status] = await client.readContract({
    address: mint,
    abi: MINT_ABI,
    functionName: 'proposalRewardSettlement',
    args: [tokenAddress, target, id],
  });
  return { amount, status };
}

async function readProposalMinVoteRatio(): Promise<bigint> {
  return client.readContract({
    address: mint,
    abi: MINT_ABI,
    functionName: 'PROPOSAL_REWARD_MIN_VOTE_RATIO',
  });
}

async function readTokenDecimals(): Promise<number> {
  const decimals = await client.readContract({
    address: tokenAddress,
    abi: TOKEN_ABI,
    functionName: 'decimals',
  });
  return Number(decimals);
}

async function readTokenSymbol(): Promise<string> {
  return client.readContract({ address: tokenAddress, abi: TOKEN_ABI, functionName: 'symbol' });
}

// ---------------------------------------------------------------------------------------------
// 出块控制（只作用于 8555 自动化链）
// ---------------------------------------------------------------------------------------------

/**
 * `Phase.currentPhase()` 在 `ORIGIN_BLOCKS` 之前返回 `0`，而 `0` 是“尚未开始”的哨兵，
 * 不是有效的行动轮次。此时 `phaseInfo(0)` 与 `sync()` 都会回滚，所以先把链推到首个阶段，
 * 再同步并确认返回值已经离开哨兵。
 */
async function ensurePhaseStarted(): Promise<bigint> {
  let current = await readPhase();
  if (current > 0n) return current;

  const origin = await readPhaseOrigin();
  const block = await client.getBlockNumber();
  if (block < origin) await mine(origin - block);

  await sendAs(ACCOUNT, phase, encodeFunctionData({ abi: PHASE_ABI, functionName: 'sync' }));
  current = await readPhase();
  if (current === 0n) {
    throw new Error(`[gov-core] Phase 启动后仍返回 0（ORIGIN_BLOCKS=${origin}）`);
  }
  return current;
}

/**
 * 推 `blocks` 块。大数先暂停 interval mining、推完再恢复（`restoreMining` 会回读断言挖矿模式），
 * 并按 240 块分块——anvil 1.8.1 一次连挖 ~3,100 块会假死（2026-11-17 在 8555 / 8566 各复现一次）。
 */
async function mine(blocks: bigint): Promise<void> {
  if (blocks <= 0n) return;
  const CHUNK = 240n;
  await suspendMining();
  try {
    let remaining = blocks;
    while (remaining > 0n) {
      const step = remaining > CHUNK ? CHUNK : remaining;
      await anvilRpc('anvil_mine', [`0x${step.toString(16)}`]);
      remaining -= step;
    }
  } finally {
    await restoreMining();
  }
}

/**
 * 把链推到下一个阶段的第 1 个块，返回推进前的阶段号。
 *
 * `phaseInfo(currentPhase)` 给出当前阶段的 startBlock / phaseBlocks，差值就是「到下一阶段
 * 起点还差几块」；推完 `currentPhase` 恰好 +1（不会跨多轮，期望值只按这一轮算）。
 */
async function mineToNextPhase(): Promise<bigint> {
  // `Phase.currentPhase()` 是缓存值：上一个用例 revert 回滚后缓存可能超前于块高，
  // 不同步就永远读不到新阶段（G8 顺跑时踩到）。先 sync 一次再算。
  await ensurePhaseStarted();
  await sendAs(ACCOUNT, phase, encodeFunctionData({ abi: PHASE_ABI, functionName: 'sync' }));
  // 先停 interval mining 再算「还差几块」：否则读块号与被推块之间链自己又出块，
  // 会多跨一轮（G8 顺序执行时踩到过）。suspend 之后读-算-推是原子的。
  await suspendMining();
  try {
    let before = await readPhase();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const info = await readPhaseInfo(before);
      const block = await client.getBlockNumber();
      const toNext = info.startBlock + info.phaseBlocks - block;
      // 恰好停在最后一个块时 toNext = 0：anvil_mine 不接受 0，推 1 块正好跨轮。
      await anvilRpc('anvil_mine', [`0x${(toNext > 0n ? toNext : 1n).toString(16)}`]);
      const after = await readPhase();
      if (after === before + 1n) return before;
      // 已经在新阶段里（边界被上一次推块吃掉）：结束的轮次就是 after - 1。
      if (after > before) return after - 1n;
      before = after;
    }
    throw new Error('[gov-core] 推三轮都没能跨过阶段边界，链状态可疑');
  } finally {
    await restoreMining();
  }
}

/** 本阶段剩余块数（1 块/秒，约等于剩余秒数）。 */
async function blocksLeftInPhase(): Promise<bigint> {
  await ensurePhaseStarted();
  const current = await readPhase();
  const info = await readPhaseInfo(current);
  const block = await client.getBlockNumber();
  return info.startBlock + info.phaseBlocks - block;
}

/**
 * 保证接下来的推举 + 投票有**完整一轮**可用：本阶段剩余不足 100 块（≈100 s）就先推到下一个
 * 阶段的起点。开局门禁（空态 → 推举 → 投票）≈ 40 s，留 100 s 足够，也不至于每次白推一轮。
 */
async function settleFreshPhase(): Promise<bigint> {
  const left = await blocksLeftInPhase();
  if (left >= 100n) return readPhase();
  const before = await readPhase();
  await mine(left);
  const after = await readPhase();
  expect(after, `推进一个阶段后应当换轮（${before.toString()} → ${after.toString()}）`).toBe(
    before + 1n,
  );
  return after;
}

// ---------------------------------------------------------------------------------------------
// 页面操作
// ---------------------------------------------------------------------------------------------

/**
 * 占比期望文本（独立实现，规则同 `shared/lib/share-percent.ts`：两位小数、截断不进位、
 * 百分数 ×100）。分母是**该提案获得的总票数**（owner 2026-11-21），不是该轮总票数。
 */

/** 票数 → 详情页输入框里的期望文本（整数不带小数点，小数去尾 0）。 */
function expectedInputAmount(value: bigint, decimals = VOTE_DECIMALS): string {
  const text = formatUnits(value, decimals);
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

function expectedSharePercent(part: bigint, total: bigint): string {
  if (total === 0n) return '0';
  const hundredths = (part * 10_000n) / total;
  const whole = hundredths / 100n;
  const fraction = (hundredths % 100n).toString().padStart(2, '0').replace(/0+$/, '');
  return fraction.length > 0 ? `${whole}.${fraction}` : whole.toString();
}

const WETH_ABI = parseAbi([
  'function deposit() payable',
  'function approve(address spender, uint256 amount) returns (bool)',
]);
const ERC20_APPROVE_ABI = parseAbi([
  'function approve(address spender, uint256 amount) returns (bool)',
]);

/** 给 member5（#4 持有）一笔最小流动性质押，让它有推举权；池子当前是 2,000 代币 : 1 WETH。 */
async function enableSecondProposer(deadline: bigint): Promise<void> {
  const tokenAmount = 2_000n * 10n ** 18n;
  const parentAmount = 10n ** 18n;
  await sendAs(
    SECOND_ACCOUNT,
    deployment.addresses.weth,
    encodeFunctionData({ abi: WETH_ABI, functionName: 'deposit' }),
    parentAmount,
  );
  await sendAs(
    SECOND_ACCOUNT,
    tokenAddress,
    encodeFunctionData({
      abi: ERC20_APPROVE_ABI,
      functionName: 'approve',
      args: [stake, tokenAmount],
    }),
  );
  await sendAs(
    SECOND_ACCOUNT,
    deployment.addresses.weth,
    encodeFunctionData({
      abi: WETH_ABI,
      functionName: 'approve',
      args: [stake, parentAmount],
    }),
  );
  const receipt = await sendAs(
    SECOND_ACCOUNT,
    stake,
    encodeFunctionData({
      abi: STAKE_ABI,
      functionName: 'stakeLiquidity',
      args: [tokenAddress, tokenAmount, parentAmount, 1n, SECOND_MEMBER_ID, deadline],
    }),
  );
  expect(receipt.status, 'member5 的最小流动性质押应当成功（夹具）').toBe('success');
}

/** 用 anvil 未锁账户直接推举一个提案（页面推举已由 G1 覆盖，这里只做夹具）。 */
async function seedProposal(
  round: bigint,
  account: `0x${string}`,
  memberId: bigint,
  title: string,
): Promise<bigint> {
  const args = [
    tokenAddress,
    memberId,
    {
      title,
      details: '走查覆盖缺口：多提案 / 不达标分支的夹具提案。',
      executor: deployment.addresses.weth,
      executorMode: 0 as const,
      creationData: '0x' as const,
    },
    '0x' as const,
    round,
  ] as const;
  try {
    await client.simulateContract({
      address: submit,
      abi: SUBMIT_ABI,
      functionName: 'submitNewProposal',
      args,
      account,
    });
  } catch (error) {
    const reason = (error as { shortMessage?: string }).shortMessage ?? (error as Error).message;
    throw new Error(`[seedProposal] 推举模拟失败（member${memberId}, round ${round}）: ${reason}`);
  }
  const receipt = await sendAs(
    account,
    submit,
    encodeFunctionData({ abi: SUBMIT_ABI, functionName: 'submitNewProposal', args }),
  );
  expect(receipt.status).toBe('success');
  const proposalId = await client.readContract({
    address: submit,
    abi: SUBMIT_ABI,
    functionName: 'proposalIdBySubmitterId',
    args: [tokenAddress, round, memberId],
  });
  expect(proposalId, `第 ${round} 轮 member${memberId} 的推举应当有提案编号`).toBeGreaterThan(0n);
  return proposalId;
}

/**
 * 用已部署的 LpExecutor 建一个真实 Callback 提案。creationData 是 LpExecutor 接受的二字段
 * 结构，pair 必须由它当前使用的 factory 登记；这与 action 域的正常 LP 创建路径一致。
 */
async function seedCallbackProposal(
  round: bigint,
  account: `0x${string}`,
  memberId: bigint,
  title: string,
): Promise<bigint> {
  const creationData = encodeAbiParameters(
    [{ type: 'address' }, { type: 'uint256' }],
    [pair, 10n ** 18n],
  );
  const args = [
    tokenAddress,
    memberId,
    {
      title,
      details: 'Callback chain → vote list → 详情带载荷投票的正常路径夹具。',
      executor: lpExecutor,
      executorMode: 1 as const,
      creationData,
    },
    '0x' as const,
    round,
  ] as const;
  try {
    await client.simulateContract({
      address: submit,
      abi: SUBMIT_ABI,
      functionName: 'submitNewProposal',
      args,
      account,
    });
  } catch (error) {
    const reason = (error as { shortMessage?: string }).shortMessage ?? (error as Error).message;
    throw new Error(`[seedCallbackProposal] Callback 推举模拟失败: ${reason}`);
  }
  const receipt = await sendAs(
    account,
    submit,
    encodeFunctionData({ abi: SUBMIT_ABI, functionName: 'submitNewProposal', args }),
  );
  expect(receipt.status).toBe('success');
  const proposalId = await client.readContract({
    address: submit,
    abi: SUBMIT_ABI,
    functionName: 'proposalIdBySubmitterId',
    args: [tokenAddress, round, memberId],
  });
  expect(proposalId, 'Callback 推举应当有提案编号').toBeGreaterThan(0n);
  expect(
    await client.readContract({
      address: lpExecutor,
      abi: LP_EXECUTOR_ABI,
      functionName: 'joinTokenAddress',
      args: [tokenAddress, proposalId],
    }),
    'LpExecutor.onProposalCreated 应当接受同一对地址',
  ).toBe(pair);
  return proposalId;
}

/**
 * 用「提案执行地址」选择器选中 LpExecutor 再把字段填满（截图用：这条路才是主路径，
 * 手填地址只是兜底）。
 */
async function fillLpExecutorCreationViaPicker(target: Page): Promise<`0x${string}`> {
  await target.getByTestId('gov-submit-title').fill(TITLE);
  await target.getByTestId('gov-submit-details').fill(DETAILS);
  await target.getByTestId('gov-submit-executor-picker').selectOption('lp-executor');
  await target.getByTestId('gov-submit-payload-join-token-address').fill(pair);
  // 人话单位：倍数按「5 倍」填，编码时换成 1e18 定点。
  await target.getByTestId('gov-submit-payload-gov-ratio-multiplier').fill('5');
  return encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [pair, 5n * 10n ** 18n]);
}

/**
 * 在 `/submit/new` 上把创建数据填成链群行动执行器的 9 个字段（G16），返回页面应当显示的编码结果。
 * 链群行动按单个动态 tuple 解码；期望值同样是 viem 独立编码，不复用 `src/` 的插件。
 */
async function fillGroupActionCreation(target: Page): Promise<`0x${string}`> {
  await target.getByTestId('gov-submit-executor').fill(groupActionExecutor);
  // 已知执行器会把提案类型锁成回调（开关隐藏），只在它还渲染时才点。
  if (await target.getByTestId('gov-submit-mode-callback').count()) {
    await target.getByTestId('gov-submit-mode-callback').click();
  }
  await target.getByTestId('gov-submit-payload-join-token-address').fill(pair);
  // 输入框示例按千分位显示（规范 §4.5.2），用户照着填也要解析得出来。
  await expect(target.getByTestId('gov-submit-payload-activation-stake-amount')).toHaveAttribute(
    'placeholder',
    '例如 100,000',
  );
  await expect(target.getByTestId('gov-submit-payload-max-join-amount-ratio')).toHaveAttribute(
    'placeholder',
    '例如 1',
  );
  // 人话单位：质押量按「枚」、比例按百分比、层数按层；金额直接按示例的千分位写法填。
  await target.getByTestId('gov-submit-payload-activation-stake-amount').fill('100,000');
  await target.getByTestId('gov-submit-payload-min-join-amount').fill('1');
  await target.getByTestId('gov-submit-payload-max-join-amount-ratio').fill('1');
  await target.getByTestId('gov-submit-payload-verifier-stake-amount').fill('600,000');
  await target.getByTestId('gov-submit-payload-verifier-punishment-ratio').fill('10');
  await target.getByTestId('gov-submit-payload-provider-trace-depth').fill('2');
  // 验证项是成对编辑器：点一次加号变成两行，再逐行填名称 / 说明。
  await target.getByTestId('gov-submit-payload-verification-keys-add').click();
  await target.getByTestId('gov-submit-payload-verification-keys-name-0').fill('完成情况');
  await target.getByTestId('gov-submit-payload-verification-keys-description-0').fill('提交的截图');
  await target.getByTestId('gov-submit-payload-verification-keys-name-1').fill('活跃度');
  await target
    .getByTestId('gov-submit-payload-verification-keys-description-1')
    .fill('最近 7 天的记录');
  return encodeAbiParameters(
    [
      {
        type: 'tuple',
        components: [
          { type: 'address' },
          { type: 'uint256' },
          { type: 'uint256' },
          { type: 'uint256' },
          { type: 'uint256' },
          { type: 'uint256' },
          { type: 'uint256' },
          { type: 'string[]' },
          { type: 'string[]' },
        ],
      },
    ],
    [
      [
        pair,
        100000n * 10n ** 18n,
        1n * 10n ** 18n,
        10n ** 16n,
        600000n * 10n ** 18n,
        10n ** 17n,
        2n,
        ['完成情况', '活跃度'],
        ['提交的截图', '最近 7 天的记录'],
      ],
    ],
  );
}

type GroupServiceLayerInputs = readonly [first: string, second: string];

/** 两层 Provider 百分比 → 删掉末尾 0 后的合约数组（与页面实现独立）。 */
function expectedGroupServiceRatios(layers: GroupServiceLayerInputs): readonly bigint[] {
  const values = layers.map((layer) => parseUnits(layer, 16));
  while (values.length > 0 && values[values.length - 1] === 0n) values.pop();
  return values;
}

/** 链群服务创建的单个动态 tuple，G16–G18 独立构造期望字节。 */
function expectedGroupServiceCreation(
  layers: GroupServiceLayerInputs,
  actionTokenAddress: `0x${string}` = tokenAddress,
): `0x${string}` {
  const components = [
    { type: 'address' },
    { type: 'uint256' },
    { type: 'uint256' },
    { type: 'uint256[]' },
  ] as const;
  return encodeAbiParameters(
    [{ type: 'tuple', components }],
    [[actionTokenAddress, 5n * 10n ** 18n, 10n ** 17n, expectedGroupServiceRatios(layers)]],
  );
}

/**
 * 在 `/submit/new` 上把创建数据填成链群服务执行器的 4 个字段（G16–G18）。
 * 两个可见输入逐层填写，返回值是独立编码的单个动态 tuple。
 */
async function fillGroupServiceCreation(
  target: Page,
  layers: GroupServiceLayerInputs = ['20.5', '10'],
): Promise<`0x${string}`> {
  const executorField = target.getByTestId('gov-submit-executor');
  if ((await executorField.evaluate((element) => element.tagName)) === 'INPUT') {
    await executorField.fill(groupServiceExecutor);
  }
  // 已知执行器会把提案类型锁成回调（开关隐藏），只在它还渲染时才点。
  if (await target.getByTestId('gov-submit-mode-callback').count()) {
    await target.getByTestId('gov-submit-mode-callback').click();
  }
  // 行动社区代币是可搜索选择器：默认就是当前社区代币（第一项）。
  await expect(target.getByTestId('gov-submit-payload-action-token-address')).toHaveText(SYMBOL);
  await target.getByTestId('gov-submit-payload-gov-ratio-multiplier').fill('5');
  await target.getByTestId('gov-submit-payload-public-verifier-ratio').fill('10');
  await target.getByTestId('gov-submit-payload-provider-incentive-ratios-layer-1').fill(layers[0]);
  await target.getByTestId('gov-submit-payload-provider-incentive-ratios-layer-2').fill(layers[1]);
  return expectedGroupServiceCreation(layers);
}

/**
 * 在 `/submit/new` 上把创建数据填成 LpExecutor 的两个字段（G16），返回页面应当显示的编码结果。
 *
 * 期望值用 viem 的 `encodeAbiParameters` 独立编一遍：不复用 `src/` 里的适配器，
 * 页面编错了才会红。
 */
async function fillLpExecutorCreation(target: Page): Promise<`0x${string}`> {
  await target.getByTestId('gov-submit-title').fill(TITLE);
  await target.getByTestId('gov-submit-details').fill(DETAILS);
  await target.getByTestId('gov-submit-executor').fill(lpExecutor);
  // 已知执行器会把提案类型锁成回调（开关隐藏），只在它还渲染时才点。
  if (await target.getByTestId('gov-submit-mode-callback').count()) {
    await target.getByTestId('gov-submit-mode-callback').click();
  }
  await target.getByTestId('gov-submit-payload-join-token-address').fill(pair);
  // 人话单位：倍数按「5 倍」填，编码时换成 1e18 定点。
  await target.getByTestId('gov-submit-payload-gov-ratio-multiplier').fill('5');
  return encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [pair, 5n * 10n ** 18n]);
}

async function openPage(page: Page, path: string): Promise<void> {
  await installWallet(page, ACCOUNT);
  await seedIdentity(page, ACCOUNT, MEMBER_ID);
  await page.goto(`${path}${QUERY}`);
  await connect(page);
}

/** 一个 testid 的元素顶边滚到视口 `topOffset` 处（不依赖像素高度，布局变了仍取同一块）。 */
async function scrollTo(page: Page, testId: string, topOffset: number): Promise<void> {
  await page.getByTestId(testId).evaluate((element, offset) => {
    const rect = element.getBoundingClientRect();
    window.scrollTo(0, rect.top + window.scrollY - offset);
  }, topOffset);
}

/** 提案激励页的轮次标签：卡片与内层 `<p>` 共用了同一个 testid，取 DOM 里最后那个（数值那个）。 */
function proposalRoundLabel(page: Page) {
  return page.getByTestId('gov-proposal-rewards-round').last();
}

/**
 * 把提案激励页选到目标轮次。页面默认停在最近一个已结束的轮次（`currentPhase - 1`），
 * 链在测试过程中可能又推进了一轮，所以用「上一轮」按钮一步步退回去（这也是真实交互）。
 */
async function selectProposalRound(page: Page, target: bigint): Promise<void> {
  const label = proposalRoundLabel(page);
  await expect(label).not.toHaveText('—', { timeout: 30_000 });
  for (let step = 0; step < 64; step += 1) {
    const match = /治理第 ([\d,]+) 轮/.exec((await label.innerText()).trim());
    if (match === null || match[1] === undefined) {
      throw new Error(`[gov-core] 读不出提案激励页的轮次文案: ${await label.innerText()}`);
    }
    const shown = BigInt(match[1].replaceAll(',', ''));
    if (shown <= target) {
      await expect(label).toHaveText(roundLabelOf(target));
      return;
    }
    await page.getByTestId('gov-proposal-rewards-prev').click();
    await expect(label).toHaveText(roundLabelOf(shown - 1n));
  }
  throw new Error(`[gov-core] 无法把提案激励页退到${roundLabelOf(target)}`);
}

// ---------------------------------------------------------------------------------------------
// 截图
// ---------------------------------------------------------------------------------------------

const VIEWPORTS = [
  { key: 'mobile', width: 390, height: 844 },
  { key: 'desktop', width: 1280, height: 800 },
] as const;
const THEMES = ['light', 'dark'] as const;

async function prepare(
  page: Page,
  theme: 'light' | 'dark',
  width: number,
  height: number,
  path: string,
): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.addInitScript((nextTheme: string) => {
    window.localStorage.setItem('love20:theme', nextTheme);
  }, theme);
  await openPage(page, path);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

/** 视口截图（不带 fullPage）：图片就是用户看到的一屏。 */
async function shoot(page: Page, name: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`), animations: 'disabled' });
}

/**
 * 一个状态 × 4 档（浅/深 × 手机/桌面）。`assertReady` 在每次重新打开页面后重新确认状态
 * （导航会重置页面内的选择），`scrollTarget` 决定这一屏落在哪个区块上。
 */
async function captureState(
  page: Page,
  name: string,
  path: string,
  assertReady: (page: Page) => Promise<void>,
  scrollTarget: string,
): Promise<void> {
  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      await prepare(page, theme, viewport.width, viewport.height, path);
      await assertReady(page);
      await scrollTo(page, scrollTarget, 96);
      await shoot(page, `${name}-${theme}-${viewport.key}`);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// 用例
// ---------------------------------------------------------------------------------------------

test.describe('治理域 core 前端线（推举 / 投票 / 治理激励 / 提案激励）', () => {
  test('用例 G1 · 治理核心：/submit 推举提案 → /vote 投 100 票（同一轮真实写链）', async ({
    page,
  }) => {
    // 先确保接下来有一整轮可用：推举与投票必须在同一个 `currentPhase` 里，否则投票会因为
    // `ProposalNotSubmitted` 整笔回滚（Vote._vote）。
    const phase = await settleFreshPhase();

    // ---- 1. /vote 开局：本轮还没有提案被推举（空态） ----
    await openPage(page, '/vote');
    await expect(page.getByTestId('gov-vote-title')).toHaveText('投票');
    await expect(page.getByTestId('gov-vote-empty')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('gov-vote-empty')).toContainText('本轮还没有提案被推举');
    await expect(page.getByTestId('gov-vote-list')).toHaveCount(0);
    await expect(page.getByTestId('gov-vote-receipt')).toHaveCount(0);

    // 投票额度就是本轮的治理权（`Vote.maxVoteAmount` 内部读 `Stake.govPower`）。
    maxVoteAmount = await readMaxVoteAmount();
    const govPower = await readGovPower(phase);
    expect(maxVoteAmount, '本轮票数上限应等于当前治理权').toBe(govPower);
    expect(maxVoteAmount, '种子仓位应当给 memberId 1 一笔可投票的治理权').toBeGreaterThan(0n);
    // owner 2026-11-22：额度卡只留「已投 / 还能投」两格（治理权 = 两者之和）；
    // 卡片上的数字仍与链上 `maxVoteAmount` 对得上（还没投时 还能投 = 额度）。
    await expect(page.getByTestId('gov-vote-quota-used')).toHaveText('0 票', {
      timeout: 30_000,
    });
    await expect(page.getByTestId('gov-vote-quota-remaining')).toHaveText(
      `${expectedAmount(maxVoteAmount)} 票`,
    );
    await expect(page.getByTestId('gov-vote-quota-max')).toHaveCount(0);
    await expect(page.getByTestId('gov-vote-error')).toHaveCount(0);

    // ---- 2. /submit：资格 + 字节计数器 → 真实推举交易 → 回执 ----
    // owner 2026-11-22：/submit 是历史列表，创建表单在 /submit/new。
    await openPage(page, '/submit/new');
    await expect(page.getByTestId('gov-submit-page-title')).toHaveText('推举新提案');
    await expect(page.getByTestId('gov-submit-eligibility')).toContainText('推举资格');

    const totalGovPower = await readTotalGovPower(phase);
    const submitMinRatio = await readSubmitMinRatio();
    const requiredGovPower = ceilMulDiv(totalGovPower, submitMinRatio, PRECISION);
    expect(await readCanSubmit(), '种子身份（治理权 = 社区 100%）应当满足推举门槛').toBe(true);
    await expect(page.getByTestId('gov-submit-eligibility')).toContainText('这一轮可以推举');
    // 可以推举时页面不渲染「为什么不能推举」的原因行，只写门槛数字。
    await expect(page.getByTestId('gov-submit-eligibility-reason')).toHaveCount(0);
    await expect(page.getByTestId('gov-submit-eligibility-threshold')).toHaveText(
      `本轮推举门槛：${expectedAmount(requiredGovPower)} 治理权`,
      { timeout: 30_000 },
    );

    const maxTitleLength = await readMaxTitleLength();
    await page.getByTestId('gov-submit-title').fill(TITLE);
    await expect(page.getByTestId('gov-submit-title-counter')).toHaveText(
      `${utf8Bytes(TITLE)} / ${grouped(maxTitleLength)} 字节`,
    );
    await page.getByTestId('gov-submit-details').fill(DETAILS);
    // 执行地址用部署地址簿里的 WETH（非零；NoCallback 不要求它有代码）。
    await page.getByTestId('gov-submit-executor').fill(weth);
    await expect(page.getByTestId('gov-submit-submit')).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId('gov-submit-submit').click();

    // 回执走自下而上的 Sheet（role="dialog"），编号与标题只认链上 ProposalCreated。
    await expect(page.getByRole('dialog').getByTestId('gov-submit-receipt')).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByRole('dialog')).toContainText('推举结果');
    const submitted = await readSubmittedProposalId(phase);
    expect(submitted, '本轮应当记下了这个身份的提案编号').toBeGreaterThan(0n);
    proposalId = submitted;
    await expect(page.getByTestId('gov-submit-receipt-line')).toHaveText(
      `提案 #${proposalId.toString()}「${TITLE}」已经推举进本轮。`,
    );
    await expect(page.getByTestId('gov-submit-error')).toHaveCount(0);
    await page.getByTestId('gov-submit-receipt-close').click();
    await expect(page.getByTestId('gov-submit-receipt')).toHaveCount(0);

    // 推举成功后表单整块换成「本轮已经推举」（同一轮不能再推举第二个）。
    await expect(page.getByTestId('gov-submit-submitted')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('gov-submit-submitted-body')).toHaveText(
      `你在本轮推举了提案 #${proposalId.toString()}「${TITLE}」，同一轮不能推举第二个。`,
    );
    await expect(page.getByTestId('gov-submit-form')).toHaveCount(0);
    await expect(page.getByTestId('gov-submit-eligibility')).toHaveCount(0);

    // 回到历史列表页：本轮已经推举过 → 顶部给原因、行内只读、右上不再给「推举新提案」。
    await page.goto(`/submit${QUERY}`);
    await connect(page);
    await expect(page.getByTestId('gov-submit-history')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('gov-submit-history-blocked')).toHaveText(
      `你本轮已经推举过提案 #${proposalId.toString()}，历史提案要等下一轮才能推举。`,
    );
    await expect(page.getByTestId(`gov-submit-history-action-${proposalId.toString()}`)).toHaveText(
      '本轮已推举',
    );
    await expect(page.getByTestId('gov-submit-history-new')).toHaveCount(0);
    // 链上：本轮提案列表里就是这一个（推举顺序）。
    const roundIds = await readRoundProposalIds(phase);
    expect(roundIds, '本轮推举列表应当只有这一个提案').toEqual([proposalId]);

    // ---- 3. /vote：列表点进详情页 → 快捷 25% / 100% → 填 100 票 → 回执 → 回列表 ----
    await page.goto(`/vote${QUERY}`);
    await connect(page);
    await expect(page.getByTestId('gov-vote-list')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId(`gov-vote-proposal-${proposalId.toString()}`)).toBeVisible();
    await expect(page.getByTestId(`gov-vote-proposal-total-${proposalId.toString()}`)).toHaveText(
      '该提案本轮共 0 票',
    );
    await expect(page.getByTestId(`gov-vote-proposal-mine-${proposalId.toString()}`)).toHaveText(
      '我已投 0 票',
    );

    // owner 2026-11-22：点列表里的提案进入独立详情页。
    await page.getByTestId(`gov-vote-open-${proposalId.toString()}`).click();
    await expect(page.getByTestId('gov-vote-detail-proposal')).toBeVisible({ timeout: 30_000 });
    // 详情页的标题与列表同源（动态路由不能回落成「页面不存在」）。
    await expect(page.getByTestId('gov-vote-detail-title')).toHaveText('投票');
    await expect(page.getByTestId('gov-vote-detail-round')).toHaveText(roundLabelOf(phase));
    // owner 2026-11-22 布局：0 投多少票 → 1 编号+标题+内容 → 2 执行地址/创建人/推举人 →
    // 3 当轮得票 + 两个占比（阈值状态）。
    await expect(page.getByTestId('gov-vote-detail-id')).toHaveText(`#${proposalId.toString()}`);
    await expect(page.getByTestId('gov-vote-detail-proposal-title')).toHaveText(TITLE);
    await expect(page.getByTestId('gov-vote-detail-body')).toContainText('真实写链回归');
    await expect(page.getByTestId('gov-vote-detail-executor')).toContainText('0x');
    // G1 的提案由 member1 创建并推举 → 创建人 / 本轮推举人都是 #1。
    await expect(page.getByTestId('gov-vote-detail-author')).toHaveText(`#${MEMBER_ID}`);
    await expect(page.getByTestId('gov-vote-detail-submitter')).toHaveText(`#${MEMBER_ID}`);
    // 还没人投过：当轮得票 0、两个占比 0%、未过激励阈值。
    await expect(page.getByTestId('gov-vote-detail-total')).toHaveText('0 票');
    await expect(page.getByTestId('gov-vote-detail-round-share')).toHaveText('0%');
    await expect(page.getByTestId('gov-vote-detail-gov-share')).toHaveText('0%');
    await expect(page.getByTestId('gov-vote-detail-threshold-state')).toHaveText('未过激励阈值');
    await expect(page.getByTestId('gov-vote-detail-threshold')).toContainText('激励阈值');

    // 快捷百分比作用在「还能投」上：25% = 额度/4（向下截断），100% = 全部额度。
    const remainingBefore = maxVoteAmount;
    await page.getByTestId('gov-vote-detail-percent-25').click();
    await expect(page.getByTestId('gov-vote-detail-amount')).toHaveValue(
      expectedInputAmount(remainingBefore / 4n),
    );
    await page.getByTestId('gov-vote-detail-percent-100').click();
    await expect(page.getByTestId('gov-vote-detail-amount')).toHaveValue(
      expectedInputAmount(remainingBefore),
    );
    // 也允许自己填。
    await page.getByTestId('gov-vote-detail-amount').fill('100');
    await expect(page.getByTestId('gov-vote-detail-submit')).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId('gov-vote-detail-submit').click();
    await expect(page.getByRole('dialog').getByTestId('gov-vote-receipt')).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByRole('dialog')).toContainText('投票结果');
    const receiptLines = page.getByTestId('gov-vote-receipt').locator('p');
    await expect(receiptLines).toHaveCount(2);
    await expect(receiptLines.nth(0)).toHaveText(
      `提案 #${proposalId.toString()}：${expectedAmount(VOTE_AMOUNT)} 票`,
    );
    await expect(receiptLines.nth(1)).toHaveText(`本次合计投出 ${expectedAmount(VOTE_AMOUNT)} 票`);
    await page.getByTestId('gov-vote-receipt-close').click();
    await expect(page.getByTestId('gov-vote-receipt')).toHaveCount(0);

    // 详情页随即显示「这个提案/我已投」，回列表后也一致（不拿输入冒充链上结果）。
    await expect(page.getByTestId('gov-vote-detail-mine')).toHaveText(
      `我已投 ${expectedAmount(VOTE_AMOUNT)} 票`,
      { timeout: 30_000 },
    );
    // 投完之后：当轮得票 = 100；当轮总投票占比 100%（只有这一个提案）；
    // 100 票 >> 阈值（5% × 100 = 5 票）→ 已过激励阈值。
    await expect(page.getByTestId('gov-vote-detail-total')).toHaveText(
      `${expectedAmount(VOTE_AMOUNT)} 票`,
    );
    await expect(page.getByTestId('gov-vote-detail-round-share')).toHaveText('100%');
    await expect(page.getByTestId('gov-vote-detail-threshold-state')).toHaveText('已过激励阈值');
    await page.getByTestId('gov-vote-detail-back').click();
    await expect(page.getByTestId('gov-vote-list')).toBeVisible({ timeout: 30_000 });

    // 本轮就是投票所在的那一轮（投票只可能落在 Vote.currentRound()）：按链上票数反查，
    // 不假设「现在还是那一轮」——阶段时钟一直在走。
    round = await votedRound();
    expect(round, '阶段只可能前进，投票轮不会早于进门时的阶段').toBeGreaterThanOrEqual(phase);
    await expect(page.getByTestId('gov-vote-round-label')).toHaveText(roundLabelOf(round));
    expect(
      await readSubmittedProposalId(round),
      '投票轮里应当记着这个身份的提案（推举与投票同一轮）',
    ).toBe(proposalId);

    // 链上核对：票记在了这一轮的这个提案上，并且本轮奖励池已经预留。
    expect(await readVoteByMember(round), '本轮我的票数').toBe(VOTE_AMOUNT);
    expect(await readVoteByProposal(round, proposalId), '这个提案的票数').toBe(VOTE_AMOUNT);
    expect(await readTotalVoteAmount(round), '本轮总票数').toBe(VOTE_AMOUNT);
    expect(await readGovReward(round), '本轮第一次投票应当触发预留治理激励池').toBeGreaterThan(0n);

    // 不重载页面：返回列表后，当轮额度和每项提案都应显示最新链上票数。
    await expect(page.getByTestId(`gov-vote-proposal-mine-${proposalId.toString()}`)).toHaveText(
      `我已投 ${expectedAmount(VOTE_AMOUNT)} 票`,
      { timeout: 30_000 },
    );
    await expect(page.getByTestId(`gov-vote-proposal-total-${proposalId.toString()}`)).toHaveText(
      `该提案本轮共 ${expectedAmount(VOTE_AMOUNT)} 票`,
    );
    await expect(page.getByTestId('gov-vote-quota-used')).toHaveText(
      `${expectedAmount(VOTE_AMOUNT)} 票`,
    );
    await expect(page.getByTestId('gov-vote-quota-remaining')).toHaveText(
      `${expectedAmount(maxVoteAmount - VOTE_AMOUNT)} 票`,
    );
  });

  test('用例 G2 · 治理核心：推举 / 投票两态的验收截图', async ({ page }) => {
    // 这两态都是「当轮」状态：出块一过就换轮（推举卡换回表单、投票列表清空），
    // 所以截图期间冻住出块（读页面不需要出块），拍完回读挖矿模式。
    await suspendMining();
    try {
      await captureState(
        page,
        'gov-core-submit-submitted',
        '/submit/new',
        async (target) => {
          await expect(target.getByTestId('gov-submit-submitted')).toBeVisible({
            timeout: 30_000,
          });
          await expect(target.getByTestId('gov-submit-submitted-body')).toHaveText(
            `你在本轮推举了提案 #${proposalId.toString()}「${TITLE}」，同一轮不能推举第二个。`,
          );
        },
        'gov-submit-submitted',
      );

      await captureState(
        page,
        'gov-core-submit-history',
        '/submit',
        async (target) => {
          await expect(target.getByTestId('gov-submit-history')).toBeVisible({
            timeout: 30_000,
          });
          // 这一态是「本轮已推举」：右上「推举新提案」应当收起，顶部给说明。
          await expect(target.getByTestId('gov-submit-history-blocked')).toBeVisible();
          await expect(target.getByTestId('gov-submit-history-new')).toHaveCount(0);
          await expect(target.getByTestId('gov-submit-history-page')).toHaveText(/第 1 \/ \d+ 页/);
        },
        'gov-submit-history',
      );

      await captureState(
        page,
        'gov-core-vote-voted',
        '/vote',
        async (target) => {
          await expect(
            target.getByTestId(`gov-vote-proposal-mine-${proposalId.toString()}`),
          ).toHaveText(`我已投 ${expectedAmount(VOTE_AMOUNT)} 票`, { timeout: 30_000 });
          await expect(target.getByTestId('gov-vote-quota-used')).toHaveText(
            `${expectedAmount(VOTE_AMOUNT)} 票`,
          );
        },
        'gov-vote-quota',
      );

      // 投票详情页（owner 2026-11-22）：快捷 25/50/100% + 自定义输入。
      await captureState(
        page,
        'gov-core-vote-detail',
        `/vote/${proposalId.toString()}`,
        async (target) => {
          await expect(target.getByTestId('gov-vote-detail-proposal')).toBeVisible({
            timeout: 30_000,
          });
          await expect(target.getByTestId('gov-vote-detail-mine')).toHaveText(
            `我已投 ${expectedAmount(VOTE_AMOUNT)} 票`,
          );
          await expect(target.getByTestId('gov-vote-detail-percent-25')).toBeVisible();
        },
        'gov-vote-detail-quick',
      );
    } finally {
      await restoreMining();
    }
  });

  test('用例 G3 · 治理核心：推进阶段后 /gov/rewards 铸造治理激励', async ({ page }) => {
    // 治理激励只能铸「已结束」的轮次（Mint._checkSettlementRound）：先把链推到下一阶段。
    const phaseBeforeMine = await mineToNextPhase();
    // 投票之后链可能已经自己翻过一轮（1 块/秒），所以这里只要求「已经越过投票那一轮」。
    expect(phaseBeforeMine, '推块前至少已经到了投票的那一轮').toBeGreaterThanOrEqual(round);
    expect(await readPhase(), '当前阶段应当已经越过投票那一轮').toBeGreaterThan(round);

    const decimals = await readTokenDecimals();
    const symbol = await readTokenSymbol();
    expect(symbol, '社区代币符号').toBe(SYMBOL);

    // 期望值从链上读回：本轮池子、我的投票激励 / 加速激励（没有加速质押 → 0）。
    const pool = await readGovReward(round);
    expect(pool, '投票那一轮应当预留了治理激励池').toBeGreaterThan(0n);
    const before = await readGovRewardByMember(round);
    expect(before.minted, '铸造前应当是未铸造').toBe(false);
    expect(before.voteReward, '投过票就应当有投票激励').toBeGreaterThan(0n);
    expect(before.boostReward, '没有加速质押 → 加速激励为 0').toBe(0n);
    const mintAmount = before.voteReward + before.boostReward;

    // ---- 1. 可铸造态 ----
    await openPage(page, '/gov/rewards');
    await expect(page.getByTestId('gov-rewards-title')).toHaveText('治理激励');
    await expect(page.getByTestId('gov-rewards-summary')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('gov-rewards-mintable-count')).toHaveText('1 轮可铸造');
    await expect(page.getByTestId('gov-rewards-mint-all')).toHaveText('铸造这 1 轮');
    await expect(page.getByTestId('gov-rewards-mint-all')).toBeEnabled();
    await expect(page.getByTestId(`gov-rewards-row-${round.toString()}`)).toBeVisible();
    await expect(page.getByTestId(`gov-rewards-vote-${round.toString()}`)).toHaveText(
      expectedAmount(before.voteReward, decimals),
    );
    await expect(page.getByTestId(`gov-rewards-boost-${round.toString()}`)).toHaveText(
      expectedAmount(before.boostReward, decimals),
    );
    await expect(page.getByTestId(`gov-rewards-mint-${round.toString()}`)).toHaveText('铸造');
    // 更早的轮次没有我的投票 → 状态列写「没有投票」，不会冒充可铸造。
    if (round > 1n) {
      await expect(page.getByTestId(`gov-rewards-row-${(round - 1n).toString()}`)).toContainText(
        '没有投票',
      );
    }
    // 分页 footer 与链深度有关：8555 是复用链，阶段数可能早已超过一页（20 轮）。
    // 只断言「底部恰好是三态之一」，不绑定「刚好一页」这个与历史相关的假设。
    const exhaustedFooter = page.getByTestId('gov-rewards-exhausted');
    const loadMoreFooter = page.getByTestId('gov-rewards-load-more');
    expect((await exhaustedFooter.count()) + (await loadMoreFooter.count())).toBe(1);
    if ((await exhaustedFooter.count()) === 1) {
      await expect(exhaustedFooter).toHaveText('已经到底');
    }
    await expect(page.getByTestId('gov-rewards-error-text')).toHaveCount(0);

    await captureState(
      page,
      'gov-core-rewards-mintable',
      '/gov/rewards',
      async (target) => {
        await expect(target.getByTestId('gov-rewards-mintable-count')).toHaveText('1 轮可铸造', {
          timeout: 30_000,
        });
        await expect(target.getByTestId(`gov-rewards-mint-${round.toString()}`)).toBeVisible();
      },
      'gov-rewards-summary',
    );

    // ---- 2. 铸造这一轮 ----
    await expect(page.getByTestId(`gov-rewards-mint-${round.toString()}`)).toBeVisible({
      timeout: 30_000,
    });
    await page.getByTestId(`gov-rewards-mint-${round.toString()}`).click();
    await expect(page.getByRole('dialog').getByTestId('gov-rewards-receipt')).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByRole('dialog')).toContainText('铸造结果');
    // 回执金额来自 GovRewardMinted 事件：投票激励 + 加速激励。
    await expect(page.getByTestId('gov-rewards-receipt-line')).toHaveText(
      `${roundLabelOf(round)}：${expectedAmount(mintAmount, decimals)} ${symbol}`,
    );
    await page.getByTestId('gov-rewards-receipt-close').click();
    await expect(page.getByTestId('gov-rewards-receipt')).toHaveCount(0);

    // ---- 3. 已铸造态：这一行变成「已铸造」，可铸造轮数归零 ----
    const after = await readGovRewardByMember(round);
    expect(after.minted, '链上应当记下这一轮已铸造').toBe(true);
    await expect(page.getByTestId('gov-rewards-mintable-count')).toHaveText('0 轮可铸造', {
      timeout: 30_000,
    });
    await expect(page.getByTestId('gov-rewards-mint-all')).toHaveText('铸造这 0 轮');
    await expect(page.getByTestId('gov-rewards-mint-all')).toBeDisabled();
    await expect(page.getByTestId(`gov-rewards-row-${round.toString()}`)).toContainText('已铸造');
    await expect(page.getByTestId(`gov-rewards-mint-${round.toString()}`)).toHaveCount(0);

    await captureState(
      page,
      'gov-core-rewards-minted',
      '/gov/rewards',
      async (target) => {
        await expect(target.getByTestId(`gov-rewards-row-${round.toString()}`)).toContainText(
          '已铸造',
          { timeout: 30_000 },
        );
        await expect(target.getByTestId('gov-rewards-mintable-count')).toHaveText('0 轮可铸造');
      },
      'gov-rewards-summary',
    );
  });

  test('用例 G4 · 治理核心：/gov/proposal-rewards 提案激励结算（上一轮）', async ({ page }) => {
    const decimals = await readTokenDecimals();
    const symbol = await readTokenSymbol();
    expect(symbol, '社区代币符号').toBe(SYMBOL);

    // 期望值：池子 / 本轮总票数 / 门槛（ceil(totalVoteAmount * ratio / 1e18)）/
    // 这个提案的结算金额与状态，全部从链上读回。
    const pool = await readProposalReward(round);
    const totalVoteAmount = await readTotalVoteAmount(round);
    const minVoteRatio = await readProposalMinVoteRatio();
    const threshold = ceilMulDiv(totalVoteAmount, minVoteRatio, PRECISION);
    const settlement = await readProposalSettlement(round, proposalId);
    expect(pool, '投票那一轮应当预留了提案激励池').toBeGreaterThan(0n);
    expect(settlement.amount, '达标提案的结算金额应当等于池子 × 票数占比').toBe(pool);
    expect(settlement.status, '还没人铸造 → 未结算').toBe(0);
    expect(await readVoteByProposal(round, proposalId), '行内票数应当就是上一轮投出去的票').toBe(
      totalVoteAmount,
    );
    expect(totalVoteAmount, '这个提案的票数应当过门槛').toBeGreaterThanOrEqual(threshold);

    await openPage(page, '/gov/proposal-rewards');
    await expect(page.getByTestId('gov-proposal-rewards-title')).toHaveText('提案激励');
    await selectProposalRound(page, round);
    // 页面默认停在最近一个已结束轮次；我们投票的那一轮就在它前面（推进过一轮）。
    expect(await readPhase(), '当前阶段应当已经越过投票那一轮').toBeGreaterThan(round);

    // ---- 汇总：本轮提案激励池 / 总票数 / 门槛 ----
    await expect(page.getByTestId('gov-proposal-rewards-summary')).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByTestId('gov-proposal-rewards-pool')).toHaveText(
      expectedAmount(pool, decimals),
    );
    await expect(page.getByTestId('gov-proposal-rewards-total-votes')).toHaveText(
      expectedAmount(totalVoteAmount),
    );
    await expect(page.getByTestId('gov-proposal-rewards-threshold')).toHaveText(
      expectedAmount(threshold),
    );
    await expect(page.getByTestId('gov-proposal-rewards-pool-empty')).toHaveCount(0);
    await expect(page.getByTestId('gov-proposal-rewards-read-error')).toHaveCount(0);

    // ---- 提案行：票数 / 门槛、激励金额、状态与达标说明 ----
    await expect(page.getByTestId('gov-proposal-rewards-list')).toBeVisible();
    await expect(
      page.getByTestId(`gov-proposal-rewards-row-${proposalId.toString()}`),
    ).toBeVisible();
    await expect(
      page.getByTestId(`gov-proposal-rewards-row-title-${proposalId.toString()}`),
    ).toHaveText(`#${proposalId.toString()} ${TITLE}`);
    await expect(
      page.getByTestId(`gov-proposal-rewards-row-votes-${proposalId.toString()}`),
    ).toHaveText(`${expectedAmount(totalVoteAmount)} / ${expectedAmount(threshold)}`);
    await expect(
      page.getByTestId(`gov-proposal-rewards-row-amount-${proposalId.toString()}`),
    ).toHaveText(expectedAmount(settlement.amount, decimals));
    await expect(
      page.getByTestId(`gov-proposal-rewards-row-status-${proposalId.toString()}`),
    ).toHaveText('待结算');
    await expect(
      page.getByTestId(`gov-proposal-rewards-row-hint-${proposalId.toString()}`),
    ).toHaveText('票数已过门槛，由提案执行地址授权铸造并指定接收方。');
    // 达标提案只能由提案执行地址授权铸造 → 这一页不给按钮，也不该出现取消按钮。
    await expect(
      page.getByTestId(`gov-proposal-rewards-cancel-${proposalId.toString()}`),
    ).toHaveCount(0);
    await expect(page.getByTestId('gov-proposal-rewards-error')).toHaveCount(0);

    // ---- 轮次选择：上一轮（空轮）→ 回到投票那一轮 ----
    await expect(page.getByTestId('gov-proposal-rewards-prev')).toBeEnabled();
    await page.getByTestId('gov-proposal-rewards-prev').click();
    await expect(proposalRoundLabel(page)).toHaveText(roundLabelOf(round - 1n));
    await expect(page.getByTestId('gov-proposal-rewards-empty')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('gov-proposal-rewards-empty')).toContainText('这一轮没有提案');
    await expect(page.getByTestId('gov-proposal-rewards-list')).toHaveCount(0);
    await expect(page.getByTestId('gov-proposal-rewards-pool')).toHaveText(expectedAmount(0n));
    await expect(page.getByTestId('gov-proposal-rewards-total-votes')).toHaveText(
      expectedAmount(0n),
    );
    await expect(page.getByTestId('gov-proposal-rewards-threshold')).toHaveText(expectedAmount(0n));
    await expect(page.getByTestId('gov-proposal-rewards-pool-empty')).toHaveText(
      '这一轮没有预留提案激励（本轮没有人投票）。',
    );
    await page.getByTestId('gov-proposal-rewards-next').click();
    await expect(proposalRoundLabel(page)).toHaveText(roundLabelOf(round));
    await expect(page.getByTestId('gov-proposal-rewards-list')).toBeVisible({ timeout: 30_000 });

    await captureState(
      page,
      'gov-core-proposal-rewards-eligible',
      '/gov/proposal-rewards',
      async (target) => {
        await selectProposalRound(target, round);
        await expect(
          target.getByTestId(`gov-proposal-rewards-row-amount-${proposalId.toString()}`),
        ).toHaveText(expectedAmount(settlement.amount, decimals), { timeout: 30_000 });
        await expect(target.getByTestId('gov-proposal-rewards-pool')).toHaveText(
          expectedAmount(pool, decimals),
        );
      },
      'gov-proposal-rewards-summary',
    );
  });

  /**
   * 用例 G5 · 治理首页「我的投票」卡（owner 2026-11-21：仿旧库 `MyVotingPanel` +
   * `/vote/records` 的呈现内容，布局重做）。
   *
   * 数据全部来自 G1 那一笔真实投票：本轮额度 = 治理权 − 已投；记录按轮分组，
   * 每条显示「编号 + 标题 + 我的投票 + 占该提案票数」。期望值同样从链上读回后派生。
   */
  test('用例 G5 · 治理核心：/gov 我的投票卡（额度 / 按轮记录 / 占比）', async ({ page }) => {
    // 卡片上的额度是**当前轮**的：G1 投票之后链可能又推进了阶段，所以这里重新读一次。
    const nowRound = (await client.readContract({
      address: deployment.addresses.phase,
      abi: PHASE_ABI,
      functionName: 'currentPhase',
    })) as bigint;
    const maxVote = (await client.readContract({
      address: deployment.addresses.vote,
      abi: VOTE_ABI,
      functionName: 'maxVoteAmount',
      args: [deployment.addresses.tokenAddress, BigInt(MEMBER_ID)],
    })) as bigint;
    const usedNow = (await client.readContract({
      address: deployment.addresses.vote,
      abi: VOTE_ABI,
      functionName: 'voteAmountByMemberId',
      args: [deployment.addresses.tokenAddress, nowRound, BigInt(MEMBER_ID)],
    })) as bigint;
    const remaining = maxVote - usedNow;

    await openPage(page, '/gov');
    const card = page.getByTestId('gov-my-votes-card');
    await expect(card).toBeVisible({ timeout: 30_000 });

    // 只剩「本轮已投」一格（owner 2026-11-22 去重）：
    // 「本轮可投」= 上面摘要卡的有效治理权、「未投」= 有效治理权 − 本轮已投、
    // 卡片头的轮次 = 记录行的轮次，三处都在同一页重复过，已全部删掉。
    await expect(page.getByTestId('gov-my-votes-max')).toHaveCount(0);
    await expect(page.getByTestId('gov-my-votes-used')).toHaveText(
      `${expectedAmount(usedNow)} 票`,
      {
        timeout: 30_000,
      },
    );
    await expect(page.getByTestId('gov-my-votes-remaining')).toHaveCount(0);
    await expect(page.getByTestId('gov-my-votes-round')).toHaveCount(0);

    // 卡片只预览最近参与的两轮：给「查看全部投票记录」入口；完整记录在独立页断言。
    await expect(page.getByTestId('gov-my-votes-all-link')).toHaveText('查看全部投票记录 >>');
    await expect(page.getByTestId('gov-my-votes-error')).toHaveCount(0);
    // 还有票没投完 → 主按钮是「去投票」链接；投完了就是禁用的「本轮票已经投完」。
    if (remaining > 0n) {
      await expect(page.getByTestId('gov-my-votes-go-vote')).toBeVisible();
      await expect(page.getByTestId('gov-my-votes-go-vote')).toHaveText('去投票');
    } else {
      await expect(page.getByTestId('gov-my-votes-go-vote')).toHaveCount(0);
    }

    await captureState(
      page,
      'gov-core-home-my-votes',
      '/gov',
      async (target) => {
        await expect(target.getByTestId('gov-my-votes-card')).toBeVisible({ timeout: 30_000 });
        await expect(target.getByTestId('gov-my-votes-used')).toHaveText(
          `${expectedAmount(usedNow)} 票`,
        );
      },
      'gov-my-votes-card',
    );
  });

  /**
   * 用例 G9 · 非零加速激励（走查覆盖缺口：`/gov/rewards` 的「加速激励」列只测过 0）。
   *
   * 夹具：给 member1 一笔加速质押（上限内），在同一轮投票让 `Vote` 记下 `voterBoost`，
   * 推一轮后核对：加速激励 = floor(boostPool × voterBoost / totalVoterBoost) > 0，
   * 投票激励 = floor(votePool × 我的票数 / 本轮总票数)，两者都与链上 `govRewardByMemberId` 一致。
   */
  test('用例 G9 · 治理核心：加速激励非零时 /gov/rewards 的两列都对', async ({ page }) => {
    const snapshot = await snapshotChain();
    try {
      await mineToNextPhase();
      const round = await readPhase();
      const block = await client.getBlock();
      const deadline = block.timestamp + 600n;

      // 1) 加速质押：取 1,000 枚社区代币与剩余额度的较小值。
      const [memberCap, memberUsed] = await client.readContract({
        address: stake,
        abi: STAKE_ABI,
        functionName: 'boostStakeCap',
        args: [tokenAddress, BigInt(MEMBER_ID)],
      });
      const remainingCap = memberCap - memberUsed;
      expect(remainingCap, 'member1 应当还有加速质押额度').toBeGreaterThan(0n);
      const boostAmount = remainingCap < 1_000n * 10n ** 18n ? remainingCap : 1_000n * 10n ** 18n;
      const [, , promisedPhases] = await client.readContract({
        address: stake,
        abi: STAKE_ABI,
        functionName: 'memberStake',
        args: [tokenAddress, BigInt(MEMBER_ID)],
      });
      await sendAs(
        ACCOUNT,
        tokenAddress,
        encodeFunctionData({
          abi: ERC20_APPROVE_ABI,
          functionName: 'approve',
          args: [stake, boostAmount],
        }),
      );
      const boostReceipt = await sendAs(
        ACCOUNT,
        stake,
        encodeFunctionData({
          abi: STAKE_ABI,
          functionName: 'stakeBoost',
          args: [tokenAddress, boostAmount, promisedPhases, BigInt(MEMBER_ID), deadline],
        }),
      );
      expect(boostReceipt.status, '加速质押应当成功（夹具）').toBe('success');

      // 2) 同一轮推举 + 投票（投票那一刻才会把 voterBoost 记入本轮）。
      const proposalId = await seedProposal(round, ACCOUNT, BigInt(MEMBER_ID), '加速激励核对提案');
      const voteReceipt = await sendAs(
        ACCOUNT,
        vote,
        encodeFunctionData({
          abi: VOTE_ABI,
          functionName: 'vote',
          args: [tokenAddress, BigInt(MEMBER_ID), [proposalId], [VOTE_AMOUNT], ['0x'], round],
        }),
      );
      expect(voteReceipt.status, '投票应当成功（夹具）').toBe('success');

      const voterBoost = await client.readContract({
        address: vote,
        abi: VOTE_ABI,
        functionName: 'voterBoost',
        args: [tokenAddress, round, BigInt(MEMBER_ID)],
      });
      const totalVoterBoost = await client.readContract({
        address: vote,
        abi: VOTE_ABI,
        functionName: 'totalVoterBoost',
        args: [tokenAddress, round],
      });
      expect(voterBoost, '本轮应当记下非零加速份额').toBeGreaterThan(0n);
      expect(totalVoterBoost).toBe(voterBoost);

      // 3) 推一轮 → 结算读数。
      await mineToNextPhase();
      const [voteReward, boostReward, minted] = await client.readContract({
        address: mint,
        abi: MINT_ABI,
        functionName: 'govRewardByMemberId',
        args: [tokenAddress, round, BigInt(MEMBER_ID)],
      });
      const govPool = await client.readContract({
        address: mint,
        abi: MINT_ABI,
        functionName: 'govReward',
        args: [tokenAddress, round],
      });
      const votePool = govPool / 2n;
      const boostPool = govPool - votePool;
      const totalVotes = await readTotalVoteAmount(round);
      const myVotes = await readVoteByMember(round);
      const expectedVoteReward = totalVotes === 0n ? 0n : (votePool * myVotes) / totalVotes;
      const expectedBoostReward =
        totalVoterBoost === 0n ? 0n : (boostPool * voterBoost) / totalVoterBoost;
      expect(voteReward).toBe(expectedVoteReward);
      expect(boostReward).toBe(expectedBoostReward);
      expect(boostReward, '本用例必须真的拿到非零加速激励').toBeGreaterThan(0n);
      expect(minted).toBe(false);

      // 4) 页面：两列数字逐字相等，且都能铸造。
      const decimals = await readTokenDecimals();
      await openPage(page, '/gov/rewards');
      await expect(page.getByTestId(`gov-rewards-row-${round.toString()}`)).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByTestId(`gov-rewards-vote-${round.toString()}`)).toHaveText(
        expectedAmount(voteReward, decimals),
      );
      await expect(page.getByTestId(`gov-rewards-boost-${round.toString()}`)).toHaveText(
        expectedAmount(boostReward, decimals),
      );
      await expect(page.getByTestId(`gov-rewards-mint-${round.toString()}`)).toBeVisible();
      await shoot(page, 'gov-core-rewards-boost');
    } finally {
      await revertChain(snapshot);
    }
  });

  /**
   * 用例 G8 · 提案激励的「取消」分支（走查覆盖缺口：此前只覆盖达标提案的只读结算）。
   *
   * 夹具：同一轮两个提案，member1 分票 100 / 1 → 本轮总票数 101；门槛 = ceil(101 × 5%)
   * = 5.05 票，所以第二个提案（1 票）不达标 → 页面给「取消这部分」；取消后链上
   * `proposalRewardSettlement.status` 变 2，`totalRewardCancelled` 增加 floor(池 × 1 / 101)。
   */
  test('用例 G8 · 治理核心：不达标提案的激励可取消（真交易）', async ({ page }) => {
    const snapshot = await snapshotChain();
    try {
      await mineToNextPhase();
      const round = await readPhase();
      const block = await client.getBlock();
      await enableSecondProposer(block.timestamp + 600n);
      const p1 = await seedProposal(round, ACCOUNT, BigInt(MEMBER_ID), '达标提案 A');
      const p2 = await seedProposal(round, SECOND_ACCOUNT, SECOND_MEMBER_ID, '不达标提案 B');

      const oneVote = 10n ** BigInt(VOTE_DECIMALS);
      const voteReceipt = await sendAs(
        ACCOUNT,
        vote,
        encodeFunctionData({
          abi: VOTE_ABI,
          functionName: 'vote',
          args: [
            tokenAddress,
            BigInt(MEMBER_ID),
            [p1, p2],
            [VOTE_AMOUNT, oneVote],
            ['0x', '0x'],
            round,
          ],
        }),
      );
      expect(voteReceipt.status, '分票交易应当成功（夹具）').toBe('success');

      const totalVotes = VOTE_AMOUNT + oneVote;
      expect(await readTotalVoteAmount(round)).toBe(totalVotes);
      const pool = await client.readContract({
        address: mint,
        abi: MINT_ABI,
        functionName: 'proposalReward',
        args: [tokenAddress, round],
      });
      const threshold = ceilDiv(totalVotes * (await readProposalMinVoteRatio()), PRECISION);
      expect(threshold, '门槛应当高于第二个提案的 1 票').toBeGreaterThan(oneVote);
      const cancelledBefore = await client.readContract({
        address: mint,
        abi: MINT_ABI,
        functionName: 'totalRewardCancelled',
        args: [tokenAddress],
      });

      await mineToNextPhase();

      await openPage(page, '/gov/proposal-rewards');
      await selectProposalRound(page, round);
      await expect(page.getByTestId('gov-proposal-rewards-list')).toBeVisible({ timeout: 30_000 });

      await expect(page.getByTestId(`gov-proposal-rewards-row-status-${p1.toString()}`)).toHaveText(
        '待结算',
      );
      await expect(page.getByTestId(`gov-proposal-rewards-row-hint-${p1.toString()}`)).toHaveText(
        '票数已过门槛，由提案执行地址授权铸造并指定接收方。',
      );
      await expect(page.getByTestId(`gov-proposal-rewards-cancel-${p1.toString()}`)).toHaveCount(0);

      await expect(page.getByTestId(`gov-proposal-rewards-row-status-${p2.toString()}`)).toHaveText(
        '待结算',
      );
      await expect(page.getByTestId(`gov-proposal-rewards-row-hint-${p2.toString()}`)).toHaveText(
        '票数没到门槛，这部分激励可以被取消。',
      );
      const cancel = page.getByTestId(`gov-proposal-rewards-cancel-${p2.toString()}`);
      await expect(cancel).toBeVisible();
      await shoot(page, 'gov-core-proposal-rewards-cancellable');

      await cancel.click();
      await expect(page.getByTestId('gov-proposal-rewards-receipt')).toBeVisible({
        timeout: 30_000,
      });
      await page.getByTestId('gov-proposal-rewards-receipt-close').click();
      await expect(page.getByTestId(`gov-proposal-rewards-row-status-${p2.toString()}`)).toHaveText(
        '已取消',
        { timeout: 20_000 },
      );
      await expect(page.getByTestId(`gov-proposal-rewards-cancel-${p2.toString()}`)).toHaveCount(0);

      const [amount, status] = await client.readContract({
        address: mint,
        abi: MINT_ABI,
        functionName: 'proposalRewardSettlement',
        args: [tokenAddress, round, p2],
      });
      expect(status).toBe(2);
      expect(amount).toBe((pool * oneVote) / totalVotes);
      const cancelledAfter = await client.readContract({
        address: mint,
        abi: MINT_ABI,
        functionName: 'totalRewardCancelled',
        args: [tokenAddress],
      });
      expect(cancelledAfter - cancelledBefore).toBe(amount);
    } finally {
      await revertChain(snapshot);
    }
  });

  /**
   * 用例 G7 · 多提案分票、当轮加票和切轮。
   *
   * 同轮推举两个提案、分别投 100 和 50 票。提高治理权后在详情页再加 50 票。
   * 进下一轮后检查旧提案停止投票、重新推举后恢复、已投归零和上一轮票数保持原值。
   */
  test('用例 G7 · 治理核心：两项提案累加投票、提高治理权与自动切轮', async ({ page }) => {
    const snapshot = await snapshotChain();
    try {
      // G1 已经在它那一轮推举过 member1；同一身份每轮只能推举一个，所以这里强制换一轮
      // （`mineToNextPhase` 返回的是**推进前**的阶段，内容要落在新阶段里）。
      await mineToNextPhase();
      const round = await readPhase();
      const block = await client.getBlock();
      const deadline = block.timestamp + 600n;
      await enableSecondProposer(deadline);
      const p1 = await seedProposal(round, ACCOUNT, BigInt(MEMBER_ID), '多提案分票 A');
      const p2 = await seedProposal(round, SECOND_ACCOUNT, SECOND_MEMBER_ID, '多提案分票 B');

      // 两笔真实投票（同一身份、不同提案；UI 单提案投票由 G1 覆盖，这里用直接交易
      // 夹具避免页面往返把阶段时钟推过一轮——阶段只有 ~120 块）。
      const castVote = async (proposalId: bigint, amount: bigint) => {
        const receipt = await sendAs(
          ACCOUNT,
          vote,
          encodeFunctionData({
            abi: VOTE_ABI,
            functionName: 'vote',
            args: [tokenAddress, BigInt(MEMBER_ID), [proposalId], [amount], ['0x'], round],
          }),
        );
        expect(receipt.status).toBe('success');
      };
      await castVote(p1, VOTE_AMOUNT);
      await castVote(p2, HALF_VOTE_AMOUNT);

      const maxVote = await readMaxVoteAmount();
      await openPage(page, '/vote');
      await expect(page.getByTestId(`gov-vote-proposal-${p1.toString()}`)).toBeVisible({
        timeout: 30_000,
      });
      // 列表：两个提案各自的「我已投」与剩余额度（列表卡是链上读回来的）。
      await expect(page.getByTestId(`gov-vote-proposal-mine-${p1.toString()}`)).toHaveText(
        `我已投 ${expectedAmount(VOTE_AMOUNT)} 票`,
        { timeout: 30_000 },
      );
      await expect(page.getByTestId(`gov-vote-proposal-mine-${p2.toString()}`)).toHaveText(
        `我已投 ${expectedAmount(HALF_VOTE_AMOUNT)} 票`,
      );
      await expect(page.getByTestId('gov-vote-quota-used')).toHaveText(
        `${expectedAmount(VOTE_AMOUNT + HALF_VOTE_AMOUNT)} 票`,
      );
      await expect(page.getByTestId('gov-vote-quota-remaining')).toHaveText(
        `${expectedAmount(maxVote - VOTE_AMOUNT - HALF_VOTE_AMOUNT)} 票`,
      );

      // 详情页也一致（单提案口径）。
      await page.getByTestId(`gov-vote-open-${p2.toString()}`).click();
      await expect(page.getByTestId('gov-vote-detail-mine')).toHaveText(
        `我已投 ${expectedAmount(HALF_VOTE_AMOUNT)} 票`,
        { timeout: 30_000 },
      );
      await expect(page.getByTestId('gov-vote-detail-total')).toHaveText(
        `${expectedAmount(HALF_VOTE_AMOUNT)} 票`,
      );

      // 链上：逐提案票数、本轮已投、本轮总票数三者与页面一致。
      expect(await readVoteByProposal(round, p1)).toBe(VOTE_AMOUNT);
      expect(await readVoteByProposal(round, p2)).toBe(HALF_VOTE_AMOUNT);
      expect(await readVoteByMember(round)).toBe(VOTE_AMOUNT + HALF_VOTE_AMOUNT);
      expect(await readTotalVoteAmount(round)).toBe(VOTE_AMOUNT + HALF_VOTE_AMOUNT);

      // 种子承诺期由 1 提到 2，本轮治理权翻倍，已经投出的 150 票照原数记。
      const increase = await sendAs(
        ACCOUNT,
        stake,
        encodeFunctionData({
          abi: STAKE_ABI,
          functionName: 'increasePromisedWaitingPhases',
          args: [tokenAddress, BigInt(MEMBER_ID), 2n],
        }),
      );
      expect(increase.status).toBe('success');
      const increasedLimit = maxVote * 2n;
      expect(await readMaxVoteAmount()).toBe(increasedLimit);
      await expect(page.getByTestId('gov-vote-detail-hint')).toHaveText(
        `最多可投 ${expectedAmount(increasedLimit - VOTE_AMOUNT - HALF_VOTE_AMOUNT)} 票`,
        { timeout: 30_000 },
      );
      expect(await readVoteByMember(round)).toBe(VOTE_AMOUNT + HALF_VOTE_AMOUNT);

      await page.getByTestId('gov-vote-detail-amount').fill('50');
      await page.getByTestId('gov-vote-detail-submit').click();
      const receipt = page.getByRole('dialog').getByTestId('gov-vote-receipt');
      await expect(receipt).toBeVisible({ timeout: 60_000 });
      await expect(receipt.locator('p')).toHaveText([
        `提案 #${p2.toString()}：50 票`,
        '本次合计投出 50 票',
      ]);
      await page.getByTestId('gov-vote-receipt-close').click();
      await expect(page.getByTestId('gov-vote-detail-mine')).toHaveText('我已投 100 票');
      const cumulative = VOTE_AMOUNT + 2n * HALF_VOTE_AMOUNT;
      expect(await readVoteByMember(round)).toBe(cumulative);

      // 停在旧提案详情上跨轮。旧提案未推举进新一轮，该页应自动停止接受投票。
      await mineToNextPhase();
      await expect(page.getByTestId('gov-vote-detail-round')).toHaveText(roundLabelOf(round + 1n), {
        timeout: 30_000,
      });
      await expect(page.getByTestId('gov-vote-detail-not-submitted')).toBeVisible();
      await expect(page.getByTestId('gov-vote-detail-submit')).toHaveCount(0);

      // 另一个身份重新推举同一提案，停在详情页也能投票。
      const submission = await sendAs(
        ACCOUNT,
        submit,
        encodeFunctionData({
          abi: SUBMIT_ABI,
          functionName: 'submit',
          args: [tokenAddress, BigInt(MEMBER_ID), p2, '0x', round + 1n],
        }),
      );
      expect(submission.status).toBe('success');
      expect(await readIsSubmitted(round + 1n, p2)).toBe(true);
      await expect(page.getByTestId('gov-vote-detail-submit')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('gov-vote-detail-submit')).toHaveText('投票');
      await expect(page.getByTestId('gov-vote-detail-author')).toHaveText(`#${SECOND_MEMBER_ID}`);
      await expect(page.getByTestId('gov-vote-detail-submitter')).toHaveText(`#${MEMBER_ID}`);
      await page.getByTestId('gov-vote-detail-back').click();
      await expect(page.getByTestId(`gov-vote-proposal-${p2}`)).toContainText(
        `提案创建人 #${SECOND_MEMBER_ID}`,
      );
      await expect(page.getByTestId('gov-vote-quota-used')).toHaveText('0 票');
      await expect(page.getByTestId('gov-vote-quota-remaining')).toHaveText(
        `${expectedAmount(increasedLimit)} 票`,
      );
      expect(await readVoteByMember(round)).toBe(cumulative);
    } finally {
      await revertChain(snapshot);
    }
  });

  /**
   * 用例 G12 · 推举历史提案（owner 2026-11-22）。
   *
   * 夹具：member5 在上一轮创建并推举了一个提案；本轮换成员1 通过 `/submit` 的
   * 「推举历史提案」段把它推举进本轮——一笔 `Submit.submit(proposalId)`，
   * 回执来自 `ProposalSubmitted`，链上 `isSubmitted(本轮, 提案)` 变 true。
   */
  test('用例 G12 · 治理核心：推举资格与推举历史提案进本轮', async ({
    page,
    browser,
    contextOptions,
    baseURL,
  }) => {
    const snapshot = await snapshotChain();
    try {
      await mineToNextPhase();
      const seedRound = await readPhase();
      const block = await client.getBlock();
      await enableSecondProposer(block.timestamp + 600n);
      const proposal = await seedProposal(
        seedRound,
        SECOND_ACCOUNT,
        SECOND_MEMBER_ID,
        '历史提案 C',
      );

      // 换到新一轮：member1 本轮还没有推举过。
      await mineToNextPhase();
      const round = await readPhase();
      expect(round).toBeGreaterThan(seedRound);

      // member2 没有流动性质押。历史页和直接访问新建页都应给出质押入口。
      const ineligible = await browser.newContext({
        ...contextOptions,
        ...(baseURL === undefined ? {} : { baseURL }),
      });
      try {
        const guest = await ineligible.newPage();
        const member2 = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
        await installWallet(guest, member2);
        await seedIdentity(guest, member2, '2');
        await guest.goto(`/submit${QUERY}`);
        await connect(guest);
        const stakeLink = guest.getByTestId('gov-submit-history-stake');
        await expect(stakeLink).toHaveText('去质押流动性');
        await expect(stakeLink).toHaveAttribute('href', `/stake/liquidity${QUERY}`);
        await expect(guest.getByTestId('gov-submit-history-new')).toHaveCount(0);
        await expect(
          guest.getByTestId(`gov-submit-history-action-${proposal.toString()}`),
        ).toBeDisabled();
        await guest.goto(`/submit/new${QUERY}`);
        await connect(guest);
        await expect(guest.getByTestId('gov-submit-eligibility-stake')).toHaveAttribute(
          'href',
          `/stake/liquidity${QUERY}`,
        );
        await expect(guest.getByTestId('gov-submit-submit')).toBeDisabled();
      } finally {
        await ineligible.close();
      }

      const restoreSubmissionReads = await failReadsWithSelector(
        page,
        toFunctionSelector('isSubmitted(address,uint256,uint256)'),
      );
      await openPage(page, '/submit');
      await expect(page.getByTestId('gov-submit-history')).toBeVisible({ timeout: 30_000 });
      const historyError = page.getByTestId('gov-submit-history-error');
      await expect(historyError).toBeVisible();
      await expect(
        page.getByTestId(`gov-submit-history-action-${proposal.toString()}`),
      ).toHaveCount(0);
      await restoreSubmissionReads();
      await historyError.getByTestId('gov-submit-history-retry').click();

      // 本轮还没推举 → 右上「推举新提案」在，列表给「推举」按钮。
      await expect(page.getByTestId('gov-submit-history-new')).toBeVisible();
      const row = page.getByTestId(`gov-submit-history-row-${proposal.toString()}`);
      await expect(row).toBeVisible({ timeout: 30_000 });
      await expect(row).toContainText('历史提案 C');

      const action = page.getByTestId(`gov-submit-history-action-${proposal.toString()}`);
      await expect(action).toBeEnabled({ timeout: 20_000 });
      await action.click();

      await expect(page.getByRole('dialog').getByTestId('gov-submit-history-receipt')).toBeVisible({
        timeout: 60_000,
      });
      await expect(page.getByRole('dialog')).toContainText(
        `提案 #${proposal.toString()} 已推举进治理第 ${grouped(round)} 轮`,
      );
      await page.getByTestId('gov-submit-history-receipt-close').click();
      await expect(page.getByTestId('gov-submit-history-receipt')).toHaveCount(0);

      // 链上：这个提案确实进了本轮；页面把该行标成「本轮已推举」，
      // 并且历史段顶部说明「本轮已经推举过，等下一轮」（owner 2026-11-22）。
      expect(await readIsSubmitted(round, proposal)).toBe(true);
      await expect(page.getByTestId('gov-submit-history-blocked')).toHaveText(
        `你本轮已经推举过提案 #${proposal.toString()}，历史提案要等下一轮才能推举。`,
      );
      await expect(page.getByTestId(`gov-submit-history-action-${proposal.toString()}`)).toHaveText(
        '本轮已推举',
        { timeout: 20_000 },
      );

      // 留在同一页跨轮，确认本轮资格和各提案的推举状态一起切换。
      await mineToNextPhase();
      await expect(page.getByTestId('gov-submit-history-new')).toBeVisible({ timeout: 25_000 });
      await expect(page.getByTestId('gov-submit-history-blocked')).toHaveCount(0);
      await expect(action).toBeEnabled();
      await expect(action).toHaveText('推举');
    } finally {
      await revertChain(snapshot);
    }
  });

  test('用例 G13 · 阶段读取失败时，投票列表与详情都可以重试', async ({ page }) => {
    const selector = toFunctionSelector('currentPhase()');
    const restoreListReads = await failReadsWithSelector(page, selector);
    await openPage(page, '/vote');
    const listError = page.getByTestId('gov-vote-list-error');
    await expect(listError).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('gov-vote-empty')).toHaveCount(0);
    await restoreListReads();
    await listError.getByTestId('gov-vote-list-retry').click();
    await expect(page.getByTestId('gov-vote-quota')).toBeVisible({ timeout: 30_000 });

    const restoreDetailReads = await failReadsWithSelector(page, selector);
    await openPage(page, `/vote/${proposalId.toString()}`);
    const detailError = page.getByTestId('gov-vote-detail-error');
    await expect(detailError).toBeVisible({ timeout: 30_000 });
    await restoreDetailReads();
    await detailError.getByTestId('gov-vote-detail-retry').click();
    await expect(page.getByTestId('gov-vote-detail-proposal')).toBeVisible({ timeout: 30_000 });
  });

  test('用例 G14 · 提案票数读取部分失败时，保留可用数据并可重试', async ({ page }) => {
    const snapshot = await snapshotChain();
    try {
      await mineToNextPhase();
      const currentRound = await readPhase();
      const id = await seedProposal(currentRound, ACCOUNT, BigInt(MEMBER_ID), '票数读取重试');
      const selector = toFunctionSelector('voteAmountByProposalId(address,uint256,uint256)');
      const restoreListReads = await failReadsWithSelector(page, selector);
      await openPage(page, '/vote');
      const listError = page.getByTestId('gov-vote-proposal-votes-error');
      await expect(listError).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('gov-vote-quota-used')).toHaveText('0 票');
      await expect(page.getByTestId(`gov-vote-proposal-mine-${id}`)).toHaveText('我已投 0 票');
      await expect(page.getByTestId(`gov-vote-proposal-total-${id}`)).toHaveText('—');
      await restoreListReads();
      await listError.getByTestId('gov-vote-proposal-votes-retry').click();
      await expect(page.getByTestId(`gov-vote-proposal-total-${id}`)).toHaveText(
        '该提案本轮共 0 票',
      );
      await expect(listError).toHaveCount(0);

      const restoreDetailReads = await failReadsWithSelector(page, selector);
      await openPage(page, `/vote/${id}`);
      const detailError = page.getByTestId('gov-vote-detail-votes-error');
      await expect(detailError).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('gov-vote-detail-submit')).toBeVisible();
      await expect(page.getByTestId('gov-vote-detail-mine')).toHaveText('我已投 0 票');
      await expect(page.getByTestId('gov-vote-detail-total')).toHaveText('—');
      await restoreDetailReads();
      await detailError.getByTestId('gov-vote-detail-votes-retry').click();
      await expect(page.getByTestId('gov-vote-detail-total')).toHaveText(
        `${expectedAmount(await readVoteByProposal(currentRound, id))} 票`,
      );
      await expect(detailError).toHaveCount(0);
    } finally {
      await revertChain(snapshot);
    }
  });

  test('用例 G15 · Callback 提案从链上进入列表，详情可投票（执行器不收附件）', async ({ page }) => {
    const snapshot = await snapshotChain();
    let miningSuspended = false;
    try {
      await mineToNextPhase();
      const callbackRound = await readPhase();
      expect(callbackRound, 'Callback 提案必须落在已开始的真实轮次').toBeGreaterThan(0n);
      const callbackTitle = 'Callback 提案回归';
      const callbackProposalId = await seedCallbackProposal(
        callbackRound,
        ACCOUNT,
        BigInt(MEMBER_ID),
        callbackTitle,
      );

      await suspendMining();
      miningSuspended = true;
      await openPage(page, '/vote');
      const row = page.getByTestId(`gov-vote-proposal-${callbackProposalId.toString()}`);
      await expect(row).toBeVisible({ timeout: 30_000 });
      await expect(row).toContainText(callbackTitle);
      // 通用页现在也能投回调提案：列表给的是「去投票」，不是「查看记录」。
      await expect(
        page.getByTestId(`gov-vote-proposal-executor-${callbackProposalId.toString()}`),
      ).toHaveText('回调提案：这个提案执行地址不接受投票数据，直接投票就行。');
      await expect(page.getByTestId(`gov-vote-view-${callbackProposalId.toString()}`)).toHaveCount(
        0,
      );

      const open = page.getByTestId(`gov-vote-open-${callbackProposalId.toString()}`);
      await expect(open).toHaveText('去投票');
      await open.click();
      await expect(page.getByTestId('gov-vote-detail-proposal')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('gov-vote-detail-proposal-title')).toHaveText(callbackTitle);
      // 只读卡消失，换成正常的投票表单 + 一段可选的投票数据。
      await expect(page.getByTestId('gov-vote-detail-executor-mode')).toHaveCount(0);
      // 「可以附上投票数据」这句对 LpExecutor 不成立：它不收附件，这句也不该出现。
      await expect(page.getByTestId('gov-vote-detail-callback')).toHaveCount(0);
      await expect(page.getByTestId('gov-vote-detail-amount')).toBeVisible();
      // LpExecutor 的 `onProposalVoted` 对非空 voteData 直接回滚 `UnexpectedVoteData`
      // （`LpExecutor.sol:147`），所以插件声明「不接受附件」：填写框收起来，只留一句说明。
      await expect(page.getByTestId('gov-vote-detail-data')).toHaveCount(0);
      await expect(page.getByTestId('gov-vote-detail-payload-none')).toHaveText(
        '这个提案执行地址不接受投票数据：填了会被拒绝，所以这里不提供填写框。',
      );
      // 投票按钮由「票数输入合法」门控（`VoteDetailPanel#canSubmit` 要求 `parseVoteAmount` 为 ok）：
      // 空输入时禁用，填一个合法票数后启用。G15 不真的提交，证明的是「表单可投、不是只读卡」。
      await expect(page.getByTestId('gov-vote-detail-submit')).toBeDisabled();
      await page.getByTestId('gov-vote-detail-amount').fill('1');
      await expect(page.getByTestId('gov-vote-detail-submit')).toBeEnabled();

      await captureState(
        page,
        'gov-core-callback-list',
        '/vote',
        async (target) => {
          const capturedRow = target.getByTestId(
            `gov-vote-proposal-${callbackProposalId.toString()}`,
          );
          await expect(capturedRow).toContainText(callbackTitle, { timeout: 30_000 });
          await expect(
            target.getByTestId(`gov-vote-proposal-executor-${callbackProposalId.toString()}`),
          ).toHaveText('回调提案：这个提案执行地址不接受投票数据，直接投票就行。');
          await expect(
            target.getByTestId(`gov-vote-open-${callbackProposalId.toString()}`),
          ).toHaveText('去投票');
        },
        `gov-vote-proposal-${callbackProposalId.toString()}`,
      );

      await captureState(
        page,
        'gov-core-callback-detail',
        `/vote/${callbackProposalId.toString()}`,
        async (target) => {
          await expect(target.getByTestId('gov-vote-detail-proposal-title')).toHaveText(
            callbackTitle,
            { timeout: 30_000 },
          );
          await expect(target.getByTestId('gov-vote-detail-executor-mode')).toHaveCount(0);
          await expect(target.getByTestId('gov-vote-detail-callback')).toHaveCount(0);
          await expect(target.getByTestId('gov-vote-detail-data')).toHaveCount(0);
          await expect(target.getByTestId('gov-vote-detail-payload-none')).toBeVisible();
          await expect(target.getByTestId('gov-vote-detail-submit')).toBeDisabled();
          await target.getByTestId('gov-vote-detail-amount').fill('1');
          await expect(target.getByTestId('gov-vote-detail-submit')).toBeEnabled();
        },
        'gov-vote-detail-proposal',
      );
    } finally {
      try {
        await revertChain(snapshot);
      } finally {
        if (miningSuspended) await restoreMining();
      }
    }
  });

  /**
   * G16（ADR-0016）：命中已知执行器 `LpExecutor` 时，创建数据从「通用十六进制」换成两个字段，
   * 页面实时给出编码结果与字节数；「原始数据」永远保留为兜底。
   *
   * 「编码对不对」不由页面自证：真正提交后由 `LpExecutor.onProposalCreated` 解码落库，
   * 这里读回 `joinTokenAddress(token, proposalId)`，它必须等于表单里填的那个交易对地址。
   */
  test('用例 G16 · 已知执行器：三个执行器的结构化创建数据编成载荷并落链', async ({ page }) => {
    const snapshot = await snapshotChain();
    let miningSuspended = false;
    try {
      // 新轮次才没推举过：G15 的夹具在上一轮用掉了这个身份的推举名额。
      await mineToNextPhase();
      const phase = await readPhase();
      expect(await readSubmittedProposalId(phase), '新轮次里这个身份还没有推举').toBe(0n);

      await openPage(page, '/submit/new');
      await expect(page.getByTestId('gov-submit-form')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('gov-submit-submit')).toBeEnabled({ timeout: 20_000 });

      // ---- 0a. 深链：?executor= 把已知执行器直接带进来，页面自己渲染对应表单 ----
      await page.goto(`/submit/new?executor=${lpExecutor}&symbol=${SYMBOL}`);
      await connect(page);
      await expect(page.getByTestId('gov-submit-executor-picker')).toHaveValue('lp-executor', {
        timeout: 20_000,
      });
      await expect(page.getByTestId('gov-submit-payload-fields')).toBeVisible();
      await expect(page.getByTestId('gov-submit-mode-callback')).toHaveCount(0);
      // 已知执行器不读推举数据：这个输入框也不该出现。
      await expect(page.getByTestId('gov-submit-submit-data')).toHaveCount(0);
      // 回到默认入口继续后面的步骤（深链只验证预填，不改变其它步骤的前置状态）。
      await openPage(page, '/submit/new');

      // ---- 0. 回调地址先过「是不是合约」：EOA 直接拦下（合约侧是 CallbackExecutorNotContract）----
      await page.getByTestId('gov-submit-title').fill(TITLE);
      await page.getByTestId('gov-submit-details').fill(DETAILS);
      await page
        .getByTestId('gov-submit-executor')
        .fill('0x0000000000000000000000000000000000000001');
      await page.getByTestId('gov-submit-mode-callback').click();
      await expect(page.getByTestId('gov-submit-executor-code')).toHaveText(
        '这个地址没有代码。回调模式要求提案执行地址是合约地址，推举会被拒绝。',
        { timeout: 15_000 },
      );
      await expect(page.getByTestId('gov-submit-submit')).toBeDisabled();
      await expect(page.getByTestId('gov-submit-disabled-reason')).toHaveText(
        '提案执行地址还不能用来接收回调，先改上面标红的那一处。',
      );

      // ---- 0b. 已知执行器可以直接选，不用手填地址（owner 2026-12-06：手填体验不好）----
      await page.getByTestId('gov-submit-executor-picker').selectOption('lp-executor');
      await expect(page.getByTestId('gov-submit-executor')).toHaveText(shortAddress(lpExecutor));
      await expect(page.getByTestId('gov-submit-executor-callback-only')).toBeVisible();
      // 已知执行器只能按回调处理：提案类型整块不再渲染。
      await expect(page.getByTestId('gov-submit-mode-callback')).toHaveCount(0);
      await expect(page.getByTestId('gov-submit-mode-no-callback')).toHaveCount(0);
      await expect(page.getByTestId('gov-submit-payload-fields')).toBeVisible();
      // 切回手动填写：输入框回来并带上同一个地址，后面的手填路径照旧走。
      await page.getByTestId('gov-submit-executor-picker').selectOption('manual');
      await expect(page.getByTestId('gov-submit-executor')).toHaveValue(lpExecutor);

      // ---- 1. 地址命中适配器：创建数据换成两个字段，手填框让位 ----
      const creationData = await fillLpExecutorCreation(page);
      // 换成部署过的执行器后，同一处提示变成「有代码」。
      await expect(page.getByTestId('gov-submit-executor-code')).toHaveText(
        '这个地址有代码，回调会交给它处理。',
        { timeout: 15_000 },
      );
      await expect(page.getByTestId('gov-submit-payload-known')).toContainText('已支持的合约');
      await expect(page.getByTestId('gov-submit-payload-fields')).toBeVisible();
      await expect(page.getByTestId('gov-submit-creation-data')).toHaveCount(0);
      await expect(page.getByTestId('gov-submit-payload-mode-raw')).toBeVisible();

      // ---- 2. 实时编码：编码结果 = viem 独立编码，字节数 64（= 2 × 32）----
      const maxCreationDataBytes = await readMaxCreationDataBytes();
      expect(maxCreationDataBytes, '合约的创建数据上限应当就是 16 KiB').toBe(16_384n);
      await expect(page.getByTestId('gov-submit-creation-encoded')).toContainText(creationData);
      await expect(page.getByTestId('gov-submit-creation-encoded-counter')).toHaveText(
        `64 / ${grouped(maxCreationDataBytes)} 字节`,
      );

      // ---- 3. 原始数据页：只读展示字段编出来的结果，不能手改 ----
      await page.getByTestId('gov-submit-payload-mode-raw').click();
      await expect(page.getByTestId('gov-submit-payload-fields')).toHaveCount(0);
      await expect(page.getByTestId('gov-submit-creation-encoded')).toHaveCount(0);
      const rawBox = page.getByTestId('gov-submit-creation-data');
      await expect(rawBox).toBeVisible();
      await expect(rawBox).toBeDisabled();
      await expect(rawBox).toHaveValue(creationData);
      await expect(page.getByTestId('gov-submit-creation-data-counter')).toHaveText(
        '64 / 16,384 字节',
      );
      await page.getByTestId('gov-submit-payload-mode-structured').click();
      await expect(page.getByTestId('gov-submit-creation-encoded')).toContainText(creationData);

      // ---- 3b. 换执行器：链群行动（9 个字段，含两个字符串清单）----
      const groupActionData = await fillGroupActionCreation(page);
      await expect(page.getByTestId('gov-submit-payload-fields')).toBeVisible();
      // 验证项是成对编辑器：两行两列都填上了。
      await expect(page.getByTestId('gov-submit-payload-verification-keys-name-0')).toHaveValue(
        '完成情况',
      );
      await expect(page.getByTestId('gov-submit-payload-verification-keys-name-1')).toHaveValue(
        '活跃度',
      );
      await expect(
        page.getByTestId('gov-submit-payload-verification-keys-description-1'),
      ).toHaveValue('最近 7 天的记录');
      await expect(page.getByTestId('gov-submit-creation-encoded')).toContainText(groupActionData);
      await expect(page.getByTestId('gov-submit-creation-encoded-counter')).toHaveText(
        `${grouped((groupActionData.length - 2) / 2)} / ${grouped(maxCreationDataBytes)} 字节`,
      );

      // ---- 3c. 换执行器：链群服务（4 个字段；两个可见比例输入编成单个动态 tuple）----
      const groupServiceData = await fillGroupServiceCreation(page);
      await expect(page.getByTestId('gov-submit-creation-encoded')).toContainText(groupServiceData);
      await expect(page.getByTestId('gov-submit-creation-encoded-counter')).toHaveText(
        `${grouped((groupServiceData.length - 2) / 2)} / ${grouped(maxCreationDataBytes)} 字节`,
      );

      // ---- 4. 字段级报错 + 按钮禁用（按钮下方写明原因，不重复字段错误）----
      await fillLpExecutorCreation(page);
      // 倍数按人话填：非法值（非数字）才报错，1.5 倍是合法的。
      await page.getByTestId('gov-submit-payload-gov-ratio-multiplier').fill('abc');
      await expect(page.getByTestId('gov-submit-payload-gov-ratio-multiplier-error')).toHaveText(
        '要填一个不小于 0 的倍数，例如 5。',
      );
      await expect(page.getByTestId('gov-submit-submit')).toBeDisabled();
      await expect(page.getByTestId('gov-submit-disabled-reason')).toHaveText(
        '创建数据里有字段还没填对，先改标红的那几项。',
      );
      await page.getByTestId('gov-submit-payload-gov-ratio-multiplier').fill('5');
      await expect(page.getByTestId('gov-submit-payload-gov-ratio-multiplier-error')).toHaveCount(
        0,
      );
      await expect(page.getByTestId('gov-submit-submit')).toBeEnabled();

      // ---- 5. 截图：结构化创建数据（冻出块，读页面不需要出块）----
      await suspendMining();
      miningSuspended = true;
      await captureState(
        page,
        'gov-core-submit-executor-picker',
        '/submit/new',
        async (target) => {
          await target.getByTestId('gov-submit-title').fill(TITLE);
          await target.getByTestId('gov-submit-details').fill(DETAILS);
          await target.getByTestId('gov-submit-executor-picker').selectOption('lp-executor');
          await expect(target.getByTestId('gov-submit-executor-callback-only')).toBeVisible();
          await expect(target.getByTestId('gov-submit-mode-callback')).toHaveCount(0);
          await expect(target.getByTestId('gov-submit-executor-code')).toHaveText(
            '这个地址有代码，回调会交给它处理。',
            { timeout: 15_000 },
          );
          await expect(target.getByTestId('gov-submit-payload-fields')).toBeVisible();
        },
        'gov-submit-executor-picker',
      );

      await captureState(
        page,
        'gov-core-submit-structured',
        '/submit/new',
        async (target) => {
          await fillLpExecutorCreationViaPicker(target);
          await expect(target.getByTestId('gov-submit-executor-picker')).toHaveValue('lp-executor');
          await expect(target.getByTestId('gov-submit-creation-encoded')).toContainText(
            creationData,
          );
        },
        'gov-submit-payload-mode-structured',
      );
      await restoreMining();
      miningSuspended = false;

      // ---- 6. 真实推举：编码后的创建数据进交易，由执行合约解码 ----
      // 截图那一步停在「选择器选中」状态（地址是只读按钮），先切回手动填写再走手填路径。
      await page.getByTestId('gov-submit-executor-picker').selectOption('manual');
      await fillLpExecutorCreation(page);
      await expect(page.getByTestId('gov-submit-submit')).toBeEnabled({ timeout: 20_000 });
      await page.getByTestId('gov-submit-submit').click();
      await expect(page.getByRole('dialog').getByTestId('gov-submit-receipt')).toBeVisible({
        timeout: 60_000,
      });
      const proposalId = await readSubmittedProposalId(phase);
      expect(proposalId, '本轮应当记下了这个身份的提案编号').toBeGreaterThan(0n);
      await expect(page.getByTestId('gov-submit-receipt-line')).toHaveText(
        `提案 #${proposalId.toString()}「${TITLE}」已经推举进本轮。`,
      );
      await page.getByTestId('gov-submit-receipt-close').click();

      // 链上证明：执行合约把 64 字节载荷解成了同一个交易对地址。
      expect(
        await client.readContract({
          address: lpExecutor,
          abi: LP_EXECUTOR_ABI,
          functionName: 'joinTokenAddress',
          args: [tokenAddress, proposalId],
        }),
        'LpExecutor 应当从结构化编码的载荷里解出同一个交易对',
      ).toBe(pair);
    } finally {
      try {
        await revertChain(snapshot);
      } finally {
        if (miningSuspended) await restoreMining();
      }
    }
  });

  /**
   * G17：链群服务的真实写链闭环。
   *
   * 同一身份在两个独立轮次分别推举 `0/0` 与 `20.5/10`。表单先验证缺第一层、单框逗号
   * 和清空输入都会被定位到比例字段并阻止提交；恢复默认 `0/0` 后，合约从单个动态 tuple
   * 解码出空数组。下一轮提交两层非零比例后，分别读回 205e15 与 100e15。
   */
  test('用例 G17 · 链群服务：空比例与两层非零真实推举并读回数组', async ({ page }) => {
    const snapshot = await snapshotChain();
    let miningSuspended = false;
    try {
      await mineToNextPhase();
      const emptyRound = await readPhase();
      expect(await readSubmittedProposalId(emptyRound), '空比例轮还没有推举').toBe(0n);

      await openPage(page, '/submit/new');
      await page.getByTestId('gov-submit-title').fill(`${TITLE}（空比例）`);
      await page.getByTestId('gov-submit-details').fill(DETAILS);
      await page.getByTestId('gov-submit-executor').fill(groupServiceExecutor);
      await expect(
        page.getByTestId('gov-submit-payload-provider-incentive-ratios-layer-1'),
      ).toHaveValue('0');
      await expect(
        page.getByTestId('gov-submit-payload-provider-incentive-ratios-layer-2'),
      ).toHaveValue('0');
      await page.getByTestId('gov-submit-payload-gov-ratio-multiplier').fill('5');
      await page.getByTestId('gov-submit-payload-public-verifier-ratio').fill('10');

      const firstLayer = page.getByTestId('gov-submit-payload-provider-incentive-ratios-layer-1');
      const secondLayer = page.getByTestId('gov-submit-payload-provider-incentive-ratios-layer-2');

      // 第二层非零、第一层为 0：字段级提示 + 按钮禁用。
      await secondLayer.fill('10');
      await expect(
        page.getByTestId('gov-submit-payload-provider-incentive-ratios-error'),
      ).toHaveText('第二层有激励时，第一层也必须大于 0。');
      await expect(page.getByTestId('gov-submit-submit')).toBeDisabled();

      // 小于 100 的逗号数不能按千分位静默变成 25，也不产生第三个隐藏输入。
      await firstLayer.fill('2,5');
      await expect(firstLayer).toHaveValue('2,5');
      await expect(secondLayer).toHaveValue('10');
      await expect(
        page.getByTestId('gov-submit-payload-provider-incentive-ratios-layer-3'),
      ).toHaveCount(0);
      await expect(
        page.getByTestId('gov-submit-payload-provider-incentive-ratios-error'),
      ).toHaveText('每个输入框只填一个 0 到 100 的百分数，不把逗号当作另一层。');

      // 清空保留空值并定位到同一字段；恢复 0/0 后提交恢复。
      await firstLayer.fill('0');
      await secondLayer.fill('');
      await expect(secondLayer).toHaveValue('');
      await expect(
        page.getByTestId('gov-submit-payload-provider-incentive-ratios-error'),
      ).toHaveText('每个输入框只填一个 0 到 100 的百分数，不把逗号当作另一层。');
      await secondLayer.fill('0');
      await expect(
        page.getByTestId('gov-submit-payload-provider-incentive-ratios-error'),
      ).toHaveCount(0);

      const emptyExpected = expectedGroupServiceCreation(['0', '0']);
      await expect(page.getByTestId('gov-submit-creation-encoded')).toContainText(emptyExpected);
      await expect(page.getByTestId('gov-submit-creation-encoded-counter')).toHaveText(
        '192 / 16,384 字节',
      );
      await expect(page.getByTestId('gov-submit-submit')).toBeEnabled({ timeout: 20_000 });
      await page.getByTestId('gov-submit-submit').click();
      await expect(page.getByRole('dialog').getByTestId('gov-submit-receipt')).toBeVisible({
        timeout: 60_000,
      });
      const emptyProposalId = await readSubmittedProposalId(emptyRound);
      expect(emptyProposalId, '空比例提案应当落链').toBeGreaterThan(0n);
      expect(
        await client.readContract({
          address: groupServiceExecutor,
          abi: GROUP_SERVICE_EXECUTOR_ABI,
          functionName: 'providerIncentiveRatios',
          args: [tokenAddress, emptyProposalId],
        }),
        '0/0 应当由合约读回空数组',
      ).toEqual([]);
      await page.getByTestId('gov-submit-receipt-close').click();

      await mineToNextPhase();
      const twoLayerRound = await readPhase();
      expect(await readSubmittedProposalId(twoLayerRound), '两层比例轮还没有推举').toBe(0n);
      await openPage(page, '/submit/new');
      await page.getByTestId('gov-submit-title').fill(`${TITLE}（两层）`);
      await page.getByTestId('gov-submit-details').fill(DETAILS);
      await page.getByTestId('gov-submit-executor-picker').selectOption('group-service-executor');
      const twoLayerExpected = await fillGroupServiceCreation(page, ['20.5', '10']);
      await expect(
        page.getByTestId('gov-submit-payload-provider-incentive-ratios-layer-1'),
      ).toHaveValue('20.5');
      await expect(
        page.getByTestId('gov-submit-payload-provider-incentive-ratios-layer-2'),
      ).toHaveValue('10');
      await expect(page.getByTestId('gov-submit-creation-encoded')).toContainText(twoLayerExpected);
      await expect(page.getByTestId('gov-submit-creation-encoded-counter')).toHaveText(
        '256 / 16,384 字节',
      );

      await suspendMining();
      miningSuspended = true;
      await captureState(
        page,
        'gov-core-submit-group-service',
        '/submit/new',
        async (target) => {
          await target.getByTestId('gov-submit-title').fill(`${TITLE}（两层）`);
          await target.getByTestId('gov-submit-details').fill(DETAILS);
          await target
            .getByTestId('gov-submit-executor-picker')
            .selectOption('group-service-executor');
          const expected = await fillGroupServiceCreation(target, ['20.5', '10']);
          await expect(
            target.getByTestId('gov-submit-payload-provider-incentive-ratios-layer-1'),
          ).toHaveValue('20.5');
          await expect(
            target.getByTestId('gov-submit-payload-provider-incentive-ratios-layer-2'),
          ).toHaveValue('10');
          await expect(target.getByTestId('gov-submit-creation-encoded')).toContainText(expected);
        },
        'gov-submit-payload-provider-incentive-ratios',
      );
      await restoreMining();
      miningSuspended = false;

      await expect(page.getByTestId('gov-submit-submit')).toBeEnabled({ timeout: 20_000 });
      await page.getByTestId('gov-submit-submit').click();
      await expect(page.getByRole('dialog').getByTestId('gov-submit-receipt')).toBeVisible({
        timeout: 60_000,
      });
      const twoLayerProposalId = await readSubmittedProposalId(twoLayerRound);
      expect(twoLayerProposalId, '两层比例提案应当落链').toBeGreaterThan(0n);
      expect(
        await client.readContract({
          address: groupServiceExecutor,
          abi: GROUP_SERVICE_EXECUTOR_ABI,
          functionName: 'providerIncentiveRatios',
          args: [tokenAddress, twoLayerProposalId],
        }),
        '20.5/10 应当由合约逐 wei 读回两层',
      ).toEqual([205n * 10n ** 15n, 10n ** 17n]);
      expect(
        await client.readContract({
          address: groupServiceExecutor,
          abi: GROUP_SERVICE_EXECUTOR_ABI,
          functionName: 'actionTokenAddress',
          args: [tokenAddress, twoLayerProposalId],
        }),
        'tuple 前三项也应按同一份编码落库',
      ).toBe(tokenAddress);
    } finally {
      try {
        await revertChain(snapshot);
      } finally {
        if (miningSuspended) await restoreMining();
      }
    }
  });

  /**
   * G18：跨社区链群服务的真实推举闭环。
   *
   * Launch 实际发行 root → child → grandchild。根社区 member #1 通过页面 TokenPicker
   * 搜索并选择孙币作为行动社区；执行合约按 Launch 登记接受它，并把该地址落成
   * `actionTokenAddress`。孙币不是根社区自身，也不是根社区的直接子币，因此旧版
   * `ActionTokenParentMismatch` 校验会拒绝这个目标。
   */
  test('用例 G18 · 链群服务：TokenPicker 选择真实 Launch 孙币并落链', async ({ page }) => {
    const snapshot = await snapshotChain();
    try {
      const child = await launchCommunity('XCCHLD', tokenAddress);
      const grandChild = await launchCommunity('XCGRND', child.address);

      expect(
        await client.readContract({
          address: launch,
          abi: LAUNCH_ABI,
          functionName: 'isLOVE20Token',
          args: [grandChild.address],
        }),
        '行动社区必须是真实 Launch 已登记发行的 LOVE20 代币',
      ).toBe(true);
      expect(
        await client.readContract({
          address: launch,
          abi: LAUNCH_ABI,
          functionName: 'parentToken',
          args: [child.address],
        }),
        '第一段发行应登记在根社区下',
      ).toBe(tokenAddress);
      const grandChildParent = await client.readContract({
        address: launch,
        abi: LAUNCH_ABI,
        functionName: 'parentToken',
        args: [grandChild.address],
      });
      expect(grandChildParent, '孙币应登记在直接子币下').toBe(child.address);
      expect(grandChild.address, '行动社区不是提案社区自身').not.toBe(tokenAddress);
      expect(
        grandChildParent,
        '旧版只接受提案社区自身或直接子币；孙币会命中父社区不匹配拒绝',
      ).not.toBe(tokenAddress);

      await mineToNextPhase();
      const crossCommunityRound = await readPhase();
      expect(await readSubmittedProposalId(crossCommunityRound), '跨社区提案轮尚未推举').toBe(0n);

      await openPage(page, '/submit/new');
      await expect(page.getByTestId('gov-submit-form')).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('gov-submit-title').fill(`${TITLE}（跨社区）`);
      await page.getByTestId('gov-submit-details').fill(DETAILS);
      await page.getByTestId('gov-submit-executor-picker').selectOption('group-service-executor');
      const layers = ['20.5', '10'] as const;
      await fillGroupServiceCreation(page, layers);

      const actionTokenTrigger = page.getByTestId('gov-submit-payload-action-token-address');
      await actionTokenTrigger.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByPlaceholder('搜索社区代币符号')).toBeVisible({
        timeout: 20_000,
      });
      await dialog.getByPlaceholder('搜索社区代币符号').fill(grandChild.symbol);
      const grandChildOption = dialog.getByTestId(
        `gov-submit-payload-action-token-address-token-option-${grandChild.symbol}`,
      );
      await expect(grandChildOption).toBeVisible({ timeout: 30_000 });
      await grandChildOption.click();
      await expect(actionTokenTrigger).toHaveText(grandChild.symbol);
      await expect(dialog).toHaveCount(0);

      const expectedCreationData = expectedGroupServiceCreation(layers, grandChild.address);
      await expect(page.getByTestId('gov-submit-creation-encoded')).toContainText(
        expectedCreationData,
      );
      await expect(page.getByTestId('gov-submit-submit')).toBeEnabled({ timeout: 20_000 });
      await page.getByTestId('gov-submit-submit').click();
      await expect(page.getByRole('dialog').getByTestId('gov-submit-receipt')).toBeVisible({
        timeout: 60_000,
      });

      const crossCommunityProposalId = await readSubmittedProposalId(crossCommunityRound);
      expect(crossCommunityProposalId, '跨社区提案应真实落链').toBeGreaterThan(0n);
      expect(
        await client.readContract({
          address: groupServiceExecutor,
          abi: GROUP_SERVICE_EXECUTOR_ABI,
          functionName: 'actionTokenAddress',
          args: [tokenAddress, crossCommunityProposalId],
        }),
        '执行合约应保存 TokenPicker 选中的真实孙币地址',
      ).toBe(grandChild.address);
    } finally {
      await revertChain(snapshot);
    }
  });

  test('用例 G19 · 旧轮投票在新轮出块，表单关闭后仍提示刷新', async ({ page }) => {
    const snapshot = await snapshotChain();
    try {
      await mineToNextPhase();
      const signedRound = await readPhase();
      const id = await seedProposal(signedRound, ACCOUNT, BigInt(MEMBER_ID), '跨轮投票');
      expect(await readVoteByMember(signedRound)).toBe(0n);
      await openPage(page, `/vote/${id}`);
      await page.getByTestId('gov-vote-detail-amount').fill('1');
      const button = page.getByTestId('gov-vote-detail-submit');
      await expect(button).toBeEnabled();

      // 停在本轮最后一个区块。钱包返回哈希后再挖出下一轮的第一个区块。
      await suspendMining();
      try {
        const next = await readPhaseInfo(signedRound + 1n);
        const height = await client.getBlockNumber({ cacheTime: 0 });
        const blocks = next.startBlock - height - 1n;
        if (blocks > 0n) await anvilRpc('anvil_mine', [`0x${blocks.toString(16)}`]);
        expect(await readPhase()).toBe(signedRound);
        await button.click();
        await expect(button).toHaveText('已提交，等待上链');
        await anvilRpc('anvil_mine', ['0x1']);
        expect(await readPhase()).toBe(signedRound + 1n);
      } finally {
        await restoreMining();
      }

      await expect(page.getByTestId('gov-vote-detail-not-submitted')).toBeVisible({
        timeout: 30_000,
      });
      await expect(button).toHaveCount(0);
      await expect(page.getByTestId('gov-vote-detail-error-text')).toHaveText(
        '投票没有成功，票数没有变化。如果治理轮次已切换，请刷新后重试。',
      );
      expect(await readVoteByMember(signedRound)).toBe(0n);
      expect(await readVoteByMember(signedRound + 1n)).toBe(0n);
    } finally {
      await revertChain(snapshot);
    }
  });

  test('用例 G6 · 治理核心：/vote/records 跨过十个空轮仍能看到投票记录', async ({ page }) => {
    const { phaseBlocks } = await readPhaseInfo(await readPhase());
    await mine(phaseBlocks * 11n);
    expect(await readPhase()).toBeGreaterThan(round + 10n);
    const restoreHistory = await failReadsWithSelector(
      page,
      toFunctionSelector('votedRoundsByMemberId(address,uint256,uint256,uint256,bool)'),
    );
    await openPage(page, '/vote/records');
    const error = page.getByTestId('gov-vote-records-error');
    await expect(error).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('gov-vote-records-empty')).toHaveCount(0);
    await restoreHistory();
    await error.getByRole('button', { name: '重试' }).click();
    await expect(page.getByTestId('gov-vote-records-body')).toBeVisible({ timeout: 30_000 });

    // 重新进入页面，排除之前加载成功的缓存。当前轮次不可用时仍可查看完整记录。
    const restorePhase = await failReadsWithSelector(page, toFunctionSelector('currentPhase()'));
    try {
      await page.reload();
      await connect(page);
      await expect(page.getByTestId('gov-vote-records-title')).toHaveText('我的投票记录', {
        timeout: 30_000,
      });
      await expect(page.getByTestId('gov-vote-records-go-vote')).toHaveText('去投票 >>');
      await expect(page.getByTestId('gov-vote-records-body')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('gov-vote-records-error')).toHaveCount(0);
      await expect(page.getByTestId('gov-vote-records-load-more')).toHaveCount(0);

      // 投票那一轮的记录：轮次行 + 编号标题 + 我的投票 + 占该提案票数。
      await expect(page.getByTestId(`gov-vote-records-round-line-${round.toString()}`)).toHaveText(
        `治理第 ${grouped(round)} 轮`,
      );
      await expect(
        page.getByTestId(`gov-vote-records-entry-${round.toString()}-${proposalId.toString()}`),
      ).toContainText(`#${proposalId.toString()} ${TITLE}`);
      await expect(
        page.getByTestId(`gov-vote-records-mine-${round.toString()}-${proposalId.toString()}`),
      ).toHaveText(`我的投票 ${expectedAmount(VOTE_AMOUNT)} 票`);
      const proposalVotes = (await client.readContract({
        address: deployment.addresses.vote,
        abi: VOTE_ABI,
        functionName: 'voteAmountByProposalId',
        args: [deployment.addresses.tokenAddress, round, proposalId],
      })) as bigint;
      await expect(
        page.getByTestId(`gov-vote-records-share-${round.toString()}-${proposalId.toString()}`),
      ).toHaveText(`占该提案票数 ${expectedSharePercent(VOTE_AMOUNT, proposalVotes)}%`);
    } finally {
      await restorePhase();
    }

    await captureState(
      page,
      'gov-core-vote-records',
      '/vote/records',
      async (target) => {
        await expect(target.getByTestId('gov-vote-records-body')).toBeVisible({
          timeout: 30_000,
        });
        await expect(
          target.getByTestId(`gov-vote-records-entry-${round.toString()}-${proposalId.toString()}`),
        ).toContainText(`#${proposalId.toString()} ${TITLE}`);
      },
      'gov-vote-records-title',
    );
  });
});
