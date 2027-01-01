import {
  decodeErrorResult,
  encodeFunctionData,
  formatUnits,
  getAddress,
  parseEventLogs,
  type Address,
  type Hex,
} from 'viem';
import { endpoint } from './endpoint';
import { recordedFetch, expect, test } from './evidence';
import { expectedNumber } from './numbers';
import manifest from '../networks/dev/manifest.json' with { type: 'json' };
import roles from '../networks/dev/scenarios.json' with { type: 'json' };
import snapshot from '../networks/dev/airdrop.json' with { type: 'json' };
import { abi, account, address, client, earnLaunchRight, read, rpc, token } from './launchFixture';
function num(value: bigint) {
  const [whole, frac] = formatUnits(value, 18).split('.');
  return BigInt(whole).toLocaleString('zh-CN') + (frac ? '.' + frac : '');
}
async function isolated(body: () => Promise<void>) {
  const auto = await rpc<boolean>('anvil_getAutomine');
  const interval = await rpc<number | null>('anvil_getIntervalMining');
  const snap = await rpc<Hex>('evm_snapshot');
  try {
    await rpc('anvil_setIntervalMining', 0);
    await rpc('anvil_setAutomine', true);
    await body();
  } finally {
    expect(await rpc('evm_revert', snap)).toBe(true);
    if (interval) await rpc('anvil_setIntervalMining', interval);
    else await rpc('anvil_setAutomine', auto);
  }
}
async function logs(name: keyof typeof manifest.contracts, first: bigint) {
  const events = await client.getLogs({
    address: address(name),
    fromBlock: first,
    toBlock: 'latest',
  });
  return parseEventLogs({ abi: abi(name), logs: events });
}
async function revert(
  name: keyof typeof manifest.contracts,
  method: string,
  args: unknown[],
  from: Address,
) {
  const input = {
    from,
    to: address(name),
    data: encodeFunctionData({ abi: abi(name), functionName: method, args }),
  };
  const res = await recordedFetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [input, 'latest'] }),
  });
  const error = decodeErrorResult({ abi: abi(name), data: (await res.json()).error.data });
  await test.info().attach('revert-' + method, {
    body: JSON.stringify(error, (_k, v) => (typeof v === 'bigint' ? String(v) : v)),
  });
  return error;
}
test('创世空投 · 按未用份额复算，签名后核对余额、事件与重复铸造错误', async ({ page }) =>
  isolated(async () => {
    const entry = snapshot.entries[manifest.params.seedMemberCount];
    const sender = getAddress(entry.account);
    const share = BigInt(entry.share);
    const balance = () => read('LOVE20Token', 'balanceOf', [sender]);
    type Info = {
      totalRemainingShare: bigint;
      remainingAmount: bigint;
      totalClaimedAmount: bigint;
    };
    const info = () => read<Info>('AirdropDistributor', 'airdropInfo', [token]);
    const before = await info();
    const funds = await balance();
    const expected = (before.remainingAmount * share) / before.totalRemainingShare;
    expect(expected).toBeGreaterThan(0n);
    expect(
      await read('AirdropDistributor', 'claimableAmount', [token, sender, share, entry.proof]),
    ).toBe(expected);
    const ui = (id: string) => page.getByTestId(id);
    await page.setViewportSize({ width: 320, height: 750 });
    await page.goto('/#/airdrop');
    await ui('identity-switch').click();
    const claim = encodeFunctionData({
      abi: abi('AirdropDistributor'),
      functionName: 'claim',
      args: [token, share, entry.proof],
    });
    await page.exposeFunction(
      'claimRequest',
      async ({ method, params = [] }: { method: string; params?: unknown[] }) => {
        if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [sender];
        if (method === 'eth_sendTransaction') {
          expect(params[0]).toMatchObject({
            from: sender,
            to: address('AirdropDistributor'),
            data: claim,
          });
        } else if (!['eth_chainId', 'eth_getBlockByNumber'].includes(method)) throw Error(method);
        return rpc(method, ...params);
      },
    );
    await page.evaluate(() => {
      Object.assign(window, {
        ethereum: { on() {}, removeListener() {}, request: Reflect.get(window, 'claimRequest') },
      });
    });
    await page.getByRole('button', { name: '连接钱包', exact: true }).click();
    await expect(page.getByTestId('identity-switch')).toHaveText('选择 NFT');
    await page.goto('/#/airdrop');
    await expect(ui('airdrop-quote')).toHaveText(expectedNumber(expected) + ' TestLOVE20');
    const start = await client.getBlockNumber();
    await ui('airdrop-send').click();
    await expect(ui('airdrop-received')).toHaveText(expectedNumber(expected) + ' TestLOVE20');
    const after = await info();
    expect(after.totalClaimedAmount - before.totalClaimedAmount).toBe(expected);
    expect(before.remainingAmount - after.remainingAmount).toBe(expected);
    expect((await balance()) - funds).toBe(expected);
    expect(
      (await logs('AirdropDistributor', start + 1n)).find((e) => e.eventName === 'AirdropClaimed')
        ?.args,
    ).toEqual({
      tokenAddress: token,
      claimer: sender,
      share,
      amount: expected,
      remainingShare: before.totalRemainingShare - share,
    });
    expect(
      await revert('AirdropDistributor', 'claim', [token, share, entry.proof], sender),
    ).toMatchObject({ errorName: 'AirdropAlreadyClaimed', args: [token, sender] });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  }));

test('结算维护取消无人获得的加速池，代币信息还原预留变化', async ({ page }) =>
  isolated(async () => {
    const round = BigInt(roles.round);
    const ui = (id: string) => page.getByTestId(id);
    const value = (name: string) => read('Mint', name, [token]);
    const before = await value('reservedAvailable');
    const total = await value('totalRewardCancelled');
    const gov = await read('Mint', 'govReward', [token, round]);
    expect(await read('Vote', 'totalVoterBoost', [token, round])).toBe(0n);
    const reduction = gov - gov / 2n;
    const available = await value('rewardAvailable');
    const current = await read('Phase', 'currentPhase');
    await page.goto('/#/apps');
    await ui('open-maintain').click();
    await ui('maintain-Mint-cancelUnusedBoostReward').click();
    await ui('maintain-round').fill(String(current));
    await ui('maintain-send').click();
    await expect(page.getByRole('alert')).toContainText('RoundNotEnded');
    expect(
      await revert('Mint', 'cancelUnusedBoostReward', [token, current], account('member')),
    ).toMatchObject({ errorName: 'RoundNotEnded', args: [current] });
    expect(await value('reservedAvailable')).toBe(before);
    await ui('maintain-round').fill(String(round));
    const block = await client.getBlockNumber();
    await ui('maintain-send').click();
    await expect(page.locator('.community-confirm')).toContainText('交易已确认');
    expect(await value('reservedAvailable')).toBe(before - reduction);
    expect(await value('totalRewardCancelled')).toBe(total + reduction);
    expect(await value('rewardAvailable')).toBe(available + reduction);
    const cancelled = (await logs('Mint', block + 1n)).find(
      (e) => e.eventName === 'RewardCancelled',
    );
    expect(cancelled?.args).toMatchObject({
      tokenAddress: token,
      round,
      amount: reduction,
      totalRewardCancelled: total + reduction,
    });
    await ui('nav-apps').click();
    await ui('open-token').click();
    await page.getByText('完整数值').click();
    for (const [key, n] of [
      ['reserved', before - reduction],
      ['cancelled', total + reduction],
      ['available', available + reduction],
    ] as const)
      await expect(ui('token-' + key)).toHaveText(num(n));
    await page.getByText('按来源查看销毁').click();
    await expect(page.getByText('成员 NFT 铸造销毁')).toBeVisible();
    await expect(page.getByText('质押合约销毁 · 父币')).toBeVisible();
  }));

test('按实际治理激励累计发射次数，发射快照子币并登记地址', async ({ page }) => {
  test.setTimeout(210000);
  await isolated(async () => {
    const { round, receipts, credit, threshold } = await earnLaunchRight();
    await test.info().attach('earned-launch-right.json', {
      body: JSON.stringify({ round, receipts, credit, threshold }, (_k, v) =>
        typeof v === 'bigint' ? String(v) : v,
      ),
    });
    const ui = (id: string) => page.getByTestId(id);
    const sender = account('governor');
    await page.setViewportSize({ width: 320, height: 736 });
    await page.goto('/#/launch');
    await ui('identity-switch').click();
    await ui('identity-governor').click();
    await expect(ui('launch-count')).toHaveText('1');
    const [max, supply, ratio] = await Promise.all([
      read('LOVE20Token', 'MAX_SUPPLY'),
      read('LOVE20Token', 'totalSupply'),
      read('Launch', 'LAUNCH_COUNT_THRESHOLD_RATIO'),
    ]);
    const scale = 10n ** 18n;
    const nextThreshold = ((max - supply) * ratio + scale - 1n) / scale;
    await expect(page.getByText('当前每次门槛').locator('..').locator('b')).toHaveText(
      expectedNumber(nextThreshold) + ' TestLOVE20',
    );
    await ui('launch-symbol').fill('1ABCDE');
    await expect(ui('launch-review')).toBeDisabled();
    expect(
      await revert('Launch', 'launchToken', ['1ABCDE', token, 5n, sender, 0, '0x'], sender),
    ).toMatchObject({ errorName: 'InvalidTokenSymbolCharacters' });
    await ui('launch-symbol').fill('读书');
    await ui('launch-mode').selectOption('drop');
    await ui('launch-root').fill(snapshot.merkleRoot);
    await ui('launch-round').fill(String(round));
    const before = await client.getBlockNumber();
    await ui('launch-review').click();
    await ui('launch-send').click();
    await expect(page.getByText('已发射 · Test读书')).toBeVisible();
    const child = await read<Address>('Launch', 'tokenAddressBySymbol', ['Test读书']);
    const distributor = address('AirdropDistributor');
    const received = await read('LOVE20Token', 'balanceOf', [distributor], child);
    expect(received).toBe(await read('Launch', 'LAUNCH_AMOUNT'));
    expect(await read('Launch', 'remainingLaunchCount', [token, 5n])).toBe(0n);
    expect(await read('Launch', 'issuedLaunchCount', [token])).toBe(1n);
    expect(
      (await logs('Launch', before + 1n)).find((e) => e.eventName === 'TokenLaunched')?.args,
    ).toMatchObject({
      symbol: 'Test读书',
      parentTokenAddress: token,
      launcherMemberId: 5n,
      distributor,
      tokenAddress: child,
    });
    await page.getByText('登记快照 URI').click();
    const uri = 'ipfs://example/snapshot.json';
    await ui('airdrop-uri').fill(uri);
    await page.getByRole('button', { name: '更新快照 URI' }).click();
    await expect(page.locator('.community-confirm')).toContainText('交易已确认');
    expect(await read('AirdropDistributor', 'airdropInfo', [child])).toMatchObject({
      snapshotUri: uri,
      merkleRoot: snapshot.merkleRoot,
      remainingAmount: received,
    });
    const updated = (await logs('AirdropDistributor', before + 1n)).find(
      (e) => e.eventName === 'AirdropSnapshotUriUpdated',
    );
    expect(updated?.args).toMatchObject({
      tokenAddress: child,
      snapshotUri: uri,
      prevSnapshotUri: '',
    });
    await ui('community-switch').click();
    await page.getByRole('dialog').getByText('Test读书', { exact: true }).click();
    await expect(ui('community-switch')).toHaveText('Test读书');
    await page.goto('/#/actions?id=1&chain=31337&token=' + token);
    await expect(ui('community-switch')).toHaveText('TestLOVE20');
    await expect(page.getByRole('heading', { name: '社群内容共创 #1', exact: true })).toBeVisible();
    await page.goto('/#/actions?id=1&chain=56&token=' + child);
    await expect(ui('community-switch')).toHaveText('TestLOVE20');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  });
});
