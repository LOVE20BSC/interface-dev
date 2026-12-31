import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import {
  createPublicClient,
  decodeErrorResult,
  decodeFunctionData,
  encodeFunctionData,
  formatEther,
  getAddress,
  http,
  numberToHex,
  parseEventLogs,
  type Abi,
  type Address,
  type Hex,
  zeroAddress,
} from 'viem';
import { recordedFetch, test, expect } from './evidence';
import { endpoint } from './endpoint';
import { earnLaunchRight } from './launchFixture';
import { expectedNumber } from './numbers';

const client = createPublicClient({
  transport: http(endpoint.href, { fetchFn: recordedFetch, retryCount: 0 }),
  cacheTime: 0,
});
const { contracts } = JSON.parse(
  readFileSync(new URL('../networks/dev/manifest.json', import.meta.url), 'utf8'),
);
const { roles }: typeof __SCENARIOS__ = JSON.parse(
  readFileSync(new URL('../networks/dev/scenarios.json', import.meta.url), 'utf8'),
);
const role = (id: bigint) => roles.find((r) => r.memberId === String(id))!;
const addr = (name: string) => getAddress(contracts[name].address);
const abi = (name: string): Abi =>
  JSON.parse(readFileSync(new URL('../networks/abis/' + name + '.json', import.meta.url), 'utf8'));
const token = addr('LOVE20Token');
const hub = 'LOVE20Hub';
const unit = 10n ** 18n;
const fmt = formatEther;
const ui = (page: Page, name: string) => page.getByTestId('stake-' + name);
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const read = <T>(name: string, method: string, ...args: unknown[]) =>
  client.readContract({
    address: addr(name),
    abi: abi(name),
    functionName: method,
    args,
  }) as Promise<T>;
const stake = (method: string, ...args: unknown[]) => read<bigint>('Stake', method, ...args);
const position = (id: bigint) => read<bigint[]>('Stake', 'memberStake', token, id);
const totals = () => read<bigint[]>('Stake', 'totalStake', token);
const balance = (id: bigint, contract = 'LOVE20Token') =>
  read<bigint>(contract, 'balanceOf', role(id).address);
const rpc = <T>(method: string, ...params: unknown[]) =>
  client.request<{ Parameters: unknown[]; ReturnType: T }>({ method, params }, { retryCount: 0 });

async function noPending() {
  const pool = await rpc<{ pending: Record<string, unknown>; queued: Record<string, unknown> }>(
    'txpool_content',
  );
  expect(pool.pending).toEqual({});
  expect(pool.queued).toEqual({});
}
async function scenario(page: Page, run: (phase: bigint) => Promise<void>) {
  const [interval, auto, initial] = await Promise.all([
    rpc<number | null>('anvil_getIntervalMining'),
    rpc<boolean>('anvil_getAutomine'),
    client.getBlock(),
  ]);
  await noPending();
  const snapshot = await rpc<Hex>('evm_snapshot');
  try {
    await rpc('anvil_setIntervalMining', 0);
    await rpc('anvil_setAutomine', true);
    // Refresh the timestamp of an idle fixture before estimating a 20-minute deadline.
    await rpc('anvil_mine', '0x1');
    const phase = await read<bigint>('Phase', 'currentPhase');
    expect(phase).toBe(12n);
    await page.setViewportSize({ width: 320, height: 720 });
    await page.route('**/*', (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.port === '8545' || (req.method() === 'POST' && url.origin !== endpoint.origin))
        return route.abort();
      return route.continue();
    });
    await page.goto('/#/stake', { waitUntil: 'domcontentloaded' });
    await expect(ui(page, 'gov')).toBeVisible();
    await run(phase);
    await noPending();
  } finally {
    try {
      await page.goto('about:blank');
    } finally {
      try {
        await rpc('anvil_setAutomine', false);
        expect(await rpc('evm_revert', snapshot)).toBe(true);
        expect((await client.getBlock()).hash).toEqual(initial.hash);
        await noPending();
      } finally {
        if (interval) await rpc('anvil_setIntervalMining', interval);
        else await rpc('anvil_setAutomine', auto);
      }
    }
  }
}
async function select(page: Page, id: bigint) {
  await page.getByTestId('identity-switch').click();
  await page.getByTestId('identity-' + role(id).id).click();
  await expect(page.getByTestId('identity-switch')).toContainText('#' + id);
}
async function width(page: Page) {
  expect(await page.locator('html').evaluate((el) => el.scrollWidth)).toBe(320);
  const dialog = page.getByRole('dialog');
  if (await dialog.isVisible())
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
}
async function mineTo(phase: bigint) {
  const [start] = await read<bigint[]>('Phase', 'phaseInfo', phase);
  await rpc('anvil_mine', numberToHex(start - (await client.getBlockNumber())));
  expect(await read('Phase', 'currentPhase')).toBe(phase);
}

async function send(
  page: Page,
  id: bigint,
  eventName: string,
  contract = 'Stake',
  community = token,
) {
  await width(page);
  await ui(page, 'confirm').click();
  const panel = ui(page, 'result');
  await expect(panel).toContainText('交易已确认');
  const hash = (await panel.locator('.address-copy').getAttribute('title')) as Hex;
  const [receipt, tx] = await Promise.all([
    client.getTransactionReceipt({ hash }),
    client.getTransaction({ hash }),
  ]);
  expect(receipt.status).toBe('success');
  expect(getAddress(receipt.from)).toBe(getAddress(role(id).address));
  expect(getAddress(receipt.to!)).toBe(addr(contract));
  const logs = (name: string, eventName: string) =>
    parseEventLogs({
      abi: abi(name),
      eventName,
      strict: true,
      logs: receipt.logs.filter((l) => getAddress(l.address) === addr(name)),
    });
  const matched = logs('Stake', eventName);
  expect(matched).toHaveLength(1);
  const args = matched[0].args as Record<string, bigint>;
  expect(args).toMatchObject({
    tokenAddress: community,
    round: await read('Phase', 'currentPhase'),
    [eventName === 'StakesMerged' ? 'sourceMemberId' : 'memberId']: id,
  });
  const call = decodeFunctionData({ abi: abi(contract), data: tx.input });
  const parentBlock = await client.getBlock({ blockNumber: receipt.blockNumber - 1n });
  const deadline = parentBlock.timestamp + 1200n;
  const [shares] = await read<bigint[]>('Stake', 'memberStake', community, id);
  await expect(ui(page, 'shares')).toHaveText(expectedNumber(shares));
  if (eventName === 'LiquidityStaked') {
    await expect(panel).toContainText('实际新增份额' + fmt(args.liquiditySharesAdded));
  }
  await width(page);
  return { tx, args, logs, call, deadline, receipt };
}

async function rejected(
  id: bigint,
  method: string,
  args: unknown[],
  name: string,
  expected: unknown[],
  contract = 'Stake',
) {
  const input = {
    from: role(id).address,
    to: addr(contract),
    data: encodeFunctionData({ abi: abi(contract), functionName: method, args }),
  };
  const response = await recordedFetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'eth_call', params: [input, 'latest'] }),
  });
  const result = await response.json();
  expect(result.error?.data).toMatch(/^0x/);
  const decoded = decodeErrorResult({ abi: abi(contract), data: result.error.data });
  expect(decoded.errorName).toBe(name);
  expect(decoded.args ?? []).toEqual(expected);
  await test.info().attach(name + '.json', {
    contentType: 'application/json',
    body: JSON.stringify({ input, result, decoded }, (_, v) =>
      typeof v === 'bigint' ? String(v) : v,
    ),
  });
}

async function pool() {
  const [first, [a, b], supply, feeTo] = await Promise.all([
    read<Address>('UniswapV2Pair', 'token0'),
    read<bigint[]>('UniswapV2Pair', 'getReserves'),
    read<bigint>('UniswapV2Pair', 'totalSupply'),
    read<Address>('UniswapV2Factory', 'feeTo'),
  ]);
  expect(feeTo).toBe(zeroAddress);
  return { token: first === token ? a : b, parent: first === token ? b : a, supply };
}

async function checkCommunity(page: Page) {
  const [state, p] = await Promise.all([totals(), pool()]);
  const [shares, total, withdrawable, fee, , amount, parentAmount] = state;
  expect(withdrawable + fee).toBe(total);
  expect([amount, parentAmount]).toEqual([
    (withdrawable * p.token) / p.supply,
    (withdrawable * p.parent) / p.supply,
  ]);
  await expect(ui(page, 'shares')).toHaveText(expectedNumber(shares));
  await expect(ui(page, 'total-lp')).toHaveText(expectedNumber(total));
  await expect(ui(page, 'withdrawable')).toHaveText(expectedNumber(withdrawable));
  await expect(ui(page, 'fee')).toHaveText(expectedNumber(fee));
  for (const [name, lp] of [
    ['assets', withdrawable],
    ['fees', fee],
  ] as const) {
    await expect(ui(page, name).locator('span')).toHaveText([
      expectedNumber((lp * p.token) / p.supply) + ' TestLOVE20',
      expectedNumber((lp * p.parent) / p.supply) + ' TestWETH',
    ]);
  }
  await width(page);
}

function root(n: bigint) {
  let low = 0n,
    high = n + 1n;
  while (high - low > 1n) {
    const mid = (low + high) / 2n;
    if (mid * mid <= n) low = mid;
    else high = mid;
  }
  return low;
}
const min = (a: bigint, b: bigint) => (a < b ? a : b);

// Independently price a native-only deposit using the V2 fee, the swap,
// rounding of both minted sides, and Stake's fee reclassification at execution.
async function nativeQuote(value: bigint) {
  const [p, [shares, total, withdrawable], lpFee, protocolFee] = await Promise.all([
    pool(),
    totals(),
    stake('SWAP_FEE_FOR_LP_RATIO'),
    stake('SWAP_FEE_FOR_PROTOCOL_RATIO'),
  ]);
  expect(lpFee + protocolFee).toBe((3n * unit) / 1000n);
  const swap =
    (root((1997n * p.parent) ** 2n + 4n * 997n * 1000n * p.parent * value) - 1997n * p.parent) /
    (2n * 997n);
  const out = (swap * 997n * p.token) / (p.parent * 1000n + swap * 997n);
  const a = p.token - out,
    b = p.parent + swap;
  const ideal = (out * b) / a;
  const usableToken = ideal <= value - swap ? out : ((value - swap) * a) / b;
  const usableParent = min(ideal, value - swap);
  const lp = min((usableToken * p.supply) / a, (usableParent * p.supply) / b);
  const current = (root(a * b) * total) / p.supply;
  const baseline = (root(p.token * p.parent) * total) / p.supply;
  const reclassified = (withdrawable * baseline) / current;
  return {
    swap,
    out,
    usableToken,
    usableParent,
    forecast: (lp * shares) / withdrawable,
    actual: (lp * shares) / reclassified,
  };
}

test('行动者 #2 首次质押 ETH 与单边社区币追加，逐笔核对 Hub 配平、滑点和两类 LP', async ({
  page,
}) => {
  await scenario(page, async (phase) => {
    const id = 2n;
    const value = unit / 50n;
    const q = await nativeQuote(value);
    const expectedMinimum = (q.forecast * 9900n) / 10000n;
    await test.step('普通模式按储备双向联动，智能模式可独立投入 ETH，最低份额向下取整', async () => {
      await select(page, id);
      expect((await position(id))[0]).toBe(0n);
      await link(page, '增加流动性质押').click();
      await expect(ui(page, 'route')).toHaveValue('native');
      await expect(page.locator('.stake-form')).toContainText(
        '余额 ' + expectedNumber(await balance(id)) + ' TestLOVE20',
      );
      await ui(page, 'token').fill('20');
      await expect(ui(page, 'parent')).toHaveValue('0.01');
      await ui(page, 'parent').fill('0.02');
      await expect(ui(page, 'token')).toHaveValue('40');
      await ui(page, 'smart').check();
      await ui(page, 'token').fill('');
      await ui(page, 'period').fill('101');
      await expect(ui(page, 'confirm')).toHaveCount(0);
      await ui(page, 'period').fill('3');
      await expect(ui(page, 'estimate')).toHaveText(expectedNumber(q.forecast));
      await expect(ui(page, 'extra')).toHaveText(expectedNumber(q.forecast * 3n));
      await expect(ui(page, 'minimum')).toHaveText(expectedNumber((q.forecast * 9950n) / 10000n));
      await expect(ui(page, 'swap')).toHaveText(
        expectedNumber(q.swap) + ' TestWETH → ' + expectedNumber(q.out) + ' TestLOVE20',
      );
      await expect(page.locator('.stake-pair > span')).toHaveText([
        expectedNumber(q.usableToken) + ' TestLOVE20',
        expectedNumber(q.usableParent) + ' TestWETH',
      ]);
      await page.getByTestId('slippage-open').click();
      await width(page);
      await page.getByTestId('slippage-input').fill('100');
      await expect(page.getByTestId('slippage-apply')).toBeDisabled();
      await page.getByRole('button', { name: '1%', exact: true }).click();
      await page.getByTestId('slippage-apply').click();
      await expect(ui(page, 'minimum')).toHaveText(expectedNumber(expectedMinimum));
      await ui(page, 'minimum').getByRole('button').click();
      const full = page.getByRole('dialog', { name: '完整数值' });
      await expect(full.getByText(fmt(expectedMinimum), { exact: true })).toBeVisible();
      await full.getByRole('button', { name: '关闭' }).click();
      await rejected(
        id,
        'stakeLiquidityWithNative',
        [
          {
            tokenAddress: token,
            tokenAmountDesired: 0n,
            minLiquidityShares: expectedMinimum,
            promisedWaitingPhases: 3n,
            memberId: id,
            deadline: (await client.getBlock()).timestamp + 1200n,
          },
        ],
        'ZeroNativeTokenAmount',
        [],
        hub,
      );
    });
    await test.step('核对 payable 金额、回执中的实际份额与 LP 重新划分后双币资产', async () => {
      const result = await send(page, id, 'LiquidityStaked', hub);
      expect(result.call.functionName).toBe('stakeLiquidityWithNative');
      expect(result.call.args?.[0]).toMatchObject({
        minLiquidityShares: expectedMinimum,
        memberId: id,
        deadline: result.deadline,
        promisedWaitingPhases: 3n,
      });
      expect(result.tx.value).toBe(value);
      expect(result.logs(hub, 'HubLiquidityStakedWithNative')).toHaveLength(1);
      expect(result.args).toMatchObject({
        liquiditySharesAdded: q.actual,
        govPowerAdded: q.actual * 3n,
        tokenAmount: q.usableToken,
        parentTokenAmount: q.usableParent,
      });
      const member = await position(id);
      expect(member.slice(0, 4)).toEqual([q.actual, 0n, 3n, 0n]);
      expect(member[6]).toBe(phase);
      await expect(ui(page, 'gov')).toHaveText(expectedNumber(q.actual * 3n));
      await ui(page, 'shares').getByRole('button').click();
      const full = page.getByRole('dialog', { name: '完整数值' });
      await expect(full.getByText(fmt(q.actual), { exact: true })).toBeVisible();
      await full.getByRole('button', { name: '关闭' }).click();
      await link(page, '质押总览').click();
      await page.getByRole('button', { name: '社区', exact: true }).click();
      await checkCommunity(page);
      expect((await totals())[3]).toBeGreaterThan(0n);
    });
    await test.step('切换为封装父币路径，仅投社区币并沿用原承诺期', async () => {
      await page.getByRole('button', { name: '我的', exact: true }).click();
      await link(page, '增加流动性质押').click();
      await ui(page, 'smart').check();
      await ui(page, 'token').fill('10');
      await expect(page.getByRole('alert')).toContainText('原生币投入须大于零');
      await ui(page, 'route').selectOption('hub');
      await expect(ui(page, 'period')).toHaveCount(0);
      const before = await balance(id);
      const quote = await read<{ liquiditySharesAdded: bigint }>(
        hub,
        'quoteStakeLiquidity',
        token,
        10n * unit,
        0n,
        id,
        3n,
      );
      await expect(ui(page, 'minimum')).toHaveText(
        expectedNumber((quote.liquiditySharesAdded * 995n) / 1000n),
      );
      const result = await send(page, id, 'LiquidityStaked', hub);
      expect(result.tx.value).toBe(0n);
      expect(result.call.functionName).toBe('stakeLiquidityWithToken');
      expect(result.call.args?.[0]).toMatchObject({
        parentTokenAmountDesired: 0n,
        promisedWaitingPhases: 3n,
        deadline: result.deadline,
      });
      const event = result.logs(hub, 'HubLiquidityStakedWithToken')[0].args as {
        remainingTokenAmount: bigint;
      };
      expect(await balance(id)).toBe(before - 10n * unit + event.remainingTokenAmount);
      expect(await stake('govPower', token, phase, id)).toBe(
        3n * (q.actual + result.args.liquiditySharesAdded),
      );
    });
  });
});

async function boost(page: Page, id: bigint, amount: bigint, phase: bigint) {
  const [
    [shares, used, period],
    principal,
    supply,
    maxSupply,
    equivalence,
    factor,
    multiplier,
    govTotal,
    before,
  ] = await Promise.all([
    position(id),
    stake('liquidityTokenAmount', token),
    read<bigint>('LOVE20Token', 'totalSupply'),
    read<bigint>('LOVE20Token', 'MAX_SUPPLY'),
    stake('LIQUIDITY_TOKEN_EQUIVALENCE_FACTOR'),
    stake('BOOST_STAKE_SUPPLY_FACTOR'),
    stake('BOOST_STAKE_MULTIPLIER'),
    stake('totalGovPower', token, phase),
    balance(id),
  ]);
  const base = ((principal * supply) / maxSupply) * equivalence * factor;
  const cap = ((base * (shares * period)) / govTotal) * multiplier;
  expect(await read('Stake', 'boostStakeCap', token, id)).toEqual([cap, used]);
  await link(page, '增加加速质押').click();
  await expect(ui(page, 'cap')).toHaveText(expectedNumber(cap));
  await expect(ui(page, 'max')).toHaveText('最多可加 ' + expectedNumber(min(before, cap - used)));
  await page.getByText('查看上限计算', { exact: true }).click();
  await expect(page.locator('details')).toContainText(fmt(principal));
  await ui(page, 'max').click();
  await expect(ui(page, 'boost-input')).toHaveValue(fmt(min(before, cap - used)));
  await ui(page, 'boost-input').fill(fmt(cap - used + 1n));
  await expect(ui(page, 'confirm')).toBeDisabled();
  await rejected(
    id,
    'stakeBoost',
    [token, cap - used + 1n, period, id, (await client.getBlock()).timestamp + 1200n],
    'BoostCapExceeded',
    [token, id, cap - used + 1n, cap - used],
  );
  await ui(page, 'boost-input').fill(fmt(amount));
  const preview = page.getByTestId('approval-preview');
  await expect(preview).toContainText(token);
  await expect(preview).toContainText(addr('Stake'));
  await expect(preview).toContainText(fmt(amount) + ' TestLOVE20');
  const result = await send(page, id, 'BoostStaked');
  expect(result.call.args).toEqual([token, amount, period, id, result.deadline]);
  expect(result.args).toMatchObject({
    boostAmount: amount,
    boostShares: used + amount,
    govPower: shares * period,
    govPowerAdded: 0n,
  });
  expect(await balance(id)).toBe(before - amount);
  expect(await stake('boostPower', token, phase, id)).toBe(used + amount);
  await expect(ui(page, 'power')).toHaveText(expectedNumber(used + amount));
}

test('治理者 #5 上调承诺期、追加加速、申请解锁、按到期阶段取回并直连 Stake 重新质押', async ({
  page,
}) => {
  await scenario(page, async (phase) => {
    const id = 5n;
    const [shares, , period] = await position(id);
    const next = period + 1n;
    const extra = shares * (next - period);
    const amount = 2n * unit;
    const [totalGov, cast, submitted] = await Promise.all([
      stake('totalGovPower', token, phase),
      read<bigint>('Vote', 'voteAmountByMemberId', token, phase, id),
      read<bigint>('Submit', 'proposalIdBySubmitterId', token, phase, id),
    ]);
    await test.step('从个人票权扣除本轮已投，按部署上限校验新期限及两级增量', async () => {
      await select(page, id);
      await expect(ui(page, 'available')).toHaveText(expectedNumber(shares * period - cast));
      await test
        .info()
        .attach('stake-320.png', { body: await page.screenshot(), contentType: 'image/png' });
      await link(page, '上调承诺解锁期').click();
      const limit = await stake('PROMISED_WAITING_PHASES_MAX');
      await ui(page, 'period').fill(String(limit + 1n));
      await expect(ui(page, 'confirm')).toBeDisabled();
      await rejected(
        id,
        'increasePromisedWaitingPhases',
        [token, id, period - 1n],
        'PromisedWaitingPhasesDecreased',
        [period - 1n, period],
      );
      await ui(page, 'period').fill(String(next));
      await expect(ui(page, 'extra')).toHaveText(expectedNumber(extra));
      const { args } = await send(page, id, 'PromisedWaitingPhasesIncreased');
      expect(args).toMatchObject({
        previous: period,
        promisedWaitingPhases: next,
        govPowerAdded: extra,
      });
      expect(await stake('totalGovPower', token, phase)).toBe(totalGov + extra);
      expect((await position(id))[2]).toBe(next);
      await expect(ui(page, 'gov')).toHaveText(expectedNumber(shares * next));
    });
    await test.step('独立复算上限、最大值，逐笔读出加速质押扣款和权重', () =>
      boost(page, id, amount, phase));
    const earliest = phase + next + 1n;
    const before = await position(id);
    const totalBefore = await totals();
    const lp = (shares * totalBefore[2]) / totalBefore[0];
    const p = await pool();
    const tokenAmount = (lp * p.token) / p.supply,
      parentAmount = (lp * p.parent) / p.supply;
    await test.step('解锁立即清零权重，保留票数、推举、个人仓位和社区加速份额', async () => {
      await link(page, '申请解锁').click();
      await expect(ui(page, 'earliest')).toHaveText(String(earliest));
      const result = await send(page, id, 'Unstaked');
      expect(result.args).toMatchObject({
        govPowerRemoved: shares * next,
        boostShares: amount,
        totalGovPower: totalGov - shares * period,
      });
      expect(await position(id)).toEqual([
        shares,
        amount,
        next,
        phase,
        tokenAmount,
        parentAmount,
        before[6],
      ]);
      expect(await totals()).toEqual(totalBefore);
      expect(await stake('boostPower', token, phase, id)).toBe(0n);
      expect(await stake('govPower', token, phase, id)).toBe(0n);
      expect(await read('Vote', 'voteAmountByMemberId', token, phase, id)).toBe(cast);
      expect(await read('Submit', 'proposalIdBySubmitterId', token, phase, id)).toBe(submitted);
      await expect(ui(page, 'available')).toHaveText('0');
      await expect(ui(page, 'power')).toHaveText('0');
      await expect(ui(page, 'assets').locator('span')).toHaveText([
        expectedNumber(tokenAmount) + ' TestLOVE20',
        expectedNumber(parentAmount) + ' TestWETH',
      ]);
      await expect(link(page, '放弃记录')).toBeVisible();
      await expect(link(page, '放弃质押')).toHaveCount(0);
    });
    await test.step('到期前最后一个阶段须拒绝，下一阶段核对 LP 销毁及钱包两币净流入', async () => {
      await mineTo(earliest - 1n);
      expect(await read('Stake', 'canWithdraw', token, id)).toBe(false);
      await rejected(
        id,
        'withdraw',
        [token, id, (await client.getBlock()).timestamp + 1200n],
        'UnlockRoundNotReached',
        [earliest - 1n, earliest - 1n],
      );
      await mineTo(earliest);
      expect(await read('Stake', 'canWithdraw', token, id)).toBe(true);
      await link(page, '取回质押资产').click();
      const oldToken = await balance(id),
        oldParent = await balance(id, 'WETH9');
      const result = await send(page, id, 'StakeWithdrawn');
      expect(result.call.args).toEqual([token, id, result.deadline]);
      expect(result.args).toMatchObject({
        withdrawableLpBurned: lp,
        withdrawableLpToMember: 0n,
        tokenAmountForLiquidity: tokenAmount,
        parentTokenAmountForLiquidity: parentAmount,
        boostShares: amount,
      });
      expect(await balance(id)).toBe(oldToken + tokenAmount + amount);
      expect(await balance(id, 'WETH9')).toBe(oldParent + parentAmount);
      expect(await position(id)).toEqual(Array(7).fill(0n));
      expect((await totals())[0]).toBe(totalBefore[0] - shares);
      expect((await totals())[4]).toBe(totalBefore[4] - amount);
    });
    await test.step('用取回的 TestWETH 和社区币直连 Stake，独立计算池份额与新增票权', async () => {
      await link(page, '增加流动性质押').click();
      await ui(page, 'route').selectOption('direct');
      await expect(ui(page, 'smart')).toHaveCount(0);
      await expect(page.getByTestId('slippage-open')).toHaveCount(0);
      const poolNow = await pool();
      const [all, , redeemable] = await totals();
      const tokenAmount = 20n * unit;
      const parentAmount = (tokenAmount * poolNow.parent) / poolNow.token;
      const minted = min(
        (tokenAmount * poolNow.supply) / poolNow.token,
        (parentAmount * poolNow.supply) / poolNow.parent,
      );
      const added = (minted * all) / redeemable;
      const oldToken = await balance(id),
        oldParent = await balance(id, 'WETH9');
      await ui(page, 'token').fill('20');
      await expect(ui(page, 'parent')).toHaveValue(fmt(parentAmount));
      await expect(ui(page, 'estimate')).toHaveText(expectedNumber(added));
      await ui(page, 'period').fill('2');
      const result = await send(page, id, 'LiquidityStaked');
      expect(result.call.args).toEqual([token, tokenAmount, parentAmount, 2n, id, result.deadline]);
      expect(result.args).toMatchObject({ liquiditySharesAdded: added, govPowerAdded: added * 2n });
      expect(await balance(id)).toBe(oldToken - tokenAmount);
      expect(await balance(id, 'WETH9')).toBe(oldParent - parentAmount);
      expect(await stake('govPower', token, earliest, id)).toBe(added * 2n);
    });
  });
});

test('提供者 #3 核对融合限制并转给空仓成员 #2，合计份额与票权守恒', async ({ page }) => {
  await scenario(page, async (phase) => {
    const source = 3n,
      target = 2n;
    const [shares, boost, period] = await position(source);
    const totalsBefore = await totals();
    const govBefore = await stake('totalGovPower', token, phase);
    const sourceUsed = await read<bigint>(
      'Submit',
      'proposalIdBySubmitterId',
      token,
      phase,
      source,
    );
    expect(sourceUsed).toBeGreaterThan(0n);
    await select(page, source);
    await link(page, '质押融合').click();
    await test.step('本轮已推举与接收方承诺期不足均阻止融合', async () => {
      await expect(page.getByRole('alert')).toContainText('来源身份本轮已投票或推举');
      await rejected(source, 'mergeStake', [token, source, target], 'GovPowerUsed', [
        token,
        phase,
        source,
      ]);
      await mineTo(phase + 1n);
      await expect(page.getByRole('alert')).toHaveCount(0);
      await page.getByPlaceholder('NFT 编号').fill('1');
      await page.getByTestId('chat-add').click();
      await expect(page.getByRole('alert')).toContainText('接收方的承诺期短于来源方');
      await expect(ui(page, 'confirm')).toBeDisabled();
      await rejected(
        source,
        'mergeStake',
        [token, source, 1n],
        'TargetPromisedWaitingPhasesTooShort',
        [(await position(1n))[2], period],
      );
    });
    await test.step('按 NFT 选人、核对持有人与接收后权重，回执后查双方归属', async () => {
      await page.getByRole('button', { name: '重新选择' }).click();
      await page.getByPlaceholder('NFT 编号').fill(String(target));
      await page.getByTestId('chat-add').click();
      await expect(ui(page, 'target-power')).toHaveText(expectedNumber(shares * period));
      await expect(page.locator('.stake-page .address-copy').last()).toHaveAttribute(
        'title',
        getAddress(role(target).address),
      );
      const result = await send(page, source, 'StakesMerged');
      expect(result.args).toMatchObject({
        targetMemberId: target,
        liquiditySharesMerged: shares,
        boostSharesMerged: boost,
        targetPromisedWaitingPhases: period,
        targetGovPower: shares * period,
        totalGovPower: govBefore,
      });
      expect(await totals()).toEqual(totalsBefore);
      expect(await stake('govPower', token, phase + 1n, source)).toBe(0n);
      expect(await stake('govPower', token, phase + 1n, target)).toBe(shares * period);
      expect(await position(source)).toEqual(Array(7).fill(0n));
      expect((await position(target)).slice(0, 3)).toEqual([shares, boost, period]);
      expect((await position(target))[6]).toBe(phase + 1n);
      await link(page, '质押总览').click();
      await select(page, target);
      await expect(ui(page, 'gov')).toHaveText(expectedNumber(shares * period));
      await expect(ui(page, 'shares')).toHaveText(expectedNumber(shares));
    });
  });
});

test('合伙人 #4 分步放弃加速与流动性，核对销毁、费用池、个人及社区放弃记录', async ({ page }) => {
  await scenario(page, async (phase) => {
    const id = 4n,
      amount = 3n * unit;
    const [shares] = await position(id);
    const [all, total, redeemable, fee] = await totals();
    const lp = (shares * redeemable) / all;
    const supply = await read<bigint>('LOVE20Token', 'totalSupply');
    const burned = await stake('totalBurnedToken', token);
    await select(page, id);
    await boost(page, id, amount, phase);
    const wallet = await balance(id);
    await test.step('尚有加速时拒绝放弃流动性，单独销毁后核对供应量与余额', async () => {
      await link(page, '放弃质押').click();
      await expect(ui(page, 'confirm')).toHaveText('放弃加速质押');
      await rejected(id, 'abandonLiquidityStake', [token, id], 'BoostStakeNotCleared', [token, id]);
      const result = await send(page, id, 'BoostStakeAbandoned');
      expect(result.args.boostSharesBurned).toBe(amount);
      expect(await stake('totalBurnedToken', token)).toBe(burned + amount);
      expect(await read('LOVE20Token', 'totalSupply')).toBe(supply - amount);
      expect(await balance(id)).toBe(wallet);
      expect((await position(id)).slice(0, 2)).toEqual([shares, 0n]);
      expect((await totals()).slice(0, 4)).toEqual([all, total, redeemable, fee]);
    });
    await test.step('将原可取回 LP 归入费用，核对链上历史和钱包零到账', async () => {
      await page.getByRole('button', { name: '放弃流动性质押', exact: true }).click();
      await expect(ui(page, 'confirm')).toHaveText('放弃流动性质押');
      const result = await send(page, id, 'LiquidityStakeAbandoned');
      expect(result.args).toMatchObject({
        liquidityShares: shares,
        lpToFeeLp: lp,
        totalFeeLp: fee + lp,
      });
      expect((await totals()).slice(0, 4)).toEqual([
        all - shares,
        total,
        redeemable - lp,
        fee + lp,
      ]);
      expect(await balance(id)).toBe(wallet);
      expect(await stake('govPower', token, phase, id)).toBe(0n);
      expect((await position(id))[0]).toBe(0n);
      for (const suffix of ['ByMemberId', '']) {
        const key = suffix ? [token, id] : [token];
        const [records] = await read<[unknown[], bigint]>(
          'Stake',
          'liquidityStakeAbandonInfos' + suffix,
          ...key,
          0n,
          1n,
          true,
        );
        expect(records[0]).toMatchObject({
          memberId: id,
          round: phase,
          lpToFeeLp: lp,
          blockNumber: result.receipt.blockNumber,
        });
      }
    });
    await test.step('空仓仍可查个人历史，社区分别展示两类 LP 的双币数量', async () => {
      await link(page, '放弃记录').click();
      await expect(ui(page, 'record').first()).toContainText('3 TestLOVE20');
      await page.getByRole('button', { name: '放弃流动性质押' }).click();
      await expect(ui(page, 'record').first()).toContainText(expectedNumber(lp) + ' LP');
      await link(page, '质押总览').click();
      await page.getByRole('button', { name: '社区', exact: true }).click();
      await checkCommunity(page);
      await link(page, '放弃记录').click();
      await expect(ui(page, 'record').first()).toContainText('#4');
      await page.getByRole('button', { name: '放弃流动性质押' }).click();
      await expect(ui(page, 'record').first()).toContainText(expectedNumber(lp) + ' LP');
      await width(page);
    });
  });
});

test('公共验证者 #6 在授权后取消签名，保留输入与最低份额，重试只发送质押', async ({ page }) => {
  const id = 6n;
  const account = getAddress(role(id).address);
  // Use the normal external-wallet path. Forward the approval and the retry to
  // Anvil. Only the user's first rejection of the stake is supplied by this wallet.
  await page.addInitScript(
    ({ account, rpc, token, hub }) => {
      let rejectNext = true;
      Object.assign(window, {
        ethereum: {
          on() {},
          removeListener() {},
          async request({
            method,
            params,
          }: {
            method: string;
            params?: { from: string; to: string }[];
          }) {
            if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [account];
            if (method === 'eth_chainId') return '0x7a69';
            if (method === 'eth_sendTransaction') {
              const tx = params?.[0];
              if (
                !tx ||
                tx.from.toLowerCase() !== account.toLowerCase() ||
                ![token, hub].some((address) => address.toLowerCase() === tx.to.toLowerCase())
              )
                throw Error('Unexpected test call');
              if (tx.to.toLowerCase() === hub.toLowerCase() && rejectNext) {
                rejectNext = false;
                throw Object.assign(Error('User rejected request'), { code: 4001 });
              }
            } else if (method !== 'eth_getBlockByNumber') throw Error('Unexpected request');
            const response = await fetch(rpc, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
            });
            const body = await response.json();
            if (body.error) throw Error(body.error.message);
            return body.result;
          },
        },
      });
    },
    { account, rpc: endpoint.href, token, hub: addr(hub) },
  );
  await scenario(page, async (phase) => {
    const count = await client.getTransactionCount({ address: account });
    const amount = 10n * unit;
    const allowance = () => read<bigint>('LOVE20Token', 'allowance', account, addr(hub));
    expect(await allowance()).toBe(0n);
    await page.getByTestId('identity-switch').click();
    await page.getByRole('button', { name: '连接钱包', exact: true }).click();
    await page.getByRole('button', { name: '#6 · ' + role(id).name }).click();
    await link(page, '增加流动性质押').click();
    await ui(page, 'route').selectOption('hub');
    await ui(page, 'smart').check();
    await ui(page, 'token').fill('10');
    await ui(page, 'period').fill('4');
    await page.getByTestId('slippage-open').click();
    await page.getByTestId('slippage-input').fill('0.37');
    await page.getByTestId('slippage-apply').click();
    const quote = await read<{ liquiditySharesAdded: bigint }>(
      hub,
      'quoteStakeLiquidity',
      token,
      amount,
      0n,
      id,
      4n,
    );
    const minimum = (quote.liquiditySharesAdded * 9963n) / 10000n;
    await expect(ui(page, 'minimum')).toHaveText(expectedNumber(minimum));
    const preview = page.getByTestId('approval-preview');
    await expect(preview).toContainText(addr(hub));
    await expect(preview).toContainText('10 TestLOVE20');
    await expect(preview).toContainText('按本次数量授权');
    await ui(page, 'confirm').click();
    await expect(page.getByRole('alert')).toContainText('签名已取消');
    await expect(ui(page, 'token')).toHaveValue('10');
    await expect(ui(page, 'period')).toHaveValue('4');
    await expect(ui(page, 'minimum')).toHaveText(expectedNumber(minimum));
    await expect(page.getByText('TestLOVE20 · 授权交易已确认')).toBeVisible();
    await expect(preview).toContainText('沿用已有额度');
    expect(await allowance()).toBe(amount);
    expect(await client.getTransactionCount({ address: account })).toBe(count + 1);
    expect((await position(id))[0]).toBe(0n);
    await rejected(
      id,
      'stakeBoost',
      [token, unit, 4n, id, (await client.getBlock()).timestamp + 1200n],
      'NoStakedLiquidity',
      [token, id],
    );
    const result = await send(page, id, 'LiquidityStaked', hub);
    expect(result.call.args?.[0]).toMatchObject({
      minLiquidityShares: minimum,
      promisedWaitingPhases: 4n,
    });
    expect(await stake('govPower', token, phase, id)).toBe(result.args.liquiditySharesAdded * 4n);
    expect(await allowance()).toBe(0n);
    expect(await client.getTransactionCount({ address: account })).toBe(count + 2);
  });
});

test('五种主题下从英文应用入口浏览社区，断开身份后仍能核对可取回 LP 和费用 LP', async ({
  page,
}) => {
  await scenario(page, async (phase) => {
    const totalGov = await stake('totalGovPower', token, phase);
    const totalPower = await stake('totalBoostPower', token, phase);
    await page.getByTestId('identity-switch').click();
    await page.getByRole('button', { name: '断开钱包' }).click();
    for (const skin of ['dark', 'sun', 'sea', 'jade', 'iris']) {
      await page.getByTestId('nav-apps').click();
      await page.getByTestId('open-appearance').click();
      await page.getByTestId('language-en').click();
      await page.getByTestId('theme-' + skin).click();
      await page.getByTestId('nav-apps').click();
      await page.getByTestId('open-stake').click();
      await expect(
        page.getByRole('button', { name: 'Choose a member', exact: true }),
      ).toBeVisible();
      await page.getByRole('button', { name: 'Community', exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
      await expect(ui(page, 'gov')).toHaveText(expectedNumber(totalGov));
      await expect(ui(page, 'power')).toHaveText(expectedNumber(totalPower));
      await checkCommunity(page);
    }
    await link(page, 'Abandonment history').click();
    await expect(page.getByText('No abandonments yet')).toBeVisible();
    await width(page);
  });
});

test('治理者 #5 在新发子社区首次双币质押，父币为社区代币且无原生币入口', async ({ page }) => {
  test.setTimeout(210000);
  await scenario(page, async () => {
    const id = 5n;
    const owner = role(id).address;
    const setup = await earnLaunchRight();
    await test.info().attach('child-launch-right.json', {
      body: JSON.stringify(setup, (_, v) => (typeof v === 'bigint' ? String(v) : v)),
      contentType: 'application/json',
    });
    const child =
      await test.step('通过治理获得发射权，从浏览器发射并切入 TestSTAKE1 子币', async () => {
        await select(page, id);
        await page.goto('/#/launch');
        await expect(page.getByTestId('launch-count')).toHaveText('1');
        await page.getByTestId('launch-symbol').fill('STAKE1');
        await page.getByTestId('launch-review').click();
        await page.getByTestId('launch-send').click();
        await page.getByRole('button', { name: '切换到新社区' }).click();
        await expect(page.getByTestId('community-switch')).toHaveText('TestSTAKE1');
        const child = await read<Address>('Launch', 'tokenAddressBySymbol', 'TestSTAKE1');
        expect(child).not.toBe(zeroAddress);
        const pair = await read<Address>('UniswapV2Factory', 'getPair', child, token);
        expect(pair).not.toBe(zeroAddress);
        expect(
          await client.readContract({
            address: pair,
            abi: abi('UniswapV2Pair'),
            functionName: 'totalSupply',
          }),
        ).toBe(0n);
        return child;
      });
    await test.step('冷池必须投入两币，首笔份额按几何均值扣除 1,000 最小单位', async () => {
      await page.getByTestId('nav-apps').click();
      await page.getByTestId('open-stake').click();
      await link(page, '增加流动性质押').click();
      await expect(ui(page, 'route')).toHaveValue('hub');
      await expect(ui(page, 'route').locator('option')).toHaveText([
        'TestLOVE20 · Hub',
        'TestLOVE20 · 直连 Stake',
      ]);
      const a = 10n * unit,
        b = 40n * unit;
      const childBalance = () =>
        client.readContract({
          address: child,
          abi: abi('LOVE20Token'),
          functionName: 'balanceOf',
          args: [owner],
        }) as Promise<bigint>;
      const beforeChild = await childBalance(),
        beforeParent = await balance(id);
      await ui(page, 'token').fill('10');
      await expect(ui(page, 'confirm')).toHaveCount(0);
      await rejected(
        id,
        'quoteStakeLiquidity',
        [child, a, 0n, id, 1n],
        'PairWithoutLiquidity',
        [child, token],
        hub,
      );
      await ui(page, 'parent').fill('40');
      await ui(page, 'period').fill('3');
      const shares = root(a * b) - 1000n;
      await expect(ui(page, 'estimate')).toHaveText(expectedNumber(shares));
      await expect(ui(page, 'minimum')).toHaveText(expectedNumber((shares * 995n) / 1000n));
      const result = await send(page, id, 'LiquidityStaked', hub, child);
      expect(result.tx.value).toBe(0n);
      expect(result.args).toMatchObject({
        liquiditySharesAdded: shares,
        govPowerAdded: shares * 3n,
        tokenAmount: a,
        parentTokenAmount: b,
      });
      expect(await childBalance()).toBe(beforeChild - a);
      expect(await balance(id)).toBe(beforeParent - b);
      const amounts = [(a * shares) / (shares + 1000n), (b * shares) / (shares + 1000n)];
      expect(await read('Stake', 'totalStake', child)).toEqual([
        shares,
        shares,
        shares,
        0n,
        0n,
        ...amounts,
        setup.round,
      ]);
      await expect(ui(page, 'assets').locator('span')).toHaveText([
        expectedNumber(amounts[0]) + ' TestSTAKE1',
        expectedNumber(amounts[1]) + ' TestLOVE20',
      ]);
    });
  });
});
