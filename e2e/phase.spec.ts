import { readFileSync } from 'node:fs';
import { recordedFetch, expect, test } from './evidence';
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  getAddress,
  http,
  parseAbi,
  type Address,
  type Hash,
} from 'viem';
import { endpoint } from './endpoint';
import { account, connectRejectingWallet } from './launchFixture';

const manifest = JSON.parse(
  readFileSync(new URL('../networks/dev/manifest.json', import.meta.url), 'utf8'),
);
const address = getAddress(manifest.contracts.Phase.address);
const abi = parseAbi([
  'error ZeroPhaseNumber()',
  'event PhaseSynchronized(uint256 indexed phase,uint256 currentPhaseBlocks,uint256 nextPhaseBlocks)',
  'function currentPhase() view returns (uint256)',
  'function phaseInfo(uint256) view returns (uint256, uint256)',
  'function lastSyncPhase() view returns (uint256)',
  'function observations(uint256,uint256,bool) view returns (uint256[],uint256[],uint256)',
  'function TARGET_SECONDS() view returns (uint256)',
  'function ADJUST_THRESHOLD() view returns (uint256)',
]);
const client = createPublicClient({
  cacheTime: 0,
  transport: http(endpoint.href, { fetchFn: recordedFetch, retryCount: 0, timeout: 4000 }),
});
function rpc<T>(method: string, ...params: unknown[]) {
  return client.request<{ Parameters: unknown[]; ReturnType: T }>({ method, params });
}

async function mining() {
  const [interval, auto] = await Promise.all([
    rpc<number | null>('anvil_getIntervalMining'),
    rpc<boolean>('anvil_getAutomine'),
  ]);
  return { interval, auto };
}

async function inspect() {
  const blockNumber = await client.getBlockNumber();
  const options = { address, abi, blockNumber } as const;
  const phase = await client.readContract({ ...options, functionName: 'currentPhase' });
  const [[start, length], [next, nextLength], synced, [heights, times, count]] = await Promise.all([
    client.readContract({ ...options, functionName: 'phaseInfo', args: [phase] }),
    client.readContract({ ...options, functionName: 'phaseInfo', args: [phase + 1n] }),
    client.readContract({ ...options, functionName: 'lastSyncPhase' }),
    client.readContract({ ...options, functionName: 'observations', args: [0n, 2n, true] }),
  ]);
  return { blockNumber, phase, start, length, next, nextLength, synced, heights, times, count };
}

test('阶段控制以真实出块、交易和同步观测核对下阶段长度', async ({ page }) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(8000);
  const metadata = await rpc<{ chainId: number; clientVersion: string; forkedNetwork: unknown }>(
    'anvil_metadata',
  );
  expect(metadata.chainId).toBe(31337);
  expect(metadata.clientVersion).toMatch(/^anvil\//i);
  expect(metadata.forkedNetwork).toBeNull();
  expect(await client.getChainId()).toBe(31337);
  const original = await mining();
  const snapshot = await rpc<Hash>('evm_snapshot');
  const control = (name: string) => page.getByTestId('phase-' + name);
  const height = () => client.getBlockNumber();
  async function click(name: string, title: string) {
    await control(name).click({ timeout: 6000 });
    await expect(page.getByRole('status').filter({ hasText: '已完成 · ' + title })).toBeVisible({
      timeout: 10_000,
    });
  }
  async function checkPanel(state: Awaited<ReturnType<typeof inspect>>) {
    await expect(control('block')).toHaveText(String(state.blockNumber));
    await expect(control('number')).toHaveText('阶段 ' + state.phase);
    await expect(control('remaining')).toHaveText(String(state.next - state.blockNumber));
    await expect(
      page.getByText('下阶段预计 ' + state.nextLength + ' 块', { exact: true }),
    ).toBeVisible();
  }
  try {
    await page.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.port === '8545' || (request.method() === 'POST' && url.origin !== endpoint.origin)) {
        await route.abort();
        return;
      }
      await route.continue();
    });
    await page.goto('/#/phase', { waitUntil: 'domcontentloaded', timeout: 12_000 });
    await expect(control('block')).toHaveText(/^\d+$/, { timeout: 12_000 });
    await expect(control('seconds')).toHaveValue('3');
    await click('pause', '暂停出块');
    expect(await mining()).toEqual({ interval: null, auto: false });
    const paused = await inspect();
    await checkPanel(paused);
    const invalid = await client
      .readContract({
        address,
        abi,
        functionName: 'phaseInfo',
        args: [0n],
        blockNumber: paused.blockNumber,
      })
      .catch((error: unknown) => {
        if (!(error instanceof BaseError)) throw error;
        const reverted = error.walk((cause) => cause instanceof ContractFunctionRevertedError);
        if (!(reverted instanceof ContractFunctionRevertedError)) throw error;
        return reverted.data?.errorName;
      });
    expect(invalid).toBe('ZeroPhaseNumber');
    expect(await height()).toBe(paused.blockNumber);
    await click('mine', '挖一块');
    expect(await height()).toBe(paused.blockNumber + 1n);

    await click('auto', '有交易才出块');
    expect(await mining()).toEqual({ interval: null, auto: true });
    const [from] = await rpc<Address[]>('eth_accounts');
    const hash = await rpc<Hash>('eth_sendTransaction', { from, to: from, value: '0x0' });
    await expect.poll(height, { timeout: 5000 }).toBe(paused.blockNumber + 2n);
    expect((await client.getTransactionReceipt({ hash })).status).toBe('success');

    await control('seconds').fill('2');
    await click('speed', '定时出块');
    expect(await mining()).toEqual({ interval: 2, auto: false });
    const timed = await height();
    await expect.poll(height, { timeout: 6000 }).toBeGreaterThan(timed);
    await click('pause', '暂停出块');
    const before = await inspect();
    await click('next', '下一阶段');
    const first = await inspect();
    expect(first.blockNumber).toBe(before.next);
    expect(first.phase).toBe(before.phase + 1n);
    expect(first.length).toBe(before.nextLength);
    expect(await mining()).toEqual({ interval: null, auto: false });
    await checkPanel(first);

    await click('sync', '同步本阶段');
    let baseline = await inspect();
    expect(baseline.count).toBe(first.count + 1n);
    expect(baseline.synced).toBe(baseline.phase);
    expect(baseline.heights[0]).toBe(first.blockNumber + 1n);
    if (baseline.next - baseline.blockNumber > 1n) await expect(control('sync')).toBeDisabled();

    const target = await client.readContract({ abi, address, functionName: 'TARGET_SECONDS' });
    const threshold = await client.readContract({ abi, address, functionName: 'ADJUST_THRESHOLD' });
    const initialProjection = baseline.nextLength;
    await checkPanel(baseline);
    const projections = [];
    for (const seconds of [2n, 1n]) {
      await control('seconds').fill(String(seconds));
      await click('sample', '模拟校准');
      const result = await inspect();
      expect(result.count).toBe(baseline.count + 1n);
      expect(result.heights).toEqual([result.blockNumber, baseline.blockNumber]);
      const blocks = result.heights[0] - result.heights[1];
      const elapsed = result.times[0] - result.times[1];
      expect(blocks).toBeGreaterThan(result.length);
      expect(elapsed).toBe(blocks * seconds);
      const observed = (blocks * target) / elapsed;
      const delta = observed > result.length ? observed - result.length : result.length - observed;
      const adjusted = (delta * 10n ** 18n) / result.length > threshold;
      expect(result.nextLength).toBe(adjusted ? observed || 1n : result.length);
      await checkPanel(result);
      projections.push(result.nextLength);
      baseline = result;
    }
    expect(projections[0]).toBeLessThan(projections[1]);
    await click('next', '下一阶段');
    const applied = await inspect();
    expect(applied.start).toBe(baseline.next);
    expect(applied.length).toBe(baseline.nextLength);
    await checkPanel(applied);
    const events = await client.getContractEvents({
      address,
      abi,
      eventName: 'PhaseSynchronized',
      fromBlock: first.start,
      toBlock: applied.blockNumber,
      strict: true,
    });
    expect(events.map((e) => e.args.nextPhaseBlocks)).toEqual([initialProjection, ...projections]);
    for (const e of events) {
      const state = await client.readContract({
        address,
        abi,
        functionName: 'phaseInfo',
        args: [e.args.phase],
        blockNumber: e.blockNumber,
      });
      expect(state[1]).toBe(e.args.currentPhaseBlocks);
      const next = await client.readContract({
        address,
        abi,
        functionName: 'phaseInfo',
        args: [e.args.phase + 1n],
        blockNumber: e.blockNumber,
      });
      expect(next[1]).toBe(e.args.nextPhaseBlocks);
    }

    await click('auto', '有交易才出块');
    await page.getByTestId('identity-switch').click();
    await page.getByRole('button', { name: '断开钱包' }).click();
    await control('sample').click();
    const status = page.getByRole('status');
    await expect(status.filter({ hasText: '请先连接钱包，再确认同步交易。' })).toBeVisible();
    expect(await mining()).toEqual({ interval: null, auto: true });
    expect(await height()).toBe(applied.blockNumber);

    const requests = await connectRejectingWallet(page);
    await control('sync').click();
    await expect(status.filter({ hasText: '已取消同步交易签名。' })).toContainText(
      '操作中断时 · 手动出块 · #' + applied.blockNumber + ' · 最近同步 阶段 ' + applied.synced,
    );
    expect(requests).toMatchObject([{ from: account('owner'), to: address }]);
    expect(await mining()).toEqual({ interval: null, auto: false });
    expect(await inspect()).toEqual(applied);
  } finally {
    try {
      await rpc('anvil_setIntervalMining', 0);
      await rpc('anvil_setAutomine', false);
      expect(await rpc<boolean>('evm_revert', snapshot)).toBe(true);
    } finally {
      if (original.interval) await rpc('anvil_setIntervalMining', original.interval);
      else await rpc('anvil_setAutomine', original.auto);
      expect(await mining()).toEqual(original);
    }
  }
});
