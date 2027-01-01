import { expectedNumber } from './numbers';
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  getAddress,
  http,
  parseEventLogs,
  toFunctionSelector,
  toHex,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
} from 'viem';
import { test, expect, recordedFetch } from './evidence';
import { endpoint } from './endpoint';
import { createLpAction } from './actionFixture';
import { partnerPayout } from './chain';

const { contracts } = JSON.parse(
  readFileSync(new URL('../networks/dev/manifest.json', import.meta.url), 'utf8'),
);
const { round, roles }: typeof __SCENARIOS__ = JSON.parse(
  readFileSync(new URL('../networks/dev/scenarios.json', import.meta.url), 'utf8'),
);
const client = createPublicClient({
  cacheTime: 0,
  transport: http(endpoint.href, { fetchFn: recordedFetch, retryCount: 0, timeout: 8000 }),
});
const address = (contract: string) => getAddress(contracts[contract].address);
const token = address('LOVE20Token');
const unit = 10n ** 18n;
const actionRound = BigInt(round);
const service = 'GroupServiceExecutor';
const group = 'GroupActionExecutor';
const lp = 'LpExecutor';
const abi = (contract: string): Abi =>
  JSON.parse(
    readFileSync(new URL('../networks/abis/' + contract + '.json', import.meta.url), 'utf8'),
  );
const role = (name: string) => roles.find((item) => item.id === name)!;
const brief = (n: bigint) => expectedNumber(n) + ' TestLOVE20';
const amount = (n: bigint) => {
  const [whole, fraction] = formatUnits(n, 18).split('.');
  return BigInt(whole).toLocaleString('en-US') + (fraction ? '.' + fraction : '') + ' TestLOVE20';
};
const rpc = <T>(method: string, ...params: unknown[]) =>
  client.request<{ Parameters: unknown[]; ReturnType: T }>({ method, params }, { retryCount: 0 });
const read = <T = bigint>(
  contract: string,
  functionName: string,
  args: unknown[],
  blockNumber: bigint,
) =>
  client.readContract({
    address: address(contract),
    abi: abi(contract),
    functionName,
    args,
    blockNumber,
  }) as Promise<T>;
const balance = (account: Address, block: bigint) =>
  read('LOVE20Token', 'balanceOf', [account], block);
const json = (data: unknown) =>
  JSON.stringify(data, (_key, value) => (typeof value === 'bigint' ? String(value) : value));

async function scenario(page: Page, run: (block: bigint) => Promise<void>) {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.route('**/*', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.port === '8545' || (request.method() === 'POST' && url.origin !== endpoint.origin))
      return route.abort();
    return route.continue();
  });
  const interval = await rpc<number | null>('anvil_getIntervalMining');
  const auto = await rpc<boolean>('anvil_getAutomine');
  const snapshot = await rpc<Hex>('evm_snapshot');
  try {
    await rpc('anvil_setIntervalMining', 0);
    await rpc('anvil_setAutomine', true);
    const block = await client.getBlockNumber();
    const rounds = await Promise.all([
      read('Phase', 'currentPhase', [], block),
      ...[service, group, lp].map((contract) => read(contract, 'currentMintRound', [], block)),
    ]);
    expect(rounds).toEqual([actionRound + 3n, actionRound, actionRound, actionRound + 1n]);
    await run(block);
    expect(await page.locator('html').evaluate((el) => el.scrollWidth)).toBe(320);
  } finally {
    try {
      await rpc('anvil_setAutomine', false);
      expect(await rpc('evm_revert', snapshot)).toBe(true);
    } finally {
      if (interval) await rpc('anvil_setIntervalMining', interval);
      else await rpc('anvil_setAutomine', auto);
    }
  }
}

async function choose(page: Page, name: string) {
  await page.getByTestId('identity-switch').click();
  await page.getByTestId('identity-' + name).click();
  await expect(page.getByTestId('identity-switch')).toContainText('#' + role(name).memberId);
}
async function rejected(
  account: Address,
  contract: string,
  functionName: string,
  args: unknown[],
  error: string,
  values: unknown[],
) {
  const target = { account, address: address(contract), abi: abi(contract), functionName, args };
  const failure = await client.simulateContract(target).catch((reason: unknown) => reason);
  if (!(failure instanceof BaseError)) throw Error('Expected rejected simulation');
  const reverted = failure.walk(
    (cause) => cause instanceof ContractFunctionRevertedError,
  ) as ContractFunctionRevertedError;
  expect(reverted.data?.errorName).toBe(error);
  expect(reverted.data?.args ?? []).toEqual(values);
  await test.info().attach(error + '.json', {
    contentType: 'application/json',
    body: json({
      account,
      contract,
      functionName,
      args,
      error: reverted.data,
      block: await client.getBlockNumber(),
    }),
  });
}
async function receipt(page: Page, contract: string, account: Address) {
  const result = page.getByTestId('rewards-receipt');
  await expect(result).toContainText(/结算已确认|Settlement confirmed/);
  const hash = (await result.getAttribute('data-hash')) as Hex;
  const receipt = await client.getTransactionReceipt({ hash });
  expect(receipt.status).toBe('success');
  expect(getAddress(receipt.from)).toBe(getAddress(account));
  expect(getAddress(receipt.to!)).toBe(address(contract));
  const logs = parseEventLogs({
    abi: abi(contract),
    logs: receipt.logs.filter((log) => getAddress(log.address) === address(contract)),
  });
  return {
    block: receipt.blockNumber,
    events: (name: string) => logs.filter((e) => e.eventName === name).map((e) => e.args),
  };
}
async function budget(round: bigint, id: bigint, block: bigint) {
  const key = [token, round];
  const [pool, votes, total, ratio, [settlement]] = await Promise.all([
    read('Mint', 'proposalReward', key, block),
    read('Vote', 'voteAmountByProposalId', [...key, id], block),
    read('Vote', 'totalVoteAmount', key, block),
    read('Mint', 'PROPOSAL_REWARD_MIN_VOTE_RATIO', [], block),
    read<[bigint, number]>('Mint', 'proposalRewardSettlement', [...key, id], block),
  ]);
  expect(votes).toBeGreaterThanOrEqual((total * ratio + unit - 1n) / unit);
  const expected = (pool * votes) / total;
  expect(settlement).toBe(expected);
  return expected;
}

async function send(
  account: Address,
  contract: string,
  functionName: string,
  args: unknown[],
  to = address(contract),
) {
  const targetAbi = contract === 'LOVE20Token' ? erc20Abi : abi(contract);
  const data = encodeFunctionData({ abi: targetAbi, functionName, args });
  const gas = await client.estimateGas({ account, to, data });
  const hash = await rpc<Hex>('eth_sendTransaction', {
    from: account,
    to,
    data,
    gas: toHex(gas + gas / 5n),
  });
  const tx = await client.waitForTransactionReceipt({ hash, pollingInterval: 100, timeout: 12000 });
  expect(tx.status).toBe('success');
  const logs = parseEventLogs({ abi: targetAbi, logs: tx.logs });
  await test.info().attach('fixture-' + functionName + '.json', {
    contentType: 'application/json',
    body: json({ hash, logs }),
  });
  return tx.blockNumber;
}
async function advance() {
  const block = await client.getBlockNumber();
  const phase = await read('Phase', 'currentPhase', [], block);
  const [next] = await read<[bigint, bigint]>('Phase', 'phaseInfo', [phase + 1n], block);
  await rpc('anvil_mine', toHex(next - block));
  expect(await read('Phase', 'currentPhase', [], next)).toBe(phase + 1n);
  return { phase: phase + 1n, block: next };
}

test('治理 · 当轮、切换历史轮、投票与加速池、回执与重复铸造', async ({ page }) => {
  await scenario(page, async (block) => {
    const account = role('governor').address;
    const round = actionRound;
    const key = [token, round];
    const memberKey = [...key, 5n];
    const [before, pool, votes, total, boost, allBoost] = await Promise.all([
      balance(account, block),
      read('Mint', 'govReward', key, block),
      read('Vote', 'voteAmountByMemberId', memberKey, block),
      read('Vote', 'totalVoteAmount', key, block),
      read('Vote', 'voterBoost', memberKey, block),
      read('Vote', 'totalVoterBoost', key, block),
    ]);
    const voteReward = ((pool / 2n) * votes) / total;
    const boostReward = allBoost ? ((pool - pool / 2n) * boost) / allBoost : 0n;
    expect(await read('Mint', 'govRewardByMemberId', memberKey, block)).toEqual([
      voteReward,
      boostReward,
      false,
    ]);
    await page.goto('/#/rewards');
    await choose(page, 'governor');
    const ui = (id: string) => page.getByTestId('rewards-' + id);
    for (const [type, expected] of Object.entries({
      gov: 11,
      service: 9,
      group: 9,
      lp: 10,
      other: 11,
    }))
      await expect(ui('type-' + type)).toContainText('第 ' + expected + ' 轮');
    await ui('type-gov').click();
    await expect(ui('next')).toBeDisabled();
    await ui('previous').click();
    await expect(ui('round')).toHaveText('第 10 轮');
    await ui('details-0').click();
    await expect(ui('match')).toContainText('复算与合约一致');
    const status = toFunctionSelector('govRewardByMemberId(address,uint256,uint256)').slice(2);
    const poolRead = toFunctionSelector('govReward(address,uint256)').slice(2);
    const reads: string[] = [];
    page.on('request', (request) => {
      if (request.url() !== endpoint.href || request.method() !== 'POST') return;
      for (const call of [request.postDataJSON()].flat()) {
        if (call.method === 'eth_call') reads.push(call.params[0].data);
      }
    });
    await rpc('anvil_mine', '0x1');
    // Wait for two clock polls so the first new block has reached the UI.
    for (let i = 0; i < 2; i++) {
      await page.waitForResponse((response) => {
        const request = response.request();
        return (
          request.url() === endpoint.href &&
          request.method() === 'POST' &&
          [request.postDataJSON()]
            .flat()
            .some((call) => call.method === 'eth_getBlockByNumber' && call.params[0] === 'latest')
        );
      });
    }
    expect(reads.some((data) => data.includes(status) || data.includes(poolRead))).toBe(false);
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await expect.poll(() => reads.some((data) => data.includes(status))).toBe(true);
    expect(reads.some((data) => data.includes(poolRead))).toBe(false);
    await expect(ui('match')).toBeVisible();
    await ui('previous').click();
    await expect(ui('round')).toHaveText('第 9 轮');
    const back = page.getByRole('button', { name: '返回', exact: true });
    await back.click();
    await expect(ui('type-gov')).toBeVisible();
    await ui('type-gov').click();
    await ui('round').click();
    await ui('round-input').fill('12');
    await expect(page.getByRole('alert')).toContainText('1 至 11');
    await ui('round-input').fill(String(round));
    await ui('round-input').press('Enter');
    await ui('details-0').click();
    await expect(ui('match')).toContainText('复算与合约一致');
    await expect(ui('card-0')).toContainText(amount(voteReward));
    await expect(ui('card-0')).toContainText(amount(boostReward));
    await expect(page.getByRole('link', { name: '核对本轮投票去向' })).toHaveAttribute(
      'href',
      '#/governance?view=mine&round=' + round,
    );
    await ui('mint-0').click();
    const result = await receipt(page, 'Mint', account);
    expect(result.events('GovRewardMinted')).toMatchObject([
      { tokenAddress: token, round, memberId: 5n, voteReward, boostReward },
    ]);
    expect(await balance(account, result.block)).toBe(before + voteReward + boostReward);
    expect(await read('Mint', 'govRewardByMemberId', memberKey, result.block)).toEqual([
      voteReward,
      boostReward,
      true,
    ]);
    await expect(ui('settled')).toContainText(brief(voteReward + boostReward));
    await expect(ui('round')).toHaveText('第 9 轮');
    await page.reload();
    await expect(ui('round')).toHaveText('第 9 轮');
    await back.click();
    await expect(ui('type-gov')).toBeVisible();
    await back.click();
    await expect(page).toHaveURL(/#\/mine$/);
    await rejected(
      account,
      'Mint',
      'mintGovReward',
      [...memberKey, account],
      'MemberRewardAlreadyMinted',
      memberKey,
    );
  });
});

test('链群行动 · 退出后仍可补铸，两项得分、合并铸造和余额', async ({ page }) => {
  await scenario(page, async (block) => {
    const account = role('member').address;
    const round = actionRound;
    const rows = await Promise.all(
      [1n, 2n].map(async (id) => {
        const key = [token, round, id];
        const member = [...key, 2n];
        const [pool, joined, [score, verified], total] = await Promise.all([
          budget(round, id, block),
          read('GroupJoin', 'joinedAmountByMemberId', member, block),
          read<[bigint, boolean]>(group, 'originScore', member, block),
          read(group, 'totalActionFinalScore', key, block),
        ]);
        expect(verified).toBe(true);
        expect(await read(group, 'finalScore', member, block)).toEqual([joined * score, true]);
        const reward = (pool * joined * score) / total;
        expect(await read(group, 'memberReward', member, block)).toEqual([reward, 0n, 1]);
        return { id, reward, member };
      }),
    );
    const exit = await send(account, 'GroupJoin', 'exit', [token, 2n, 2n]);
    expect(
      await read('GroupJoin', 'joinedAmountByMemberId', [token, round + 2n, 2n, 2n], exit),
    ).toBe(0n);
    const before = await balance(account, exit);
    await page.goto('/#/mine');
    await choose(page, 'member');
    await page.getByTestId('pending-rewards').getByRole('link').click();
    const ui = (id: string) => page.getByTestId('rewards-' + id);
    await ui('type-group').click();
    for (const row of rows) {
      await expect(ui('card-' + row.id)).toContainText(brief(row.reward));
      await ui('details-' + row.id).click();
      await expect(ui('card-' + row.id)).toContainText('Test公共验证者 #6');
      await expect(ui('card-' + row.id)).toContainText('复算与合约一致');
      await ui('select-' + row.id).check();
    }
    await ui('batch').click();
    const result = await receipt(page, group, account);
    expect(result.events('MemberRewardMinted')).toHaveLength(2);
    for (const { id, reward, member } of rows) {
      expect(result.events('MemberRewardMinted')).toContainEqual({
        tokenAddress: token,
        round,
        actionId: id,
        memberId: 2n,
        mintAmount: reward,
        burnAmount: 0n,
      });
      expect(await read(group, 'memberReward', member, result.block)).toEqual([0n, reward, 2]);
      await expect(ui('settled')).toContainText(brief(reward));
    }
    expect(await balance(account, result.block)).toBe(before + rows[0].reward + rows[1].reward);
    await rejected(account, group, 'mintMemberReward', rows[0].member, 'RewardAlreadyMinted', [
      token,
      1n,
      2n,
      round,
    ]);
    await page.getByTestId('nav-mine').click();
    await expect(page.getByText('当轮无激励')).toBeVisible();
  });
});

async function serviceBudget(id: bigint, block: bigint) {
  const round = actionRound;
  const key = [token, round];
  const [
    pool,
    verifierRatio,
    multiplier,
    power,
    totalPower,
    weight,
    total,
    ratios,
    ownerAttribution,
    providerAttribution,
    sourceWeight,
    sourceOwnerWeight,
    [partnerIds, partnerRatios],
  ] = await Promise.all([
    budget(round, id, block),
    read(service, 'publicVerifierRatio', [token, id], block),
    read(service, 'govRatioMultiplier', [token, id], block),
    read('Stake', 'govPower', [token, round + 2n, 1n], block),
    read('Stake', 'totalGovPower', [token, round + 2n], block),
    read(group, 'totalGeneratedActionRewardByGroupId', [...key, 1n], block),
    read(group, 'totalGeneratedActionReward', key, block),
    read<bigint[]>(service, 'providerIncentiveRatios', [token, id], block),
    read<bigint[]>(group, 'totalProviderGeneratedActionRewardsByGroupId', [...key, 1n, 1n], block),
    read(group, 'providerGeneratedActionRewardByGroupIdByLayer', [...key, 1n, 1n, 3n, 0n], block),
    read(group, 'generatedActionRewardByGroupId', [...key, 1n, 1n], block),
    read(group, 'providerGeneratedActionRewardByGroupIdByLayer', [...key, 1n, 1n, 1n, 0n], block),
    read<[bigint[], bigint[]]>(service, 'partners', [...key, 1n, 1n], block),
  ]);
  expect(ratios).toHaveLength(1);
  const before = (pool * (unit - verifierRatio) * weight) / (unit * total);
  const cap = multiplier
    ? (pool * ((((power * unit) / totalPower) * multiplier) / unit)) / unit
    : before;
  const capped = before < cap ? before : cap;
  const burn = before - capped;
  const layer = (capped * ratios[0]) / unit;
  const provider = (layer * providerAttribution) / weight;
  const source = ((capped - layer) * sourceWeight) / weight + (layer * sourceOwnerWeight) / weight;
  expect(partnerIds).toEqual([4n, 3n]);
  const [partner, otherPartner] = partnerRatios.map((ratio) => (source * ratio) / unit);
  for (const [memberId, payout] of [
    [4n, partner],
    [3n, otherPartner],
  ]) {
    expect(
      await read(
        service,
        'partnerRewardBySourceActionIdByGroupId',
        [...key, id, 1n, 1n, memberId],
        block,
      ),
    ).toEqual([payout, id === 3n && memberId === 3n]);
  }
  const owner = capped - layer + (layer * ownerAttribution[0]) / weight - partner - otherPartner;
  const verified = await read(group, 'totalGeneratedActionRewardByVerifierId', [...key, 6n], block);
  const verifier = (pool * verifierRatio * verified) / (unit * total);
  expect(await read(service, 'groupOwnerRewardBudget', [...key, id, 1n], block)).toEqual([
    capped,
    before,
  ]);
  return { owner, provider, partner, otherPartner, verifier, before, capped, burn, pool };
}

test('链群服务 · 提供者兼合伙人，来源明细、部分已付和结算剩余角色', async ({ page }) => {
  await scenario(page, async (block) => {
    const account = role('provider').address;
    const round = actionRound;
    const [first, second, before] = await Promise.all([
      serviceBudget(3n, block),
      serviceBudget(4n, block),
      balance(account, block),
    ]);
    const firstKey = [token, round, 3n, 3n];
    const secondKey = [token, round, 4n, 3n];
    expect(await read(service, 'memberReward', firstKey, block)).toEqual([
      first.provider,
      first.otherPartner,
      1,
    ]);
    expect(await read(service, 'memberReward', secondKey, block)).toEqual([
      second.provider + second.otherPartner,
      0n,
      1,
    ]);
    await page.goto('/#/mine');
    await choose(page, 'provider');
    await expect(page.getByTestId('pending-share')).toContainText('20,745 TestLOVE20');
    await page.getByTestId('pending-rewards').getByRole('link').click();
    await page.getByTestId('rewards-type-service').click();
    const card = page.getByTestId('rewards-card-4');
    await expect(card.getByTestId('rewards-amount')).toContainText(
      brief(second.provider + second.otherPartner),
    );
    await expect(card.getByTestId('rewards-role-provider')).toContainText(brief(second.provider));
    await expect(card.getByTestId('rewards-role-partner')).toContainText(
      brief(second.otherPartner),
    );
    await card.getByTestId('rewards-details-4').click();
    const provider = card.getByTestId('rewards-source-provider-1-1');
    await expect(provider).toContainText(brief(second.provider));
    await provider.getByRole('button', { name: '来源明细' }).click();
    await expect(provider).toContainText('复算与合约一致');
    await expect(provider).toContainText('社群内容共创 #1');
    await expect(provider).toContainText(amount(second.provider));
    await provider.getByRole('button', { name: '铸造', exact: true }).click();
    const single = await receipt(page, service, account);
    expect(single.events('ProviderPaid')).toMatchObject([
      {
        serviceTokenAddress: token,
        serviceActionId: 4n,
        round,
        sourceActionId: 1n,
        groupId: 1n,
        providerId: 3n,
        amount: second.provider,
      },
    ]);
    expect(await balance(account, single.block)).toBe(before + second.provider);
    expect(await read(service, 'memberReward', secondKey, single.block)).toEqual([
      second.otherPartner,
      second.provider,
      1,
    ]);
    await expect(card.getByTestId('rewards-amount')).toContainText(brief(second.otherPartner));
    await rejected(
      account,
      service,
      'mintProviderRewardBySourceActionIdByGroupId',
      [token, round, 4n, 1n, 1n, 3n],
      'ProviderRewardAlreadyMinted',
      [token, 4n, round, 1n, 1n, 3n],
    );
    await card.getByTestId('rewards-mint-4').click();
    const rest = await receipt(page, service, account);
    expect(rest.events('MemberRewardMinted')).toMatchObject([
      {
        tokenAddress: token,
        round,
        actionId: 4n,
        memberId: 3n,
        mintAmount: second.otherPartner,
        burnAmount: 0n,
      },
    ]);
    expect(rest.events('PartnerPaid')).toMatchObject([
      { partnerId: 3n, groupId: 1n, sourceActionId: 1n, amount: second.otherPartner },
    ]);
    expect(await balance(account, rest.block)).toBe(before + second.provider + second.otherPartner);
    expect(await read(service, 'memberReward', secondKey, rest.block)).toEqual([
      0n,
      second.provider + second.otherPartner,
      2,
    ]);
    await expect(page.getByTestId('rewards-settled')).toContainText(
      brief(second.provider + second.otherPartner),
    );
    await expect(page.getByTestId('rewards-pending')).toContainText(brief(first.provider));
  });
});

test('链群服务 · 群主封顶与实际销毁，再切公共验证者按贡献结算', async ({ page }) => {
  await scenario(page, async (block) => {
    const round = actionRound;
    const id = 4n;
    const key = [token, round, id];
    const paid = await serviceBudget(id, block);
    expect(paid.burn).toBeGreaterThan(0n);
    const owner = role('owner').address;
    const verifier = role('verifier').address;
    const [balanceBefore, supply] = await Promise.all([
      balance(owner, block),
      read('LOVE20Token', 'totalSupply', [], block),
    ]);
    expect(await read(service, 'groupOwnerReward', [...key, 1n], block)).toEqual([
      paid.owner,
      0n,
      1,
    ]);
    expect(await read(service, 'verifierReward', [...key, 6n], block)).toEqual([
      paid.verifier,
      0n,
      1,
    ]);
    await page.goto('/#/rewards?type=service&id=4');
    await choose(page, 'owner');
    const card = page.getByTestId('rewards-card-4');
    await expect(card).toContainText('复算与合约一致');
    for (const n of [paid.before, paid.capped, paid.owner, paid.burn])
      await expect(card).toContainText(amount(n));
    await card
      .getByTestId('rewards-role-owner')
      .getByRole('button', { name: '铸造', exact: true })
      .click();
    const result = await receipt(page, service, owner);
    expect(result.events('ServiceRewardsDistributed')).toMatchObject([
      {
        serviceTokenAddress: token,
        serviceActionId: id,
        round,
        memberId: 1n,
        ownerReward: paid.capped,
        ownerRemaining: paid.owner,
      },
    ]);
    expect(result.events('ServiceOwnerRewardBurned')).toMatchObject([
      { serviceTokenAddress: token, serviceActionId: id, round, groupId: 1n, amount: paid.burn },
    ]);
    expect(await read('LOVE20Token', 'totalSupply', [], result.block)).toBe(
      supply + paid.pool - paid.burn,
    );
    expect(await balance(owner, result.block)).toBe(balanceBefore + paid.owner);
    expect(await read(service, 'groupOwnerReward', [...key, 1n], result.block)).toEqual([
      0n,
      paid.owner,
      2,
    ]);
    await expect(page.getByTestId('rewards-settled')).toContainText('实际销毁');
    await rejected(owner, service, 'mintGroupOwnerReward', [...key, 1n], 'RewardAlreadyMinted', [
      token,
      id,
      1n,
      round,
    ]);
    await choose(page, 'verifier');
    const verifierBefore = await balance(verifier, result.block);
    await expect(card).toContainText('本人验证贡献');
    await expect(card).toContainText(amount(paid.verifier));
    await card
      .getByTestId('rewards-role-verifier')
      .getByRole('button', { name: '铸造', exact: true })
      .click();
    const second = await receipt(page, service, verifier);
    expect(second.events('ServiceRewardsDistributed')).toMatchObject([
      {
        serviceTokenAddress: token,
        serviceActionId: id,
        round,
        memberId: 6n,
        verifierReward: paid.verifier,
      },
    ]);
    expect(await read(service, 'verifierReward', [...key, 6n], second.block)).toEqual([
      0n,
      paid.verifier,
      2,
    ]);
    expect(await balance(verifier, second.block)).toBe(verifierBefore + paid.verifier);
    await expect(page.getByTestId('rewards-settled')).toContainText(brief(paid.verifier));
  });
});

test('链群服务 · 来源行动 #2 入口、按群复算和单笔分账，首页按币种更新', async ({ page }) => {
  await scenario(page, async (block) => {
    const round = actionRound;
    const account = role('partner').address;
    const [first, second, before] = await Promise.all([
      partnerPayout(round, 3n, block),
      partnerPayout(round, 4n, block),
      balance(account, block),
    ]);
    expect(first + second).toBe(204664524972585047357735n);
    const key = [token, round, 3n, 1n, 1n, 4n];
    const getter = 'partnerRewardBySourceActionIdByGroupId';
    expect(await read(service, getter, key, block)).toEqual([first, false]);
    await page.goto('/#/mine');
    await choose(page, 'partner');
    await expect(page.getByTestId('pending-rewards')).toContainText('204,664 TestLOVE20');
    await expect(page.getByTestId('pending-share')).toHaveAttribute('href', '#/partner?round=9');
    await page.goto('/#/rewards?type=service&id=2');
    await page.getByTestId('rewards-details-3').click();
    const source = page.getByTestId('rewards-source-partner-1-1');
    await source.getByRole('button', { name: '来源明细' }).click();
    await expect(source.getByTestId('partner-proof-match')).toBeVisible();
    await expect(source.getByTestId('partner-proof-amount')).toContainText(amount(first));
    expect(await page.locator('html').evaluate((el) => el.scrollWidth)).toBe(320);
    await source.getByRole('button', { name: '铸造', exact: true }).click();
    const result = await receipt(page, service, account);
    expect(result.events('PartnerPaid')).toMatchObject([
      {
        serviceActionId: 3n,
        round,
        sourceActionId: 1n,
        sourceTokenAddress: token,
        groupId: 1n,
        partnerId: 4n,
        amount: first,
      },
    ]);
    expect(await balance(account, result.block)).toBe(before + first);
    expect(await read(service, getter, key, result.block)).toEqual([first, true]);
    await rejected(
      account,
      service,
      'mintPartnerRewardBySourceActionIdByGroupId',
      key,
      'PartnerRewardAlreadyMinted',
      [token, 3n, round, 1n, 1n, 4n],
    );
    await page.getByTestId('nav-mine').click();
    await expect(page.getByTestId('pending-rewards')).toContainText('41,490 TestLOVE20');
    await expect(page.getByTestId('pending-share')).toContainText('41,490 TestLOVE20');
    for (const skin of ['dark', 'sun', 'sea', 'jade', 'iris']) {
      await page.goto('/#/appearance');
      await page.getByTestId('language-en').click();
      await page.getByTestId('theme-' + skin).click();
      await page.getByTestId('nav-mine').click();
      await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
      await expect(page.getByTestId('pending-rewards')).toContainText('Mint this round');
      await page.getByTestId('pending-rewards').getByRole('link').click();
      await expect(page.getByTestId('rewards-type-service')).toContainText('Round 9');
      await page.getByTestId('rewards-type-service').click();
      await page.getByTestId('rewards-details-4').click();
      await expect(page.getByTestId('rewards-match')).toContainText(
        'Calculation matches the contract',
      );
      await expect(page.getByTestId('rewards-settled')).toContainText(brief(first));
      expect(await page.locator('html').evaluate((el) => el.scrollWidth)).toBe(320);
      if (skin === 'sea')
        await test.info().attach('service-en-sea.png', {
          contentType: 'image/png',
          body: await page.screenshot({ fullPage: true }),
        });
    }
  });
});

test('LP 行动 · 加入时点、治理权封顶、部分销毁与零到账结算', async ({ page }) => {
  await scenario(page, async () => {
    const multiplier = unit / 10n;
    const { pair, id, round, executor, member, start, length } = await createLpAction(multiplier);
    const owner = role('owner');
    const amountLP = unit;
    const transfer = await send(
      member.address,
      'LOVE20Token',
      'transfer',
      [owner.address, amountLP],
      pair,
    );
    expect(
      await client.readContract({
        address: pair,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [owner.address],
        blockNumber: transfer,
      }),
    ).toBeGreaterThanOrEqual(amountLP);
    const key = [token, round, id];
    const people = [member, owner];
    const effective: bigint[] = [];
    for (const person of people) {
      const idNFT = BigInt(person.memberId);
      const approved = await send(
        person.address,
        'LOVE20Token',
        'approve',
        [executor, amountLP],
        pair,
      );
      expect(
        await client.readContract({
          address: pair,
          abi: erc20Abi,
          functionName: 'allowance',
          args: [person.address, executor],
          blockNumber: approved,
        }),
      ).toBe(amountLP);
      const joined = await send(person.address, lp, 'join', [token, id, idNFT, amountLP]);
      const deduction = (amountLP * (joined - start)) / length;
      const [observed] = await read<[bigint, bigint[], bigint[]]>(
        lp,
        'deduction',
        [...key, idNFT],
        joined,
      );
      expect(observed).toBe(deduction);
      expect(await read(lp, 'joinedAmountByMemberId', [...key, idNFT], joined)).toBe(amountLP);
      effective.push(amountLP - deduction);
    }
    const { block } = await advance();
    const pool = await budget(round, id, block);
    const total = effective[0] + effective[1];
    expect(await read(lp, 'currentMintRound', [], block)).toBe(round);
    expect(await read(lp, 'deductionByRound', key, block)).toBe(2n * amountLP - total);
    await page.goto('/#/rewards?type=lp');
    let head = block;
    for (const [index, person] of people.entries()) {
      const account = person.address;
      const memberId = BigInt(person.memberId);
      const memberKey = [...key, memberId];
      const [power, totalPower, before, supply] = await Promise.all([
        read('Stake', 'govPower', [token, round + 1n, memberId], head),
        read('Stake', 'totalGovPower', [token, round + 1n], head),
        balance(account, head),
        read('LOVE20Token', 'totalSupply', [], head),
      ]);
      const ratio = (power * unit) / totalPower;
      const share = (pool * effective[index]) / total;
      const mintAmount = (pool * ((ratio * multiplier) / unit)) / unit;
      const burnAmount = share - mintAmount;
      expect(burnAmount).toBeGreaterThan(0n);
      expect(mintAmount === 0n).toBe(index === 0);
      expect(await read(lp, 'rewardDetail', memberKey, head)).toEqual([mintAmount, burnAmount, 1]);
      await choose(page, person.id);
      const card = page.getByTestId('rewards-card-' + id);
      const mint = card.getByTestId('rewards-mint-' + id);
      await expect(mint).toHaveText(index === 0 ? '结算销毁' : '铸造');
      await card.getByTestId('rewards-details-' + id).click();
      await expect(card).toContainText('复算与合约一致');
      for (const value of [mintAmount, burnAmount, share])
        await expect(card).toContainText(amount(value));
      await mint.click();
      const result = await receipt(page, lp, account);
      head = result.block;
      expect(result.events('MemberRewardMinted')).toMatchObject([
        { tokenAddress: token, round, actionId: id, memberId, mintAmount, burnAmount },
      ]);
      expect(await read(lp, 'rewardDetail', memberKey, head)).toEqual([mintAmount, burnAmount, 2]);
      expect(await balance(account, head)).toBe(before + mintAmount);
      expect(await read('LOVE20Token', 'totalSupply', [], head)).toBe(
        supply + (index === 0 ? pool : 0n) - burnAmount,
      );
      await expect(page.getByTestId('rewards-settled')).toContainText('实际销毁');
      await rejected(account, lp, 'mintMemberReward', memberKey, 'RewardAlreadyMinted', [
        token,
        id,
        memberId,
        round,
      ]);
    }
  });
});

test('其他 · 无 NFT 的执行钱包、拒绝签名后保留轮次、更改接收地址', async ({ page }) => {
  await scenario(page, async () => {
    const accounts = await rpc<Address[]>('eth_accounts');
    const executor = getAddress(accounts[7]);
    const recipient = role('member').address;
    const author = role('governor');
    const { phase: round, block } = await advance();
    expect(await read('MemberNFT', 'balanceOf', [executor], block)).toBe(0n);
    const proposal = {
      title: '社区译稿计划',
      details: '翻译社区说明',
      executor,
      executorMode: 0,
      creationData: '0x',
    };
    const submitted = await send(author.address, 'Submit', 'submitNewProposal', [
      token,
      5n,
      proposal,
      '0x',
      round,
    ]);
    const id = await read('Submit', 'proposalIdBySubmitterId', [token, round, 5n], submitted);
    expect(await read('Submit', 'proposalExecutor', [token, id], submitted)).toEqual([executor, 0]);
    const voted = await send(author.address, 'Vote', 'vote', [token, 5n, [id], [unit], [], round]);
    const key = [token, round, id];
    expect(await read('Vote', 'voteAmountByProposalId', key, voted)).toBe(unit);
    const { block: head } = await advance();
    const reward = await budget(round, id, head);
    const before = await balance(recipient, head);
    expect(await read('Mint', 'proposalRewardSettlement', key, head)).toEqual([reward, 0]);
    await rejected(
      executor,
      'Mint',
      'mintProposalReward',
      [...key, zeroAddress],
      'ZeroRecipientAddress',
      [],
    );
    await page.addInitScript(
      ({ executor, rpc }) => {
        let reject = true;
        const forward = async (method: string, params: unknown[]) => {
          const response = await fetch(rpc, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
          });
          const data = await response.json();
          if (data.error) throw Error(data.error.message);
          return data.result;
        };
        Object.assign(window, {
          ethereum: {
            async request({ method, params }: { method: string; params: unknown[] }) {
              if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [executor];
              if (method === 'eth_chainId') return '0x7a69';
              if (method === 'eth_getBlockByNumber') return forward(method, params);
              if (method === 'eth_sendTransaction') {
                if (reject) {
                  reject = false;
                  throw Object.assign(Error('Rejected'), { code: 4001 });
                }
                const gas = await forward('eth_estimateGas', params);
                return forward(method, [{ ...(params[0] as object), gas }]);
              }
              throw Error('Unexpected wallet request ' + method);
            },
            on() {},
            removeListener() {},
          },
        });
      },
      { executor, rpc: endpoint.href },
    );
    await page.goto('/#/mine');
    await page.getByTestId('identity-switch').click();
    await page.getByRole('button', { name: '连接钱包', exact: true }).click();
    await expect(page).toHaveURL(/#\/nft/);
    await page.getByTestId('nav-mine').click();
    await page.getByTestId('pending-rewards').getByRole('link').click();
    await expect(page.getByTestId('rewards-type-gov')).toHaveCount(0);
    await page.getByTestId('rewards-type-other').click();
    const card = page.getByTestId('rewards-card-' + id);
    await expect(card).toContainText(proposal.title);
    await expect(card).toContainText(brief(reward));
    const receiver = page.getByTestId('rewards-recipient');
    const mint = page.getByTestId('rewards-mint-' + id);
    await expect(receiver).toHaveValue(executor);
    await receiver.fill(zeroAddress);
    await expect(mint).toBeDisabled();
    await receiver.fill(recipient);
    await mint.click();
    await expect(page.getByTestId('rewards-receipt')).toContainText('已取消签名');
    await expect(page.getByTestId('rewards-round')).toHaveText('第 ' + round + ' 轮');
    await expect(receiver).toHaveValue(recipient);
    expect(await client.getBlockNumber()).toBe(head);
    await mint.click();
    const result = await receipt(page, 'Mint', executor);
    expect(result.events('ProposalRewardMinted')).toMatchObject([
      { tokenAddress: token, round, proposalId: id, recipient, amount: reward },
    ]);
    expect(await balance(recipient, result.block)).toBe(before + reward);
    expect(await read('Mint', 'proposalRewardSettlement', key, result.block)).toEqual([reward, 1]);
    await expect(page.getByTestId('rewards-settled')).toContainText(brief(reward));
    await page.getByTestId('rewards-details-' + id).click();
    await expect(card.locator('[title="' + recipient + '"]')).toBeVisible();
    await rejected(
      executor,
      'Mint',
      'mintProposalReward',
      [...key, recipient],
      'ProposalRewardAlreadyMinted',
      key,
    );
  });
});

test('链群服务 · 同一轮两项行动按来源批量铸造提供者和合伙激励', async ({ page }) => {
  await scenario(page, async (initial) => {
    const owner = role('owner').address;
    const provider = role('provider').address;
    const partner = role('partner').address;
    const verifier = role('verifier').address;
    const round = actionRound + 2n;
    expect(await read('GroupJoin', 'currentJoinRound', [], initial)).toBe(round);
    const approved = await send(provider, 'LOVE20Token', 'approve', [
      address('GroupJoin'),
      10n * unit,
    ]);
    expect(await read('LOVE20Token', 'allowance', [provider, address('GroupJoin')], approved)).toBe(
      10n * unit,
    );
    const joined = await send(provider, 'GroupJoin', 'join', [
      token,
      2n,
      1n,
      3n,
      10n * unit,
      0n,
      ['补充校对记录'],
    ]);
    expect(await read('GroupJoin', 'joinedAmountByMemberId', [token, round, 2n, 3n], joined)).toBe(
      10n * unit,
    );
    const { block: verifiedAt } = await advance();
    expect(await read(service, 'currentVerifyRound', [], verifiedAt)).toBe(round);
    const configured = await send(owner, service, 'setPartners', [
      token,
      2n,
      1n,
      [4n],
      [unit / 5n],
    ]);
    expect(await read(service, 'partnerRatio', [token, round, 2n, 1n, 4n], configured)).toBe(
      unit / 5n,
    );
    const ids = [1n, 2n];
    for (const action of ids) {
      const scores = action === 1n ? [100n, 100n, 100n] : [100n, 100n];
      const after = await send(verifier, group, 'submitOriginScores', [
        token,
        action,
        6n,
        1n,
        0n,
        scores,
        round,
      ]);
      expect(await read(group, 'isRoundVerified', [token, round, action], after)).toBe(true);
      expect(await read(group, 'totalActionFinalScore', [token, round, action], after)).toBe(
        (action === 1n ? 600n : 90n) * 100n * unit,
      );
    }
    const { block } = await advance();
    expect(await read(service, 'currentMintRound', [], block)).toBe(round);
    const pool = await budget(round, 3n, block);
    const weights = await Promise.all(ids.map((id) => budget(round, id, block)));
    const partnerRatios = await Promise.all(
      ids.map((id) => read(service, 'partnerRatio', [token, round, id, 1n, 4n], block)),
    );
    const total = weights[0] + weights[1];
    expect(await read(group, 'totalGeneratedActionReward', [token, round], block)).toBe(total);
    const ownerBudget = (pool * 75n) / 100n;
    const layer = ownerBudget / 5n;
    const providerWeight = [(weights[0] * 100n) / 600n, (weights[1] * 10n) / 90n];
    const ownerWeight = [(weights[0] * 500n) / 600n, (weights[1] * 80n) / 90n];
    const expected = {
      provider: providerWeight.map((weight) => (layer * weight) / total),
      partner: weights.map((weight, i) => {
        const source = ((ownerBudget - layer) * weight) / total + (layer * ownerWeight[i]) / total;
        return (source * partnerRatios[i]) / unit;
      }),
    };
    await page.goto('/#/rewards?type=service&id=3&round=' + round);
    let head = block;
    for (const name of ['provider', 'partner'] as const) {
      const account = name === 'provider' ? provider : partner;
      const memberId = name === 'provider' ? 3n : 4n;
      const method = name + 'RewardBySourceActionIdByGroupId';
      const before = await balance(account, head);
      await choose(page, name);
      const card = page.getByTestId('rewards-card-3');
      for (const [index, id] of ids.entries()) {
        const key = [token, round, 3n, id, 1n, memberId];
        expect(await read(service, method, key, head)).toEqual([expected[name][index], false]);
        const source = card.getByTestId('rewards-source-' + name + '-1-' + id);
        await expect(source).toContainText(brief(expected[name][index]));
        await source.getByRole('checkbox').check();
      }
      await card.getByRole('button', { name: '合并铸造 · 已选 2 项' }).click();
      const result = await receipt(page, service, account);
      head = result.block;
      const payments = result.events(name === 'provider' ? 'ProviderPaid' : 'PartnerPaid');
      expect(payments).toHaveLength(2);
      for (const [index, id] of ids.entries()) {
        expect(payments[index]).toMatchObject({
          round,
          serviceActionId: 3n,
          groupId: 1n,
          sourceActionId: id,
          [name + 'Id']: memberId,
          amount: expected[name][index],
        });
        expect(await read(service, method, [token, round, 3n, id, 1n, memberId], head)).toEqual([
          expected[name][index],
          true,
        ]);
      }
      expect(await balance(account, head)).toBe(before + expected[name][0] + expected[name][1]);
      await expect(card.getByTestId('rewards-role-' + name)).toContainText('已铸造');
      await rejected(
        account,
        service,
        name === 'provider' ? 'mintProviderRewards' : 'mintPartnerRewards',
        [token, round, 3n, memberId, ids, [1n, 1n]],
        name === 'provider' ? 'ProviderRewardAlreadyMinted' : 'PartnerRewardAlreadyMinted',
        [token, 3n, round, 1n, 1n, memberId],
      );
    }
  });
});
