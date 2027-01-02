import type { Page } from '@playwright/test';
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  formatEther,
  getAddress,
  numberToHex,
  parseAbiParameters,
  type Address,
  type Hex,
} from 'viem';
import { test, expect } from './evidence';
import { expectedNumber } from './numbers';
import {
  abi,
  account,
  address,
  client,
  connectOwnerWallet,
  connectRejectingWallet,
  deployExtraExecutor,
  earnLaunchRight,
  read as readAt,
  rpc,
  token,
} from './launchFixture';
import {
  checkWidth,
  group,
  isolated,
  latest,
  nextRound,
  read,
  rejected,
  select,
  unit,
} from './governanceFixture';

test('创建提案时钱包拒签，保留草稿且链上没有新提案', async ({ page }) => {
  await isolated(page, async () => {
    await nextRound(page, await read('Vote', 'currentRound'));
    const owner = account('owner');
    const requests = await connectRejectingWallet(page);
    await page.goto('/#/governance?view=create');
    await ui(page, 'type').selectOption('other');
    const title = page.getByTestId('gov-title');
    await title.fill('拒签后保留草稿');
    await page.getByTestId('gov-details').fill('拒签检查');
    await page.getByRole('button', { name: '使用当前钱包' }).click();
    const proposals = () => read('Submit', 'proposalIds', token, 0n, 0n, false);
    const before = await proposals();
    const nonce = await client.getTransactionCount({ address: owner });
    await page.getByTestId('gov-create-send').click();
    await expect(page.getByText('已取消签名，可继续编辑。')).toBeVisible();
    expect(requests).toMatchObject([{ from: owner, to: address('Submit') }]);
    await expect(page.getByTestId('gov-success')).toHaveCount(0);
    await expect(title).toHaveValue('拒签后保留草稿');
    await expect(page.getByTestId('gov-details')).toHaveValue('拒签检查');
    expect(await proposals()).toEqual(before);
    expect(await client.getTransactionCount({ address: owner })).toBe(nonce);
  });
});

test('钱包推举 #2 使用预估 Gas，交易回滚后可以重试', async ({ page }) => {
  await isolated(page, async () => {
    const round = await read('Vote', 'currentRound');
    await nextRound(page, round);
    const lowLimit = numberToHex(359754n);
    let override = true;
    await connectOwnerWallet(page, (tx) =>
      rpc<Hex>('eth_sendTransaction', { ...tx, gas: override ? lowLimit : (tx.gas ?? lowLimit) }),
    );
    await page.goto('/#/governance?view=endorse&id=2');
    const submit = page.getByTestId('gov-submit-2');
    await submit.click();
    await expect(page.locator('.gov-notice[role="alert"]')).toContainText('交易失败');
    const submitted = () => read('Submit', 'proposalIdBySubmitterId', token, round + 1n, 1n);
    expect(await submitted()).toBe(0n);
    override = false;
    await submit.click();
    await expect(page.getByTestId('gov-success')).toHaveText('已推举提案 #2');
    expect(await submitted()).toBe(2n);
  });
});

test('轮次切换后推举原提案、创建即推举、保留零票项与唯一名额', async ({ page }) => {
  await isolated(page, async () => {
    const ui = (name: string) => page.getByTestId('gov-' + name);
    await select(page, 'governor');
    const old = await read<bigint>('Vote', 'currentRound');
    const round = old + 1n;
    await nextRound(page, old);
    const key = [token, round];
    await ui('endorse').click();
    await page.getByRole('textbox', { name: '提案编号' }).fill('#1');
    await page.getByRole('button', { name: '查找' }).click();
    await ui('row-1')
      .getByRole('link', { name: /社群内容共创/ })
      .click();
    await expect(page).toHaveURL(/#\/governance[?]view=endorse&id=1$/);
    await expect(ui('row-1').locator('[data-testid="gov-submit-1"], .ov-prose')).toHaveText([
      '推举 #1',
      /撰写和校对社群指南/,
    ]);
    expect(await read('Submit', 'proposalIdBySubmitterId', ...key, 5n)).toBe(0n);
    const panels = ui('row-1').locator('.gov-content > details[open]');
    await expect(panels).toHaveCount(2);
    await named(page, '提案人 ?').click();
    const help = page.getByRole('dialog', { name: '提案人' });
    await expect(help).toContainText('推举前核对');
    await help.getByRole('button', { name: '关闭' }).click();
    await expect(panels).toHaveCount(2);
    await ui('submit-1').click();
    await expect(ui('success')).toContainText('已推举提案 #1');
    const submitted = await latest(page);
    expect(submitted.events('Submit', 'ProposalSubmitted')).toEqual([
      { tokenAddress: token, round, submitterId: 5n, proposalId: 1n },
    ]);
    expect(await read('Submit', 'proposalIdBySubmitterId', ...key, 5n)).toBe(1n);
    expect(
      await rejected('Submit', 'submit', [token, 5n, 2n, '0x', round], 'MemberAlreadySubmitted'),
    ).toEqual([token, round, 5n]);
    expect(
      await rejected('Vote', 'vote', [token, 5n, [1n], [unit], [], old], 'RoundNotCurrent'),
    ).toEqual([old, round]);
    await named(page, '返回').click();
    await expect(page.getByRole('link', { name: '返回治理' })).toHaveCount(0);
    await select(page, 'owner');
    await ui('create').click();
    await expect(page).toHaveURL(/#\/create$/);
    await expect(page.locator('h1')).toHaveText('创建提案');
    await named(page, '返回').click();
    await expect(page.locator('h1')).toHaveText('推举提案');
    await ui('create').click();
    const title = '公开社区周报';
    const details = '每周整理社区参与记录。';
    await expect(ui('type')).toHaveValue('group');
    await expect(ui('type').locator('option')).toHaveText([
      '链群行动',
      '链群服务',
      'LP 行动',
      '普通提案',
    ]);
    await ui('type').selectOption('other');
    const advanced = named(page, '高级选项 · 外部执行器');
    await expect(advanced).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByText('creationData')).toHaveCount(0);
    await expect(page.getByText('submitData')).toHaveCount(0);
    await ui('title').fill(title);
    await ui('details').fill(details);
    await named(page, '提案标题 ?').click();
    await expect(page.getByRole('dialog', { name: '提案标题' })).toContainText('256');
    await page.keyboard.press('Escape');
    await expect(ui('title')).toHaveValue(title);
    await page.getByRole('button', { name: '使用当前钱包' }).click();
    await advanced.click();
    await ui('submitData').fill('0x123');
    await advanced.click();
    await expect(ui('executor')).toHaveValue(account('owner'));
    const [, count] = await read<[bigint[], bigint]>('Submit', 'proposalIds', token, 0n, 0n, false);
    const proposalId = count + 1n;
    await ui('create-send').click();
    await expect(ui('success')).toContainText('已创建并推举 #' + proposalId);
    const created = await latest(page);
    expect(decodeFunctionData({ abi: abi('Submit'), data: created.tx.input }).args).toEqual([
      token,
      1n,
      { title, details, executor: account('owner'), executorMode: 0, creationData: '0x' },
      '0x',
      round,
    ]);
    expect(created.events('Submit', 'ProposalCreated')).toEqual([
      {
        tokenAddress: token,
        proposalId,
        authorId: 1n,
        title,
        details,
        executor: account('owner'),
        executorMode: 0,
        creationData: '0x',
      },
    ]);
    expect(created.events('Submit', 'ProposalSubmitted')).toEqual([
      { tokenAddress: token, round, submitterId: 1n, proposalId },
    ]);
    expect(await read('Submit', 'submitInfos', ...key, 0n, 10n, false)).toEqual([
      [
        { submitterId: 5n, proposalId: 1n },
        { submitterId: 1n, proposalId },
      ],
      2n,
    ]);
    expect(await read('Vote', 'voteAmountByProposalId', ...key, proposalId)).toBe(0n);
    await page.getByTestId('nav-governance').click();
    await expect(ui('row-' + proposalId)).toContainText(title);
    await expect(ui('row-' + proposalId)).toContainText('0 票');
    await page.getByRole('link', { name: '我的治理记录' }).click();
    await expect(ui('row-' + proposalId)).toContainText('我推举的');
    await checkWidth(page);
  });
});

const lp = 'LpExecutor';
const service = 'GroupServiceExecutor';
const groupTuple = parseAbiParameters(
  '(address,uint256,uint256,uint256,uint256,uint256,uint256,string[],string[])',
);
const lpTuple = parseAbiParameters('(address,uint256)');
const serviceTuple = parseAbiParameters('(address,uint256,uint256,uint256[])');
const text = '按公布的规则开放社群参与。';
const ui = (page: Page, name: string) => page.getByTestId('gov-' + name);
const named = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function openForm(page: Page, type: string, title: string) {
  await page.getByTestId('nav-governance').click();
  await ui(page, 'endorse').click();
  await ui(page, 'create').click();
  await ui(page, 'type').selectOption(type);
  await ui(page, 'title').fill(title);
  await ui(page, 'details').fill(text);
}

function callbackBody(title: string, executor: Address, creationData: Hex) {
  return { title, details: text, executor, executorMode: 1, creationData };
}
async function create(
  page: Page,
  round: bigint,
  body: ReturnType<typeof callbackBody>,
  data: Hex = '0x',
) {
  const [[, count], total, minRatio, power, owner] = await Promise.all([
    read<[bigint[], bigint]>('Submit', 'proposalIds', token, 0n, 0n, false),
    read('Stake', 'totalGovPower', token, round),
    read('Submit', 'SUBMIT_MIN_RATIO'),
    read('Stake', 'govPower', token, round, 5n),
    read<Address>('MemberNFT', 'ownerOf', 5n),
  ]);
  const id = count + 1n;
  const threshold = (total * minRatio + unit - 1n) / unit;
  expect(power).toBeGreaterThanOrEqual(threshold);
  expect(owner).toBe(account('governor'));
  expect(await read('Submit', 'currentRound')).toBe(round);
  expect(await read('Submit', 'proposalIdBySubmitterId', token, round, 5n)).toBe(0n);
  const rule = page.locator('.gov-card').first();
  await expect(rule).toContainText(expectedNumber(threshold) + ' 票');
  if (expectedNumber(threshold).replaceAll(',', '') !== formatEther(threshold)) {
    await rule.getByTestId('gov-submit-line').getByRole('button').first().click();
    const exact = page.getByRole('dialog', { name: '完整数值' });
    await expect(exact.locator('b')).toHaveText(formatEther(threshold));
    await exact.getByRole('button', { name: '关闭' }).click();
  }
  await expect(rule.locator('.ov-info').filter({ hasText: '治理权' }).locator('strong')).toHaveText(
    expectedNumber(power),
  );
  await checkWidth(page);
  await ui(page, 'create-send').click();
  await expect(ui(page, 'success')).toContainText('已创建并推举 #' + id);
  const confirmed = await latest(page);
  expect(getAddress(confirmed.tx.from)).toBe(owner);
  expect(getAddress(confirmed.tx.to!)).toBe(address('Submit'));
  expect(decodeFunctionData({ abi: abi('Submit'), data: confirmed.tx.input })).toEqual({
    functionName: 'submitNewProposal',
    args: [token, 5n, body, data, round],
  });
  expect(confirmed.events('Submit', 'ProposalCreated')).toEqual([
    { tokenAddress: token, proposalId: id, authorId: 5n, ...body },
  ]);
  expect(confirmed.events('Submit', 'ProposalSubmitted')).toEqual([
    { tokenAddress: token, round, submitterId: 5n, proposalId: id },
  ]);
  expect(await read('Submit', 'proposalInfosByProposalIds', token, [id])).toEqual([
    { head: { id, author: 5n, createAtBlock: confirmed.receipt.blockNumber }, body },
  ]);
  expect(await read('Submit', 'proposalCreatedRound', token, id)).toBe(round);
  expect(await read('Submit', 'proposalIdBySubmitterId', token, round, 5n)).toBe(id);
  await expect(ui(page, 'create-send')).toBeDisabled();
  await ui(page, 'success').locator('..').getByRole('link', { name: '我的治理记录' }).click();
  const row = ui(page, 'row-' + id);
  await expect(row).toContainText(body.title);
  await expect(row).toContainText('我推举的');
  await expect(row).toContainText('我投出的票 0');
  await row.locator('.ov-row').click();
  await expect(row).toContainText(text);
  await checkWidth(page);
  return { ...confirmed, row, id };
}

test('创建提案时逐项提示特殊值与取值范围，修正后才允许推举', async ({ page }) => {
  await isolated(page, async () => {
    await select(page, 'governor');
    await nextRound(page, await read('Vote', 'currentRound'));
    await openForm(page, 'group', '检查提案参数');
    const send = ui(page, 'create-send');
    const input = (id: string) => page.locator('#' + id);
    await expect(ui(page, 'metadata')).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await input('activation').fill('0');
    await expect(input('activation')).toHaveAccessibleDescription(/无需质押/);
    await input('deposit').fill('0.0');
    await expect(input('deposit')).toHaveAccessibleDescription(/无质押可扣/);
    await input('layers').fill('');
    await expect(input('layers')).toHaveAccessibleDescription(/不追溯/);
    await input('maxRatio').fill('0.00');
    await expect(input('maxRatio')).toHaveAccessibleDescription(/无法新增参与量/);
    await input('minAmount').fill('0');
    await input('punishment').fill('100');
    await expect(input('minAmount')).toHaveAccessibleDescription(/大于 0 的数量/);
    await expect(input('punishment')).toHaveAccessibleDescription(/大于 0% 且小于 100%/);
    await input('minAmount').fill('1');
    await expect(send).toBeDisabled();
    await input('punishment').fill('0.1');
    await expect(send).toBeEnabled();
    await input('maxRatio').fill('100.1');
    await expect(input('maxRatio')).toHaveAccessibleDescription(/0% 至 100%/);
    await expect(send).toBeDisabled();
    await input('maxRatio').fill('100');
    await expect(send).toBeEnabled();
    await ui(page, 'title').fill('字'.repeat(86));
    await expect(ui(page, 'title')).toHaveAccessibleDescription(/256 字节/);
    await expect(send).toBeDisabled();
    await ui(page, 'title').fill('检查提案参数');
    await ui(page, 'type').selectOption('service');
    await expect(input('multiplier')).toHaveAccessibleDescription(/限制链群预算/);
    await input('verifierRatio').fill('0');
    await expect(input('verifierRatio')).toHaveAccessibleDescription(/大于 0% 且小于 100%/);
    await input('verifierRatio').fill('50');
    await named(page, '+ 添加一层').click();
    await ui(page, 'provider-0').fill('0');
    await expect(ui(page, 'provider-0')).toHaveAccessibleDescription(/该层不分配激励/);
    await expect(send).toBeEnabled();
    await ui(page, 'type').selectOption('lp');
    await named(page, '社区 LP').click();
    await expect(input('multiplier')).toHaveAccessibleDescription(/限制个人 LP 激励/);
    await input('multiplier').fill('-1');
    await expect(input('multiplier')).toHaveAccessibleDescription(/大于或等于 0/);
    await expect(send).toBeDisabled();
    await input('multiplier').fill('1');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(send).toBeEnabled();
    await checkWidth(page);
  });
});

async function serviceFields(page: Page) {
  await page.getByLabel('治理比例倍数', { exact: true }).fill('1.25');
  await page.getByLabel('公共验证者比例 (%)', { exact: true }).fill('12.5');
  for (const [index, value] of ['20', '80.1'].entries()) {
    await named(page, '+ 添加一层').click();
    await ui(page, 'provider-' + index).fill(value);
  }
  await expect(ui(page, 'layers-total')).toHaveText('100.1% / 100%');
  await expect(page.getByRole('alert')).toContainText('合计不超过');
  await expect(ui(page, 'create-send')).toBeDisabled();
  await expect(named(page, '+ 添加一层')).toHaveCount(0);
  await ui(page, 'provider-1').fill('7.5');
  await expect(ui(page, 'layers-total')).toHaveText('27.5% / 100%');
}

const shares = [unit / 5n, (unit * 75n) / 1000n];
const multiplier = (5n * unit) / 4n;
const verifierShare = unit / 8n;
async function createService(page: Page, round: bigint, title: string, asset: Address) {
  await serviceFields(page);
  const bytes = encodeAbiParameters(serviceTuple, [[asset, multiplier, verifierShare, shares]]);
  const { id, events, row } = await create(
    page,
    round,
    callbackBody(title, address(service), bytes),
  );
  expect(events(service, 'ServiceActionCreated')).toEqual([
    {
      tokenAddress: token,
      actionId: id,
      actionTokenAddress: asset,
      govRatioMultiplier: multiplier,
      publicVerifierRatio: verifierShare,
      providerIncentiveRatios: shares,
    },
  ]);
  expect(await read(service, 'actionTokenAddress', token, id)).toBe(asset);
  expect(await read(service, 'govRatioMultiplier', token, id)).toBe(multiplier);
  expect(await read(service, 'publicVerifierRatio', token, id)).toBe(verifierShare);
  expect(await read(service, 'providerIncentiveRatios', token, id)).toEqual(shares);
  await expect(row).toContainText(asset);
  await expect(row).toContainText('第 2 层 (%)7.5%');
  return id;
}

for (const depth of [0n, 1n]) {
  test('链群行动与服务可只配置 ' + depth + ' 层提供者', async ({ page }) => {
    await isolated(page, async () => {
      await select(page, 'governor');
      const start = await read('Vote', 'currentRound');
      await nextRound(page, start);
      const title = '社区校对';
      await openForm(page, 'group', title);
      await named(page, '当前社区代币').click();
      const values = {
        链群激活质押: '0',
        最低参与量: '1',
        '单人参与上限比例 (%)': '50',
        验证者质押: '0',
        '验证者处罚比例 (%)': '25',
      };
      for (const [key, value] of Object.entries(values))
        await page.getByLabel(key, { exact: true }).fill(value);
      const input = page.getByLabel('追溯层数', { exact: true });
      await expect(input).toHaveValue('0');
      await input.fill(depth === 0n ? '' : '1');
      const data = encodeAbiParameters(groupTuple, [
        [token, 0n, unit, unit / 2n, 0n, unit / 4n, depth, [], []],
      ]);
      const action = await create(page, start + 1n, callbackBody(title, address(group), data));
      expect(await read(group, 'providerTraceDepth', token, action.id)).toBe(depth);

      await nextRound(page, start + 1n);
      const serviceTitle = '社区校对服务';
      await openForm(page, 'service', serviceTitle);
      await page.getByLabel('公共验证者比例 (%)', { exact: true }).fill('12.5');
      await expect(ui(page, 'provider-0')).toHaveCount(0);
      const ratios = [];
      if (depth === 1n) {
        await named(page, '+ 添加一层').click();
        await ui(page, 'provider-0').fill('20');
        ratios.push(unit / 5n);
      }
      const bytes = encodeAbiParameters(serviceTuple, [[token, 0n, verifierShare, ratios]]);
      const proposal = await create(
        page,
        start + 2n,
        callbackBody(serviceTitle, address(service), bytes),
      );
      expect(await read(service, 'providerIncentiveRatios', token, proposal.id)).toEqual(ratios);
    });
  });
}

test('按轮创建 LP、链群和本币服务，核对合约配置、双字段资料与跨轮记录', async ({ page }) =>
  isolated(page, async () => {
    await select(page, 'governor');
    const start = await read('Vote', 'currentRound');
    const pair = await read<Address>('Stake', 'pairAddress', token);
    const wrapped = address('WETH9');
    const wrappedName = await readAt<string>('LOVE20Token', 'symbol', [], wrapped);
    const first = start + 1n;
    await nextRound(page, start);
    const created = await test.step('按工厂登记的 LP 地址和十八位乘数复算创建数据', async () => {
      const title = '社区池流动性';
      await openForm(page, 'lp', title);
      await ui(page, 'asset').fill(token);
      await expect(page.getByText('请核对代币地址、合约能力和交易对工厂。')).toBeVisible();
      await expect(ui(page, 'create-send')).toBeDisabled();
      const wrong = callbackBody(
        title,
        address(lp),
        encodeAbiParameters(lpTuple, [[token, multiplier]]),
      );
      expect(
        await rejected(
          'Submit',
          'submitNewProposal',
          [token, 5n, wrong, '0x', first],
          'InvalidJoinTokenFactory',
        ),
      ).toEqual([token, address('UniswapV2Factory')]);
      await named(page, '社区 LP').click();
      await expect(ui(page, 'asset')).toHaveValue(pair);
      const pairSymbol = await readAt<string>('LOVE20Token', 'symbol', [], pair);
      await expect(ui(page, 'metadata')).toContainText(pairSymbol);
      await page.getByLabel('治理比例倍数', { exact: true }).fill('1.25');
      const data = encodeAbiParameters(lpTuple, [[pair, multiplier]]);
      const { id, row, events } = await create(page, first, callbackBody(title, address(lp), data));
      expect(events(lp, 'LpActionCreated')).toEqual([
        {
          tokenAddress: token,
          actionId: id,
          joinTokenAddress: pair,
          govRatioMultiplier: multiplier,
        },
      ]);
      expect(await read(lp, 'joinTokenAddress', token, id)).toBe(pair);
      expect(await read(lp, 'govRatioMultiplier', token, id)).toBe(multiplier);
      await expect(row).toContainText('1.25');
      await expect(row).toContainText(pair);
      return id;
    });
    await nextRound(page, first);
    const second = first + 1n;
    const article =
      await test.step('快捷与手填资产、两组验证资料、激活和验证质押分别登记', async () => {
        const title = '社区资料校对';
        await openForm(page, 'group', title);
        await expect(named(page, '社区 LP')).toBeVisible();
        await expect(named(page, 'TestWETH')).toHaveCount(0);
        await expect(ui(page, 'metadata')).not.toContainText('TestWETH');
        await named(page, '当前社区代币').click();
        await expect(ui(page, 'asset')).toHaveValue(token);
        await named(page, '社区 LP').click();
        await expect(ui(page, 'asset')).toHaveValue(pair);
        await ui(page, 'asset').fill(wrapped);
        await expect(ui(page, 'metadata')).toContainText(wrappedName);
        const decimals = await readAt<number>('LOVE20Token', 'decimals', [], wrapped);
        const minimum = (123n * 10n ** BigInt(decimals)) / 1000n;
        const values = {
          链群激活质押: '1.5',
          最低参与量: '0.123',
          '单人参与上限比例 (%)': '50',
          验证者质押: '2',
          '验证者处罚比例 (%)': '25',
          追溯层数: '3',
        };
        for (const [key, value] of Object.entries(values))
          await page.getByLabel(key, { exact: true }).fill(value);
        await expect(page.getByRole('alert')).toContainText('0 至 2 的整数');
        await expect(ui(page, 'create-send')).toBeDisabled();
        await page.getByLabel('追溯层数', { exact: true }).fill('2');
        const names = ['公开主页', '校对记录'];
        const descriptions = ['公开页面地址', '逐条注明更正内容'];
        for (const i of [0, 1]) {
          await named(page, '+ 添加字段').click();
          await ui(page, 'name-' + i).fill(names[0]);
          await ui(page, 'description-' + i).fill(descriptions[i]);
        }
        await expect(page.getByRole('alert')).toContainText('唯一的字段名');
        await expect(ui(page, 'create-send')).toBeDisabled();
        await ui(page, 'name-1').fill(names[1]);
        const activation = (3n * unit) / 2n;
        const deposit = 2n * unit;
        const data = encodeAbiParameters(groupTuple, [
          [wrapped, activation, minimum, unit / 2n, deposit, unit / 4n, 2n, names, descriptions],
        ]);
        const { id, row, events } = await create(
          page,
          second,
          callbackBody(title, address(group), data),
        );
        expect(events(group, 'GroupActionCreated')).toEqual([
          {
            tokenAddress: token,
            actionId: id,
            joinTokenAddress: wrapped,
            activationStakeAmount: activation,
            minJoinAmount: minimum,
            maxJoinAmountRatio: unit / 2n,
            verifierStakeAmount: deposit,
            verifierPunishmentRatio: unit / 4n,
            providerTraceDepth: 2n,
            verificationKeys: names,
            verificationDescriptions: descriptions,
          },
        ]);
        expect(await read('GroupManager', 'requiredGroupActivationStakeAmount', token, id)).toBe(
          activation,
        );
        expect(await read('GroupJoin', 'verificationSchema', token, id)).toEqual([
          names,
          descriptions,
        ]);
        expect(await read('GroupJoin', 'minJoinAmount', token, id)).toBe(minimum);
        expect(await read(group, 'requiredVerifierStake', token, id)).toBe(deposit);
        expect(await read(group, 'maxJoinAmountRatio', token, id)).toBe(unit / 2n);
        expect(await read(group, 'verifierPunishmentRatio', token, id)).toBe(unit / 4n);
        expect(await read(group, 'providerTraceDepth', token, id)).toBe(2n);
        for (const field of [...names, ...descriptions, '0.123 ' + wrappedName])
          await expect(row).toContainText(field);
        return id;
      });
    await nextRound(page, second);
    const third = second + 1n;
    const assistance =
      await test.step('本社区服务的验证比例独立计算，提供者层级从一开始', async () => {
        const title = '日常维护服务';
        await openForm(page, 'service', title);
        await expect(ui(page, 'target')).toHaveValue(token);
        await expect(ui(page, 'asset')).toHaveCount(0);
        const bad = encodeAbiParameters(serviceTuple, [[token, 0n, verifierShare, [unit, 1n]]]);
        expect(
          await rejected(
            'Submit',
            'submitNewProposal',
            [token, 5n, callbackBody(title, address(service), bad), '0x', third],
            'TotalProviderIncentiveRatioExceeded',
          ),
        ).toEqual([unit + 1n, unit]);
        return createService(page, third, title, token);
      });
    await test.step('只推举的历史轮次可回查，按作者查全三项', async () => {
      for (const [round, id] of [
        [first, created],
        [second, article],
        [third, assistance],
      ]) {
        await ui(page, 'history-round').selectOption(String(round));
        await expect(ui(page, 'row-' + id)).toContainText('我推举的');
        expect(await read('Submit', 'proposalIdBySubmitterId', token, round, 5n)).toBe(id);
        expect(await read('Vote', 'voteAmountByProposalId', token, round, id)).toBe(0n);
      }
      await page.getByRole('link', { name: '我创建的' }).click();
      for (const id of [created, article, assistance])
        await expect(ui(page, 'row-' + id)).toBeVisible();
      await checkWidth(page);
    });
  }));

test('发射直属子币，按子社区目标创建服务并读回逐层比例', async ({ page }) => {
  test.setTimeout(210000);
  await isolated(page, async () => {
    await page.goto('about:blank');
    const earned = await earnLaunchRight();
    await test.info().attach('launch-credits.json', {
      body: JSON.stringify(earned, (_, v) => (typeof v === 'bigint' ? String(v) : v)),
      contentType: 'application/json',
    });
    await page.goto('/#/launch');
    await select(page, 'governor');
    await expect(page.getByTestId('launch-count')).toHaveText('1');
    await page.getByTestId('launch-symbol').fill('校对');
    await page.getByTestId('launch-recipient').fill(account('governor'));
    await page.getByTestId('launch-review').click();
    await page.getByTestId('launch-send').click();
    await expect(page.getByText('已发射 · Test校对')).toBeVisible();
    const child = await read<Address>('Launch', 'tokenAddressBySymbol', 'Test校对');
    expect(await read('Launch', 'parentToken', child)).toBe(token);
    expect(await read('Launch', 'isLOVE20Token', child)).toBe(true);
    const title = '子社区资料服务';
    await openForm(page, 'service', title);
    await expect(ui(page, 'target')).toHaveValue(token);
    await ui(page, 'target').selectOption(child);
    await expect(ui(page, 'metadata')).toContainText('Test校对');
    const bad = encodeAbiParameters(serviceTuple, [[address('WETH9'), 0n, verifierShare, []]]);
    expect(
      await rejected(
        'Submit',
        'submitNewProposal',
        [token, 5n, callbackBody(title, address(service), bad), '0x', earned.round],
        'ActionTokenNotLOVE20Token',
      ),
    ).toEqual([address('WETH9')]);
    await createService(page, earned.round, title, child);
  });
});

test('外部执行器原始回调字节随创建、再推举和投票传递，预演失败保留草稿', async ({ page }) =>
  isolated(page, async () => {
    const executor = await deployExtraExecutor();
    await select(page, 'governor');
    const first = await read('Vote', 'currentRound');
    await nextRound(page, first);
    const title = '外部支持计划';
    const round = first + 1n;
    const bytes = encodeAbiParameters(groupTuple, [
      [token, 0n, unit, unit, 0n, unit / 4n, 0n, [], []],
    ]);
    await openForm(page, 'other', title);
    const advanced = named(page, '高级选项 · 外部执行器');
    await advanced.click();
    await expect(ui(page, 'executor')).toBeHidden();
    await ui(page, 'external').fill(executor);
    await ui(page, 'creationData').fill(bytes);
    await ui(page, 'submitData').fill('0x123');
    await expect(page.getByRole('alert')).toContainText('完整十六进制字节');
    await expect(ui(page, 'create-send')).toBeDisabled();
    await advanced.click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await advanced.click();
    await expect(ui(page, 'submitData')).toHaveValue('0x123');
    await ui(page, 'submitData').fill('0x1234');
    const { id, events, row } = await create(
      page,
      round,
      callbackBody(title, executor, bytes),
      '0x1234',
    );
    expect(events(group, 'GroupActionCreated', executor)).toMatchObject([
      { tokenAddress: token, actionId: id, minJoinAmount: unit },
    ]);
    await expect(row).toContainText('外部执行器尚未适配');
    await expect(row).toContainText(bytes);
    // This independent executor has no local candidate-management interface. Supply a real
    // zero-stake candidate before sending custom callback bytes through the ballot UI.
    const register = encodeFunctionData({
      abi: abi(group),
      functionName: 'joinVerifierCandidate',
      args: [token, id, 1n, '外部验证'],
    });
    const registration = await rpc<Hex>('eth_sendTransaction', {
      from: account('owner'),
      to: executor,
      data: register,
      gas: numberToHex(1000000n),
    });
    const receipt = await client.waitForTransactionReceipt({
      hash: registration,
      pollingInterval: 50,
    });
    expect(receipt.status).toBe('success');
    const next = round + 1n;
    await nextRound(page, round);
    await page.getByTestId('nav-governance').click();
    await ui(page, 'endorse').click();
    await row.locator('.ov-row').click();
    await row.getByText('回调参数', { exact: true }).click();
    await ui(page, 'submit-data-' + id).fill('0x56ab');
    await ui(page, 'submit-' + id).click();
    await expect(ui(page, 'success')).toContainText('已推举提案 #' + id);
    const submitted = await latest(page);
    expect(decodeFunctionData({ abi: abi('Submit'), data: submitted.tx.input }).args).toEqual([
      token,
      5n,
      id,
      '0x56ab',
      next,
    ]);
    expect(submitted.events('Submit', 'ProposalSubmitted')).toEqual([
      { tokenAddress: token, round: next, submitterId: 5n, proposalId: id },
    ]);
    await ui(page, 'success')
      .locator('..')
      .getByRole('link', { name: '投票支持 #' + id })
      .click();
    await expect(page).toHaveURL(new RegExp('#/governance[?]view=vote&id=' + id + '$'));
    await ui(page, 'amount-' + id).fill('3.75');
    await row.getByText('回调参数', { exact: true }).click();
    const callback = ui(page, 'vote-data-' + id);
    await expect(callback).toHaveValue('0x');
    await callback.fill('0xf');
    await expect(ui(page, 'send')).toBeDisabled();
    await callback.fill('0xff');
    const before = await client.getBlockNumber();
    await ui(page, 'send').click();
    await expect(page.getByRole('alert')).toContainText('InvalidVoteDataLength(1, 32)');
    expect(await client.getBlockNumber()).toBe(before);
    const amount = (unit * 15n) / 4n;
    expect(
      await rejected(
        'Vote',
        'vote',
        [token, 5n, [id], [amount], ['0xff'], next],
        'InvalidVoteDataLength',
      ),
    ).toEqual([1n, 32n]);
    expect(await read('Vote', 'totalVoteAmount', token, next)).toBe(0n);
    await expect(ui(page, 'amount-' + id)).toHaveValue('3.75');
    const voteData = numberToHex(1n, { size: 32 });
    await callback.fill(voteData);
    await ui(page, 'send').click();
    await expect(ui(page, 'success')).toHaveText('投票成功');
    const cast = await latest(page);
    expect(decodeFunctionData({ abi: abi('Vote'), data: cast.tx.input }).args).toEqual([
      token,
      5n,
      [id],
      [amount],
      [voteData],
      next,
    ]);
    expect(cast.events('Vote', 'VoteCast')).toMatchObject([
      {
        tokenAddress: token,
        round: next,
        voterId: 5n,
        proposalId: id,
        voteAmount: amount,
        voteAmountTotal: amount,
        totalVoteAmount: amount,
      },
    ]);
    expect(cast.events(group, 'VerifierVoteRecorded', executor)).toEqual([
      {
        tokenAddress: token,
        actionId: id,
        round: next,
        voterId: 5n,
        verifierId: 1n,
        voteAmountAdded: amount,
        voteAmountTotal: amount,
      },
    ]);
    expect(
      await readAt(group, 'voteAmountsByVerifierIds', [token, next, id, [1n]], executor),
    ).toEqual([amount]);
    expect(await read('Vote', 'voteAmountByMemberIdByProposalId', token, next, 5n, id)).toBe(
      amount,
    );
    await expect(row).toContainText('我投出的票 3.75');
    await checkWidth(page);
  }));
