import type { Page, Request } from '@playwright/test';
import {
  BaseError,
  ContractFunctionRevertedError,
  decodeFunctionData,
  formatUnits,
  getAddress,
  parseEventLogs,
  type Address,
  type Hex,
} from 'viem';
import { endpoint } from './endpoint';
import { expect, test } from './evidence';
import { expectedNumber } from './numbers';
import { abi, account, address, client, read, rpc, token } from './launchFixture';

const memberId = 2n;
const member = account('member');
const groupId = 1n;
const actionId = 2n;
const groupKey = [token, actionId, groupId];
const indexKey = [token, memberId, 0n, 32n, false];
const unit = 10n ** 18n;
type Position = { groupId: bigint; ownAmount: bigint; providerAmount: bigint };
type Call = { target: Address; callData: Hex };

// Inspect browser requests only. The independent client also reads the position and index.
function firstScreen(page: Page) {
  const calls: { contract: string; functionName: string; args?: readonly unknown[]; block: Hex }[] =
    [];
  const listen = (request: Request) => {
    if (request.method() !== 'POST' || new URL(request.url()).origin !== endpoint.origin) return;
    const body = request.postDataJSON();
    for (const { method, params } of Array.isArray(body) ? body : [body]) {
      if (method !== 'eth_call') continue;
      const [{ to, data }, block] = params;
      const batch =
        getAddress(to) === address('Multicall3')
          ? (decodeFunctionData({ abi: abi('Multicall3'), data }).args![0] as Call[])
          : [{ target: to, callData: data }];
      for (const { target, callData } of batch) {
        const contract = (['GroupJoin', 'LpExecutor', 'GroupManager', 'Mint'] as const).find(
          (name) => address(name) === getAddress(target),
        );
        if (contract) {
          const { functionName, args } = decodeFunctionData({ abi: abi(contract), data: callData });
          calls.push({ contract, functionName, args, block });
        }
      }
    }
  };
  page.on('request', listen);
  return async () => {
    page.off('request', listen);
    await test.info().attach('mine-reads.json', {
      contentType: 'application/json',
      body: JSON.stringify(calls, (_, value) =>
        typeof value === 'bigint' ? String(value) : value,
      ),
    });
    return calls;
  };
}

async function confirm(page: Page, kind: 'group' | 'action') {
  const contract = kind === 'group' ? 'GroupManager' : 'GroupJoin';
  const result = page.getByTestId(kind + '-receipt');
  await page.getByTestId(kind + '-submit').click();
  await expect(result).toHaveAttribute('role', 'status');
  const hash = (await result.getAttribute('data-hash')) as Hex;
  const receipt = await client.getTransactionReceipt({ hash });
  expect(receipt.status).toBe('success');
  expect(getAddress(receipt.to!)).toBe(address(contract));
  expect(getAddress(receipt.from)).toBe(kind === 'group' ? account('owner') : member);
  const events = parseEventLogs({
    abi: abi(contract),
    logs: receipt.logs.filter((log) => getAddress(log.address) === address(contract)),
  });
  expect(events.some((event) => event.eventName.endsWith('CallbackFailed'))).toBe(false);
  return (name: string) => events.find((event) => event.eventName === name)?.args;
}

test('我的 · 成员 #2 共用参与明细和待处理，链群停用后从提醒退出取回本金', async ({ page }) => {
  const [interval, auto] = await Promise.all([
    rpc<number | null>('anvil_getIntervalMining'),
    rpc<boolean>('anvil_getAutomine'),
  ]);
  const snapshot = await rpc<Hex>('evm_snapshot');
  const ui = (name: string) => page.getByTestId(name);
  async function choose(role: 'owner' | 'member') {
    await ui('identity-switch').click();
    await ui('identity-' + role).click();
    await expect(ui('identity-switch')).toContainText(
      '#' + (role === 'owner' ? groupId : memberId),
    );
  }
  try {
    await rpc('anvil_setIntervalMining', 0);
    await rpc('anvil_setAutomine', true);
    await page.route('**/*', (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.port === '8545' || (request.method() === 'POST' && url.origin !== endpoint.origin))
        return route.abort();
      return route.continue();
    });
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto('/#/apps');
    const round = await read('GroupJoin', 'currentJoinRound');
    const positionKey = [token, round, actionId, memberId];
    const original = await read<Position>('GroupJoin', 'joinInfo', positionKey);
    const balance = () => read('LOVE20Token', 'balanceOf', [member]);
    const stake = await read('GroupManager', 'requiredGroupActivationStakeAmount', [
      token,
      actionId,
    ]);
    const before = await balance();
    expect(original.ownAmount).toBeGreaterThan(0n);
    await test.step('群主仅停用行动 #2，成员仍有原持仓', async () => {
      await choose('owner');
      await ui('open-groups').click();
      await ui('group-action-2').click();
      await expect(ui('group-status')).toHaveText('已激活');
      expect(await read('GroupManager', 'isGroupActive', groupKey)).toBe(true);
      await ui('group-deactivate').click();
      const event = await confirm(page, 'group');
      expect(event('GroupDeactivated')).toMatchObject({
        tokenAddress: token,
        groupId,
        actionId,
        phase: round + 1n,
        stakeAmount: stake,
      });
      await expect(ui('group-status')).toHaveText('已停用');
      expect(await read('GroupJoin', 'joinInfo', positionKey)).toEqual(original);
      expect(await balance()).toBe(before + stake);
      await ui('nav-apps').click();
      await choose('member');
    });

    const [block, [ids, count], lp, votes, ratio, symbol, decimals, name] = await Promise.all([
      client.getBlockNumber(),
      read<[bigint[], bigint]>('GroupJoin', 'currentActionIdsByMemberId', indexKey),
      read<[bigint[], bigint]>('LpExecutor', 'currentActionIdsByMemberId', indexKey),
      read('Vote', 'totalVoteAmount', [token, round]),
      read('Mint', 'PROPOSAL_REWARD_MIN_VOTE_RATIO'),
      read<string>('LOVE20Token', 'symbol'),
      read<number>('LOVE20Token', 'decimals'),
      read<string>('MemberNFT', 'memberName', [groupId]),
    ]);
    expect(count).toBe(2n);
    expect(new Set(ids)).toEqual(new Set([1n, actionId]));
    expect(lp).toEqual([[], 0n]);
    const money = (amount: bigint) => expectedNumber(amount, decimals) + ' ' + symbol;
    const threshold = (votes * ratio + unit - 1n) / unit;
    const pending = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: '待处理', exact: true }) });
    const warning = pending.locator('a[href="#/actions?id=2"]');
    await test.step('首屏两个栏目共享索引和持仓，按链上得票及激活状态核对提醒', async () => {
      const finish = firstScreen(page);
      await ui('nav-mine').click();
      await expect(page).toHaveURL(/#\/mine$/);
      await expect(page.getByRole('heading', { name: '我参与的行动' })).toBeVisible();
      await expect(page.locator('[data-testid^="joined-action-"]')).toHaveCount(ids.length);
      await expect(warning).toContainText('链群已停用');
      const calls = await finish();
      const indexes = calls.filter((c) => c.functionName === 'currentActionIdsByMemberId');
      expect(indexes.map((c) => c.contract).sort()).toEqual(['GroupJoin', 'LpExecutor']);
      for (const call of indexes) expect(call.args).toEqual(indexKey);
      expect(calls.filter((c) => c.functionName.startsWith('verification'))).toEqual([]);
      const positions = calls.filter((c) => c.functionName === 'joinInfo');
      expect(positions).toHaveLength(ids.length);
      for (const id of ids) {
        const key = [token, round, id];
        const [position, total, asset, received, eligible, active, [proposal]] = await Promise.all([
          read<Position>('GroupJoin', 'joinInfo', [...key, memberId]),
          read('GroupJoin', 'joinedAmountByMemberId', [...key, memberId]),
          read<Address>('GroupJoin', 'joinTokenAddress', [token, id]),
          read('Vote', 'voteAmountByProposalId', key),
          read<boolean>('Mint', 'isProposalIdWithReward', key),
          read<boolean>('GroupManager', 'isGroupActive', [token, id, groupId]),
          read<{ body: { title: string } }[]>('Submit', 'proposalInfosByProposalIds', [
            token,
            [id],
          ]),
        ]);
        expect(position.groupId).toBe(groupId);
        expect(asset).toBe(token);
        expect(total).toBe(position.ownAmount + position.providerAmount);
        if (id === 1n) expect(position.providerAmount).toBeGreaterThan(0n);
        expect(eligible).toBe(received > 0n && received >= threshold);
        expect(active).toBe(id !== actionId);
        expect(positions.map((c) => c.args)).toContainEqual([...key, memberId]);
        expect(calls).toContainEqual(
          expect.objectContaining({
            contract: 'Mint',
            functionName: 'isProposalIdWithReward',
            args: key,
          }),
        );
        expect(calls).toContainEqual(
          expect.objectContaining({
            contract: 'GroupManager',
            functionName: 'isGroupActive',
            args: [token, id, groupId],
          }),
        );
        const title = proposal.body.title + ' #' + id;
        const row = ui('joined-action-' + id);
        await expect(row).toHaveAttribute('href', '#/actions?id=' + id);
        await expect(row.locator('strong')).toHaveText(title);
        await expect(row.locator('small')).toHaveText(name + ' #' + groupId);
        await expect(row.locator('.act-rate')).toHaveText(money(total));
        const task = pending.locator('a[href="#/actions?id=' + id + '"]');
        if (active && eligible) await expect(task).toHaveCount(0);
        else {
          await expect(task.locator('strong')).toHaveText(title);
          await expect(task).toContainText(
            '参与第 ' + round + ' 轮 · ' + (active ? '无激励' : '链群已停用'),
          );
        }
      }
      for (const call of [...indexes, ...positions]) expect(BigInt(call.block)).toBe(block);
      expect(await page.locator('html').evaluate((el) => el.scrollWidth)).toBe(320);
    });
    await test.step('从停用提醒查看资料，追加失败但仍能取回和退出', async () => {
      await warning.click();
      await expect(page).toHaveURL(/#\/actions\?id=2$/);
      const [fields, values] = await read<[string[], string[]]>(
        'GroupJoin',
        'verificationInfosByRound',
        positionKey,
      );
      expect(values.length).toBeGreaterThan(0);
      await expect(ui('action-position')).toContainText(fields[0]);
      await expect(ui('action-position')).toContainText(values[0]);
      await expect(ui('action-total')).toContainText(
        money(original.ownAmount + original.providerAmount),
      );
      await expect(ui('action-position').getByRole('alert')).toContainText('未激活');
      await expect(ui('action-append')).toHaveCount(0);
      await expect(ui('action-withdraw')).toBeEnabled();
      const failure = await client
        .simulateContract({
          account: member,
          address: address('GroupJoin'),
          abi: abi('GroupJoin'),
          functionName: 'join',
          args: [...groupKey, memberId, unit, 0n, []],
        })
        .catch((error: unknown) => error);
      if (!(failure instanceof BaseError))
        throw Error('Expected inactive group to reject an additional deposit');
      const cause = failure.walk((error) => error instanceof ContractFunctionRevertedError);
      if (!(cause instanceof ContractFunctionRevertedError)) throw failure;
      expect(cause.data).toMatchObject({ errorName: 'GroupNotActive', args: [groupId] });
      await ui('action-exit').click();
      await expect(ui('action-position').locator('fieldset')).toContainText(
        formatUnits(original.ownAmount, decimals) + ' ' + symbol,
      );
      const event = await confirm(page, 'action');
      const expected = { tokenAddress: token, round, actionId, memberId, groupId };
      expect(event('GroupActionExited')).toMatchObject(expected);
      expect(event('GroupActionWithdrawn')).toMatchObject({
        ...expected,
        amount: original.ownAmount,
        providerId: 0n,
      });
      expect(await balance()).toBe(before + stake + original.ownAmount);
      expect(await read('GroupJoin', 'joinedAmountByMemberId', positionKey)).toBe(0n);
      expect(await read('GroupJoin', 'currentActionIdsByMemberId', indexKey)).toEqual([[1n], 1n]);
      await expect(ui('action-join')).toBeVisible();
      await ui('nav-mine').click();
      await expect(ui('joined-action-1')).toBeVisible();
      await expect(ui('joined-action-2')).toHaveCount(0);
      await expect(warning).toHaveCount(0);
    });
  } finally {
    try {
      await rpc('anvil_setAutomine', false);
      expect(await rpc('evm_revert', snapshot)).toBe(true);
    } finally {
      if (interval) await rpc('anvil_setIntervalMining', interval);
      else await rpc('anvil_setAutomine', auto);
    }
  }
});
