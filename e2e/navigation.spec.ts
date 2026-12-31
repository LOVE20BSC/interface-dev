import { readFileSync } from 'node:fs';
import { recordedFetch, expect, test } from './evidence';
import {
  createPublicClient,
  formatUnits,
  getAddress,
  http,
  parseAbi,
  toHex,
  toFunctionSelector,
} from 'viem';
import { partnerPayout, events } from './chain';
import { endpoint } from './endpoint';
import { expectedNumber } from './numbers';

const { round } = JSON.parse(
  readFileSync(new URL('../networks/dev/scenarios.json', import.meta.url), 'utf8'),
);
const { contracts } = JSON.parse(
  readFileSync(new URL('../networks/dev/manifest.json', import.meta.url), 'utf8'),
);

test('新区块刷新时保留铸造表单焦点和报价', async ({ page }) => {
  const client = createPublicClient({ transport: http(endpoint.href, { fetchFn: recordedFetch }) });
  const head = await client.getBlockNumber();
  const name = '刷新验证';
  const cost = await client.readContract({
    address: getAddress(contracts.MemberNFT.address),
    abi: parseAbi(['function calculateMintCost(string) view returns (uint256)']),
    functionName: 'calculateMintCost',
    args: [name],
    blockNumber: head,
  });
  // Replay consecutive blocks without mining on the test chain.
  let height = head - 1n;
  await page.route(endpoint.href, async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.continue();
    const body = request.postDataJSON();
    for (const call of [body].flat()) {
      if (call.method === 'eth_getBlockByNumber' && call.params[0] === 'latest')
        call.params[0] = toHex(height);
    }
    await route.continue({ postData: JSON.stringify(body) });
  });
  await page.goto('/#/nft?view=mint');
  const input = page.getByTestId('nft-name');
  const price = page.getByTestId('nft-cost');
  await input.fill(name);
  await expect(price).toContainText('TestLOVE20');
  const original = await price.elementHandle();
  const selector = toFunctionSelector('calculateMintCost(string)').slice(2);
  height = head;
  await page.waitForResponse((response) => {
    const request = response.request();
    return (
      request.url() === endpoint.href &&
      request.method() === 'POST' &&
      [request.postDataJSON()]
        .flat()
        .some(
          ({ method, params }) =>
            method === 'eth_call' && params[1] === toHex(head) && params[0].data.includes(selector),
        )
    );
  });
  await expect(input).toBeFocused();
  expect(await original.evaluate((node) => node.isConnected)).toBe(true);
  await expect(price).toHaveText(expectedNumber(cost) + ' TestLOVE20');
});

test('恢复旧标签时检查版本，保留输入和原始链接，手动重试后可切到新发布', async ({ page }) => {
  const client = createPublicClient({
    transport: http(endpoint.href, { fetchFn: recordedFetch }),
  });
  const supply = await client.readContract({
    address: getAddress(contracts.MemberNFT.address),
    abi: parseAbi(['function totalSupply() view returns (uint256)']),
    functionName: 'totalSupply',
  });
  // The build injects these two values. Supply them in Vite dev to model a deployment
  // between visits without rebuilding the application during this test.
  await page.addInitScript(() => {
    function release() {
      const id = sessionStorage.getItem('published') ?? 'first';
      const commit = (id === 'first' ? 'a' : 'b').repeat(40);
      return { id, commit, builtAt: '2026-12-30T11:00:00.000Z' };
    }
    Object.defineProperties(window, {
      __LOVE20_RELEASE__: { value: release() },
      __LOVE20_CHECK_RELEASE__: {
        value: async () => {
          if (sessionStorage.getItem('offline')) throw Error('offline');
          return release();
        },
      },
    });
  });
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('/?invite=keep#/nft?view=mint');
  const name = page.getByTestId('nft-name');
  await name.fill('待确认名称');
  await expect(page.getByTestId('nft-stats')).toContainText(String(supply));
  await page.evaluate(() => {
    sessionStorage.setItem('published', 'second');
    sessionStorage.setItem('offline', '1');
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  const notice = page.getByTestId('release-notice');
  await expect(notice).toContainText('版本检查失败', { timeout: 3500 });
  await page.evaluate(() => sessionStorage.removeItem('offline'));
  await notice.getByRole('button', { name: '重试' }).click();
  await expect(notice).toContainText('发现新版本');
  await expect(name).toHaveValue('待确认名称');
  expect(await page.locator('html').evaluate((el) => el.scrollWidth)).toBe(320);
  await page.getByTestId('nav-apps').click();
  await page.getByTestId('open-network').click();
  await expect(page.getByTestId('release-current')).toContainText('aaaaaaa');
  const url = page.url();
  await notice.getByRole('button', { name: '刷新更新' }).click();
  await expect(page.getByTestId('release-current')).toContainText('bbbbbbb');
  await expect(page).toHaveURL(url);
  await expect(notice).toHaveCount(0);
  await page.getByRole('button', { name: '检查更新' }).click();
  await expect(page.getByText('已是最新版本')).toBeVisible();
});

test('320 像素下切换六个身份、查看链上记录并保存外观偏好', async ({ page }) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(10_000);
  await page.setViewportSize({ width: 320, height: 720 });

  const client = createPublicClient({
    transport: http(endpoint.href, { fetchFn: recordedFetch, retryCount: 0, timeout: 4000 }),
  });
  const metadata = await client.request<{
    Parameters: [];
    ReturnType: { chainId: number; clientVersion: string; forkedNetwork: unknown };
  }>({ method: 'anvil_metadata', params: [] });
  expect(metadata.chainId).toBe(31337);
  expect(metadata.clientVersion).toMatch(/^anvil\//i);
  expect(metadata.forkedNetwork).toBeNull();
  const executor = await client.readContract({
    address: getAddress(contracts.GroupServiceExecutor.address),
    abi: parseAbi(['function GROUP_ACTION_EXECUTOR_ADDRESS() view returns (address)']),
    functionName: 'GROUP_ACTION_EXECUTOR_ADDRESS',
  });
  expect(executor).toBe(getAddress(contracts.GroupActionExecutor.address));

  const head = await client.getBlockNumber();
  const rewards = await Promise.all([3n, 4n].map((id) => partnerPayout(BigInt(round), id, head)));
  expect(rewards[0] + rewards[1]).toBe(204664524972585047357735n);
  const posted = await events(
    'GroupChat',
    'MessagePosted(uint256 indexed groupId,uint256 indexed messageId,uint256 indexed senderId,address sender,uint256 phase,uint256 quotedMessageId,bool hasQuote,bool mentionAll,uint256 mentionedSenderCount,string content)',
    0n,
    head,
  );
  expect(posted).toHaveLength(3);
  // A mismatched deployment or a write attempt should fail this read-only regression.
  const blocked: string[] = [];
  const reads = new Set([
    'eth_call',
    'anvil_getIntervalMining',
    'eth_getCode',
    'eth_getBalance',
    'eth_getBlockByNumber',
    'eth_getLogs',
    'eth_blockNumber',
    'eth_chainId',
  ]);
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'POST' && url.href === endpoint.href) {
      const body = request.postDataJSON();
      const calls = Array.isArray(body) ? body : [body];
      if (calls.every(({ method }) => reads.has(method))) return route.continue();
    } else if (request.method() !== 'POST' && url.port !== '8545') {
      return route.continue();
    }
    blocked.push(url.origin);
    await route.abort();
  });

  const control = (name: string) => page.getByTestId(name);
  const identity = control('identity-switch');
  const proposal = (title: string) => page.getByRole('article').filter({ hasText: title });
  async function select(role: string, id: number) {
    await identity.click();
    await control('identity-' + role).click();
    await expect(identity).toContainText('#' + id);
  }
  async function checkWidth() {
    const root = page.locator('html');
    expect(await root.evaluate((el) => [el.clientWidth, el.scrollWidth])).toEqual([320, 320]);
  }

  await page.goto('/#/mine', { waitUntil: 'domcontentloaded' });
  await select('partner', 4);
  const pending = control('pending-share');
  const task = control('pending-rewards');
  await expect(task.locator('strong')).toHaveText('204,664 TestLOVE20');
  await task.getByRole('button', { name: /完整数值/ }).click();
  const full = page.getByRole('dialog', { name: '完整数值' });
  const raw = formatUnits(rewards[0] + rewards[1], 18);
  await expect(full.locator('.full-number b')).toHaveText(raw);
  await checkWidth();
  // Substitute only the clipboard to avoid modifying the machine's clipboard in CI.
  await page.evaluate(() => {
    let text = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          text = value;
        },
        readText: async () => text,
      },
    });
  });
  await full.getByRole('button', { name: '复制数值' }).click();
  await expect(full.getByText('已复制')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(raw);
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }),
  );
  await full.getByRole('button', { name: '已复制' }).click();
  await expect(full.getByRole('alert')).toContainText('长按');
  await page.evaluate(() => Reflect.deleteProperty(navigator, 'clipboard'));
  await full.getByRole('button', { name: '关闭' }).click();
  await expect(page).toHaveURL(/#\/mine$/);
  await expect(pending).toContainText('204,664 TestLOVE20');
  await expect(pending).toHaveAttribute('href', '#/partner?round=' + round);
  await checkWidth();
  await pending.click();
  await expect(control('partner-round')).toHaveText('第 ' + round + ' 轮');
  await expect(control('partner-mint-3')).toBeVisible();
  await expect(control('partner-mint-4')).toBeVisible();
  await checkWidth();

  await control('nav-mine').click();
  await select('provider', 3);
  await expect(pending).toContainText('20,745 TestLOVE20');
  await select('member', 2);
  for (const [id, title, amount] of [
    ['1', '社群内容共创', '100'],
    ['2', '新成员答疑', '80'],
  ]) {
    const row = control('joined-action-' + id);
    await expect(row).toContainText(title);
    await row.click();
    await expect(control('action-total')).toContainText(amount + ' TestLOVE20');
    await checkWidth();
    await page.goBack();
  }
  await select('governor', 5);
  await control('nav-governance').click();
  const vote = proposal('社群内容共创');
  await expect(vote).toContainText('我投出的票 40');
  await vote.getByRole('button', { name: /社群内容共创/ }).click();
  await expect(vote.locator('.ov-info').filter({ hasText: '我支持的验证者' })).toContainText(
    'Testdev-verifier #6 · 40 票',
  );
  await checkWidth();

  await select('verifier', 6);
  await expect(vote).toContainText('尚未投票');
  await select('owner', 1);
  await control('nav-chats').click();
  await control('chat-room-1').first().click();
  await expect(page.locator('.chat-text')).toHaveCount(3);
  for (const event of posted) {
    const message = event.args as { messageId: bigint; content: string };
    await expect(control('chat-message-' + message.messageId)).toContainText(message.content);
  }
  for (const text of [
    '本轮一起整理社群指南，欢迎补充新成员常问的问题。',
    '我已整理行动参与流程，补充了体验额度的使用方法。',
    '我来校对额度说明，并核对本轮的资助记录。',
  ]) {
    await expect(page.getByText(text, { exact: true })).toBeVisible();
  }
  await checkWidth();

  await control('nav-apps').click();
  await control('open-appearance').click();
  await control('language-en').click();
  await control('theme-sea').click();
  await expect(control('theme-sea')).toHaveAttribute('aria-pressed', 'true');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Language & theme' })).toBeVisible();
  await expect(control('language-en')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('html')).toHaveAttribute('data-skin', 'sea');
  await expect(identity).toContainText('#1');
  await checkWidth();

  await identity.click();
  await page.getByRole('button', { name: 'Disconnect wallet' }).click();
  await control('nav-mine').click();
  await expect(
    page.getByRole('main').getByRole('button', { name: 'Connect wallet' }),
  ).toBeVisible();
  await control('nav-actions').click();
  const action = proposal('社群内容共创');
  await control('action-row-1').click();
  await expect(action).toContainText('撰写和校对社群指南，提交本轮贡献记录。');
  await expect(action).toContainText('40 votes');
  await expect(action).not.toContainText('My position');
  await checkWidth();
  expect(blocked).toEqual([]);
});
