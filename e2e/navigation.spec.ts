import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { createPublicClient, getAddress, http, parseAbi } from 'viem';
import { endpoint } from './endpoint';

const { round } = JSON.parse(
  readFileSync(new URL('../networks/dev/scenarios.json', import.meta.url), 'utf8'),
);
const { contracts } = JSON.parse(
  readFileSync(new URL('../networks/dev/manifest.json', import.meta.url), 'utf8'),
);

test('320 像素下切换六个身份、查看链上记录并保存外观偏好', async ({ page }) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(10_000);
  await page.setViewportSize({ width: 320, height: 720 });

  const client = createPublicClient({
    transport: http(endpoint.href, { retryCount: 0, timeout: 4000 }),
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

  // A mismatched deployment or a write attempt should fail this read-only regression.
  const blocked: string[] = [];
  const reads = new Set([
    'eth_call',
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
  // The card truncates 204664.524972585047357735 to six fractional digits.
  await expect(pending).toContainText('204,664.524972 TestLOVE20');
  await expect(pending).toHaveAttribute('href', '#/partner?round=' + round);
  await checkWidth();
  await pending.click();
  await expect(control('partner-round')).toHaveText('第 ' + round + ' 轮');
  await expect(control('partner-mint-3')).toBeVisible();
  await expect(control('partner-mint-4')).toBeVisible();
  await checkWidth();

  await control('nav-mine').click();
  await select('provider', 3);
  await expect(pending).toContainText('20,745.257012 TestLOVE20');
  await select('member', 2);
  for (const [title, amount] of [
    ['社群内容共创', '100'],
    ['新成员答疑', '80'],
  ]) {
    const row = proposal(title);
    await row.getByRole('button', { name: new RegExp(title) }).click();
    await expect(row.locator('.ov-info').filter({ hasText: '我的参与量' })).toContainText(
      amount + ' TestLOVE20',
    );
    await checkWidth();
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
  await page.getByRole('button', { name: /Testdev-member-0.*#1/ }).click();
  await expect(page.locator('.ov-message')).toHaveCount(3);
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
  await expect(page.getByRole('button', { name: 'Select identity' })).toBeVisible();
  await control('nav-actions').click();
  const action = proposal('社群内容共创');
  await action.getByRole('button', { name: /社群内容共创/ }).click();
  await expect(action).toContainText('撰写和校对社群指南，提交本轮贡献记录。');
  await expect(action).toContainText('40 votes');
  await expect(action).not.toContainText('My position');
  await checkWidth();
  expect(blocked).toEqual([]);
});
