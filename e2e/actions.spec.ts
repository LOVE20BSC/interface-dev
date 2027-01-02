import { readFileSync } from 'node:fs';
import { type Page } from '@playwright/test';
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  erc20Abi,
  encodeFunctionData,
  encodeAbiParameters,
  parseAbiParameters,
  toHex,
  formatUnits,
  getAddress,
  http,
  parseEventLogs,
  type Abi,
  type Hex,
  zeroAddress,
} from 'viem';
import { recordedFetch, expect, test } from './evidence';
import { endpoint } from './endpoint';
import { expectedNumber } from './numbers';
import GroupJoin from '../networks/abis/GroupJoin.json' with { type: 'json' };
import GroupManager from '../networks/abis/GroupManager.json' with { type: 'json' };
import GroupActionExecutor from '../networks/abis/GroupActionExecutor.json' with { type: 'json' };
import Vote from '../networks/abis/Vote.json' with { type: 'json' };
import LpExecutor from '../networks/abis/LpExecutor.json' with { type: 'json' };
import Mint from '../networks/abis/Mint.json' with { type: 'json' };
import { createLpAction } from './actionFixture';
import { account, deployExtraExecutor, abi as contractAbi, read as onChain } from './launchFixture';

const { contracts } = JSON.parse(
  readFileSync(new URL('../networks/dev/manifest.json', import.meta.url), 'utf8'),
);
const { roles, round }: typeof __SCENARIOS__ = JSON.parse(
  readFileSync(new URL('../networks/dev/scenarios.json', import.meta.url), 'utf8'),
);
const member = roles.find((role) => role.id === 'member')!;
const group = roles.find((role) => role.id === 'owner')!;
const memberId = BigInt(member.memberId);
const groupId = BigInt(group.memberId);
const token = getAddress(contracts.LOVE20Token.address);
const address = getAddress(contracts.GroupJoin.address);
const abi = [...GroupJoin, ...GroupManager] as Abi;
const client = createPublicClient({
  cacheTime: 0,
  transport: http(endpoint.href, { fetchFn: recordedFetch, retryCount: 0, timeout: 5000 }),
});
const unit = 10n ** 18n;
const display = (amount: bigint) => expectedNumber(amount) + ' TestLOVE20';
const read = <T>(functionName: string, args: unknown[] = [], blockNumber?: bigint) =>
  client.readContract({ address, abi, functionName, args, blockNumber }) as Promise<T>;
function rpc<T>(method: string, ...params: unknown[]) {
  return client.request<{ Parameters: unknown[]; ReturnType: T }>(
    { method, params },
    { retryCount: 0 },
  );
}

async function scenario(page: Page, run: (joining: bigint) => Promise<void>) {
  await page.setViewportSize({ width: 320, height: 720 });
  const interval = await rpc<number | null>('anvil_getIntervalMining');
  const auto = await rpc<boolean>('anvil_getAutomine');
  const snapshot = await rpc<Hex>('evm_snapshot');
  try {
    await rpc('anvil_setIntervalMining', 0);
    await rpc('anvil_setAutomine', true);
    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.port === '8545' || (req.method() === 'POST' && url.origin !== endpoint.origin))
        return route.abort();
      return route.continue();
    });
    await page.goto('/#/actions', { waitUntil: 'domcontentloaded' });
    await page.getByTestId('identity-switch').click();
    await page.getByTestId('identity-member').click();
    await expect(page.getByTestId('identity-switch')).toContainText('#2');
    const joining = await read<bigint>('currentJoinRound');
    expect(joining).toBe(BigInt(round) + 2n);
    await expect(page.getByTestId('overview-round')).toHaveText('加入第 ' + joining + ' 轮');
    await run(joining);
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

async function rejected(
  functionName: string,
  args: unknown[],
  name: string,
  expected: unknown[],
  target = { address, abi },
) {
  const error = await client
    .simulateContract({ ...target, functionName, args, account: member.address })
    .catch((e: unknown) => e);
  if (!(error instanceof BaseError)) throw Error('Expected rejected simulation');
  const reverted = error.walk(
    (e) => e instanceof ContractFunctionRevertedError,
  ) as ContractFunctionRevertedError;
  expect(reverted.data?.errorName).toBe(name);
  expect(reverted.data?.args).toEqual(expected);
  await test.info().attach(name + '.json', {
    contentType: 'application/json',
    body: JSON.stringify(
      {
        address: target.address,
        member: member.address,
        functionName,
        args,
        block: await client.getBlockNumber(),
        error: reverted.data,
      },
      (_key, v) => (typeof v === 'bigint' ? String(v) : v),
    ),
  });
}

function controls(page: Page, id: bigint, joining: bigint) {
  const ui = (name: string) => page.getByTestId('action-' + name);
  const key = [token, joining, id, memberId];
  const balance = (who: Hex, blockNumber?: bigint) =>
    client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [who],
      blockNumber,
    });
  const total = (blockNumber?: bigint) =>
    read<bigint>('joinedAmountByActionId', [token, joining, id], blockNumber);
  const checkWidth = async () =>
    expect(await page.locator('html').evaluate((el) => el.scrollWidth)).toBe(320);
  const state = async (own: bigint, provided: bigint, blockNumber?: bigint) => {
    const [position, sum] = await Promise.all([
      read('joinInfo', key, blockNumber),
      read('joinedAmountByMemberId', key, blockNumber),
    ]);
    expect(position).toMatchObject({
      groupId: own + provided ? groupId : 0n,
      ownAmount: own,
      providerId: provided ? 3n : 0n,
      providerAmount: provided,
    });
    expect(sum).toBe(own + provided);
    if (sum) {
      await expect(ui('total')).toContainText(display(own + provided));
      await expect(ui('own')).toContainText(display(own));
      if (provided) await expect(ui('used')).toContainText(display(provided));
    } else await expect(ui('join')).toBeVisible();
    await checkWidth();
  };
  const submit = async (eventName: string, values: Record<string, unknown> = {}) => {
    await ui('submit').click();
    await expect(ui('receipt')).toHaveAttribute('role', 'status');
    const hash = (await ui('receipt').getAttribute('data-hash')) as Hex;
    const receipt = await client.getTransactionReceipt({ hash });
    expect(receipt.status).toBe('success');
    expect(getAddress(receipt.to!)).toBe(address);
    expect(getAddress(receipt.from)).toBe(getAddress(member.address));
    const events = parseEventLogs({
      abi,
      logs: receipt.logs.filter((log) => getAddress(log.address) === address),
    });
    expect(events.find((log) => log.eventName === eventName)?.args).toMatchObject({
      tokenAddress: token,
      actionId: id,
      round: joining,
      memberId,
      ...values,
    });
    return { events, block: receipt.blockNumber };
  };
  return { ui, balance, total, state, submit, checkWidth };
}

test('另一执行器共用 GroupJoin · 从邀请进入、按该提案上限参与和退回', async ({ page }) => {
  await scenario(page, async () => {
    // Exclude time spent paused before this snapshot. Otherwise Phase.sync() in
    // submitNewProposal can shorten the next round to just a few blocks.
    const head = await client.getBlock();
    await rpc('evm_setNextBlockTimestamp', toHex(head.timestamp + 1n));
    const executor = await deployExtraExecutor();
    async function advance() {
      const phase = await onChain('Phase', 'currentPhase');
      const [next] = await onChain<bigint[]>('Phase', 'phaseInfo', [phase + 1n]);
      const block = await client.getBlock();
      await rpc('evm_setNextBlockTimestamp', toHex(block.timestamp + 1n));
      await rpc('anvil_mine', toHex(next - block.number), '0x1');
      return phase + 1n;
    }
    async function prepare(
      target: 'Vote' | 'GroupManager' | 'Submit',
      from: Hex,
      method: string,
      args: unknown[],
    ) {
      const to = getAddress(contracts[target].address);
      const data = encodeFunctionData({ abi: contractAbi(target), functionName: method, args });
      const hash = await rpc<Hex>('eth_sendTransaction', { from, to, data, gas: toHex(6000000n) });
      const receipt = await client.waitForTransactionReceipt({ hash, pollingInterval: 50 });
      expect(receipt.status).toBe('success');
      const events = parseEventLogs({ abi: [...contractAbi(target), ...abi], logs: receipt.logs });
      await test.info().attach(method + '.json', {
        body: JSON.stringify({ hash, to, method, block: receipt.blockNumber, events }, (_k, v) =>
          typeof v === 'bigint' ? String(v) : v,
        ),
      });
      return events;
    }
    const joining = await advance();
    const minimum = unit + 1n;
    const creationData = encodeAbiParameters(
      parseAbiParameters(
        '(address,uint256,uint256,uint256,uint256,uint256,uint256,string[],string[])',
      ),
      [[token, 0n, minimum, unit / 2n, unit, unit / 2n, 1n, ['链接'], ['公开主页']]],
    );
    const body = {
      executor,
      executorMode: 1,
      title: '外部读书行动',
      details: '每日读书',
      creationData,
    };
    await rpc('evm_setNextBlockTimestamp', toHex((await client.getBlock()).timestamp + 1n));
    const events = await prepare('Submit', group.address, 'submitNewProposal', [
      token,
      groupId,
      body,
      '0x',
      joining,
    ]);
    const id = await onChain('Submit', 'proposalIdBySubmitterId', [token, joining, groupId]);
    expect(id).toBeGreaterThan(4n);
    for (const key of ['GroupJoinRegistered', 'GroupManagerRegistered']) {
      expect(events.find((e) => e.eventName === key)?.args).toMatchObject({
        executor,
        tokenAddress: token,
        actionId: id,
      });
    }
    await prepare('Vote', account('governor'), 'vote', [token, 5n, [id], [unit], [], joining]);
    await advance();
    const active = await prepare('GroupManager', group.address, 'activateGroup', [
      token,
      id,
      groupId,
      '读书群',
    ]);
    expect(active.find((e) => e.eventName === 'GroupActivated')?.args).toMatchObject({
      actionId: id,
      groupId,
      stakeAmount: 0n,
    });
    const supply = await onChain('LOVE20Token', 'totalSupply');
    const limit = supply / 2n;
    expect(await onChain('GroupActionExecutor', 'maxJoinAmount', [token, id], executor)).toBe(
      limit,
    );
    expect(await onChain('GroupActionExecutor', 'maxJoinAmount', [token, id])).toBe(0n);
    const { ui, state, submit, total, balance } = controls(page, id, joining);
    const before = await balance(member.address);
    const link = '/#/actions?id=' + id + '&token=' + token + '&chain=31337&group=1&member=2';
    await page.goto(link);
    await page.reload();
    await expect(page.getByText(/评分及激励规则由外部执行器决定/)).toBeVisible();
    await expect(ui('position')).toContainText('个人上限' + display(limit));
    const floor = ui('position').locator('.act-fact').filter({ hasText: '单一来源最低参与量' });
    await expect(floor).toContainText(display(minimum));
    await floor.getByRole('button').click();
    const full = page.getByRole('dialog', { name: '完整数值' });
    await expect(full.locator('.full-number b')).toHaveText(formatUnits(minimum, 18));
    await full.getByRole('button', { name: '关闭' }).click();
    await rejected('join', [token, id, memberId, memberId, minimum, 0n, ['A']], 'GroupNotActive', [
      memberId,
    ]);
    await ui('field-0').fill('https://example.org/reader');
    await ui('amount').fill(expectedNumber(minimum));
    await expect(ui('submit')).toBeDisabled();
    await ui('amount').fill(formatUnits(minimum, 18));
    await expect(ui('submit')).toBeEnabled();
    await ui('amount').fill('3');
    const deposit = 3n * unit;
    const added = await submit('GroupActionJoined', { amount: deposit, groupId, providerId: 0n });
    await state(deposit, 0n, added.block);
    expect(await total(added.block)).toBe(deposit);
    expect(await balance(member.address, added.block)).toBe(before - deposit);
    await ui('tab-history').click();
    await expect(page.getByText('总参与量', { exact: true })).toBeVisible();
    await ui('position')
      .getByRole('link', { name: group.name + ' #1' })
      .click();
    await expect(page.getByTestId('group-members')).toContainText(
      member.name + ' #2' + display(deposit),
    );
    await page.goBack();
    await ui('position').getByRole('button', { name: '取消', exact: true }).click();
    await ui('exit').click();
    const returned = await submit('GroupActionExited', { groupId });
    await state(0n, 0n, returned.block);
    expect(await total(returned.block)).toBe(0n);
    expect(await balance(member.address, returned.block)).toBe(before);
  });
});

test('行动 #2 · 自有资金加入、修改资料、追加、部分取回和退出', async ({ page }) => {
  await scenario(page, async (joining) => {
    const id = 2n;
    const { ui, balance, total, state, submit, checkWidth } = controls(page, id, joining);
    await ui('row-2').click();
    const [wallet, escrow, joined, supply, votes, totalVotes, ratio, maximum] = await Promise.all([
      balance(member.address),
      balance(address),
      total(),
      client.readContract({ address: token, abi: erc20Abi, functionName: 'totalSupply' }),
      client.readContract({
        address: contracts.Vote.address,
        abi: Vote as Abi,
        functionName: 'voteAmountByProposalId',
        args: [token, joining, id],
      }) as Promise<bigint>,
      client.readContract({
        address: contracts.Vote.address,
        abi: Vote as Abi,
        functionName: 'totalVoteAmount',
        args: [token, joining],
      }) as Promise<bigint>,
      client.readContract({
        address: contracts.GroupActionExecutor.address,
        abi: GroupActionExecutor as Abi,
        functionName: 'maxJoinAmountRatio',
        args: [token, id],
      }) as Promise<bigint>,
      client.readContract({
        address: contracts.GroupActionExecutor.address,
        abi: GroupActionExecutor as Abi,
        functionName: 'maxJoinAmount',
        args: [token, id],
      }) as Promise<bigint>,
    ]);
    expect(maximum).toBe((((supply * ratio) / unit) * votes) / totalVotes);
    const initial = 80n * unit;
    const check = async (own: bigint, block?: bigint) => {
      await state(own, 0n, block);
      const delta = own - initial;
      expect(await total(block)).toBe(joined + delta);
      expect(await balance(member.address, block)).toBe(wallet - delta);
      expect(await balance(address, block)).toBe(escrow + delta);
    };
    await check(initial);
    const previous = await read('verificationInfosByRound', [token, BigInt(round), id, memberId]);
    await test.step('退出旧位置并核对自有退款与退出事件', async () => {
      await ui('exit').click();
      const { block, events } = await submit('GroupActionExited', { groupId });
      expect(events.find((log) => log.eventName === 'GroupActionWithdrawn')?.args).toMatchObject({
        amount: initial,
        providerId: 0n,
      });
      await check(0n, block);
    });
    const deposit = 6n * unit;
    await test.step('按完整群名核对激活状态，检查精度、门槛、授权、加入及验证资料', async () => {
      await ui('join').click();
      await ui('group').fill(group.name.slice(0, -1));
      await expect(page.getByRole('alert')).toContainText('未找到');
      await expect(ui('amount')).toHaveCount(0);
      await ui('group').fill(member.name);
      await expect(page.getByRole('alert')).toContainText('未激活');
      await rejected('join', [token, id, memberId, memberId, unit, 0n, ['A']], 'GroupNotActive', [
        memberId,
      ]);
      await ui('group').fill(group.name);
      await expect(ui('match')).toContainText(group.name + ' #1');
      await ui('next').click();
      await ui('field-0').fill('答疑 ①');
      await ui('amount').fill('1.0000000000000000001');
      await expect(ui('submit')).toBeDisabled();
      await ui('amount').fill('0.5');
      await expect(ui('submit')).toBeDisabled();
      await ui('amount').fill('6');
      await expect(ui('position')).toContainText('GroupJoin');
      await expect(ui('position')).toContainText('个人上限' + display(maximum));
      const available = wallet + initial < maximum ? wallet + initial : maximum;
      await expect(ui('position')).toContainText('本次最多可用' + display(available));
      await checkWidth();
      const { block } = await submit('GroupActionJoined', {
        groupId,
        amount: deposit,
        providerId: 0n,
        verificationValues: ['答疑 ①'],
      });
      const approvals = await client.getContractEvents({
        address: token,
        abi: erc20Abi,
        eventName: 'Approval',
        args: { owner: member.address, spender: address },
        fromBlock: block - 1n,
        toBlock: block - 1n,
      });
      expect(approvals.map((log) => log.args.value)).toEqual([deposit]);
      await check(deposit, block);
    });
    await test.step('按字节校验修改，仅本轮资料改变', async () => {
      await ui('edit').click();
      await ui('field-0').fill('界'.repeat(342));
      await expect(ui('submit')).toBeDisabled();
      await ui('field-0').fill('https://example.org/question/2');
      const { block } = await submit('GroupActionVerificationInfoUpdated', {
        verificationValues: ['https://example.org/question/2'],
      });
      expect(await read('verificationInfosByRound', [token, joining, id, memberId], block)).toEqual(
        [['贡献记录'], ['https://example.org/question/2']],
      );
      expect(
        await read('verificationInfosByRound', [token, BigInt(round), id, memberId], block),
      ).toEqual(previous);
      await expect(
        ui('position').getByRole('link', { name: 'https://example.org/question/2' }),
      ).toHaveAttribute('href', 'https://example.org/question/2');
      await check(deposit, block);
    });
    const extra = 512_349_876_543_210_122n;
    await test.step('同一资金来源可小额追加，沿用验证资料', async () => {
      await ui('append').click();
      await expect(ui('field-0')).toHaveCount(0);
      await ui('amount').fill('0.512349876543210122');
      await expect(ui('position').locator('fieldset')).toContainText(
        '6.512349876543210122 TestLOVE20',
      );
      const { block } = await submit('GroupActionJoined', {
        amount: extra,
        providerId: 0n,
        verificationValues: [],
      });
      await check(deposit + extra, block);
      await expect(ui('total')).toContainText('6.51234 TestLOVE20');
      await ui('total').getByRole('button').click();
      const full = page.getByRole('dialog', { name: '完整数值' });
      await expect(full).toContainText('6.512349876543210122');
      await full.getByRole('button', { name: '关闭' }).click();
    });
    const half = (deposit + extra) / 2n;
    await test.step('拦截低于最低余量的取回，按 50% 取回后退出', async () => {
      await ui('withdraw').click();
      await page.getByRole('button', { name: '全部', exact: true }).click();
      await expect(ui('amount')).toHaveValue('6.512349876543210122');
      await ui('amount').fill('6');
      await expect(ui('submit')).toBeDisabled();
      await rejected('withdraw', [token, id, memberId, deposit], 'WithdrawBelowMinJoinAmount', [
        extra,
        unit,
      ]);
      await page.getByRole('button', { name: '50%' }).click();
      await expect(ui('amount')).toHaveValue('3.256174938271605061');
      const partial = await submit('GroupActionWithdrawn', { amount: half, providerId: 0n });
      await check(half, partial.block);
      await ui('exit').click();
      await expect(ui('position').locator('fieldset')).toContainText(
        '3.256174938271605061 TestLOVE20',
      );
      const exit = await submit('GroupActionExited', { groupId });
      await check(0n, exit.block);
      await page.getByTestId('nav-mine').click();
      await expect(page.getByTestId('joined-action-1')).toBeVisible();
      await expect(page.getByTestId('joined-action-2')).toHaveCount(0);
    });
  });
});

test('行动 #1 · 同一额度追加、混合资金、取回本人本金、恢复额度及邀请重入', async ({ page }) => {
  await scenario(page, async (joining) => {
    const id = 1n;
    const providerId = 3n;
    const granted = 200n * unit;
    const initial = 100n * unit;
    const { ui, balance, total, state, submit } = controls(page, id, joining);
    const [wallet, escrow, joined] = await Promise.all([
      balance(member.address),
      balance(address),
      total(),
    ]);
    const check = async (own: bigint, used: bigint, block?: bigint) => {
      await state(own, used, block);
      const quota = await read('providerQuota', [token, groupId, providerId, memberId], block);
      expect(quota).toMatchObject({
        memberId,
        groupId,
        providerId,
        quotaAmount: granted,
        usedAmount: used,
        unusedAmount: granted - used,
        boundTokenAddress: used ? token : zeroAddress,
        boundActionId: used ? id : 0n,
      });
      expect(await total(block)).toBe(joined - initial + used + own);
      expect(await balance(member.address, block)).toBe(wallet - own);
      expect(await balance(address, block)).toBe(escrow + own);
    };
    await ui('row-1').click();
    await check(0n, initial);
    await test.step('体验额度超额触发链上错误，合法追加无需成员授权或转账', async () => {
      await ui('append').click();
      await ui('source').selectOption('3');
      await ui('amount').fill('101');
      await expect(ui('submit')).toBeDisabled();
      await rejected(
        'join',
        [token, id, groupId, memberId, 101n * unit, providerId, []],
        'InsufficientProviderQuota',
        [providerId, memberId, 101n * unit, granted - initial],
      );
      await ui('amount').fill('1');
      const { block } = await submit('GroupActionJoined', {
        providerId,
        amount: unit,
        verificationValues: [],
      });
      await check(0n, initial + unit, block);
    });
    await test.step('自有资金作为第二个来源须达最低量，取回时保留体验参与', async () => {
      await ui('append').click();
      await ui('amount').fill('0.1');
      await expect(ui('submit')).toBeDisabled();
      await ui('amount').fill('2');
      const added = await submit('GroupActionJoined', { providerId: 0n, amount: 2n * unit });
      await check(2n * unit, initial + unit, added.block);
      await ui('withdraw').click();
      await page.getByRole('button', { name: '全部', exact: true }).click();
      const withdrawn = await submit('GroupActionWithdrawn', { providerId: 0n, amount: 2n * unit });
      expect(withdrawn.events.some((event) => event.eventName === 'GroupActionExited')).toBe(false);
      await check(0n, initial + unit, withdrawn.block);
    });
    await test.step('完整退出后恢复全部可用额度，邀请默认使用原提供者', async () => {
      await ui('exit').click();
      const exit = await submit('GroupActionExited');
      expect(
        exit.events.find((event) => event.eventName === 'ProviderQuotaRestored')?.args,
      ).toMatchObject({ providerId, memberId, groupId, amount: initial + unit });
      await check(0n, 0n, exit.block);
      await page.goto('/#/actions?id=1&group=1&provider=3&member=2');
      await expect(ui('source')).toHaveValue('3');
      await expect(ui('position')).toContainText('200 TestLOVE20');
      await ui('amount').fill('6');
      await expect(ui('submit')).toBeDisabled();
      await ui('field-0').fill('新一轮贡献');
      const rejoined = await submit('GroupActionJoined', {
        providerId,
        amount: 6n * unit,
        verificationValues: ['新一轮贡献'],
      });
      await check(0n, 6n * unit, rejoined.block);
    });
  });
});

test('LP 行动 · 真实池授权、追加、时间扣减、部分取回与退出留痕', async ({ page }) => {
  await scenario(page, async () => {
    const { executor, id, balance, pair, round, start, length, title } = await createLpAction();
    const { ui, checkWidth } = controls(page, id, round);
    const target = { address: executor, abi: LpExecutor as Abi };
    const key = [token, round, id, memberId];
    const lpRead = <T>(functionName: string, args = key, blockNumber?: bigint) =>
      client.readContract({ ...target, functionName, args, blockNumber }) as Promise<T>;
    await page.reload();
    await expect(ui('row-' + id)).toContainText(title);
    await ui('row-' + id).click();
    await ui('join').click();
    await ui('amount').fill('2');
    await expect(ui('position')).toContainText('LpExecutor');
    const asset = () =>
      client.readContract({
        address: pair,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [member.address],
      });
    let amount = 0n;
    let deduction = 0n;
    const submit = async (change: bigint) => {
      await ui('submit').click();
      await expect(ui('receipt')).toHaveAttribute('role', 'status');
      const hash = (await ui('receipt').getAttribute('data-hash')) as Hex;
      const { logs, blockNumber } = await client.getTransactionReceipt({ hash });
      const events = parseEventLogs({
        abi: target.abi,
        logs: logs.filter((log) => getAddress(log.address) === executor),
      });
      if (change > 0n) {
        deduction += (change * (blockNumber - start)) / length;
        const approvals = await client.getContractEvents({
          address: pair,
          abi: erc20Abi,
          eventName: 'Approval',
          args: { owner: member.address, spender: executor },
          fromBlock: blockNumber - 1n,
          toBlock: blockNumber - 1n,
        });
        expect(approvals.map((log) => log.args.value)).toEqual([change]);
      } else deduction -= (deduction * -change) / amount;
      amount += change;
      expect(
        events.find((log) => log.eventName === (change > 0n ? 'LpJoined' : 'LpWithdrawn'))?.args,
      ).toMatchObject({
        memberId,
        tokenAddress: token,
        round,
        actionId: id,
        amount: change > 0n ? change : -change,
      });
      expect(events.some((log) => log.eventName === 'LpExited')).toBe(!amount);
      expect(await asset()).toBe(balance - amount);
      expect(await lpRead('joinedAmountByMemberId', key, blockNumber)).toBe(amount);
      expect((await lpRead<[bigint, bigint[], bigint[]]>('deduction', key, blockNumber))[0]).toBe(
        deduction,
      );
      expect(await lpRead('deductionByRound', [token, round, id], blockNumber)).toBe(deduction);
      if (amount) await expect(ui('total')).toContainText(expectedNumber(amount) + ' ');
      else await expect(ui('join')).toBeVisible();
      await checkWidth();
    };
    await submit(2n * unit);
    await ui('append').click();
    await ui('amount').fill('1');
    await submit(unit);
    await ui('withdraw').click();
    await ui('amount').fill('4');
    await expect(ui('submit')).toBeDisabled();
    await rejected(
      'withdraw',
      [token, id, memberId, 4n * unit],
      'WithdrawAmountExceeded',
      [4n * unit, 3n * unit],
      target,
    );
    await page.getByRole('button', { name: '50%' }).click();
    await submit((-3n * unit) / 2n);
    await ui('exit').click();
    await submit((-3n * unit) / 2n);
    expect(await lpRead('participationHistory')).toHaveLength(4);
    await ui('tab-history').click();
    await expect(ui('lp-record')).toHaveCount(4);
    await expect(ui('lp-details')).toContainText('取回');
    await checkWidth();
  });
});

test('历史公示 · 验证得分与提案分配、原地铸造、接收记录和防重', async ({ page }) => {
  await scenario(page, async (joining) => {
    const id = 2n;
    const history = BigInt(round);
    const key = [token, history, id];
    const target = {
      address: getAddress(contracts.GroupActionExecutor.address),
      abi: GroupActionExecutor as Abi,
    };
    const mint = { address: getAddress(contracts.Mint.address), abi: Mint as Abi };
    const vote = { address: getAddress(contracts.Vote.address), abi: Vote as Abi };
    const { ui, balance, checkWidth } = controls(page, id, joining);
    await ui('row-2').click();
    await ui('tab-history').click();
    await expect(ui('reward')).toContainText('等待参与轮结束');
    await ui('round').fill(String(history));
    await ui('position')
      .getByRole('link', { name: group.name + ' #1' })
      .click();
    await expect(ui('round')).toHaveValue(String(joining));
    await expect(page.getByTestId('history-member-2')).toContainText(display(80n * unit));
    await page.goBack();
    await ui('tab-history').click();
    await ui('round').fill(String(history));
    const accountKey = [...key, memberId];
    const [
      initial,
      walletSupply,
      pool,
      rate,
      total,
      votes,
      joined,
      [score, scored],
      [weighted, verified],
      denominator,
    ] = await Promise.all([
      balance(member.address),
      client.readContract({ address: token, abi: erc20Abi, functionName: 'totalSupply' }),
      client.readContract({
        ...mint,
        functionName: 'proposalReward',
        args: [token, history],
      }) as Promise<bigint>,
      client.readContract({
        ...mint,
        functionName: 'PROPOSAL_REWARD_MIN_VOTE_RATIO',
      }) as Promise<bigint>,
      client.readContract({
        ...vote,
        functionName: 'totalVoteAmount',
        args: [token, history],
      }) as Promise<bigint>,
      client.readContract({
        ...vote,
        functionName: 'voteAmountByProposalId',
        args: key,
      }) as Promise<bigint>,
      read<bigint>('joinedAmountByMemberId', accountKey),
      client.readContract({ ...target, functionName: 'originScore', args: accountKey }) as Promise<
        [bigint, boolean]
      >,
      client.readContract({ ...target, functionName: 'finalScore', args: accountKey }) as Promise<
        [bigint, boolean]
      >,
      client.readContract({
        ...target,
        functionName: 'totalActionFinalScore',
        args: key,
      }) as Promise<bigint>,
    ]);
    expect([scored, verified, joined, score]).toEqual([true, true, 80n * unit, 100n]);
    expect(weighted).toBe(joined * score);
    const threshold = (total * rate + unit - 1n) / unit;
    expect(votes).toBeGreaterThanOrEqual(threshold);
    const proposal = (pool * votes) / total;
    const expectedReward = (proposal * joined * score) / denominator;
    expect(
      await client.readContract({ ...mint, functionName: 'proposalRewardSettlement', args: key }),
    ).toEqual([proposal, 0]);
    expect(
      await client.readContract({ ...target, functionName: 'memberReward', args: accountKey }),
    ).toEqual([expectedReward, 0n, 1]);
    await expect(ui('history')).toContainText('激励线' + expectedNumber(threshold));
    await expect(ui('history')).toContainText('行动总分' + expectedNumber(denominator));
    await expect(ui('member-details')).toContainText('最终分' + expectedNumber(weighted));
    const formula = ui('member-details').getByText('80 × 100 = 8000', { exact: true });
    await expect(formula).toBeHidden();
    await ui('member-details').getByText('得分计算').click();
    await expect(formula).toBeVisible();
    await expect(ui('member-details')).toContainText('整理新成员提问和解答');
    await expect(ui('reward')).toContainText(display(expectedReward));
    await ui('member').fill('4');
    await expect(ui('history')).toContainText('该成员本轮没有参与记录');
    await ui('member').fill('2');
    await checkWidth();
    await ui('mint').click();
    await expect(ui('mint-receipt')).toContainText('激励已铸造');
    const hash = (await ui('mint-receipt').getAttribute('data-hash')) as Hex;
    const receipt = await client.getTransactionReceipt({ hash });
    expect(receipt.status).toBe('success');
    const events = parseEventLogs({ abi: [...target.abi, ...mint.abi], logs: receipt.logs });
    expect(events.find((e) => e.eventName === 'ProposalRewardMinted')?.args).toMatchObject({
      tokenAddress: token,
      round: history,
      proposalId: id,
      recipient: target.address,
      amount: proposal,
    });
    expect(events.find((e) => e.eventName === 'MemberRewardMinted')?.args).toMatchObject({
      tokenAddress: token,
      round: history,
      actionId: id,
      memberId,
      mintAmount: expectedReward,
      burnAmount: 0n,
    });
    expect(await balance(member.address, receipt.blockNumber)).toBe(initial + expectedReward);
    expect(
      await client.readContract({
        address: token,
        abi: erc20Abi,
        functionName: 'totalSupply',
        blockNumber: receipt.blockNumber,
      }),
    ).toBe(walletSupply + proposal);
    expect(
      await client.readContract({
        ...target,
        functionName: 'memberReward',
        args: accountKey,
        blockNumber: receipt.blockNumber,
      }),
    ).toEqual([0n, expectedReward, 2]);
    await expect(ui('reward')).toContainText('已铸造');
    await expect(ui('mint')).toHaveCount(0);
    await expect(ui('history').locator('[title="' + target.address + '"]')).toHaveCount(2);
    await rejected(
      'mintMemberReward',
      accountKey,
      'RewardAlreadyMinted',
      [token, id, memberId, history],
      target,
    );
    await checkWidth();
  });
});
