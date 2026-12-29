import type { Page } from '@playwright/test';
import { decodeErrorResult, encodeFunctionData, numberToHex, parseEventLogs, type Hex } from 'viem';
import rolesFile from '../networks/dev/scenarios.json' with { type: 'json' };
import { endpoint } from './endpoint';
import { recordedFetch, test, expect } from './evidence';
import { account, address, abi, client, rpc, read as readAt } from './launchFixture';

export const group = 'GroupActionExecutor';
export const unit = 10n ** 18n;
const roles = rolesFile.roles;
type Contract = Parameters<typeof address>[0];
export function read<T = bigint>(name: Contract, method: string, ...args: unknown[]) {
  return readAt<T>(name, method, args);
}

async function noPending() {
  const pool = await rpc<{ pending: Record<string, unknown>; queued: Record<string, unknown> }>(
    'txpool_content',
  );
  expect(pool.pending).toEqual({});
  expect(pool.queued).toEqual({});
}

export async function isolated(page: Page, run: () => Promise<void>) {
  const [auto, interval, phase] = await Promise.all([
    rpc<boolean>('anvil_getAutomine'),
    rpc<number | null>('anvil_getIntervalMining'),
    read('Phase', 'currentPhase'),
  ]);
  expect(phase).toBe(BigInt(rolesFile.round) + 3n);
  await noPending();
  let snapshot: Hex | undefined;
  let initial: Hex | undefined;
  try {
    await rpc('anvil_setIntervalMining', 0);
    initial = (await client.getBlock()).hash;
    snapshot = await rpc<Hex>('evm_snapshot');
    await rpc('anvil_setAutomine', true);
    page.setDefaultTimeout(12000);
    await page.setViewportSize({ width: 320, height: 720 });
    await page.route('**/*', (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.port === '8545' || (request.method() === 'POST' && url.origin !== endpoint.origin))
        return route.abort();
      return route.continue();
    });
    await page.goto('/#/governance', { waitUntil: 'domcontentloaded' });
    await run();
    await noPending();
  } finally {
    try {
      if (snapshot) {
        try {
          if (!page.isClosed()) await page.goto('about:blank');
          await rpc('anvil_setAutomine', false);
          await rpc('anvil_mine', '0x1');
        } finally {
          expect(await rpc('evm_revert', snapshot)).toBe(true);
        }
        expect((await client.getBlock()).hash).toBe(initial);
        await noPending();
      }
    } finally {
      if (interval) await rpc('anvil_setIntervalMining', interval);
      else await rpc('anvil_setAutomine', auto);
    }
  }
}

export async function select(page: Page, role: string) {
  await page.getByTestId('identity-switch').click();
  await page.getByTestId('identity-' + role).click();
  await expect(page.getByTestId('identity-switch')).toContainText(
    '#' + roles.find((r) => r.id === role)!.memberId,
  );
}
export async function checkWidth(page: Page) {
  expect(await page.locator('html').evaluate((el) => el.scrollWidth)).toBe(320);
  const dialog = page.getByRole('dialog');
  if (await dialog.isVisible())
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
}
export async function latest(page: Page) {
  const button = page.locator('.gov .address-copy').last();
  await expect(button).toHaveAttribute('title', /^0x[0-9a-fA-F]{64}$/);
  const hash = (await button.getAttribute('title')) as Hex;
  const [tx, receipt] = await Promise.all([
    client.getTransaction({ hash }),
    client.getTransactionReceipt({ hash }),
  ]);
  expect(receipt.status).toBe('success');
  expect(tx.hash).toEqual(receipt.transactionHash);
  expect(tx.from.toLowerCase()).toBe(receipt.from.toLowerCase());
  expect(tx.to?.toLowerCase()).toBe(receipt.to?.toLowerCase());
  const events = (contract: Contract, eventName: string, emitter = address(contract)) =>
    parseEventLogs({
      abi: abi(contract),
      eventName,
      logs: receipt.logs.filter((log) => log.address.toLowerCase() === emitter.toLowerCase()),
    }).map((evt) => evt.args);
  return { tx, receipt, events };
}
export async function rejected(
  contract: Contract,
  functionName: string,
  args: unknown[],
  expected: string,
  from = account('governor'),
) {
  const input = {
    from,
    to: address(contract),
    data: encodeFunctionData({ abi: abi(contract), functionName, args }),
  };
  const response = await recordedFetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'eth_call', params: [input, 'latest'] }),
  });
  const result = await response.json();
  expect(result.error?.data).toMatch(/^0x/);
  const decoded = decodeErrorResult({
    abi: [...abi(contract), ...abi(group), ...abi('GroupServiceExecutor'), ...abi('LpExecutor')],
    data: result.error.data,
  });
  await test.info().attach(expected + '.json', {
    body: JSON.stringify({ input, result, decoded }, (_, v) =>
      typeof v === 'bigint' ? String(v) : v,
    ),
    contentType: 'application/json',
  });
  expect(decoded.errorName).toBe(expected);
  return decoded.args;
}

export async function nextRound(page: Page, round: bigint) {
  const [start] = await read<bigint[]>('Phase', 'phaseInfo', round + 1n);
  const remaining = start - (await client.getBlockNumber());
  expect(remaining).toBeGreaterThan(0n);
  await rpc('anvil_mine', numberToHex(remaining));
  expect(await read('Vote', 'currentRound')).toBe(round + 1n);
  await expect(page.getByTestId('overview-round')).toHaveText('投票第 ' + (round + 1n) + ' 轮');
}
