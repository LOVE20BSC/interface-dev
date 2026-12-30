import { readFileSync } from 'node:fs';
import { expect, recordedFetch, test } from './evidence';
import {
  createPublicClient,
  erc20Abi,
  getAddress,
  http,
  parseAbi,
  parseUnits,
  type Hex,
} from 'viem';
import { partnerPayout } from './chain';
import { endpoint } from './endpoint';
import { rejected } from './governanceFixture';
import { account } from './launchFixture';

const client = createPublicClient({
  cacheTime: 0,
  transport: http(endpoint.href, { fetchFn: recordedFetch, retryCount: 0, timeout: 4000 }),
});
function rpc<T>(method: string, ...params: unknown[]) {
  return client.request<{ Parameters: unknown[]; ReturnType: T }>({ method, params });
}

const { contracts } = JSON.parse(
  readFileSync(new URL('../networks/dev/manifest.json', import.meta.url), 'utf8'),
);
const scenarios = JSON.parse(
  readFileSync(new URL('../networks/dev/scenarios.json', import.meta.url), 'utf8'),
);
const history = BigInt(scenarios.round);
const token = getAddress(contracts.LOVE20Token.address);
const partner = account('partner');
const balance = (blockNumber: bigint) =>
  client.readContract({
    address: token,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [partner],
    blockNumber,
  });
const service = {
  address: getAddress(contracts.GroupServiceExecutor.address),
  abi: parseAbi([
    'event PartnerPaid(address indexed serviceTokenAddress,uint256 indexed serviceActionId,uint256 round,uint256 indexed groupId,address sourceTokenAddress,uint256 sourceActionId,uint256 partnerId,uint256 amount)',
    'event PartnersChanged(address indexed sourceTokenAddress,uint256 indexed sourceActionId,uint256 round,uint256 indexed groupId,uint256[] partnerIds,uint256[] ratios,uint256[] prevPartnerIds,uint256[] prevRatios)',
    'function currentVerifyRound() view returns (uint256)',
    'function partners(address,uint256,uint256,uint256) view returns (uint256[],uint256[])',
    'function partnerRewardBySourceActionIdByGroupId(address,uint256,uint256,uint256,uint256,uint256) view returns (uint256,bool)',
  ]),
};
const shares = (round: bigint) =>
  client.readContract({
    ...service,
    functionName: 'partners',
    args: [token, round, 1n, 1n],
  });
const rewardKey = (id: bigint) => [token, history, id, 1n, 1n, 4n] as const;
const reward = (id: bigint) =>
  client.readContract({
    ...service,
    functionName: 'partnerRewardBySourceActionIdByGroupId',
    args: rewardKey(id),
  });

test('合伙人核对并铸造两项历史分账，群主更新当前轮分成', async ({ page }) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(10_000);
  const metadata = await rpc<{ chainId: number; clientVersion: string; forkedNetwork: unknown }>(
    'anvil_metadata',
  );
  expect(metadata.chainId).toBe(31337);
  expect(metadata.clientVersion).toMatch(/^anvil\//i);
  expect(metadata.forkedNetwork).toBeNull();
  expect(await client.getChainId()).toBe(31337);
  const interval = await rpc<number | null>('anvil_getIntervalMining');
  const auto = await rpc<boolean>('anvil_getAutomine');
  const snapshot = await rpc<Hex>('evm_snapshot');
  const ui = (name: string) => page.getByTestId('partner-' + name);
  const action = ui('group-1').getByTestId('partner-action-1');
  async function select(role: 'partner' | 'owner', round: bigint) {
    await page.getByTestId('identity-switch').click();
    await page.getByTestId('identity-' + role).click();
    await ui('round').click();
    await ui('round-input').fill(String(round));
    await ui('round-input').press('Enter');
    await expect(ui('round')).toHaveText('第 ' + round + ' 轮');
    await ui(role === 'partner' ? 'partnered' : 'owned').click();
    await expect(action).toBeVisible({ timeout: 10_000 });
  }

  try {
    await rpc('anvil_setIntervalMining', 0);
    await rpc('anvil_setAutomine', true);
    await page.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.port === '8545' || (request.method() === 'POST' && url.origin !== endpoint.origin)) {
        return route.abort();
      }
      await route.continue();
    });
    await page.goto('/#/partner', { waitUntil: 'domcontentloaded' });
    await select('partner', history);
    await expect(action).toContainText('30%');

    for (const [id, amount] of [
      [3n, '163,174.010947850563046741'],
      [4n, '41,490.514024734484310994'],
    ] as const) {
      await test.step('合伙人 #4 核验并铸造服务 #' + id, async () => {
        const wei = parseUnits(amount.replaceAll(',', ''), 18);
        const start = await client.getBlockNumber();
        const [payout, before] = await Promise.all([
          partnerPayout(history, id, start),
          balance(start),
        ]);
        expect(payout).toBe(wei);
        const display = amount + ' TestLOVE20';
        const row = action.getByTestId('partner-service-' + token.toLowerCase() + '-' + id);
        const mint = action.getByTestId('partner-mint-' + id);
        expect(await reward(id)).toEqual([wei, false]);
        await expect(row).toContainText(amount.split('.')[0] + ' TestLOVE20');
        await expect(row).toContainText('可铸造');
        await row.click();
        await expect(ui('proof-match')).toHaveText('复算结果与链上一致', { timeout: 10_000 });
        await expect(ui('proof-amount')).toHaveText(display);
        const total = '2,700,001.620000405000054 TestLOVE20';
        await expect(ui('total-weight')).toHaveText(total);
        await expect(ui('group-weight')).toHaveText(total);
        await expect(ui('contributions')).toHaveText('按行动核对贡献');
        await ui('contributions').click();
        await expect(ui('contributions-match')).toHaveText('两项合计均与链上一致');
        for (const [source, title, weight] of [
          ['1', '社群内容共创 #1', '1,800,001.080000270000036 TestLOVE20'],
          ['2', '新成员答疑 #2', '900,000.540000135000018 TestLOVE20'],
        ] as const) {
          const contribution = ui('contribution-' + source);
          await expect(contribution.getByText(title, { exact: true })).toBeVisible();
          await expect(contribution.getByText(weight, { exact: true })).toHaveCount(2);
        }
        await expect(ui('action-2')).toHaveCount(0);
        await row.click();
        await mint.click();
        await expect(ui('success')).toContainText('合伙人激励已铸造', { timeout: 15_000 });
        await expect(ui('success')).toContainText(display);
        await ui('close').click();
        expect(await reward(id)).toEqual([wei, true]);
        const paid = await client.getContractEvents({
          ...service,
          eventName: 'PartnerPaid',
          args: { serviceActionId: id, groupId: 1n },
          fromBlock: start + 1n,
          strict: true,
        });
        expect(paid.map((x) => x.args)).toEqual([
          {
            serviceTokenAddress: token,
            serviceActionId: id,
            round: history,
            groupId: 1n,
            sourceTokenAddress: token,
            sourceActionId: 1n,
            partnerId: 4n,
            amount: wei,
          },
        ]);
        expect(await balance(paid[0].blockNumber)).toBe(before + payout);
        expect(
          await rejected(
            'GroupServiceExecutor',
            'mintPartnerRewardBySourceActionIdByGroupId',
            [...rewardKey(id)],
            'PartnerRewardAlreadyMinted',
            partner,
          ),
        ).toEqual([token, id, history, 1n, 1n, 4n]);
        await expect(row).toContainText('已铸造');
        await expect(mint).toHaveCount(0);
      });
    }

    await test.step('群主 #1 修改行动 #1 的本轮配置并核对历史轮', async () => {
      const current = await client.readContract({ ...service, functionName: 'currentVerifyRound' });
      expect(current).toBeGreaterThan(history);
      await select('owner', current);
      await ui('edit-1').click();
      await expect(ui('id-0')).toHaveValue('4');
      await expect(ui('percent-0')).toHaveValue('25');
      await expect(ui('id-1')).toHaveValue('3');
      await expect(ui('percent-1')).toHaveValue('10');
      await ui('review').click();
      await expect(ui('error')).toHaveText('请先修改名单或分成比例。');
      const before = await shares(current);
      await ui('percent-0').fill('0');
      await ui('review').click();
      await expect(ui('error')).toHaveText('每人比例须大于 0，最多 16 位小数，合计不超过 100%。');
      expect(
        await rejected(
          'GroupServiceExecutor',
          'setPartners',
          [token, 1n, 1n, before[0], [0n, before[1][1]]],
          'ZeroPartnerRatio',
          account('owner'),
        ),
      ).toEqual([4n]);
      expect(await shares(current)).toEqual(before);
      await ui('percent-0').fill('12.56789');
      await ui('review').click();
      await expect(ui('confirmation')).toContainText('12.56789%');
      await expect(ui('confirmation')).toContainText('22.56789%');
      const start = await client.getBlockNumber();
      await ui('confirm').click();
      await expect(ui('success')).toContainText('分账已更新', { timeout: 15_000 });
      await ui('close').click();
      await expect(action).toContainText('12.56%');
      await expect(action).toContainText('22.56%');
      expect(await shares(current)).toEqual([
        [4n, 3n],
        [parseUnits('0.1256789', 18), parseUnits('0.1', 18)],
      ]);
      const changed = await client.getContractEvents({
        ...service,
        eventName: 'PartnersChanged',
        fromBlock: start + 1n,
        strict: true,
      });
      const [partnerIds, ratios] = await shares(current);
      expect(changed.map((x) => x.args)).toEqual([
        {
          sourceTokenAddress: token,
          sourceActionId: 1n,
          round: current,
          groupId: 1n,
          partnerIds,
          ratios,
          prevPartnerIds: before[0],
          prevRatios: before[1],
        },
      ]);
      expect(await shares(history)).toEqual([
        [4n, 3n],
        [parseUnits('0.3', 18), parseUnits('0.15', 18)],
      ]);
    });
  } finally {
    try {
      await rpc('anvil_setAutomine', false);
      expect(await rpc<boolean>('evm_revert', snapshot)).toBe(true);
    } finally {
      if (interval) await rpc('anvil_setIntervalMining', interval);
      else await rpc('anvil_setAutomine', auto);
    }
  }
});
