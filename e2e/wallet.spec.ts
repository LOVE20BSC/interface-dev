import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from './evidence';
import { decodeFunctionData, erc20Abi, getAddress, parseUnits } from 'viem';
import { partnerPayout } from './chain';
import { endpoint } from './endpoint';
import { abi, address, client, token } from './launchFixture';

const { round, roles }: typeof __SCENARIOS__ = JSON.parse(
  readFileSync(new URL('../networks/dev/scenarios.json', import.meta.url), 'utf8'),
);
const partner = roles.find((role) => role.memberId === '4')!;
const member = roles.find((role) => role.memberId === '2')!;

type WalletMode = 'connected' | 'unknown' | 'cancel' | 'mismatch';
type WalletEvent = { method: string; params?: unknown[]; code?: number; hash?: string };
type TestWallet = { trace: WalletEvent[]; mismatch: boolean };

async function installWallet(page: Page, mode: WalletMode) {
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
    ({ account, rpc, mode }) => {
      type Listener = (value: string | string[]) => void;
      const listeners = new Map<string, Set<Listener>>();
      let accounts = [account];
      let chainId = mode === 'unknown' || mode === 'cancel' ? '0x38' : '0x7a69';
      let configured = mode !== 'unknown';
      let cancel = mode === 'cancel';
      const trace: WalletEvent[] = [];
      const ethereum = {
        trace,
        mismatch: mode === 'mismatch',
        async request({ method, params }: { method: string; params?: unknown[] }) {
          const entry: WalletEvent = { method, params };
          trace.push(entry);
          if (method === 'eth_requestAccounts' || method === 'eth_accounts') return accounts;
          if (method === 'eth_chainId') return chainId;
          if (method === 'wallet_switchEthereumChain') {
            if (cancel || !configured) {
              entry.code = cancel ? 4001 : 4902;
              cancel = false;
              throw Object.assign(Error('Network switch failed'), { code: entry.code });
            }
            ethereum.emit('chainChanged', (params?.[0] as { chainId: string }).chainId);
            return null;
          }
          if (method === 'wallet_addEthereumChain') {
            // Adding a network need not make it the active network.
            configured = true;
            return null;
          }
          if (method === 'eth_getBlockByNumber') {
            const response = await fetch(rpc, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
            });
            const { result } = await response.json();
            if (ethereum.mismatch) result.hash = '0x' + 'f'.repeat(64);
            entry.hash = result.hash;
            return result;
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
          trace.push({ method: event, params: [value] });
          if (Array.isArray(value)) accounts = value;
          else chainId = value;
          for (const listener of listeners.get(event) ?? []) listener(value);
        },
      };
      Object.assign(window, { ethereum });
    },
    { account: String(partner.address), rpc: endpoint.href, mode },
  );
  return blocked;
}

const switchCall = { method: 'wallet_switchEthereumChain', params: [{ chainId: '0x7a69' }] };
const changed = { method: 'chainChanged', params: ['0x7a69'] };
const walletTrace = (page: Page) =>
  page.evaluate(() => (window.ethereum as typeof window.ethereum & TestWallet).trace);
const networkActions = (trace: WalletEvent[]) =>
  trace.filter(({ method }) => method.startsWith('wallet_') || method === 'chainChanged');

async function openWallet(page: Page, mode: WalletMode) {
  const blocked = await installWallet(page, mode);
  await page.goto('/#/partner?round=' + round, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('community-switch')).toHaveText('TestLOVE20');
  const identity = page.getByTestId('identity-switch');
  await identity.click();
  const sheet = page.getByRole('dialog', { name: '切换身份' });
  const connect = sheet.getByRole('button', { name: '连接钱包', exact: true });
  const nft = sheet.getByRole('button', { name: '#' + partner.memberId + ' · ' + partner.name });
  await connect.click();
  return { blocked, identity, sheet, connect, nft };
}

// Compare the wallet's actual block and selected NFT with the independent Anvil client.
async function verifyMember(trace: WalletEvent[]) {
  const block = trace.findLast(({ method }) => method === 'eth_getBlockByNumber');
  expect(block?.params).toEqual([expect.stringMatching(/^0x[0-9a-f]+$/i), false]);
  const blockNumber = BigInt(String(block!.params![0]));
  const nft = { address: address('MemberNFT'), abi: abi('MemberNFT') };
  const id = BigInt(partner.memberId);
  const [reference, owner, name, minted] = await Promise.all([
    client.getBlock({ blockNumber }),
    client.readContract({ ...nft, blockNumber, functionName: 'ownerOf', args: [id] }),
    client.readContract({ ...nft, blockNumber, functionName: 'memberName', args: [id] }),
    client.getContractEvents({
      ...nft,
      eventName: 'MemberMinted',
      args: { memberId: id },
      fromBlock: 0n,
      toBlock: blockNumber,
      strict: true,
    }),
  ]);
  expect(block?.hash).toBe(reference.hash);
  expect(owner).toBe(getAddress(partner.address));
  expect(name).toBe(partner.name);
  expect(minted).toMatchObject([{ args: { memberId: id, name } }]);
}

for (const [mode, title] of [
  ['unknown', '4902 后按实际 RPC 添加一次本地链，切换并加载钱包 NFT'],
  ['cancel', '已配置网络切换遭 4001 拒绝，原地重试后加载 NFT'],
] as const) {
  test(title, async ({ page }) => {
    const { blocked, identity, sheet, connect, nft } = await openWallet(page, mode);
    if (mode === 'cancel') {
      await expect(sheet.getByRole('alert')).toContainText('已取消钱包请求');
      await expect(nft).toHaveCount(0);
      await expect(connect).toBeEnabled();
      expect(networkActions(await walletTrace(page))).toEqual([{ ...switchCall, code: 4001 }]);
      await connect.click();
    }
    await nft.click();
    await expect(identity).toHaveText(partner.name + '#' + partner.memberId);
    const trace = await walletTrace(page);
    await test.info().attach('wallet-network.json', {
      contentType: 'application/json',
      body: JSON.stringify(trace),
    });
    const actions = networkActions(trace);
    if (mode === 'unknown') {
      expect(actions).toEqual([
        { ...switchCall, code: 4902 },
        {
          method: 'wallet_addEthereumChain',
          params: [
            {
              chainId: '0x7a69',
              chainName: 'LOVE20 Anvil',
              nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
              rpcUrls: [expect.any(String)],
            },
          ],
        },
        switchCall,
        changed,
      ]);
      const { rpcUrls } = actions[1].params![0] as { rpcUrls: string[] };
      expect([endpoint.origin, endpoint.href]).toContain(rpcUrls[0]);
    } else {
      expect(actions).toEqual([{ ...switchCall, code: 4001 }, switchCall, changed]);
    }
    await verifyMember(trace);
    expect(trace.some(({ method }) => method === 'eth_sendTransaction')).toBe(false);
    expect(blocked).toEqual([]);
  });
}

test('钱包链 ID 正确但区块不同，提示目标 RPC 并在签名前再次拦截', async ({ page }) => {
  const { blocked, identity, sheet, connect, nft } = await openWallet(page, 'mismatch');
  await expect(sheet.getByRole('alert')).toContainText(/网络已变更|节点不一致/);
  await expect(sheet.getByText(endpoint.origin)).toBeVisible();
  await expect(nft).toHaveCount(0);
  const setMismatch = (value: boolean) =>
    page.evaluate((mismatch) => {
      (window.ethereum as typeof window.ethereum & TestWallet).mismatch = mismatch;
    }, value);
  await setMismatch(false);
  await connect.click();
  await nft.click();
  await expect(identity).toHaveText(partner.name + '#' + partner.memberId);
  await verifyMember(await walletTrace(page));
  await setMismatch(true);
  await page.getByTestId('partner-mint-3').click();
  await expect(page.getByTestId('partner-error')).toContainText('已变化');
  const trace = await walletTrace(page);
  await test.info().attach('wallet-block-mismatch.json', {
    contentType: 'application/json',
    body: JSON.stringify(trace),
  });
  const blocks = trace.filter(({ method }) => method === 'eth_getBlockByNumber');
  expect(blocks[0].hash).toBe('0x' + 'f'.repeat(64));
  expect(blocks.at(-1)?.hash).toBe(blocks[0].hash);
  expect(networkActions(trace)).toEqual([]);
  expect(trace.some(({ method }) => method === 'eth_sendTransaction')).toBe(false);
  expect(blocked).toEqual([]);
});

test('钱包拒签后仍可铸造，切换账户或网络清除身份，社区按完整符号查找', async ({ page }) => {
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
  const blocked = await installWallet(page, 'connected');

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
  await expect(row).toContainText('163,174 TestLOVE20');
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
  await expect(row).toContainText('163,174 TestLOVE20');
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
