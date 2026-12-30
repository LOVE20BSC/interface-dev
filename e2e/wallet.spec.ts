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

type WalletMode =
  | 'connected'
  | 'unknown'
  | 'cancel'
  | 'mismatch'
  | 'pendingAccount'
  | 'pendingSwitch'
  | 'sameChain'
  | 'sameAccount'
  | 'emptyAccounts'
  | 'unavailableBlock'
  | 'busyBlock'
  | 'newWallet'
  | 'offlineWallet'
  | 'missingBlock';
type WalletEvent = { method: string; params?: unknown[]; code?: number; hash?: string | null };
type TestWallet = { trace: WalletEvent[]; mismatch: boolean; blockUnavailable: boolean };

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
      const firstConnection = mode === 'newWallet' || mode === 'offlineWallet';
      let accounts =
        mode === 'pendingAccount' || mode === 'emptyAccounts' || firstConnection ? [] : [account];
      let configured = mode !== 'unknown' && !firstConnection;
      let chainId =
        !configured || mode === 'cancel' || mode === 'pendingSwitch' ? '0x38' : '0x7a69';
      let cancel = mode === 'cancel';
      let firstBlock = true;
      const trace: WalletEvent[] = [];
      const ethereum = {
        trace,
        mismatch: mode === 'mismatch',
        blockUnavailable: mode === 'unavailableBlock' || mode === 'offlineWallet',
        async request({ method, params }: { method: string; params?: unknown[] }) {
          const entry: WalletEvent = { method, params };
          trace.push(entry);
          if (
            (mode === 'pendingAccount' && method === 'eth_requestAccounts') ||
            (mode === 'pendingSwitch' && method === 'wallet_switchEthereumChain')
          ) {
            entry.code = -32002;
            throw Object.assign(Error('Request already pending'), { code: entry.code });
          }
          if (method === 'eth_requestAccounts' && firstConnection) {
            ethereum.emit('accountsChanged', [account]);
          }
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
            const first = firstBlock;
            firstBlock = false;
            if (first && mode === 'busyBlock') {
              entry.code = -32002;
              throw Object.assign(Error('Resource unavailable'), { code: entry.code });
            }
            if (firstConnection && (ethereum.blockUnavailable || params?.[0] !== 'latest')) {
              entry.code = -32002;
              throw { code: -32603, data: { originalError: { code: entry.code } } };
            }
            if ((first && mode === 'missingBlock') || ethereum.blockUnavailable) {
              entry.hash = null;
              return null;
            }
            const response = await fetch(rpc, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
            });
            const { result } = await response.json();
            if (first && mode === 'sameChain') ethereum.emit('chainChanged', chainId);
            if (first && mode === 'sameAccount') ethereum.emit('accountsChanged', [...accounts]);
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

async function emitWalletEvent(page: Page, event: string, value: string | string[]) {
  await page.evaluate(
    ({ event, value }) => {
      const wallet = window.ethereum as typeof window.ethereum & {
        emit(event: string, value: string | string[]): void;
      };
      wallet.emit(event, value);
    },
    { event, value },
  );
}

async function openWallet(page: Page, mode: WalletMode) {
  const blocked = await installWallet(page, mode);
  await page.goto('/#/partner?round=' + round, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('community-switch')).toHaveText('TestLOVE20');
  const identity = page.getByTestId('identity-switch');
  await identity.click();
  const sheet = page.getByRole('dialog', { name: '切换身份' });
  const connect = sheet.getByRole('button', { name: '连接钱包', exact: true });
  const nft = sheet.getByRole('button', { name: '#' + partner.memberId + ' · ' + partner.name });
  await expect(sheet.getByText(endpoint.origin, { exact: true })).toBeVisible();
  await connect.click();
  return { blocked, identity, sheet, connect, nft };
}

// Compare the wallet's actual block and selected NFT with the independent Anvil client.
async function verifyMember(trace: WalletEvent[]) {
  const block = trace.findLast(({ method }) => method === 'eth_getBlockByNumber');
  const pinned = trace.find(
    ({ method, params }) => method === 'eth_getBlockByNumber' && params?.[0] !== 'latest',
  );
  expect(pinned?.params).toEqual([expect.stringMatching(/^0x[0-9a-f]+$/i), false]);
  const blockNumber = BigInt(String(pinned!.params![0]));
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
  ['connected', '已授权的钱包通过 eth_accounts 加载 NFT，跳过授权请求'],
  ['missingBlock', '钱包首次返回空区块，自动重试后加载 NFT'],
  ['busyBlock', '钱包读区块短暂返回 -32002 时复查同一高度并加载 NFT'],
  ['pendingAccount', '授权返回 -32002，钱包确认账户后自动加载 NFT'],
  ['pendingSwitch', '切链返回 -32002，钱包确认网络后自动加载 NFT'],
  ['unknown', '4902 后按实际 RPC 添加一次本地链，切换并加载钱包 NFT'],
  ['cancel', '已配置网络切换遭 4001 拒绝，原地重试后加载 NFT'],
] as const) {
  test(title, async ({ page }) => {
    const { blocked, identity, sheet, connect, nft } = await openWallet(page, mode);
    if (mode === 'pendingAccount' || mode === 'pendingSwitch') {
      const pending = mode === 'pendingAccount' ? 'eth_requestAccounts' : switchCall.method;
      await expect
        .poll(async () => (await walletTrace(page)).find((e) => e.code === -32002)?.method)
        .toBe(pending);
      await expect(sheet.getByRole('status')).toContainText(/钱包|等待/);
      await expect(nft).toHaveCount(0);
      if (mode === 'pendingAccount')
        await emitWalletEvent(page, 'accountsChanged', [partner.address]);
      else await emitWalletEvent(page, 'chainChanged', '0x7a69');
    }
    if (mode === 'cancel') {
      await expect(sheet.getByRole('alert')).toContainText('已取消钱包请求');
      await expect(nft).toHaveCount(0);
      await expect(connect).toBeEnabled();
      expect(networkActions(await walletTrace(page))).toEqual([{ ...switchCall, code: 4001 }]);
      await connect.click();
    }
    if (mode === 'busyBlock') {
      await expect(sheet.getByRole('alert').or(nft)).toBeVisible();
      expect(await sheet.innerText()).not.toContain('请查看钱包里的待处理请求');
      const blocks = (await walletTrace(page)).filter((e) => e.method === 'eth_getBlockByNumber');
      expect(blocks).toHaveLength(2);
      expect(blocks[0].code).toBe(-32002);
      expect(blocks[1].params).toEqual(blocks[0].params);
    }
    await nft.click();
    await expect(identity).toHaveText(partner.name + '#' + partner.memberId);
    const trace = await walletTrace(page);
    await test.info().attach('wallet-network.json', {
      contentType: 'application/json',
      body: JSON.stringify(trace),
    });
    const actions = networkActions(trace);
    if (mode === 'missingBlock') {
      const blocks = trace.filter(({ method }) => method === 'eth_getBlockByNumber');
      expect(blocks[0].hash).toBeNull();
      expect(blocks[1].hash).toMatch(/^0x[0-9a-f]{64}$/i);
    }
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
    } else if (mode === 'cancel') {
      expect(actions).toEqual([{ ...switchCall, code: 4001 }, switchCall, changed]);
    } else {
      expect(actions).toEqual(
        mode === 'pendingSwitch' ? [{ ...switchCall, code: -32002 }, changed] : [],
      );
      expect(trace.some(({ method }) => method === 'eth_accounts')).toBe(true);
      const requests = trace.filter(({ method }) => method === 'eth_requestAccounts');
      expect(requests).toHaveLength(mode === 'pendingAccount' ? 1 : 0);
    }
    await verifyMember(trace);
    expect(trace.some(({ method }) => method === 'eth_sendTransaction')).toBe(false);
    expect(blocked).toEqual([]);
  });
}

for (const mode of ['newWallet', 'offlineWallet'] as const) {
  const scenario = mode === 'newWallet' ? '同高最新区块可核验' : '节点持续不可用后重试';
  test('首次授权并添加网络后读区块返回 -32002 · ' + scenario, async ({ page }) => {
    const { blocked, sheet, identity, nft, connect } = await openWallet(page, mode);
    const alert = sheet.getByRole('alert');
    await expect(alert.or(nft)).toBeVisible();
    expect(await sheet.innerText()).not.toContain('待处理请求');
    if (mode === 'offlineWallet') {
      await expect(alert).toContainText('钱包');
      await expect(alert).toContainText('区块');
      await expect(alert).toContainText('-32002');
      await expect(sheet.getByText(endpoint.origin)).toBeVisible();
      await expect(nft).toHaveCount(0);
      await page.evaluate(() => {
        (window.ethereum as typeof window.ethereum & TestWallet).blockUnavailable = false;
      });
      await connect.click();
    }
    await nft.click();
    await expect(identity).toHaveText(partner.name + '#' + partner.memberId);
    const trace = await walletTrace(page);
    expect(trace.filter((entry) => entry.method === 'eth_requestAccounts')).toHaveLength(1);
    expect(networkActions(trace).map((entry) => entry.method)).toEqual([
      switchCall.method,
      'wallet_addEthereumChain',
      switchCall.method,
      'chainChanged',
    ]);
    const blocks = trace.filter((entry) => entry.method === 'eth_getBlockByNumber');
    expect(blocks[0].code).toBe(-32002);
    expect(blocks.at(-1)?.params).toEqual(['latest', false]);
    expect(trace.some(({ method }) => method === 'eth_sendTransaction')).toBe(false);
    await verifyMember(trace);
    expect(blocked).toEqual([]);
    await test.info().attach('wallet-network.json', {
      contentType: 'application/json',
      body: JSON.stringify(trace),
    });
  });
}

for (const [mode, event, value] of [
  ['sameChain', 'chainChanged', '0x7a69'],
  ['sameAccount', 'accountsChanged', [partner.address]],
] as const) {
  test('重复 ' + event + ' 仍可加载和保留已选 NFT', async ({ page }) => {
    const { blocked, identity, nft } = await openWallet(page, mode);
    await nft.click();
    await expect(identity).toHaveText(partner.name + '#' + partner.memberId);
    await emitWalletEvent(page, event, typeof value === 'string' ? value : [...value]);
    await expect(page.getByTestId('partner-mint-3')).toBeEnabled();
    await expect(identity).toHaveText(partner.name + '#' + partner.memberId);
    const trace = await walletTrace(page);
    const duplicate = { method: event, params: [value] };
    expect(trace.filter(({ method }) => method === event)).toEqual([duplicate, duplicate]);
    await test.info().attach('wallet-network.json', {
      contentType: 'application/json',
      body: JSON.stringify(trace),
    });
    await verifyMember(trace);
    expect(blocked).toEqual([]);
  });
}

test('钱包连续返回空区块，只复查同一高度并提示核对 RPC', async ({ page }) => {
  const { blocked, sheet, connect, nft } = await openWallet(page, 'unavailableBlock');
  await expect(sheet.getByRole('alert')).toContainText('读不到当前区块');
  await expect(sheet.getByText(endpoint.origin)).toBeVisible();
  await expect(nft).toHaveCount(0);
  await expect(connect).toBeEnabled();
  const trace = await walletTrace(page);
  const blocks = trace.filter(({ method }) => method === 'eth_getBlockByNumber');
  expect(blocks).toHaveLength(3);
  expect(
    blocks.every(({ hash, params }) => hash === null && params?.[0] === blocks[0].params?.[0]),
  ).toBe(true);
  expect(networkActions(trace)).toEqual([]);
  expect(
    trace.some(
      ({ method }) => method === 'eth_requestAccounts' || method === 'eth_sendTransaction',
    ),
  ).toBe(false);
  await page.evaluate(() => {
    (window.ethereum as typeof window.ethereum & TestWallet).blockUnavailable = false;
  });
  await connect.click();
  await expect(nft).toBeVisible();
  await verifyMember(await walletTrace(page));
  expect(blocked).toEqual([]);
});

test('钱包授权后账户为空，重新选择账户后原地连接', async ({ page }) => {
  const { blocked, sheet, connect, nft } = await openWallet(page, 'emptyAccounts');
  await expect(sheet.getByRole('alert')).toContainText('未返回授权账户');
  await expect(nft).toHaveCount(0);
  await emitWalletEvent(page, 'accountsChanged', [partner.address]);
  await connect.click();
  await expect(nft).toBeVisible();
  await expect(sheet.getByRole('alert')).toHaveCount(0);
  const trace = await walletTrace(page);
  expect(trace.filter(({ method }) => method === 'eth_requestAccounts')).toHaveLength(1);
  await verifyMember(trace);
  expect(blocked).toEqual([]);
});

test('钱包链 ID 正确但区块不同，提示目标 RPC 并在签名前再次拦截', async ({ page }) => {
  const { blocked, identity, sheet, connect, nft } = await openWallet(page, 'mismatch');
  await expect(sheet.getByRole('alert')).toContainText('节点不一致');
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
    await emitWalletEvent(page, event, value);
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

for (const persistent of [false, true]) {
  const result = persistent ? '持续失败提示部署和 RPC，恢复后原地连接' : '首次失败自动恢复';
  test('部署绑定查询返回 -32002 · ' + result, async ({ page }) => {
    const blocked = await installWallet(page, 'connected');
    await page.goto('/#/partner?round=' + round, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('community-switch')).toHaveText('TestLOVE20');
    const identity = page.getByTestId('identity-switch');
    await identity.click();
    const sheet = page.getByRole('dialog', { name: '切换身份' });
    const connect = sheet.getByRole('button', { name: '连接钱包', exact: true });
    const nft = sheet.getByRole('button', { name: '#' + partner.memberId + ' · ' + partner.name });
    const launch = { address: address('Launch'), abi: abi('Launch') };
    const functionName = 'MEMBER_NFT_ADDRESS';
    let attempts = 0;
    let failureLimit = persistent ? Infinity : 1;
    await page.route(endpoint.href, async (route) => {
      const request = route.request();
      if (request.method() !== 'POST') return route.fallback();
      const data = request.postDataJSON();
      const calls = Array.isArray(data) ? data : [data];
      if (!calls.every(({ method }) => ['eth_call', 'eth_getCode'].includes(method)))
        return route.fallback();
      const target = calls.find(
        ({ method, params }) =>
          method === 'eth_call' &&
          getAddress(params[0].to) === launch.address &&
          decodeFunctionData({ abi: launch.abi, data: params[0].data }).functionName ===
            functionName,
      );
      if (!target) return route.fallback();
      attempts++;
      if (attempts > failureLimit) return route.fallback();
      // Preserve the other results in this real Anvil batch, regardless of their response order.
      const response = await route.fetch();
      const json = await response.json();
      const binding = (Array.isArray(json) ? json : [json]).find(({ id }) => id === target.id);
      delete binding.result;
      binding.error = { code: -32002, message: 'Resource unavailable' };
      await route.fulfill({ response, json });
    });
    await connect.click();
    const alert = sheet.getByRole('alert');
    await expect(alert.or(nft)).toBeVisible();
    expect(await sheet.innerText()).not.toContain('待处理请求');
    if (persistent) {
      expect(attempts).toBeGreaterThan(1);
      await expect(alert).toContainText('部署');
      await expect(sheet.getByText(endpoint.origin)).toBeVisible();
      await expect(nft).toHaveCount(0);
      failureLimit = attempts;
      await connect.click();
    }
    await nft.click();
    expect(attempts).toBe(failureLimit + 1);
    await expect(identity).toHaveText(partner.name + '#' + partner.memberId);
    const trace = await walletTrace(page);
    await test.info().attach('wallet-network.json', {
      contentType: 'application/json',
      body: JSON.stringify(trace),
    });
    expect(networkActions(trace)).toEqual([]);
    expect(trace.map(({ method }) => method)).not.toContain('eth_requestAccounts');
    expect(trace.map(({ method }) => method)).not.toContain('eth_sendTransaction');
    expect(await client.readContract({ ...launch, functionName })).toBe(address('MemberNFT'));
    await verifyMember(trace);
    expect(blocked).toEqual([]);
  });
}
