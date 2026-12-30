import type { Page } from '@playwright/test';
import {
  decodeErrorResult,
  decodeFunctionData,
  encodeFunctionData,
  formatEther,
  getAddress,
  parseEventLogs,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from 'viem';
import { test, expect, recordedFetch } from './evidence';
import { endpoint } from './endpoint';
import { address, account, token, client, abi, rpc, earnLaunchRight } from './launchFixture';
import { expectedNumber } from './numbers';

const actor = account('member');
type Contract = Parameters<typeof address>[0];
const router = 'UniswapV2Router02';
const hub = 'LOVE20Hub';
const pair = 'UniswapV2Pair';
const factory = 'UniswapV2Factory';
const weth = address('WETH9');
const unit = 10n ** 18n;
const ui = (page: Page, id: string) => page.getByTestId('dex-' + id);
const read = <T = bigint>(
  name: Contract,
  functionName: string,
  args: unknown[] = [],
  blockNumber?: bigint,
  target = address(name),
) =>
  client.readContract({
    address: target,
    abi: abi(name),
    functionName,
    args,
    blockNumber,
  }) as Promise<T>;
const fmt = formatEther;
const min = (a: bigint, b: bigint) => (a < b ? a : b);
const lower = (value: bigint, bps = 50n) => (value * (10000n - bps)) / 10000n;
const exactIn = (x: bigint, y: bigint, input: bigint) =>
  (997n * input * y) / (1000n * x + 997n * input);
const exactOut = (x: bigint, y: bigint, output: bigint) =>
  (x * output * 1000n) / ((y - output) * 997n) + 1n;

async function noPending() {
  const content = await rpc<{ pending: object; queued: object }>('txpool_content');
  expect(content.pending).toEqual({});
  expect(content.queued).toEqual({});
}

async function scenario(page: Page, route: string, run: () => Promise<void>) {
  const [interval, automatic, initial] = await Promise.all([
    rpc<number | null>('anvil_getIntervalMining'),
    rpc<boolean>('anvil_getAutomine'),
    client.getBlock(),
  ]);
  await noPending();
  const snapshot = await rpc<Hex>('evm_snapshot');
  try {
    await rpc('anvil_setIntervalMining', 0);
    await rpc('anvil_setAutomine', true);
    await rpc('anvil_mine', '0x1');
    expect(await read('Phase', 'currentPhase')).toBe(12n);
    expect(await read(router, 'WETH')).toBe(weth);
    expect(await read(factory, 'getPair', [token, weth])).toBe(address(pair));
    expect(await read(factory, 'feeTo')).toBe(zeroAddress);
    await page.setViewportSize({ width: 320, height: 720 });
    await page.route('**/*', (request) => {
      const req = request.request();
      const url = new URL(req.url());
      if (url.port === '8545' || (req.method() === 'POST' && url.origin !== endpoint.origin))
        return request.abort();
      return request.continue();
    });
    await page.goto('/#/' + route, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('identity-switch').click();
    await page.getByTestId('identity-member').click();
    await expect(page.getByTestId('identity-switch')).toContainText('#2');
    await run();
    await noPending();
  } finally {
    try {
      await page.goto('about:blank');
    } finally {
      try {
        await rpc('anvil_setAutomine', false);
        expect(await rpc('evm_revert', snapshot)).toBe(true);
        expect((await client.getBlock()).hash).toBe(initial.hash);
        await noPending();
      } finally {
        if (interval) await rpc('anvil_setIntervalMining', interval);
        else await rpc('anvil_setAutomine', automatic);
      }
    }
  }
}

async function state(blockNumber?: bigint) {
  const block = blockNumber ?? (await client.getBlockNumber());
  const [first, [a, b], supply, lp, community, wrapped, native] = await Promise.all([
    read<Address>(pair, 'token0', [], block),
    read<bigint[]>(pair, 'getReserves', [], block),
    read(pair, 'totalSupply', [], block),
    read(pair, 'balanceOf', [actor], block),
    read('LOVE20Token', 'balanceOf', [actor], block),
    read('WETH9', 'balanceOf', [actor], block),
    client.getBalance({ address: actor, blockNumber: block }),
  ]);
  const [x, y] = first === token ? [a, b] : [b, a];
  return { block, x, y, supply, lp, community, wrapped, native, first };
}
type State = Awaited<ReturnType<typeof state>>;

function pairAmounts({ first }: State, x: bigint, y: bigint) {
  return first === token ? { amount0: x, amount1: y } : { amount0: y, amount1: x };
}
async function width(page: Page) {
  expect(await page.locator('html').evaluate((el) => el.scrollWidth)).toBe(320);
  const dialog = page.getByRole('dialog');
  if (await dialog.isVisible())
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
}

async function rejected(
  contract: typeof router | typeof hub,
  method: string,
  args: unknown[],
  name: string,
  expected: unknown[],
  value = 0n,
) {
  const input = {
    from: actor,
    to: address(contract),
    value: toHex(value),
    data: encodeFunctionData({ abi: abi(contract), functionName: method, args }),
  };
  const response = await recordedFetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [input, 'latest'] }),
  });
  const raw = await response.json();
  expect(raw.error?.data).toMatch(/^0x/);
  const error = decodeErrorResult({ abi: abi(contract), data: raw.error.data });
  expect(error.errorName).toBe(name);
  expect(error.args ?? []).toEqual(expected);
  await test.info().attach(method + '-' + name + '.json', {
    contentType: 'application/json',
    body: JSON.stringify({ method, args, input, raw, error }, (_, v) =>
      typeof v === 'bigint' ? String(v) : v,
    ),
  });
}

type Limit = [amount: bigint, symbol: string];

async function submitSwap(
  page: Page,
  method: string,
  limit: Limit,
  invalidArgs: unknown[],
  value = 0n,
) {
  const before = await state();
  const deadline = (await client.getBlock({ blockNumber: before.block })).timestamp + 1200n;
  const reason = method.startsWith('swapExact')
    ? 'UniswapV2Router: INSUFFICIENT_OUTPUT_AMOUNT'
    : 'UniswapV2Router: EXCESSIVE_INPUT_AMOUNT';
  await rejected(router, method, [...invalidArgs, actor, deadline], 'Error', [reason], value);
  expect(await state()).toEqual(before);
  return submit(page, router, method, limit);
}

async function submit(page: Page, contract: Contract, method: string, ...limits: Limit[]) {
  await width(page);
  const limitText = (format: (value: bigint) => string) =>
    limits.map(([value, symbol]) => format(value) + ' ' + symbol).join('');
  if (limits.length)
    await expect(ui(page, 'limit').locator('strong')).toHaveText(limitText(expectedNumber));
  await ui(page, 'review').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(contract);
  if (limits.length)
    await expect(dialog.getByTestId('dex-limit').locator('strong')).toHaveText(limitText(fmt));
  await width(page);
  await ui(page, 'confirm').click();
  await expect(dialog).toHaveCount(0);
  const panel = ui(page, 'receipt');
  await expect(panel).toHaveAttribute('role', 'status');
  const hash = (await panel.getAttribute('data-hash')) as Hex;
  const [receipt, tx] = await Promise.all([
    client.getTransactionReceipt({ hash }),
    client.getTransaction({ hash }),
  ]);
  expect(receipt.status).toBe('success');
  expect(getAddress(receipt.from)).toBe(getAddress(actor));
  expect(getAddress(receipt.to!)).toBe(address(contract));
  const call = decodeFunctionData({ abi: abi(contract), data: tx.input });
  expect(call.functionName).toBe(method);
  const [parent, before, after] = await Promise.all([
    client.getBlock({ blockNumber: receipt.blockNumber - 1n }),
    state(receipt.blockNumber - 1n),
    state(receipt.blockNumber),
  ]);
  const event = (name: Contract, eventName: string, target = address(name)) => {
    const matched = parseEventLogs({
      abi: abi(name),
      eventName,
      strict: true,
      logs: receipt.logs.filter((log) => getAddress(log.address) === target),
    });
    expect(matched).toHaveLength(1);
    return matched[0].args;
  };
  await width(page);
  return {
    event,
    tx,
    before,
    after,
    args: call.args ?? [],
    deadline: parent.timestamp + 1200n,
    gas: receipt.gasUsed * receipt.effectiveGasPrice,
  };
}

async function allowance(name: Contract, spender: Contract, amount: bigint, block: bigint) {
  const args = [actor, address(spender)];
  expect(await read(name, 'allowance', args, block)).toBe(amount);
  const logs = await client.getContractEvents({
    address: address(name),
    abi: abi(name),
    eventName: 'Approval',
    fromBlock: block,
    toBlock: block,
    strict: true,
  });
  expect(logs).toHaveLength(1);
  expect(logs[0].args as unknown).toMatchObject(
    name === 'WETH9'
      ? { src: actor, guy: address(spender), wad: amount }
      : { owner: actor, spender: address(spender), value: amount },
  );
}

async function slip(page: Page, value: string) {
  await page.getByTestId('slippage-open').click();
  const input = page.getByTestId('slippage-input');
  const apply = page.getByTestId('slippage-apply');
  await input.fill('100');
  await expect(apply).toBeDisabled();
  await input.fill(value);
  await apply.click();
  await expect(page.getByTestId('slippage-open')).toContainText(value + '%');
}

test('直接池按 997/1000 核对指定支付、指定收到、授权和原生币退款', async ({ page }) => {
  await scenario(page, 'swap', async () => {
    const before = await state();
    const input = 10n * unit;
    const output = exactIn(before.x, before.y, input);
    await expect(ui(page, 'pay-token')).toHaveValue(token);
    await expect(ui(page, 'receive-token')).toHaveValue(zeroAddress);
    await expect(ui(page, 'pay-token').locator('option')).toHaveCount(3);
    await expect(ui(page, 'balance-pay')).toHaveText('余额 ' + expectedNumber(before.community));
    await expect(ui(page, 'balance-receive')).toHaveText('余额 ' + expectedNumber(before.native));
    await ui(page, 'pay').fill('0.1234567890123456789');
    await expect(ui(page, 'review')).toBeDisabled();
    await ui(page, 'pay').fill(fmt(input));
    await expect(ui(page, 'receive')).toHaveValue(fmt(output));
    await expect(ui(page, 'limit')).toContainText(expectedNumber(lower(output)) + ' ETH');
    await ui(page, 'limit').getByRole('button').click();
    const full = page.getByRole('dialog', { name: '完整数值' });
    await expect(full.getByText(fmt(lower(output)), { exact: true })).toBeVisible();
    await full.getByRole('button', { name: '关闭' }).click();
    await slip(page, '1.25');
    await expect(ui(page, 'limit')).toContainText(expectedNumber(lower(output, 125n)) + ' ETH');
    await ui(page, 'review').click();
    await ui(page, 'cancel').click();
    await expect(ui(page, 'pay')).toHaveValue(fmt(input));
    expect(await client.getBlockNumber()).toBe(before.block);
    const first = await submitSwap(
      page,
      'swapExactTokensForETH',
      [lower(output, 125n), 'ETH'],
      [input, output + 1n, [token, weth]],
    );
    expect(first.args).toEqual([input, lower(output, 125n), [token, weth], actor, first.deadline]);
    await allowance('LOVE20Token', router, input, first.before.block);
    expect(first.event(pair, 'Swap')).toMatchObject({
      sender: address(router),
      to: address(router),
      ...(before.first === token
        ? { amount0In: input, amount1Out: output }
        : { amount1In: input, amount0Out: output }),
    });
    expect(first.after).toMatchObject({
      x: before.x + input,
      y: before.y - output,
      community: before.community - input,
      native: first.before.native + output - first.gas,
    });
    expect(await read('LOVE20Token', 'allowance', [actor, address(router)])).toBe(0n);
    await ui(page, 'flip').click();
    await expect(ui(page, 'pay-token')).toHaveValue(zeroAddress);
    await expect(ui(page, 'balance-pay')).toHaveText('余额 ' + expectedNumber(first.after.native));
    await ui(page, 'pay-25').click();
    await expect(ui(page, 'pay')).toHaveValue(fmt(first.after.native / 4n));
    const receive = 3n * unit;
    const pay = exactOut(first.after.y, first.after.x, receive);
    const maximum = (pay * 10050n + 9999n) / 10000n;
    await ui(page, 'receive').fill(fmt(first.after.x));
    await expect(ui(page, 'review')).toBeDisabled();
    await ui(page, 'receive').fill(fmt(receive));
    await expect(ui(page, 'pay')).toHaveValue(fmt(pay));
    const second = await submitSwap(
      page,
      'swapETHForExactTokens',
      [maximum, 'ETH'],
      [receive, [weth, token]],
      pay - 1n,
    );
    expect(second.tx.value).toBe(maximum);
    expect(second.args).toEqual([receive, [weth, token], actor, second.deadline]);
    expect(second.event(pair, 'Swap')).toMatchObject({ sender: address(router), to: actor });
    expect(second.after).toMatchObject({
      x: first.after.x - receive,
      y: first.after.y + pay,
      community: first.after.community + receive,
      native: first.after.native - pay - second.gas,
    });
  });
});

async function wrap(page: Page, amount: bigint) {
  await ui(page, 'pay-token').selectOption(weth);
  await expect(ui(page, 'pay-token')).toHaveValue(weth);
  await ui(page, 'flip').click();
  await expect(ui(page, 'pay-token')).toHaveValue(zeroAddress);
  await expect(page.getByTestId('slippage-open')).toHaveCount(0);
  await ui(page, 'pay').fill(fmt(amount));
  await expect(ui(page, 'receive')).toHaveValue(fmt(amount));
  const deposit = await submit(page, 'WETH9', 'deposit');
  expect(deposit.args).toEqual([]);
  expect(deposit.tx.value).toBe(amount);
  expect(deposit.event('WETH9', 'Deposit')).toEqual({ dst: actor, wad: amount });
  expect(deposit.after).toMatchObject({
    native: deposit.before.native - amount - deposit.gas,
    wrapped: deposit.before.wrapped + amount,
    x: deposit.before.x,
    y: deposit.before.y,
  });
  return deposit.after;
}

test('封装及解封 1:1，TestWETH 直接池按固定输出核对授权上限', async ({ page }) => {
  await scenario(page, 'swap', async () => {
    const wrapped = await wrap(page, unit);
    await ui(page, 'flip').click();
    await expect(ui(page, 'pay-token')).toHaveValue(weth);
    const amount = unit / 4n;
    await ui(page, 'receive').fill(fmt(amount));
    await expect(ui(page, 'pay')).toHaveValue(fmt(amount));
    const unwrap = await submit(page, 'WETH9', 'withdraw');
    expect(unwrap.args).toEqual([amount]);
    expect(unwrap.tx.value).toBe(0n);
    expect(unwrap.event('WETH9', 'Withdrawal')).toEqual({ src: actor, wad: amount });
    expect(unwrap.after).toMatchObject({
      native: wrapped.native + amount - unwrap.gas,
      wrapped: wrapped.wrapped - amount,
    });
    await ui(page, 'receive-token').selectOption(token);
    await expect(ui(page, 'receive-token')).toHaveValue(token);
    const output = 2n * unit;
    const input = exactOut(wrapped.y, wrapped.x, output);
    const max = (input * 10050n + 9999n) / 10000n;
    await ui(page, 'receive').fill(fmt(output));
    const swap = await submitSwap(
      page,
      'swapTokensForExactTokens',
      [max, 'TestWETH'],
      [output, input - 1n, [weth, token]],
    );
    await allowance('WETH9', router, max, swap.before.block);
    expect(swap.args).toEqual([output, max, [weth, token], actor, swap.deadline]);
    expect(swap.event(pair, 'Swap')).toMatchObject({ to: actor });
    expect(swap.after).toMatchObject({
      x: wrapped.x - output,
      y: wrapped.y + input,
      wrapped: unwrap.after.wrapped - input,
      community: wrapped.community + output,
    });
    expect(await read('WETH9', 'allowance', [actor, address(router)])).toBe(max - input);
    // A remaining allowance is cleared before the router receives a larger one.
    await page.goto('/#/pools?token=' + weth);
    await expect(ui(page, 'paired')).toHaveValue(weth);
    const deposit = 10n * unit;
    const other = (deposit * swap.after.y) / swap.after.x;
    const minted = min(
      (deposit * swap.after.supply) / swap.after.x,
      (other * swap.after.supply) / swap.after.y,
    );
    await ui(page, 'left').fill(fmt(deposit));
    await expect(ui(page, 'right')).toHaveValue(fmt(other));
    await expect(ui(page, 'minted')).toContainText(expectedNumber(minted) + ' LP');
    const add = await submit(
      page,
      router,
      'addLiquidity',
      [lower(deposit), 'TestLOVE20'],
      [lower(other), 'TestWETH'],
    );
    expect(add.args).toEqual([
      token,
      weth,
      deposit,
      other,
      lower(deposit),
      lower(other),
      actor,
      add.deadline,
    ]);
    await allowance('LOVE20Token', router, deposit, add.before.block - 2n);
    await allowance('WETH9', router, 0n, add.before.block - 1n);
    await allowance('WETH9', router, other, add.before.block);
    expect(add.event(pair, 'Mint')).toMatchObject(pairAmounts(swap.after, deposit, other));
    expect(add.after).toMatchObject({
      community: swap.after.community - deposit,
      wrapped: swap.after.wrapped - other,
      lp: swap.after.lp + minted,
      x: swap.after.x + deposit,
      y: swap.after.y + other,
    });
    await checkPosition(page, add.after);
  });
});

async function checkPosition(page: Page, s: State) {
  await expect(ui(page, 'reserves')).toContainText(expectedNumber(s.x) + ' TestLOVE20');
  await expect(ui(page, 'reserves')).toContainText(expectedNumber(s.y) + ' TestWETH');
  await expect(ui(page, 'position')).toContainText(expectedNumber(s.lp) + ' LP');
  await expect(ui(page, 'underlying')).toContainText(
    expectedNumber((s.lp * s.x) / s.supply) + ' TestLOVE20',
  );
  await expect(ui(page, 'underlying')).toContainText(
    expectedNumber((s.lp * s.y) / s.supply) + ' TestWETH',
  );
  await width(page);
}

test('普通模式储备比例组池，检查 LP、双币折算和原生币撤出', async ({ page }) => {
  await scenario(page, 'pools?lp=' + address(pair), async () => {
    // Restoring Anvil snapshots may prune older state. Observe a full window in this snapshot.
    await rpc('anvil_mine', '0x1e', '0x1');
    await page.reload();
    const before = await state();
    await checkPosition(page, before);
    await expect(ui(page, 'paired')).toHaveValue(weth);
    await ui(page, 'paired').selectOption(zeroAddress);
    await expect(ui(page, 'paired')).toHaveValue(zeroAddress);
    await expect(ui(page, 'prices')).toContainText('1 TestLOVE20 ≈ 0.0005 TestWETH');
    await expect(ui(page, 'prices')).toContainText('1 TestWETH ≈ 2,000 TestLOVE20');
    // The pair stores floor(2^112 / 2000), just below the exact spot ratio.
    await expect(ui(page, 'average')).toContainText('0.000499999 TestWETH');
    const native = unit / 10n;
    const community = (native * before.x) / before.y;
    const minted = min((community * before.supply) / before.x, (native * before.supply) / before.y);
    await ui(page, 'left').fill(fmt(community));
    await expect(ui(page, 'right')).toHaveValue(fmt(native));
    await ui(page, 'right').fill(fmt(native));
    await expect(ui(page, 'left')).toHaveValue(fmt(community));
    await expect(ui(page, 'minted')).toContainText(expectedNumber(minted) + ' LP');
    const add = await submit(
      page,
      router,
      'addLiquidityETH',
      [lower(community), 'TestLOVE20'],
      [lower(native), 'ETH'],
    );
    expect(add.tx.value).toBe(native);
    expect(add.args).toEqual([
      token,
      community,
      lower(community),
      lower(native),
      actor,
      add.deadline,
    ]);
    await allowance('LOVE20Token', router, community, add.before.block);
    expect(add.event(pair, 'Mint')).toMatchObject({
      sender: address(router),
      ...pairAmounts(before, community, native),
    });
    expect(add.after).toMatchObject({
      x: before.x + community,
      y: before.y + native,
      lp: before.lp + minted,
      supply: before.supply + minted,
      community: before.community - community,
      native: add.before.native - native - add.gas,
    });
    await checkPosition(page, add.after);
    await ui(page, 'position').getByRole('button').click();
    const full = page.getByRole('dialog', { name: '完整数值' });
    await expect(full.getByText(fmt(add.after.lp), { exact: true })).toBeVisible();
    await full.getByRole('button', { name: '关闭' }).click();
    await ui(page, 'remove').click();
    await ui(page, 'lp-50').click();
    const burn = add.after.lp / 2n;
    const x = (burn * add.after.x) / add.after.supply;
    const y = (burn * add.after.y) / add.after.supply;
    await expect(ui(page, 'lp')).toHaveValue(fmt(burn));
    await slip(page, '0');
    await expect(ui(page, 'receive-amounts')).toContainText(expectedNumber(x) + ' TestLOVE20');
    await expect(ui(page, 'receive-amounts')).toContainText(expectedNumber(y) + ' ETH');
    const remove = await submit(page, router, 'removeLiquidityETH', [x, 'TestLOVE20'], [y, 'ETH']);
    await allowance(pair, router, burn, remove.before.block);
    expect(remove.args).toEqual([token, burn, x, y, actor, remove.deadline]);
    expect(remove.event(pair, 'Burn')).toMatchObject({
      sender: address(router),
      to: address(router),
      ...pairAmounts(before, x, y),
    });
    expect(remove.after).toMatchObject({
      x: add.after.x - x,
      y: add.after.y - y,
      lp: add.after.lp - burn,
      supply: add.after.supply - burn,
      community: add.after.community + x,
      native: remove.before.native + y - remove.gas,
    });
    await checkPosition(page, remove.after);
    await ui(page, 'lp').fill(fmt(remove.after.lp));
    await ui(page, 'payout').selectOption(weth);
    const finalX = (remove.after.lp * remove.after.x) / remove.after.supply;
    const finalY = (remove.after.lp * remove.after.y) / remove.after.supply;
    const final = await submit(
      page,
      router,
      'removeLiquidity',
      [finalX, 'TestLOVE20'],
      [finalY, 'TestWETH'],
    );
    expect(final.args).toEqual([
      token,
      weth,
      remove.after.lp,
      finalX,
      finalY,
      actor,
      final.deadline,
    ]);
    expect(final.event(pair, 'Burn')).toMatchObject({
      to: actor,
      ...pairAmounts(remove.after, finalX, finalY),
    });
    expect(final.after).toMatchObject({
      lp: 0n,
      community: remove.after.community + finalX,
      wrapped: remove.after.wrapped + finalY,
    });
    await checkPosition(page, final.after);
    await rejected(hub, 'quoteLp', [token, weth, 0n, 0n], 'ZeroDesiredAmounts', []);
  });
});

function sqrt(n: bigint) {
  let low = 0n;
  let high = n + 1n;
  while (high - low > 1n) {
    const mid = (low + high) / 2n;
    if (mid * mid <= n) low = mid;
    else high = mid;
  }
  return low;
}

// Independently solve the one-sided balance equation, then round each deposited side as the router does.
function oneSided(pool: State, value: bigint, native: boolean) {
  const [input, output] = native ? [pool.y, pool.x] : [pool.x, pool.y];
  const swap =
    (sqrt((input * 1997n) ** 2n + 4n * 997n * 1000n * input * value) - input * 1997n) / (2n * 997n);
  const out = exactIn(input, output, swap);
  const x = native ? pool.x - out : pool.x + swap;
  const y = native ? pool.y + swap : pool.y - out;
  const preparedA = native ? out : value - swap;
  const preparedB = native ? value - swap : out;
  const ideal = (preparedA * y) / x;
  const a = ideal <= preparedB ? preparedA : (preparedB * x) / y;
  const b = min(ideal, preparedB);
  const minted = min((a * pool.supply) / x, (b * pool.supply) / y);
  return { x, y, swap, out, preparedA, preparedB, a, b, minted };
}

test('智能组池只投入社区币或 ETH，逐步核对 Hub 自动兑换、退回量及最低 LP', async ({ page }) => {
  await scenario(page, 'pools?pair=' + address(pair), async () => {
    expect(
      (await read(hub, 'SWAP_FEE_FOR_LP_RATIO')) + (await read(hub, 'SWAP_FEE_FOR_PROTOCOL_RATIO')),
    ).toBe((unit * 3n) / 1000n);
    for (const native of [false, true]) {
      const before = await state();
      const value = native ? unit / 50n : 20n * unit;
      const q = oneSided(before, value, native);
      const method = native ? 'addLiquidityWithNative' : 'addLiquidityWithToken';
      if (native) await ui(page, 'paired').selectOption(zeroAddress);
      await expect(ui(page, 'paired')).toHaveValue(native ? zeroAddress : weth);
      await ui(page, 'smart').check();
      await ui(page, 'left').fill('20');
      if (native) {
        await expect(ui(page, 'review')).toBeDisabled();
        await expect(page.getByRole('alert')).toContainText('使用 ETH 时必须投入正数');
        const deadline = (await client.getBlock()).timestamp + 1200n;
        await rejected(
          hub,
          method,
          [
            {
              tokenAddress: token,
              amountTokenDesired: 20n * unit,
              minLiquidity: 0n,
              to: actor,
              deadline,
            },
          ],
          'ZeroNativeTokenAmount',
          [],
        );
        await ui(page, 'left').clear();
        await ui(page, 'right').fill(fmt(value));
      }
      await expect(ui(page, 'auto-swap')).toContainText(
        expectedNumber(q.swap) + (native ? ' TestWETH' : ' TestLOVE20'),
      );
      await expect(ui(page, 'auto-swap')).toContainText(
        expectedNumber(q.out) + (native ? ' TestLOVE20' : ' TestWETH'),
      );
      await expect(ui(page, 'balanced')).toContainText(expectedNumber(q.a) + ' TestLOVE20');
      await expect(ui(page, 'balanced')).toContainText(expectedNumber(q.b) + ' TestWETH');
      await expect(ui(page, 'minted')).toContainText(expectedNumber(q.minted) + ' LP');
      await expect(ui(page, 'limit')).toContainText(expectedNumber(lower(q.minted)) + ' LP');
      await slip(page, '0.37');
      const minimum = lower(q.minted, 37n);
      const result = await submit(page, hub, method, [minimum, 'LP']);
      expect(result.tx.value).toBe(native ? value : 0n);
      expect(result.args[0]).toEqual({
        ...(native
          ? { tokenAddress: token, amountTokenDesired: 0n }
          : { tokenA: token, tokenB: weth, amountADesired: value, amountBDesired: 0n }),
        to: actor,
        deadline: result.deadline,
        minLiquidity: minimum,
      });
      if (!native) await allowance('LOVE20Token', hub, value, result.before.block);
      const refundA = q.preparedA - q.a;
      const refundB = q.preparedB - q.b;
      expect(
        result.event(hub, native ? 'HubLiquidityAddedWithNative' : 'HubLiquidityAddedWithToken'),
      ).toEqual({
        pairAddress: address(pair),
        to: actor,
        caller: actor,
        preparedAmountA: q.preparedA,
        preparedAmountB: q.preparedB,
        remainingAmountA: refundA,
        remainingAmountB: refundB,
        liquidity: q.minted,
      });
      expect(result.event(pair, 'Swap')).toMatchObject({
        sender: address(router),
        to: address(hub),
      });
      expect(result.event(pair, 'Mint')).toMatchObject(pairAmounts(before, q.a, q.b));
      expect(result.after).toMatchObject({
        x: q.x + q.a,
        y: q.y + q.b,
        lp: before.lp + q.minted,
        supply: before.supply + q.minted,
        community: before.community - (native ? 0n : value) + refundA,
        wrapped: before.wrapped + (native ? 0n : refundB),
        native: result.before.native - result.gas - (native ? value - refundB : 0n),
      });
      await checkPosition(page, result.after);
    }
  });
});

test('发射子币后直接池缺失，首次注入锁定 1,000 个 LP 最小单位', async ({ page }) => {
  test.setTimeout(210000);
  await scenario(page, 'launch', async () => {
    const fixture = await earnLaunchRight();
    await test.info().attach('launch-credit.json', {
      body: JSON.stringify(fixture, (_, v) => (typeof v === 'bigint' ? String(v) : v)),
      contentType: 'application/json',
    });
    await page.reload();
    await page.getByTestId('identity-switch').click();
    await page.getByTestId('identity-governor').click();
    await page.getByTestId('launch-symbol').fill('WAVE20');
    await page.getByTestId('launch-recipient').fill(actor);
    await expect(page.getByTestId('launch-review')).toBeEnabled();
    await page.getByTestId('launch-review').click();
    await page.getByTestId('launch-send').click();
    await expect(page.getByText('已发射 · TestWAVE20')).toBeVisible();
    const child = await read<Address>('Launch', 'tokenAddressBySymbol', ['TestWAVE20']);
    expect(await read('LOVE20Token', 'balanceOf', [actor], undefined, child)).toBe(
      await read('Launch', 'LAUNCH_AMOUNT'),
    );
    await page.getByRole('button', { name: '切换到新社区' }).click();
    await expect(page.getByTestId('community-switch')).toHaveText('TestWAVE20');
    await page.getByTestId('identity-switch').click();
    await page.getByTestId('identity-member').click();
    await page.goto('/#/swap?token=' + token);
    // Launch creates an empty parent pair. There is no child/native pair yet.
    const empty = await read<Address>(factory, 'getPair', [child, token]);
    expect(empty).not.toBe(zeroAddress);
    expect(await read(pair, 'totalSupply', [], undefined, empty)).toBe(0n);
    await expect(page.getByText('TestWAVE20 / TestLOVE20 · 储备不足，暂时无法报价')).toBeVisible();
    await expect(ui(page, 'review')).toHaveCount(0);
    expect(await read(factory, 'getPair', [child, weth])).toBe(zeroAddress);
    await ui(page, 'receive-token').selectOption(zeroAddress);
    await expect(page.getByText('TestWAVE20 / ETH · 没有可用的直接交易池')).toBeVisible();
    await expect(ui(page, 'review')).toHaveCount(0);
    await page.getByRole('link', { name: '流动性池' }).click();
    await expect(ui(page, 'paired')).toHaveValue(zeroAddress);
    await ui(page, 'smart').check();
    await ui(page, 'left').fill('5');
    await expect(ui(page, 'review')).toBeDisabled();
    await rejected(hub, 'quoteLpWithNative', [child, 5n * unit, 0n], 'PairWithoutLiquidity', [
      child,
      weth,
    ]);
    await ui(page, 'right').fill('2');
    const supply = sqrt(10n * unit * unit);
    const minted = supply - 1000n;
    await expect(ui(page, 'minted')).toContainText(expectedNumber(minted) + ' LP');
    const result = await submit(page, hub, 'addLiquidityWithNative', [lower(minted), 'LP']);
    const created = await read<Address>(factory, 'getPair', [child, weth]);
    expect(created).not.toBe(zeroAddress);
    const ordered = BigInt(child) < BigInt(weth) ? [child, weth] : [weth, child];
    expect(result.event(factory, 'PairCreated')).toEqual([
      ...ordered,
      created,
      await read(factory, 'allPairsLength'),
    ]);
    expect(result.event(hub, 'HubLiquidityAddedWithNative')).toMatchObject({
      pairAddress: created,
      caller: actor,
      to: actor,
      liquidity: minted,
    });
    expect(result.args[0]).toEqual({
      tokenAddress: child,
      amountTokenDesired: 5n * unit,
      to: actor,
      minLiquidity: lower(minted),
      deadline: result.deadline,
    });
    expect(result.tx.value).toBe(2n * unit);
    expect(await read(pair, 'totalSupply', [], undefined, created)).toBe(supply);
    expect(await read(pair, 'balanceOf', [zeroAddress], undefined, created)).toBe(1000n);
    expect(await read(pair, 'balanceOf', [actor], undefined, created)).toBe(minted);
    await expect(ui(page, 'position')).toContainText('3.16227 LP');
    await expect(ui(page, 'underlying')).toContainText('4.99999 TestWAVE20');
    await expect(ui(page, 'underlying')).toContainText('1.99999 TestWETH');
    await expect(ui(page, 'average')).toContainText('观测数据不足');
  });
});

test('中英文五主题在 320 像素宽度核对原生支付及原生收款的边界', async ({ page }) => {
  await scenario(page, 'swap', async () => {
    const initial = await state();
    const value = unit / 100n;
    const output = exactIn(initial.y, initial.x, value);
    for (const lang of ['zh', 'en']) {
      for (const skin of ['dark', 'sun', 'sea', 'jade', 'iris']) {
        await page.goto('/#/appearance');
        await page.getByTestId('language-' + lang).click();
        await page.getByTestId('theme-' + skin).click();
        await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
        await page.goto('/#/pools?token=' + weth);
        await checkPosition(page, initial);
        await expect(ui(page, 'add')).toHaveText(lang === 'en' ? 'Add liquidity' : '添加流动性');
        await ui(page, 'smart').check();
        await ui(page, 'left').fill('1');
        await expect(ui(page, 'minted')).toBeVisible();
        await width(page);
        await page.goto('/#/swap');
        await ui(page, 'flip').click();
        await expect(ui(page, 'pay-token')).toHaveValue(zeroAddress);
        await ui(page, 'pay').fill(fmt(value));
        await expect(ui(page, 'limit')).toContainText(
          expectedNumber(lower(output)) + ' TestLOVE20',
        );
        await width(page);
      }
    }
    await slip(page, '99.99');
    await expect(ui(page, 'limit')).toContainText(
      expectedNumber(lower(output, 9999n)) + ' TestLOVE20',
    );
    await slip(page, '0.1');
    const buy = await submitSwap(
      page,
      'swapExactETHForTokens',
      [lower(output, 10n), 'TestLOVE20'],
      [output + 1n, [weth, token]],
      value,
    );
    expect(buy.tx.value).toBe(value);
    expect(buy.args).toEqual([lower(output, 10n), [weth, token], actor, buy.deadline]);
    expect(buy.event(pair, 'Swap')).toMatchObject({ to: actor });
    expect(buy.after).toMatchObject({
      x: initial.x - output,
      y: initial.y + value,
      community: initial.community + output,
      native: initial.native - value - buy.gas,
    });
    await ui(page, 'flip').click();
    await expect(ui(page, 'receive-token')).toHaveValue(zeroAddress);
    const receive = value / 2n;
    const pay = exactOut(buy.after.x, buy.after.y, receive);
    const maximum = (pay * 10050n + 9999n) / 10000n;
    await ui(page, 'receive').fill(fmt(receive));
    const sell = await submitSwap(
      page,
      'swapTokensForExactETH',
      [maximum, 'TestLOVE20'],
      [receive, pay - 1n, [token, weth]],
    );
    expect(sell.args).toEqual([receive, maximum, [token, weth], actor, sell.deadline]);
    await allowance('LOVE20Token', router, maximum, sell.before.block);
    expect(sell.event(pair, 'Swap')).toMatchObject({ to: address(router) });
    expect(sell.after).toMatchObject({
      x: buy.after.x + pay,
      y: buy.after.y - receive,
      community: buy.after.community - pay,
      native: sell.before.native + receive - sell.gas,
    });
    expect(await read('LOVE20Token', 'allowance', [actor, address(router)])).toBe(maximum - pay);
  });
});

test('钱包在授权后拒签，保留输入并复用授权完成兑换', async ({ page }) => {
  await page.addInitScript(
    ({ actor, token, router, endpoint }) => {
      let reject = true;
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
            if (method === 'eth_chainId') return '0x7a69';
            if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [actor];
            if (method === 'eth_sendTransaction') {
              const tx = params?.[0];
              if (
                !tx ||
                tx.from.toLowerCase() !== actor.toLowerCase() ||
                ![token, router].some((a) => a.toLowerCase() === tx.to.toLowerCase())
              )
                throw Error('Unexpected transaction');
              if (tx.to.toLowerCase() === router.toLowerCase() && reject) {
                reject = false;
                throw Object.assign(Error('Declined'), { code: 4001 });
              }
            } else if (method !== 'eth_getBlockByNumber') throw Error('Unexpected request');
            const response = await fetch(endpoint, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
            });
            const result = await response.json();
            if (result.error) throw Error(result.error.message);
            return result.result;
          },
        },
      });
    },
    { actor, token, router: address(router), endpoint: endpoint.href },
  );
  await scenario(page, 'swap?token=' + weth, async () => {
    await page.getByTestId('identity-switch').click();
    await page.getByRole('button', { name: '连接钱包', exact: true }).click();
    await page.getByRole('button', { name: /^#2 · / }).click();
    const before = await state();
    const value = 7n * unit;
    const output = exactIn(before.x, before.y, value);
    await ui(page, 'pay').fill(fmt(value));
    await expect(ui(page, 'limit')).toContainText(expectedNumber(lower(output)) + ' TestWETH');
    await ui(page, 'review').click();
    await ui(page, 'confirm').click();
    await expect(page.getByRole('alert')).toContainText('已取消签名');
    await expect(ui(page, 'pay')).toHaveValue(fmt(value));
    await expect(ui(page, 'receive')).toHaveValue(fmt(output));
    await allowance('LOVE20Token', router, value, before.block + 1n);
    expect((await state()).community).toBe(before.community);
    const result = await submitSwap(
      page,
      'swapExactTokensForTokens',
      [lower(output), 'TestWETH'],
      [value, output + 1n, [token, weth]],
    );
    expect(result.after.block).toBe(before.block + 2n);
    expect(result.args).toEqual([value, lower(output), [token, weth], actor, result.deadline]);
    expect(result.event(pair, 'Swap')).toMatchObject({ to: actor, sender: address(router) });
    expect(result.after).toMatchObject({
      community: before.community - value,
      wrapped: before.wrapped + output,
      x: before.x + value,
      y: before.y - output,
    });
  });
});
