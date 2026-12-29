import { readFileSync } from 'node:fs';
import { expect, recordedFetch, test } from './evidence';
import {
  createPublicClient,
  decodeFunctionData,
  erc20Abi,
  getAddress,
  http,
  parseUnits,
} from 'viem';
import { partnerPayout } from './chain';
import { endpoint } from './endpoint';
import { abi, address, token } from './launchFixture';

const { round, roles }: typeof __SCENARIOS__ = JSON.parse(
  readFileSync(new URL('../networks/dev/scenarios.json', import.meta.url), 'utf8'),
);
const partner = roles.find((role) => role.memberId === '4')!;
const member = roles.find((role) => role.memberId === '2')!;

test('钱包拒签后仍可铸造，切换账户或网络清除身份，社区按完整符号查找', async ({ page }) => {
  const client = createPublicClient({
    transport: http(endpoint.href, { fetchFn: recordedFetch }),
    cacheTime: 0,
  });
  const service = { address: address('GroupServiceExecutor'), abi: abi('GroupServiceExecutor') };
  const key = [token, BigInt(round), 3n, 1n, 1n, 4n];
  const initial = await client.getBlockNumber();
  const reward = await partnerPayout(BigInt(round), 3n, initial);
  const display = '163,174.010947850563046741';
  expect(reward).toBe(parseUnits(display.replaceAll(',', ''), 18));
  async function state(blockNumber: bigint) {
    const [payment, balance, nonce, events] = await Promise.all([
      client.readContract({
        ...service,
        functionName: 'partnerRewardBySourceActionIdByGroupId',
        args: key,
        blockNumber,
      }),
      client.readContract({
        address: token,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [partner.address],
        blockNumber,
      }),
      client.getTransactionCount({ address: partner.address, blockNumber }),
      client.getContractEvents({
        ...service,
        eventName: 'PartnerPaid',
        fromBlock: initial,
        toBlock: blockNumber,
        strict: true,
      }),
    ]);
    return { payment, balance, nonce, events };
  }
  const before = await state(initial);
  expect(before.payment).toEqual([reward, false]);
  const blocked: string[] = [];
  const reads = new Set([
    'eth_call',
    'anvil_getIntervalMining',
    'eth_getBalance',
    'eth_getCode',
    'eth_getBlockByNumber',
    'eth_getLogs',
    'eth_blockNumber',
    'eth_chainId',
  ]);
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'POST' && url.href === endpoint.href) {
      const data = request.postDataJSON();
      const calls = Array.isArray(data) ? data : [data];
      if (calls.every(({ method }) => reads.has(method))) return route.continue();
    } else if (['GET', 'OPTIONS'].includes(request.method()) && url.port !== '8545') {
      return route.continue();
    }
    blocked.push(url.origin);
    await route.abort();
  });
  await page.addInitScript(
    ({ account, rpc }) => {
      type Listener = (value: string | string[]) => void;
      const listeners = new Map<string, Set<Listener>>();
      let accounts = [account];
      let chainId = '0x7a69';
      const ethereum = {
        async request({ method, params }: { method: string; params?: unknown[] }) {
          if (method === 'eth_requestAccounts' || method === 'eth_accounts') return accounts;
          if (method === 'eth_chainId') return chainId;
          if (method === 'eth_getBlockByNumber') {
            const response = await fetch(rpc, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
            });
            return (await response.json()).result;
          }
          if (method === 'eth_sendTransaction') {
            sessionStorage.setItem(
              'rejectedRequest',
              JSON.stringify({ method, params, code: 4001 }),
            );
            throw Object.assign(Error('User rejected request'), { code: 4001 });
          }
          throw Error('Unexpected wallet request: ' + method);
        },
        on(event: string, listener: Listener) {
          if (!listeners.has(event)) listeners.set(event, new Set());
          listeners.get(event)!.add(listener);
        },
        removeListener(event: string, listener: Listener) {
          listeners.get(event)?.delete(listener);
        },
        emit(event: string, value: string | string[]) {
          if (Array.isArray(value)) accounts = value;
          else chainId = value;
          for (const listener of listeners.get(event) ?? []) listener(value);
        },
      };
      Object.assign(window, { ethereum });
    },
    { account: String(partner.address), rpc: endpoint.href },
  );

  const ui = (id: string) => page.getByTestId(id);
  const identity = ui('identity-switch');
  async function connect(role: typeof partner) {
    await identity.click();
    await page.getByRole('button', { name: '连接钱包', exact: true }).click();
    await page.getByRole('button', { name: '#' + role.memberId + ' · ' + role.name }).click();
    await expect(identity).toContainText(role.name + '#' + role.memberId);
  }
  async function change(event: string, value: string | string[]) {
    await page.evaluate(
      ({ event, value }) => {
        const wallet = window.ethereum as typeof window.ethereum & {
          emit(event: string, value: string | string[]): void;
        };
        wallet.emit(event, value);
      },
      { event, value },
    );
    await expect(identity).toHaveText('');
    await expect(page.getByText('连接钱包后选择一个成员 NFT。')).toBeVisible();
  }

  await page.goto('/#/partner?round=' + round, { waitUntil: 'domcontentloaded' });
  await expect(ui('community-switch')).toHaveText('TestLOVE20');
  await connect(partner);
  const row = ui('partner-service-' + token.toLowerCase() + '-3');
  await expect(row).toContainText(display + ' TestLOVE20');
  await expect(row).toContainText('可铸造');
  await row.click();
  await expect(ui('partner-proof-match')).toHaveText('复算结果与链上一致');
  await expect(ui('partner-proof-amount')).toHaveText(display + ' TestLOVE20');
  await row.click();
  const mint = ui('partner-mint-3');
  await mint.click();
  await expect(ui('partner-error')).toHaveText('已取消签名。');
  const rejected = await page.evaluate(() => sessionStorage.getItem('rejectedRequest'));
  const request = JSON.parse(rejected!);
  expect(request).toMatchObject({ method: 'eth_sendTransaction', code: 4001 });
  expect(request.params).toHaveLength(1);
  const [transaction] = request.params;
  expect(getAddress(transaction.from)).toBe(getAddress(partner.address));
  expect(getAddress(transaction.to)).toBe(service.address);
  expect(BigInt(transaction.value ?? '0')).toBe(0n);
  expect(decodeFunctionData({ abi: service.abi, data: transaction.data })).toEqual({
    functionName: 'mintPartnerRewardBySourceActionIdByGroupId',
    args: key,
  });
  await test
    .info()
    .attach('wallet-rejection.json', { contentType: 'application/json', body: rejected! });
  await ui('partner-close').click();
  await expect(row).toContainText('可铸造');
  await expect(row).toContainText(display + ' TestLOVE20');
  await expect(mint).toBeEnabled();
  const head = await client.getBlockNumber();
  expect(await state(head)).toEqual(before);
  expect(head).toBe(initial);
  await change('accountsChanged', [member.address]);
  await connect(member);
  await change('chainChanged', '0x38');

  await ui('community-switch').click();
  await ui('community-search').click();
  const symbol = ui('community-symbol');
  await symbol.fill('WETH');
  await symbol.press('Enter');
  await expect(ui('community-sheet').getByRole('alert')).toHaveText('未找到该社区');
  await symbol.fill('TestLOVE20');
  await ui('community-enter').click();
  await expect(ui('community-sheet')).toHaveCount(0);
  await expect(ui('community-switch')).toHaveText('TestLOVE20');
  expect(blocked).toEqual([]);
});
