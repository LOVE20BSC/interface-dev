import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from './evidence';
import { decodeFunctionData, encodeFunctionData, erc20Abi, getAddress, parseUnits } from 'viem';
import { expectedNumber } from './numbers';
import { partnerPayout } from './chain';
import { endpoint } from './endpoint';
import { abi, address, client, read, token } from './launchFixture';

const { round, roles }: typeof __SCENARIOS__ = JSON.parse(
  readFileSync(new URL('../networks/dev/scenarios.json', import.meta.url), 'utf8'),
);
const partner = roles.find((role) => role.memberId === '4')!;
const member = roles.find((role) => role.memberId === '2')!;
const newcomer = '0x0000000000000000000000000000000000000404';

type WalletMode =
  | 'connected'
  | 'unknown'
  | 'cancel'
  | 'mismatch'
  | 'pendingAccount'
  | 'pendingSwitch'
  | 'sameChain'
  | 'sameAccount'
  | 'changedChain'
  | 'changedAccount'
  | 'switchOnRestore'
  | 'noNft'
  | 'emptyAccounts'
  | 'unavailableBlock'
  | 'busyBlock'
  | 'newWallet'
  | 'offlineWallet'
  | 'pausedRpc'
  | 'missingBlock';
type WalletEvent = { method: string; params?: unknown[]; code?: number; hash?: string | null };
type TestWallet = { trace: WalletEvent[]; mismatch: boolean; blockUnavailable: boolean };

const reads = new Set([
  'eth_call',
  'anvil_metadata',
  'anvil_getIntervalMining',
  'anvil_getAutomine',
  'eth_getBalance',
  'eth_getCode',
  'eth_getBlockByNumber',
  'eth_getLogs',
  'eth_blockNumber',
  'eth_chainId',
]);

async function installWallet(page: Page, mode: WalletMode) {
  const blocked: string[] = [];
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
    ({ account, alternative, rpc, mode }) => {
      type Listener = (value: string | string[]) => void;
      const listeners = new Map<string, Set<Listener>>();
      const firstConnection = ['newWallet', 'offlineWallet', 'noNft'].includes(mode);
      let accounts =
        mode === 'pendingAccount' || mode === 'emptyAccounts' || firstConnection ? [] : [account];
      let configured = mode !== 'unknown' && !firstConnection;
      let chainId =
        !configured || mode === 'cancel' || mode === 'pendingSwitch' ? '0x38' : '0x7a69';
      let cancel = mode === 'cancel';
      let firstBlock = true;
      let accountReads = 0;
      let chainReads = 0;
      const trace: WalletEvent[] = [];
      const ethereum = {
        trace,
        mismatch: mode === 'mismatch',
        blockUnavailable: ['unavailableBlock', 'offlineWallet', 'noNft', 'pausedRpc'].includes(
          mode,
        ),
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
          // During final account/network verification, a wallet may notify the page again.
          if (
            method === 'eth_accounts' &&
            mode === 'switchOnRestore' &&
            (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type ===
              'reload'
          ) {
            queueMicrotask(() => ethereum.emit('accountsChanged', [alternative]));
          }
          if (method === 'eth_accounts' && ++accountReads === 2) {
            if (mode === 'sameAccount' || mode === 'changedAccount')
              queueMicrotask(() =>
                ethereum.emit(
                  'accountsChanged',
                  mode === 'sameAccount' ? [...accounts] : [alternative],
                ),
              );
          }
          if (method === 'eth_chainId' && ++chainReads === 2) {
            if (mode === 'sameChain' || mode === 'changedChain')
              queueMicrotask(() =>
                ethereum.emit('chainChanged', mode === 'sameChain' ? chainId : '0x38'),
              );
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
          if (
            mode === 'pausedRpc' &&
            ethereum.blockUnavailable &&
            ['eth_getBlockByNumber', 'eth_call', 'eth_blockNumber'].includes(method)
          ) {
            entry.code = -32002;
            throw {
              code: entry.code,
              message:
                'RPC endpoint returned too many errors, retrying in 0.5 minutes. Consider using a different RPC endpoint.',
            };
          }
          if (method === 'eth_call' && ethereum.blockUnavailable) {
            entry.code = -32002;
            throw Object.assign(Error('Resource unavailable'), { code: entry.code });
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
            if (ethereum.mismatch) result.hash = '0x' + 'f'.repeat(64);
            entry.hash = result.hash;
            return result;
          }
          if (method === 'eth_sendTransaction') {
            entry.code = 4001;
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
    {
      account: mode === 'noNft' ? newcomer : String(partner.address),
      alternative: newcomer,
      rpc: endpoint.href,
      mode,
    },
  );
  return blocked;
}

const switchCall = { method: 'wallet_switchEthereumChain', params: [{ chainId: '0x7a69' }] };
const addCall = {
  method: 'wallet_addEthereumChain',
  params: [
    {
      chainId: '0x7a69',
      chainName: 'LOVE20 Anvil',
      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
      rpcUrls: [endpoint.origin],
    },
  ],
};
const changed = { method: 'chainChanged', params: ['0x7a69'] };
const walletTrace = (page: Page) =>
  page.evaluate(() => (window.ethereum as typeof window.ethereum & TestWallet).trace);
async function recordWallet(page: Page) {
  const trace = await walletTrace(page);
  await test.info().attach('wallet-network.json', {
    contentType: 'application/json',
    body: JSON.stringify(trace),
  });
  return trace;
}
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

function walletElements(page: Page) {
  const identity = page.getByTestId('identity-switch');
  const sheet = page.getByRole('dialog', { name: '切换身份' });
  const connect = sheet.getByRole('button', { name: '连接钱包', exact: true });
  const nft = sheet.getByRole('button', { name: '#' + partner.memberId + ' · ' + partner.name });
  return { identity, sheet, connect, nft };
}

async function openWallet(page: Page, mode: WalletMode) {
  const blocked = await installWallet(page, mode);
  await page.goto('/#/partner?round=' + round, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('community-switch')).toHaveText('TestLOVE20');
  const { identity, sheet, connect, nft } = walletElements(page);
  await identity.click();
  await expect(sheet.getByRole('button', { name: '复制 ' + endpoint.origin })).toHaveText(
    endpoint.origin,
  );
  await connect.click();
  return { blocked, identity, sheet, connect, nft };
}

function verifyConnection(trace: WalletEvent[]) {
  const methods = trace.map(({ method }) => method);
  for (const read of ['eth_accounts', 'eth_chainId']) {
    expect(methods.filter((method) => method === read).length).toBeGreaterThanOrEqual(2);
  }
  expect(methods).not.toContain('eth_sendTransaction');
  expect(methods).not.toContain('eth_getBlockByNumber');
  expect(methods).not.toContain('eth_call');
}

// The app RPC loads the owner's NFT. Only the write preflight needs a wallet block.
async function verifyMember(trace: WalletEvent[]) {
  verifyConnection(trace);
  const blockNumber = await client.getBlockNumber();
  const nft = { address: address('MemberNFT'), abi: abi('MemberNFT') };
  const id = BigInt(partner.memberId);
  const [owner, name, minted] = await Promise.all([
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
  expect(owner).toBe(getAddress(partner.address));
  expect(name).toBe(partner.name);
  expect(minted).toMatchObject([{ args: { memberId: id, name } }]);
}

for (const [mode, title] of [
  ['connected', '已授权的钱包通过 eth_accounts 加载 NFT，跳过授权请求'],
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
    await nft.click();
    await expect(identity).toHaveText(partner.name + '#' + partner.memberId);
    const trace = await recordWallet(page);
    const actions = networkActions(trace);
    if (mode === 'unknown') {
      expect(actions).toEqual([{ ...switchCall, code: 4902 }, addCall, switchCall, changed]);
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
    expect(blocked).toEqual([]);
  });
}

function confirmFirstConnection(trace: WalletEvent[], account: string) {
  expect(trace.filter(({ method }) => method === 'eth_requestAccounts')).toHaveLength(1);
  expect(trace.filter(({ method }) => method === 'accountsChanged')).toEqual([
    { method: 'accountsChanged', params: [[account]] },
  ]);
  expect(networkActions(trace).map(({ method }) => method)).toEqual([
    switchCall.method,
    'wallet_addEthereumChain',
    switchCall.method,
    'chainChanged',
  ]);
}

test('选择 NFT 面板在区块刷新时保持列表和余额稳定', async ({ page }) => {
  const { sheet, nft } = await openWallet(page, 'connected');
  await expect(nft).toBeVisible();
  const balance = sheet.getByTestId('identity-balance');
  await expect(balance).toContainText('ETH');
  const mint = sheet.getByTestId('identity-mint');
  const top = await mint.evaluate((node) => node.getBoundingClientRect().top);
  // Simulate a new head without changing the isolated chain's NFT ownership.
  let refreshed = false;
  await page.route(endpoint.href, async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.fallback();
    const calls = [request.postDataJSON()].flat();
    if (!calls.every(({ method }) => reads.has(method))) return route.fallback();
    const call = calls.find(
      (item) => item.method === 'eth_getBlockByNumber' && item.params[0] === 'latest',
    );
    if (call) {
      const response = await route.fetch();
      const json = await response.json();
      [json].flat().find((item) => item.id === call.id).result.hash = '0x' + '12'.repeat(32);
      refreshed = true;
      return route.fulfill({ response, json });
    }
    return route.fallback();
  });

  const positions = await mint.evaluate(async (node) => {
    const values = new Set<number>();
    for (let i = 0; i < 240; i++) {
      await new Promise(requestAnimationFrame);
      values.add(node.getBoundingClientRect().top);
    }
    return [...values];
  });
  expect(refreshed).toBe(true);
  expect(positions).toEqual([top]);
  await expect(nft).toBeVisible();
  await verifyMember(await walletTrace(page));
});

test('连接后未选 NFT 就关闭面板，重开时保留钱包并可直接选择或铸造', async ({ page }) => {
  const blocked = await installWallet(page, 'connected');
  await page.goto('/#/mine');
  await expect(page.getByTestId('community-switch')).toHaveText('TestLOVE20');
  const { identity, sheet, connect, nft } = walletElements(page);
  const close = sheet.getByRole('button', { name: '关闭' });
  // Start without the development scenario's default member.
  await identity.click();
  await sheet.getByRole('button', { name: '断开钱包' }).click();
  await expect(identity).toHaveText('');
  await identity.click();
  await connect.click();
  for (const role of roles) {
    expect(role.address).toBe(partner.address);
    await expect(
      sheet.getByRole('button', { name: '#' + role.memberId + ' · ' + role.name }),
    ).toBeVisible();
  }
  await close.click();
  await expect(sheet).toHaveCount(0);
  await expect(identity).toHaveText('选择 NFT');
  await expect(page.getByTestId('mine-mint-nft')).toHaveAttribute('href', '#/nft?view=mint');
  const initial = await walletTrace(page);
  await page.getByTestId('mine-select-nft').click();
  await expect(connect).toHaveCount(0);
  await expect(
    sheet.getByRole('button', { name: '复制 ' + getAddress(partner.address) }),
  ).toBeVisible();
  const balance = await client.getBalance({ address: partner.address });
  await expect(sheet.getByTestId('identity-balance')).toHaveText(expectedNumber(balance) + ' ETH');
  await expect(nft).toBeVisible();
  await sheet.getByTestId('identity-mint').click();
  const name = 'walletUnselected';
  await page.getByTestId('nft-name').fill(name);
  const cost = await read('MemberNFT', 'calculateMintCost', [name]);
  await expect(page.getByTestId('nft-cost')).toHaveText(expectedNumber(cost) + ' TestLOVE20');
  await expect(identity).toHaveText('选择 NFT');
  await identity.click();
  await nft.click();
  await expect(identity).toHaveText(partner.name + '#' + partner.memberId);
  await identity.click();
  await expect(nft).toHaveAttribute('aria-pressed', 'true');
  await close.click();
  await expect(identity).toHaveText(partner.name + '#' + partner.memberId);
  const trace = await recordWallet(page);
  await verifyMember(trace);
  expect(trace).toEqual(initial);
  expect(networkActions(trace)).toEqual([]);
  expect(trace.map(({ method }) => method)).not.toContain('eth_requestAccounts');
  await identity.click();
  await sheet.getByTestId('identity-member').click();
  await expect(identity).toHaveText('行动者#2');
  await identity.click();
  await expect(sheet.getByTestId('identity-mint')).toBeVisible();
  await expect(nft).toHaveCount(0);
  await expect(connect).toBeVisible();
  expect(blocked).toEqual([]);
});

test('同一标签刷新可恢复钱包与已选 NFT，主动断开后刷新不再连接', async ({ page }) => {
  const { blocked, identity, sheet, nft } = await openWallet(page, 'connected');
  await expect(nft).toBeVisible();
  await sheet.getByRole('button', { name: '关闭' }).click();
  await expect(identity).toHaveText('选择 NFT');
  await verifyMember(await walletTrace(page));
  await page.reload();
  await expect(identity).toHaveText('选择 NFT');
  await page.getByTestId('nav-apps').click();
  await page.getByTestId('open-nft').click();
  await expect(page.getByTestId('nft-create')).toHaveAttribute('href', '#/nft?view=mint');
  const memberRow = page.getByRole('button', { name: partner.name + ' #' + partner.memberId });
  await expect(memberRow).toHaveAttribute('aria-pressed', 'false');
  await memberRow.click();
  const selected = partner.name + '#' + partner.memberId;
  await expect(identity).toHaveText(selected);
  const unselected = await walletTrace(page);
  await page.reload();
  await expect(identity).toHaveText(selected);
  await identity.click();
  await expect(nft).toHaveAttribute('aria-pressed', 'true');
  const restored = await recordWallet(page);
  for (const trace of [unselected, restored]) {
    const methods = trace.map(({ method }) => method);
    expect(methods).toContain('eth_accounts');
    expect(methods).toContain('eth_chainId');
    expect(methods.every((method) => method === 'eth_accounts' || method === 'eth_chainId')).toBe(
      true,
    );
  }
  await sheet.getByRole('button', { name: '断开钱包' }).click();
  await page.reload();
  await expect(page.getByRole('main').getByRole('button', { name: '连接钱包' })).toBeVisible();
  await expect(identity).toHaveText('');
  expect(await walletTrace(page)).toEqual([]);
  expect(blocked).toEqual([]);
});

test('刷新验证期间切换账户，旧账户的校验结果不能恢复连接', async ({ page }) => {
  const { blocked, identity, nft } = await openWallet(page, 'switchOnRestore');
  await nft.click();
  await expect(identity).toHaveText(partner.name + '#' + partner.memberId);
  await verifyMember(await walletTrace(page));
  await page.reload();
  await expect
    .poll(async () => (await walletTrace(page)).map((item) => item.method))
    .toContain('accountsChanged');
  await expect(page.getByRole('main').getByRole('button', { name: '连接钱包' })).toBeVisible();
  await expect(identity).toHaveText('');
  const switched = await recordWallet(page);
  expect(switched.find((item) => item.method === 'accountsChanged')?.params).toEqual([[newcomer]]);
  expect(
    switched.every(({ method }) =>
      ['eth_accounts', 'eth_chainId', 'accountsChanged'].includes(method),
    ),
  ).toBe(true);
  await page.reload();
  await expect(page.getByRole('main').getByRole('button', { name: '连接钱包' })).toBeVisible();
  expect(await walletTrace(page)).toEqual([]);
  expect(blocked).toEqual([]);
});

test('钱包已连接但 NFT 名单加载失败，原地重试不重复授权，真实账户变化会清空名单', async ({
  page,
}) => {
  const blocked = await installWallet(page, 'newWallet');
  await page.goto('/#/partner?round=' + round);
  await expect(page.getByTestId('community-switch')).toHaveText('TestLOVE20');
  const { identity, sheet, connect, nft } = walletElements(page);
  await identity.click();
  const query = encodeFunctionData({
    abi: abi('MemberNFT'),
    functionName: 'tokenOfOwnerByIndex',
    args: [partner.address, 0n],
  });
  let failures = 0;
  let restored = false;
  await page.route(endpoint.href, async (route) => {
    const request = route.request();
    if (request.method() !== 'POST' || restored) return route.fallback();
    const calls = [request.postDataJSON()].flat();
    if (!calls.every(({ method }) => reads.has(method))) return route.fallback();
    // viem may wrap this query in an aggregate with other reads on the same block.
    const target = calls.find(
      ({ method, params }) => method === 'eth_call' && params[0].data.includes(query.slice(2)),
    );
    if (!target) return route.fallback();
    const response = await route.fetch();
    const json = await response.json();
    const binding = [json].flat().find(({ id }) => id === target.id);
    delete binding.result;
    binding.error = { code: -32002, message: 'Resource unavailable' };
    failures++;
    await route.fulfill({ response, json });
  });
  await connect.click();
  await expect(sheet.getByRole('alert')).toContainText('NFT');
  await expect(connect).toHaveCount(0);
  await expect(nft).toHaveCount(0);
  await expect(identity).toHaveText('选择 NFT');
  await expect(sheet.getByTestId('identity-mint')).toBeVisible();
  const initial = await walletTrace(page);
  confirmFirstConnection(initial, partner.address);
  expect(failures).toBeGreaterThan(0);
  restored = true;
  await sheet.getByTestId('identity-retry').click();
  await expect(nft).toBeVisible();
  await expect(sheet.getByRole('alert')).toHaveCount(0);
  const trace = await recordWallet(page);
  await verifyMember(trace);
  expect(trace).toEqual(initial);
  await emitWalletEvent(page, 'accountsChanged', [newcomer]);
  await expect(nft).toHaveCount(0);
  await expect(identity).toHaveText('');
  await expect(connect).toBeVisible();
  await expect(sheet.getByRole('alert')).toContainText('钱包账户已切换');
  expect(blocked).toEqual([]);
});

async function openPausedMint(page: Page) {
  const { blocked, sheet, nft } = await openWallet(page, 'pausedRpc');
  await expect(nft).toBeVisible();
  await verifyMember(await walletTrace(page));
  await sheet.getByTestId('identity-mint').click();
  const name = '晴日读书社A';
  const input = page.getByTestId('nft-name');
  const mint = page.getByTestId('nft-mint');
  await input.fill(name);
  const account = getAddress(partner.address);
  const snapshot = () =>
    Promise.all([
      read('LOVE20Token', 'balanceOf', [account]),
      read('LOVE20Token', 'allowance', [account, address('MemberNFT')]),
      read('MemberNFT', 'totalBurnedForMint'),
      read('MemberNFT', 'memberId', [name]),
    ]);
  const [head, cost, before] = await Promise.all([
    client.getBlock(),
    read('MemberNFT', 'calculateMintCost', [name]),
    snapshot(),
  ]);
  expect(before[0]).toBeGreaterThanOrEqual(cost);
  expect(before[1]).toBe(0n);
  expect(before[3]).toBe(0n);
  await expect(page.getByTestId('nft-cost')).toHaveText(expectedNumber(cost) + ' TestLOVE20');
  await expect(mint).toHaveText('授权并铸造');
  await mint.click();
  const dialog = page.getByRole('dialog', { name: '交易未发送' });
  await expect(dialog).toBeVisible();
  const failed = await walletTrace(page);
  expect(failed.filter(({ method }) => !['eth_accounts', 'eth_chainId'].includes(method))).toEqual([
    {
      method: 'eth_getBlockByNumber',
      params: ['0x' + head.number.toString(16), false],
      code: -32002,
    },
  ]);
  await expect(dialog).toContainText('钱包已暂停访问 RPC');
  await expect(dialog).toContainText(/30\s*秒/);
  await expect(dialog.getByRole('button', { name: '复制 ' + endpoint.origin })).toHaveText(
    endpoint.origin,
  );
  await expect(input).toHaveValue(name);
  return { blocked, dialog, name, input, mint, head, cost, account, before, snapshot };
}

test('铸造 NFT · 钱包已暂停访问 RPC 时保留名称，只读重试成功后须手动再次提交', async ({ page }) => {
  const { blocked, dialog, name, input, mint, head, cost, account, before, snapshot } =
    await openPausedMint(page);
  await page.evaluate(() => {
    (window.ethereum as typeof window.ethereum & TestWallet).blockUnavailable = false;
  });
  await dialog.getByTestId('wallet-check-retry').click();
  await expect(dialog).toContainText('钱包节点已恢复');
  const recovered = await walletTrace(page);
  expect(
    recovered.every(({ method }) =>
      ['eth_accounts', 'eth_chainId', 'eth_getBlockByNumber'].includes(method),
    ),
  ).toBe(true);
  expect(recovered.findLast(({ method }) => method === 'eth_getBlockByNumber')?.hash).toBe(
    head.hash,
  );
  await dialog.getByRole('button', { name: '关闭' }).click();
  await expect(input).toHaveValue(name);
  expect((await walletTrace(page)).map(({ method }) => method)).not.toContain(
    'eth_sendTransaction',
  );
  await mint.click();
  await expect(page.getByRole('alert')).toHaveText('已取消签名。');
  const trace = await recordWallet(page);
  const signatures = trace.filter(({ method }) => method === 'eth_sendTransaction');
  const data = encodeFunctionData({
    abi: erc20Abi,
    functionName: 'approve',
    args: [address('MemberNFT'), cost],
  });
  expect(signatures).toEqual([
    { method: 'eth_sendTransaction', params: [{ from: account, to: token, data }], code: 4001 },
  ]);
  await expect(input).toHaveValue(name);
  expect(await snapshot()).toEqual(before);
  expect(blocked).toEqual([]);
});

test('铸造 NFT · 钱包已暂停访问 RPC 时手动重配同链网络，钱包忽略配置仍提示重试', async ({
  page,
}) => {
  const { blocked, dialog, input, name, before, snapshot } = await openPausedMint(page);
  await dialog.getByTestId('wallet-configure-network').click();
  // A successful wallet_addEthereumChain result does not prove the wallet changed its default RPC.
  await expect
    .poll(
      async () =>
        (await walletTrace(page)).filter(({ method }) => method === 'eth_getBlockByNumber').length,
    )
    .toBe(2);
  await expect(dialog.getByTestId('wallet-check-retry')).toBeEnabled();
  await expect(dialog).toContainText('钱包已暂停访问 RPC');
  await expect(dialog).not.toContainText('钱包节点已恢复');
  await expect(input).toHaveValue(name);
  const trace = await recordWallet(page);
  expect(networkActions(trace)).toEqual([addCall]);
  const recheck = trace.slice(
    trace.findIndex(({ method }) => method === 'wallet_addEthereumChain') + 1,
  );
  expect(recheck.map(({ method }) => method)).toContain('eth_chainId');
  expect(recheck.find(({ method }) => method === 'eth_getBlockByNumber')?.code).toBe(-32002);
  expect(trace.map(({ method }) => method)).not.toContain('eth_sendTransaction');
  expect(trace.map(({ method }) => method)).not.toContain('eth_call');
  expect(await snapshot()).toEqual(before);
  expect(blocked).toEqual([]);
});

test('首次授权并添加网络 · 钱包节点持续不可用时，无 NFT 账户可打开铸造页', async ({ page }) => {
  const { blocked } = await openWallet(page, 'noNft');
  await expect(page).toHaveURL(/#\/nft\?view=mint$/);
  await expect(page.getByTestId('nft-name')).toBeVisible();
  const trace = await recordWallet(page);
  verifyConnection(trace);
  confirmFirstConnection(trace, newcomer);
  const nft = { address: address('MemberNFT'), abi: abi('MemberNFT') };
  const blockNumber = await client.getBlockNumber();
  const [count, minted] = await Promise.all([
    client.readContract({ ...nft, functionName: 'balanceOf', args: [newcomer], blockNumber }),
    client.getContractEvents({
      ...nft,
      eventName: 'MemberMinted',
      args: { owner: newcomer },
      fromBlock: 0n,
      toBlock: blockNumber,
      strict: true,
    }),
  ]);
  expect(count).toBe(0n);
  expect(minted).toEqual([]);
  expect(blocked).toEqual([]);
});

for (const [mode, title] of [
  ['busyBlock', '首次读区块返回 -32002，复查同一高度'],
  ['missingBlock', '首次读区块为空，复查同一高度'],
  ['newWallet', '首次授权并添加网络 · 以同高最新区块恢复'],
  ['offlineWallet', '首次授权并添加网络 · 钱包持续 -32002 时拦截，恢复后重试'],
  ['unavailableBlock', '连续空区块时拦截，恢复后重试'],
  ['mismatch', '同链不同区块哈希时拦截，恢复后重试'],
] as const) {
  test('选择 NFT 后才在签名前核对钱包区块 · ' + title, async ({ page }) => {
    const { blocked, sheet, identity, nft } = await openWallet(page, mode);
    await expect(sheet.getByRole('alert').or(nft)).toBeVisible();
    const connection = await walletTrace(page);
    await verifyMember(connection);
    if (mode === 'newWallet' || mode === 'offlineWallet') {
      confirmFirstConnection(connection, partner.address);
    } else {
      expect(networkActions(connection)).toEqual([]);
      expect(connection.map(({ method }) => method)).not.toContain('eth_requestAccounts');
    }
    await nft.click();
    await expect(identity).toHaveText(partner.name + '#' + partner.memberId);
    const mint = page.getByTestId('partner-mint-3');
    await expect(mint).toBeEnabled();
    verifyConnection(await walletTrace(page));
    const head = await client.getBlock();
    const pinned = ['0x' + head.number.toString(16), false];
    const latest = ['latest', false];
    const blockReads = (trace: WalletEvent[]) =>
      trace.filter((e) => e.method === 'eth_getBlockByNumber');
    await mint.click();
    if (mode === 'offlineWallet' || mode === 'unavailableBlock' || mode === 'mismatch') {
      const dialog = page.getByRole('dialog', { name: '交易未发送' });
      await expect(dialog.getByRole('button', { name: '复制 ' + endpoint.origin })).toHaveText(
        endpoint.origin,
      );
      const failed = await walletTrace(page);
      expect(failed.map(({ method }) => method)).not.toContain('eth_sendTransaction');
      const blocks = blockReads(failed);
      const fallback = failed.filter((e) => e.method === 'eth_call');
      if (mode === 'offlineWallet') {
        await expect(dialog).toContainText('区块');
        await expect(dialog).toContainText('-32002');
        expect(blocks.map((e) => e.params)).toEqual([pinned, pinned, pinned, latest]);
        expect(blocks.every(({ code }) => code === -32002)).toBe(true);
        expect(fallback).toEqual([
          expect.objectContaining({ code: -32002, params: [expect.anything(), 'pending'] }),
        ]);
      } else if (mode === 'unavailableBlock') {
        expect(fallback).toEqual([]);
        await expect(dialog).toContainText('读不到当前区块');
        expect(blocks.map((e) => e.params)).toEqual([pinned, pinned, pinned]);
        expect(blocks.every(({ hash }) => hash === null)).toBe(true);
      } else {
        expect(fallback).toEqual([]);
        await expect(dialog).toContainText('节点不一致');
        expect(blocks).toEqual([
          { method: 'eth_getBlockByNumber', params: pinned, hash: '0x' + 'f'.repeat(64) },
        ]);
      }
      await dialog.getByRole('button', { name: '关闭' }).click();
      await page.evaluate(() => {
        const wallet = window.ethereum as typeof window.ethereum & TestWallet;
        wallet.mismatch = false;
        wallet.blockUnavailable = false;
      });
      await expect(identity).toHaveText(partner.name + '#' + partner.memberId);
      await mint.click();
    }
    await expect(page.getByTestId('partner-error')).toHaveText('已取消签名。');
    const trace = await recordWallet(page);
    const blocks = blockReads(trace);
    if (mode === 'newWallet') {
      expect(blocks.map((e) => e.params)).toEqual([pinned, pinned, pinned, latest]);
      expect(blocks.slice(0, 3).every(({ code }) => code === -32002)).toBe(true);
    } else if (mode === 'missingBlock' || mode === 'busyBlock') {
      expect(blocks.map((e) => e.params)).toEqual([pinned, pinned]);
      if (mode === 'busyBlock') expect(blocks[0].code).toBe(-32002);
      else expect(blocks[0].hash).toBeNull();
    }
    expect(blocks.at(-1)?.hash).toBe(head.hash);
    expect(trace.findLastIndex((event) => event.method === 'eth_getBlockByNumber')).toBeLessThan(
      trace.findIndex((event) => event.method === 'eth_sendTransaction'),
    );
    expect(trace.filter(({ method }) => method === 'eth_sendTransaction')).toEqual([
      expect.objectContaining({ code: 4001 }),
    ]);
    expect(networkActions(trace)).toEqual(networkActions(connection));
    expect(trace.slice(connection.length).map(({ method }) => method)).not.toContain(
      'eth_requestAccounts',
    );
    expect(blocked).toEqual([]);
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
    const trace = await recordWallet(page);
    const duplicate = { method: event, params: [value] };
    expect(trace.filter(({ method }) => method === event)).toEqual([duplicate, duplicate]);
    await verifyMember(trace);
    expect(blocked).toEqual([]);
  });
}

for (const [mode, event, message] of [
  ['changedAccount', 'accountsChanged', '钱包账户已切换'],
  ['changedChain', 'chainChanged', '钱包未连接'],
] as const) {
  test('连接最终复核时发生真实 ' + event + '，清除旧身份', async ({ page }) => {
    const { blocked, sheet, connect, nft } = await openWallet(page, mode);
    await expect(sheet.getByRole('alert')).toContainText(message);
    await expect(nft).toHaveCount(0);
    await expect(connect).toBeEnabled();
    const trace = await recordWallet(page);
    expect(trace.filter(({ method }) => method === event)).toHaveLength(1);
    await verifyMember(trace);
    expect(blocked).toEqual([]);
  });
}

test('钱包授权后账户为空，重新选择账户后原地连接', async ({ page }) => {
  const { blocked, sheet, connect, nft } = await openWallet(page, 'emptyAccounts');
  await expect(sheet.getByRole('alert')).toContainText('未返回授权账户');
  await expect(nft).toHaveCount(0);
  await emitWalletEvent(page, 'accountsChanged', [partner.address]);
  await connect.click();
  await expect(nft).toBeVisible();
  await expect(sheet.getByRole('alert')).toHaveCount(0);
  const trace = await recordWallet(page);
  expect(trace.filter(({ method }) => method === 'eth_requestAccounts')).toHaveLength(1);
  await verifyMember(trace);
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
    await page
      .getByRole('dialog', { name: '切换身份' })
      .getByRole('button', { name: '连接钱包', exact: true })
      .click();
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
  await verifyMember(await walletTrace(page));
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
  await change('accountsChanged', [newcomer]);
  await emitWalletEvent(page, 'accountsChanged', [member.address]);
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
    const { identity, sheet, connect, nft } = walletElements(page);
    await identity.click();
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
    const trace = await recordWallet(page);
    expect(networkActions(trace)).toEqual([]);
    expect(trace.map(({ method }) => method)).not.toContain('eth_requestAccounts');
    expect(trace.map(({ method }) => method)).not.toContain('eth_sendTransaction');
    expect(await client.readContract({ ...launch, functionName })).toBe(address('MemberNFT'));
    await verifyMember(trace);
    expect(blocked).toEqual([]);
  });
}
