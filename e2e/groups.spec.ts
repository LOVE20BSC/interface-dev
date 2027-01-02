import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  erc20Abi,
  formatUnits,
  getAddress,
  http,
  parseEventLogs,
  toHex,
  zeroAddress,
  type Abi,
  type Hex,
  type Address,
} from 'viem';
import { recordedFetch, test, expect } from './evidence';
import { endpoint } from './endpoint';
import { expectedNumber } from './numbers';
import { createLpAction } from './actionFixture';
import GroupJoin from '../networks/abis/GroupJoin.json' with { type: 'json' };
import GroupManager from '../networks/abis/GroupManager.json' with { type: 'json' };
import GroupActionExecutor from '../networks/abis/GroupActionExecutor.json' with { type: 'json' };
import GroupMemberRelation from '../networks/abis/GroupMemberRelation.json' with { type: 'json' };
import Vote from '../networks/abis/Vote.json' with { type: 'json' };
import Mint from '../networks/abis/Mint.json' with { type: 'json' };
import Phase from '../networks/abis/Phase.json' with { type: 'json' };

const { contracts } = JSON.parse(
  readFileSync(new URL('../networks/dev/manifest.json', import.meta.url), 'utf8'),
);
const { roles, round }: typeof __SCENARIOS__ = JSON.parse(
  readFileSync(new URL('../networks/dev/scenarios.json', import.meta.url), 'utf8'),
);
const abi = {
  GroupManager,
  GroupJoin,
  GroupActionExecutor,
  GroupMemberRelation,
  Vote,
  Mint,
  Phase,
  LOVE20Token: erc20Abi,
};
type Contract = keyof typeof abi;
const address = (contract: Contract) => getAddress(contracts[contract].address);
const token = address('LOVE20Token');
const unit = 10n ** 18n;
const fmt = (value: bigint) => formatUnits(value, 18) + ' TestLOVE20';
const role = (id: bigint) => roles.find((item) => item.memberId === String(id))!;
const account = (id: bigint) => getAddress(role(id).address);
const client = createPublicClient({
  cacheTime: 0,
  transport: http(endpoint.href, { fetchFn: recordedFetch, retryCount: 0 }),
});
function rpc<T>(method: string, ...params: unknown[]) {
  return client.request<{ Parameters: unknown[]; ReturnType: T }>(
    { method, params },
    { retryCount: 0 },
  );
}
const read = <T = bigint>(
  contract: Contract,
  functionName: string,
  args: unknown[],
  blockNumber?: bigint,
) =>
  client.readContract({
    address: address(contract),
    abi: abi[contract] as Abi,
    functionName,
    args,
    blockNumber,
  }) as Promise<T>;
const wallet = (who: Address, block?: bigint) => read('LOVE20Token', 'balanceOf', [who], block);
const ui = (page: Page, id: string) => page.getByTestId(id);
const history = BigInt(round);
const joining = history + 2n;
const phase = joining + 1n;
const pageArgs = [0n, 32n, false];

async function width(page: Page) {
  expect(await page.locator('html').evaluate((el) => el.scrollWidth)).toBe(320);
}
async function choose(page: Page, id: bigint) {
  await ui(page, 'identity-switch').click();
  await ui(page, 'identity-' + role(id).id).click();
  await expect(ui(page, 'identity-switch')).toContainText('#' + id);
}
async function open(page: Page, id: string) {
  await ui(page, 'nav-apps').click();
  await ui(page, 'open-' + id).click();
}

// Let the client observe a block mined by the fixture without interrupting in-flight RPC reads.
async function waitForHead(page: Page) {
  const height = await client.getBlockNumber();
  await open(page, 'network');
  await expect(page.getByText(height.toLocaleString('zh-CN'), { exact: true })).toBeVisible();
  await ui(page, 'nav-apps').click();
}

async function scenario(page: Page, id: bigint, run: () => Promise<void>) {
  const [interval, auto, snapshot] = await Promise.all([
    rpc<number | null>('anvil_getIntervalMining'),
    rpc<boolean>('anvil_getAutomine'),
    rpc<Hex>('evm_snapshot'),
  ]);
  try {
    await rpc('anvil_setIntervalMining', 0);
    await rpc('anvil_setAutomine', true);
    expect(await read('Phase', 'currentPhase', [])).toBe(phase);
    expect(await read('GroupJoin', 'currentJoinRound', [])).toBe(joining);
    await page.route('**/*', (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.port === '8545' || (req.method() === 'POST' && url.origin !== endpoint.origin))
        return route.abort();
      return route.continue();
    });
    await page.setViewportSize({ width: 320, height: 736 });
    await page.goto('/#/apps', { waitUntil: 'domcontentloaded' });
    await choose(page, id);
    await run();
    await width(page);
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
  id: bigint,
  contract: Contract,
  functionName: string,
  args: unknown[],
  name: string,
  values: unknown[],
) {
  const blockNumber = await client.getBlockNumber();
  const error = await client
    .simulateContract({
      address: address(contract),
      abi: abi[contract] as Abi,
      functionName,
      args,
      account: account(id),
      blockNumber,
    })
    .catch((e: unknown) => e);
  if (!(error instanceof BaseError)) throw Error('Expected simulation to revert');
  const reverted = error.walk(
    (e) => e instanceof ContractFunctionRevertedError,
  ) as ContractFunctionRevertedError;
  expect(reverted.data?.errorName).toBe(name);
  expect(reverted.data?.args).toEqual(values);
  await test.info().attach(name + '.json', {
    contentType: 'application/json',
    body: JSON.stringify(
      {
        contract,
        address: address(contract),
        account: account(id),
        functionName,
        args,
        blockNumber,
        revert: reverted.data,
      },
      (_k, v) => (typeof v === 'bigint' ? String(v) : v),
    ),
  });
}

async function submit(
  page: Page,
  from: bigint,
  button: 'group' | 'quota' | 'action',
  eventName: string,
  expected: Record<string, unknown>,
) {
  const target = button === 'group' ? 'GroupManager' : 'GroupJoin';
  const el = ui(page, button === 'action' ? 'action-receipt' : 'group-receipt');
  await ui(page, button + '-submit').click();
  await expect(el).toHaveAttribute('role', 'status');
  const hash = (await el.getAttribute('data-hash')) as Hex;
  const {
    logs,
    to,
    status,
    from: sender,
    blockNumber,
  } = await client.getTransactionReceipt({ hash });
  expect(status).toBe('success');
  expect(getAddress(sender)).toBe(account(from));
  expect(getAddress(to!)).toBe(address(target));
  const events = parseEventLogs({
    abi: abi[target] as Abi,
    logs: logs.filter((log) => getAddress(log.address) === address(target)),
  });
  expect(events.find((event) => event.eventName === eventName)?.args).toMatchObject(expected);
  expect(events.some((event) => event.eventName.endsWith('CallbackFailed'))).toBe(false);
  await width(page);
  return { events, logs, block: blockNumber };
}

async function approval(
  id: bigint,
  spender: 'GroupManager' | 'GroupJoin',
  value: bigint,
  block: bigint,
) {
  const events = await client.getContractEvents({
    abi: erc20Abi,
    address: token,
    eventName: 'Approval',
    args: { owner: account(id), spender: address(spender) },
    fromBlock: block - 1n,
    toBlock: block - 1n,
  });
  expect(events.map((event) => event.args.value)).toEqual([value]);
  expect(await read('LOVE20Token', 'allowance', [account(id), address(spender)], block)).toBe(0n);
}

async function quota(
  groupId: bigint,
  providerId: bigint,
  memberId: bigint,
  total: bigint,
  used: bigint,
  bound: bigint,
  block?: bigint,
) {
  const at = block ?? (await client.getBlockNumber());
  const [record, [mine], [theirs]] = await Promise.all([
    read('GroupJoin', 'providerQuota', [token, groupId, providerId, memberId], at),
    read<[{ providerId: bigint }[], bigint]>(
      'GroupJoin',
      'providerQuotasByMemberId',
      [memberId, token, groupId, ...pageArgs],
      at,
    ),
    read<[{ memberId: bigint }[], bigint]>(
      'GroupJoin',
      'providerQuotasByProviderId',
      [providerId, token, groupId, ...pageArgs],
      at,
    ),
  ]);
  expect(record).toEqual({
    groupId,
    providerId,
    memberId,
    quotaTokenAddress: token,
    quotaAmount: total,
    usedAmount: used,
    unusedAmount: total - used,
    boundTokenAddress: used ? token : zeroAddress,
    boundActionId: bound,
  });
  expect(mine.filter((item) => item.providerId === providerId)).toEqual(total ? [record] : []);
  expect(theirs.filter((item) => item.memberId === memberId)).toEqual(total ? [record] : []);
}

async function roster(
  action: bigint,
  group: bigint,
  listed: boolean,
  block: bigint,
  round = joining,
) {
  const [ids] = await read<[bigint[], bigint]>(
    'GroupActionExecutor',
    'verificationGroupIdsByActionId',
    [token, round, action, ...pageArgs],
    block,
  );
  expect(ids.includes(group)).toBe(listed);
}

test('按行动管理链群 · 只读说明、阶段质押、停用退款、原额重新激活与验证名单', async ({ page }) => {
  await scenario(page, 1n, async () => {
    const key = [token, 2n, 1n];
    const actor = account(1n);
    const gm = address('GroupManager');
    const stake = 100n * unit;
    const [initial, escrow, locked, otherStake, joined] = await Promise.all([
      wallet(actor),
      wallet(gm),
      read('GroupManager', 'totalActivationStake', [token]),
      read('GroupManager', 'requiredGroupActivationStakeAmount', [token, 1n]),
      read('GroupJoin', 'joinedAmountByGroupId', [token, joining, 2n, 1n]),
    ]);
    expect(await read('GroupManager', 'requiredGroupActivationStakeAmount', [token, 2n])).toBe(
      stake,
    );
    expect(joined).toBe(80n * unit);
    await ui(page, 'open-groups').click();
    await expect(ui(page, 'group-action-2')).toContainText(fmt(stake));
    await expect(ui(page, 'group-locked')).toHaveCount(0);
    await ui(page, 'group-action-2').click();
    const check = async (active: boolean, description: string, block: bigint) => {
      const refund = active ? 0n : stake;
      expect(await wallet(actor, block)).toBe(initial + refund);
      expect(await wallet(gm, block)).toBe(escrow - refund);
      expect(await read('GroupManager', 'totalActivationStake', [token], block)).toBe(
        locked - refund,
      );
      expect(await read('GroupManager', 'activationStakeByGroupId', [token, 1n], block)).toBe(
        otherStake + stake - refund,
      );
      expect(await read('GroupManager', 'isGroupActive', key, block)).toBe(active);
      expect(await read('GroupManager', 'groupDescriptionByPhase', [...key, phase], block)).toBe(
        description,
      );
      expect(await read('GroupManager', 'groupDescription', [token, 1n, 1n], block)).toBe(
        '社群共建小组',
      );
      expect(
        await read('GroupJoin', 'joinedAmountByGroupId', [token, joining, 2n, 1n], block),
      ).toBe(joined);
      await roster(2n, 1n, active, block);
      await expect(ui(page, 'group-status')).toHaveText(active ? '已激活' : '已停用');
      await expect(ui(page, 'group-description')).toHaveText(description);
      await expect(ui(page, 'group-input')).toHaveCount(0);
      await expect(ui(page, 'group-locked')).toHaveCount(0);
      await expect(ui(page, 'group-stake')).toHaveText(
        (active ? '已质押' : '激活需质押') + fmt(stake),
      );
      await expect(page.locator('main .address-copy[title="' + token + '"]')).toHaveText(token);
      await width(page);
    };
    await check(true, '社群共建小组', await client.getBlockNumber());
    await page.getByRole('link', { name: '本群参与成员' }).click();
    await expect(page.getByRole('heading', { name: '链群成员公示' })).toBeVisible();
    await expect(ui(page, 'action-round')).toHaveValue(String(joining));
    const roundInput = await ui(page, 'action-round').boundingBox();
    const previous = await page.getByRole('button', { name: '上一轮', exact: true }).boundingBox();
    expect(
      Math.abs(previous!.y + previous!.height / 2 - roundInput!.y - roundInput!.height / 2),
    ).toBeLessThan(2);
    await expect(ui(page, 'history-member-2')).toContainText(fmt(joined));
    await ui(page, 'history-member-2').click();
    await expect(ui(page, 'action-member-details')).toContainText('参与量' + fmt(joined));
    await page.getByRole('button', { name: '上一轮', exact: true }).click();
    await expect(ui(page, 'action-round')).toHaveValue(String(joining - 1n));
    await expect(ui(page, 'action-member-details')).toHaveCount(0);
    await ui(page, 'action-round').fill(String(history));
    await ui(page, 'history-member-2').click();
    await expect(ui(page, 'action-member-details')).toContainText('最终分8,000');
    await width(page);
    await page.goBack();
    await expect(page.getByRole('link', { name: '设置合伙分账' })).toHaveAttribute(
      'href',
      /^#\/partner/,
    );
    await expect(page.getByRole('link', { name: '体验代币管理' })).toHaveAttribute(
      'href',
      /^#\/provider\?id=2&group=1/,
    );
    await expect(page.locator('a[href="#/chats?id=1"]')).toHaveCount(1);
    await ui(page, 'group-edit').click();
    const long = '群'.repeat(342);
    await ui(page, 'group-input').fill(long);
    await expect(ui(page, 'group-submit')).toBeDisabled();
    await rejected(
      1n,
      'GroupManager',
      'setGroupDescription',
      [...key, long],
      'DescriptionTooLong',
      [1026n, 1024n],
    );
    const description = '答疑小组 · 新说明';
    const common = { tokenAddress: token, groupId: 1n, actionId: 2n, phase };
    await ui(page, 'group-input').fill(description);
    const edit = await submit(page, 1n, 'group', 'GroupDescriptionChanged', {
      ...common,
      description,
      prevDescription: '社群共建小组',
    });
    await check(true, description, edit.block);
    await ui(page, 'group-deactivate').click();
    const stop = await submit(page, 1n, 'group', 'GroupDeactivated', {
      ...common,
      stakeAmount: stake,
    });
    await check(false, description, stop.block);
    await expect(ui(page, 'group-receipt')).toContainText(fmt(stake));
    await ui(page, 'group-activate').click();
    const preview = ui(page, 'approval-preview');
    await expect(preview).toContainText('GroupManager');
    await expect(preview).toContainText('激活需质押' + fmt(stake));
    await expect(preview.locator('.address-copy').first()).toHaveText(token);
    await expect(page.getByRole('link', { name: '本群参与成员' })).toHaveCount(0);
    await width(page);
    const start = await submit(page, 1n, 'group', 'GroupActivated', {
      ...common,
      stakeAmount: stake,
      description,
    });
    await check(true, description, start.block);
    await expect(ui(page, 'group-deactivate')).toBeDisabled();
    await rejected(
      1n,
      'GroupManager',
      'deactivateGroup',
      key,
      'DeactivationLockedInActivatedPhase',
      [1n, phase],
    );
    expect(await read('GroupManager', 'groupActivation', key, start.block)).toEqual([
      true,
      phase,
      0n,
      address('GroupActionExecutor'),
    ]);
    await approval(1n, 'GroupManager', stake, start.block);
  });
});
test('成员公示直链区分无效行动和轮次，切换身份后保留所选轮次', async ({ page }) => {
  await scenario(page, 1n, async () => {
    await page.goto('/#/actions?id=999&tab=members&group=1');
    await expect(page.getByText('请核对行动编号和链群编号。')).toBeVisible();
    await page.goto('/#/actions?id=2&tab=members&group=1&round=0');
    await expect(page.getByText('请输入已开始的参与轮次。')).toBeVisible();
    await expect(ui(page, 'group-members')).toHaveCount(0);
    await ui(page, 'action-round').fill(String(history));
    await expect(ui(page, 'history-member-2')).toBeVisible();
    await choose(page, 2n);
    await expect(ui(page, 'action-round')).toHaveValue(String(history));
    await ui(page, 'history-member-2').click();
    await expect(ui(page, 'action-member-details')).toContainText('最终分8,000');
  });
});

const providerKey = { quotaTokenAddress: token, groupId: 1n, providerId: 3n, memberId: 2n };
async function providerBalances() {
  const [initial, escrow] = await Promise.all([wallet(account(3n)), wallet(address('GroupJoin'))]);
  return async (delta: bigint, block: bigint) => {
    expect(await wallet(account(3n), block)).toBe(initial - delta);
    expect(await wallet(address('GroupJoin'), block)).toBe(escrow + delta);
  };
}

test('提供者逐人追加、批量预检与同币汇总，取回闲置、撤销在用额度并核对退出', async ({ page }) => {
  await scenario(page, 3n, async () => {
    const balances = await providerBalances();
    const original = 200n * unit;
    const used = 100n * unit;
    const initial = await read('GroupJoin', 'joinedAmountByActionId', [token, joining, 1n]);
    await ui(page, 'open-provider').click();
    await expect(ui(page, 'quota-offered')).toHaveAttribute('aria-pressed', 'true');
    await expect(ui(page, 'quota-counts')).toHaveText('1 个链群 · 1 位成员');
    await expect(ui(page, 'quota-member-2')).toContainText('部分使用');
    await expect(ui(page, 'quota-member-2')).toContainText('社群内容共创 #1');
    await quota(1n, 3n, 2n, original, used, 1n);
    await ui(page, 'quota-member-2').click();
    await ui(page, 'quota-adjust').fill('1.0000000000000000001');
    await expect(ui(page, 'quota-submit')).toBeDisabled();
    await ui(page, 'quota-adjust').fill('0.5');
    const half = unit / 2n;
    const added = await submit(page, 3n, 'quota', 'ProviderQuotaAdded', {
      ...providerKey,
      amount: half,
      quotaAmount: original + half,
    });
    await balances(half, added.block);
    await approval(3n, 'GroupJoin', half, added.block);
    await quota(1n, 3n, 2n, original + half, used, 1n, added.block);
    await expect(ui(page, 'group-receipt')).toContainText(fmt(half));
    await ui(page, 'quota-book').click();
    await expect(ui(page, 'quota-member-2')).toContainText('100 / 200.5');
    await ui(page, 'quota-manage').click();
    await ui(page, 'quota-assign').click();
    await page.getByRole('button', { name: '批量粘贴' }).click();
    await ui(page, 'quota-batch').fill(
      '2 2\n2 1\n1 5\n3 10\n4 0.1234567890123456789\n5 0\n999999 8',
    );
    for (const text of [
      '第 2 行 · NFT 编号重复',
      '第 3 行 · 受助人不能是本群群主',
      '第 4 行 · 不能给自己提供额度',
      '第 5 行 · 请核对',
      '第 6 行 · 请核对',
      '第 7 行 · 未找到该 NFT',
    ])
      await expect(page.getByRole('main')).toContainText(text);
    await expect(ui(page, 'quota-submit')).toBeDisabled();
    await rejected(
      3n,
      'GroupJoin',
      'addProviderQuotas',
      [token, 1n, 3n, [1n], [unit]],
      'QuotaMemberIsGroupOwner',
      [1n],
    );
    await rejected(
      3n,
      'GroupJoin',
      'addProviderQuotas',
      [token, 1n, 3n, [3n], [unit]],
      'QuotaMemberIsProvider',
      [3n],
    );
    await ui(page, 'quota-batch').fill('2 2\n4 5\n5 10.5');
    const batch = 2n * unit + 5n * unit + 21n * half;
    await expect(ui(page, 'quota-total')).toContainText(fmt(batch));
    const combined = original + half + 2n * unit;
    const deposit = await submit(page, 3n, 'quota', 'ProviderQuotaAdded', {
      ...providerKey,
      amount: 2n * unit,
      quotaAmount: combined,
    });
    const addedEvents = deposit.events.filter((e) => e.eventName === 'ProviderQuotaAdded');
    expect(addedEvents.map((e) => e.args)).toEqual([
      { ...providerKey, amount: 2n * unit, quotaAmount: combined },
      { ...providerKey, memberId: 4n, amount: 5n * unit, quotaAmount: 5n * unit },
      { ...providerKey, memberId: 5n, amount: 21n * half, quotaAmount: 21n * half },
    ]);
    await approval(3n, 'GroupJoin', batch, deposit.block);
    await balances(half + batch, deposit.block);
    await quota(1n, 3n, 2n, combined, used, 1n, deposit.block);
    await quota(1n, 3n, 4n, 5n * unit, 0n, 0n, deposit.block);
    await quota(1n, 3n, 5n, 21n * half, 0n, 0n, deposit.block);
    await expect(ui(page, 'group-receipt')).toContainText('3 位成员');
    await expect(ui(page, 'group-receipt')).toContainText(fmt(batch));
    await expect(ui(page, 'invite-copy')).toHaveCount(3);
    await ui(page, 'quota-book').click();
    await expect(ui(page, 'quota-counts')).toHaveText('1 个链群 · 3 位成员');
    await expect(ui(page, 'quota-member-2')).toHaveCount(1);
    await expect(ui(page, 'quota-member-4')).toContainText('未使用');
    const total = original + half + batch;
    await expect(ui(page, 'quota-sums')).toContainText(fmt(total));
    await expect(ui(page, 'quota-sums')).toContainText(fmt(total - used));
    await expect(ui(page, 'quota-sums')).toContainText(
      formatUnits((used * 10000n) / total, 2) + '%',
    );
    await ui(page, 'quota-member-2').click();
    await ui(page, 'quota-reclaim').click();
    await ui(page, 'quota-adjust').fill('103');
    await expect(ui(page, 'quota-submit')).toBeDisabled();
    await rejected(
      3n,
      'GroupJoin',
      'withdrawProviderQuotas',
      [token, 1n, 3n, [2n], [103n * unit]],
      'InsufficientProviderQuota',
      [3n, 2n, 103n * unit, combined - used],
    );
    await page.getByRole('button', { name: '全部', exact: true }).click();
    const take = combined - used;
    const withdrawal = await submit(page, 3n, 'quota', 'ProviderQuotaRemoved', {
      ...providerKey,
      amount: take,
      quotaAmount: used,
    });
    await balances(half + batch - take, withdrawal.block);
    await quota(1n, 3n, 2n, used, used, 1n, withdrawal.block);
    await expect(ui(page, 'group-receipt')).toContainText(fmt(take));
    await ui(page, 'quota-book').click();
    await expect(ui(page, 'quota-member-2')).toContainText('已用完');
    await ui(page, 'quota-member-2').click();
    await ui(page, 'quota-revoke').click();
    await expect(ui(page, 'quota-impact')).toContainText('成员退出行动');
    const revoke = await submit(page, 3n, 'quota', 'ProviderQuotaRemoved', {
      ...providerKey,
      amount: used,
      quotaAmount: 0n,
    });
    await expect(ui(page, 'quota-impact')).toContainText(fmt(used));
    await expect(ui(page, 'quota-impact')).toContainText('成员退出行动');
    const position = {
      tokenAddress: token,
      actionId: 1n,
      memberId: 2n,
      groupId: 1n,
      round: joining,
    };
    expect(revoke.events.find((e) => e.eventName === 'GroupActionWithdrawn')?.args).toEqual({
      ...position,
      amount: used,
      providerId: 3n,
    });
    expect(revoke.events.find((e) => e.eventName === 'GroupActionExited')?.args).toEqual(position);
    await balances(half + batch - take - used, revoke.block);
    await quota(1n, 3n, 2n, 0n, 0n, 0n, revoke.block);
    expect(
      await read('GroupJoin', 'joinedAmountByActionId', [token, joining, 1n], revoke.block),
    ).toBe(initial - used);
    expect(await read('GroupJoin', 'isJoined', [token, 1n, 2n], revoke.block)).toBe(false);
    expect(await read('GroupMemberRelation', 'parentId', [1n, 2n], revoke.block)).toEqual([
      3n,
      history + 1n,
    ]);
    await roster(1n, 1n, true, revoke.block);
    await ui(page, 'quota-book').click();
    await expect(ui(page, 'quota-member-2')).toHaveCount(0);
    await expect(ui(page, 'quota-counts')).toContainText('2 位成员');
    await ui(page, 'quota-member-4').click();
    await ui(page, 'quota-revoke').click();
    await expect(ui(page, 'quota-impact')).toContainText('仅退回本金');
    const unused = await submit(page, 3n, 'quota', 'ProviderQuotaRemoved', {
      ...providerKey,
      memberId: 4n,
      amount: 5n * unit,
      quotaAmount: 0n,
    });
    expect(unused.events.map((e) => e.eventName)).toEqual(['ProviderQuotaRemoved']);
    await balances(half + batch - take - used - 5n * unit, unused.block);
    await quota(1n, 3n, 4n, 0n, 0n, 0n, unused.block);
    await expect(ui(page, 'quota-impact')).toContainText('仅退回本金');
  });
});

test('激活前按 NFT 名称预供，按身份校验成员关系和金额，激活后选择行动并建立关系', async ({
  page,
}) => {
  await scenario(page, 5n, async () => {
    const [initial, escrow, stake] = await Promise.all([
      wallet(account(5n)),
      wallet(address('GroupJoin')),
      read('GroupManager', 'requiredGroupActivationStakeAmount', [token, 2n]),
    ]);
    const grant = 15n * unit + 1n;
    const spent = 6n * unit;
    await ui(page, 'open-provider').click();
    await expect(ui(page, 'quota-received')).toHaveAttribute('aria-pressed', 'true');
    await ui(page, 'quota-offered').click();
    await ui(page, 'quota-new').click();
    await page.getByRole('searchbox').fill('999999');
    await expect(page.getByRole('main')).toContainText('未找到该 NFT');
    await page.getByRole('combobox', { name: '查找成员' }).selectOption('name');
    await expect(page.getByRole('searchbox')).toHaveValue('');
    await page.getByRole('searchbox').fill(role(5n).name);
    await ui(page, 'chat-add').click();
    await expect(ui(page, 'quota-group')).toContainText(role(5n).name + ' #5');
    await ui(page, 'quota-assign').click();
    await page.getByRole('searchbox').fill('4');
    await ui(page, 'chat-add').click();
    await ui(page, 'quota-amount-4').fill(formatUnits(grant, 18));
    await expect(ui(page, 'quota-total')).toContainText(fmt(grant));
    expect(await read('GroupManager', 'isGroupActive', [token, 2n, 5n])).toBe(false);
    const added = await submit(page, 5n, 'quota', 'ProviderQuotaAdded', {
      quotaTokenAddress: token,
      groupId: 5n,
      providerId: 5n,
      memberId: 4n,
      amount: grant,
      quotaAmount: grant,
    });
    expect(await wallet(account(5n), added.block)).toBe(initial - grant);
    expect(await wallet(address('GroupJoin'), added.block)).toBe(escrow + grant);
    await approval(5n, 'GroupJoin', grant, added.block);
    await quota(5n, 5n, 4n, grant, 0n, 0n, added.block);
    expect(await read('GroupMemberRelation', 'parentId', [5n, 4n], added.block)).toEqual([0n, 0n]);
    await expect(page.getByRole('main')).toContainText('本群尚无已激活且使用该代币的行动');
    await rejected(
      4n,
      'GroupJoin',
      'join',
      [token, 2n, 5n, 4n, spent, 5n, ['记录']],
      'GroupNotActive',
      [5n],
    );
    await open(page, 'groups');
    await ui(page, 'group-action-2').click();
    await ui(page, 'group-activate').click();
    const activation = await submit(page, 5n, 'group', 'GroupActivated', {
      tokenAddress: token,
      actionId: 2n,
      groupId: 5n,
      phase,
      stakeAmount: stake,
      description: '',
    });
    await approval(5n, 'GroupManager', stake, activation.block);
    await roster(2n, 5n, false, activation.block);
    expect(await wallet(account(5n), activation.block)).toBe(initial - grant - stake);
    await expect(ui(page, 'group-status')).toHaveText('已激活');
    await choose(page, 4n);
    await open(page, 'provider');
    await expect(ui(page, 'quota-from-5')).toContainText('本群群主');
    const amount = expectedNumber(grant) + ' TestLOVE20';
    await expect(ui(page, 'quota-from-5')).toContainText(amount);
    await ui(page, 'quota-choose').click();
    const choice = ui(page, 'quota-choice-2');
    await expect(choice).toContainText('本次最多可用' + amount);
    await choice.getByRole('button', { name: /完整数值/ }).click();
    const full = page.getByRole('dialog', { name: '完整数值' });
    await expect(full.locator('.full-number b')).toHaveText(formatUnits(grant, 18));
    await full.getByRole('button', { name: '关闭' }).click();
    await expect(ui(page, 'quota-choice-1')).toHaveCount(0);
    await ui(page, 'quota-choice-2').getByRole('link').click();
    await expect(ui(page, 'action-source')).toHaveValue('5');
    await ui(page, 'action-amount').fill('6');
    await ui(page, 'action-field-0').fill('预供后首次参与');
    const join = await submit(page, 4n, 'action', 'GroupActionJoined', {
      tokenAddress: token,
      actionId: 2n,
      groupId: 5n,
      providerId: 5n,
      memberId: 4n,
      round: joining,
      amount: spent,
      verificationValues: ['预供后首次参与'],
    });
    const relations = parseEventLogs({
      abi: GroupMemberRelation as Abi,
      logs: join.logs.filter((log) => getAddress(log.address) === address('GroupMemberRelation')),
    });
    expect(relations.find((e) => e.eventName === 'ParentSet')?.args).toEqual({
      groupId: 5n,
      memberId: 4n,
      parentId: 5n,
      phase,
    });
    await quota(5n, 5n, 4n, grant, spent, 2n, join.block);
    expect(await read('GroupMemberRelation', 'parentId', [5n, 4n], join.block)).toEqual([
      5n,
      phase,
    ]);
    expect(await wallet(address('GroupJoin'), join.block)).toBe(escrow + grant);
    await roster(2n, 5n, true, join.block);
    await open(page, 'provider');
    await expect(ui(page, 'quota-from-5')).toContainText(
      expectedNumber(grant - spent) + ' TestLOVE20',
    );
    await ui(page, 'quota-relation').click();
    await expect(ui(page, 'relation-group-5')).toContainText('1 层');
    await expect(ui(page, 'relation-group-5')).toContainText('第 ' + phase + ' 阶段');
  });
});
test('分享邀请、受助 NFT 和绑定核对，追加与自有出资混合后撤销仅退还资助部分', async ({ page }) => {
  await scenario(page, 3n, async () => {
    const actor = account(2n);
    expect(account(3n)).toBe(actor);
    const escrow = address('GroupJoin');
    const [ownBefore, pool] = await Promise.all([wallet(actor), wallet(escrow)]);
    const quotaAmount = 200n * unit;
    const inUse = 100n * unit;
    await ui(page, 'open-provider').click();
    await ui(page, 'quota-member-2').click();
    const href = '#/actions?id=1&group=1&provider=3&member=2&chain=31337&token=' + token;
    await ui(page, 'invite-preview').click();
    await expect(ui(page, 'invite-link')).toHaveAttribute('href', href);
    await expect(ui(page, 'invite-action')).toHaveValue(href);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await ui(page, 'invite-copy').click();
    await expect(ui(page, 'invite-copy')).toHaveText('已复制');
    const url = await page.evaluate(() => navigator.clipboard.readText());
    expect(url).toBe(new URL(href, page.url()).href);
    await ui(page, 'invite-link').click();
    await expect(ui(page, 'action-position')).toContainText('受助 NFT 与当前选择不符');
    await choose(page, 2n);
    await expect(ui(page, 'action-source')).toHaveValue('3');
    await open(page, 'provider');
    await expect(ui(page, 'quota-received')).toHaveAttribute('aria-pressed', 'true');
    await expect(ui(page, 'quota-from-3')).toContainText(fmt(quotaAmount));
    await ui(page, 'quota-choose').click();
    await expect(ui(page, 'quota-choice-2')).toContainText('额度已用于其他行动或社区');
    await expect(ui(page, 'quota-choice-1')).toContainText(fmt(quotaAmount - inUse));
    await expect(ui(page, 'quota-choice-1').getByRole('link')).toHaveAttribute('href', href);
    await rejected(
      2n,
      'GroupJoin',
      'join',
      [token, 2n, 1n, 2n, unit, 3n, []],
      'ProviderQuotaInUse',
      [3n, token, 1n],
    );
    await ui(page, 'quota-choice-1').getByRole('link').click();
    await expect(ui(page, 'action-source')).toHaveValue('3');
    const append = 3n * unit;
    const key = { tokenAddress: token, round: joining, groupId: 1n, actionId: 1n, memberId: 2n };
    await ui(page, 'action-amount').fill('3');
    const addition = await submit(page, 2n, 'action', 'GroupActionJoined', {
      ...key,
      amount: append,
      providerId: 3n,
      verificationValues: [],
    });
    await quota(1n, 3n, 2n, quotaAmount, inUse + append, 1n, addition.block);
    await expect(ui(page, 'action-used')).toContainText(fmt(inUse + append));
    expect(await wallet(escrow, addition.block)).toBe(pool);
    expect(await wallet(actor, addition.block)).toBe(ownBefore);
    const own = 2n * unit;
    await ui(page, 'action-append').click();
    await ui(page, 'action-source').selectOption('0');
    await ui(page, 'action-amount').fill('2');
    const self = await submit(page, 2n, 'action', 'GroupActionJoined', {
      ...key,
      amount: own,
      providerId: 0n,
    });
    await approval(2n, 'GroupJoin', own, self.block);
    expect(await wallet(actor, self.block)).toBe(ownBefore - own);
    expect(await wallet(escrow, self.block)).toBe(pool + own);
    expect(
      await read('GroupJoin', 'joinedAmountByMemberId', [token, joining, 1n, 2n], self.block),
    ).toBe(own + inUse + append);
    await expect(ui(page, 'action-total')).toContainText(fmt(own + inUse + append));
    await choose(page, 3n);
    await open(page, 'provider');
    await ui(page, 'quota-member-2').click();
    await ui(page, 'quota-revoke').click();
    await expect(ui(page, 'quota-impact')).toContainText('保留自有参与量');
    await expect(ui(page, 'quota-impact')).toContainText(fmt(own));
    const revoke = await submit(page, 3n, 'quota', 'ProviderQuotaRemoved', {
      ...providerKey,
      amount: quotaAmount,
      quotaAmount: 0n,
    });
    expect(revoke.events.find((e) => e.eventName === 'GroupActionWithdrawn')?.args).toMatchObject({
      ...key,
      amount: inUse + append,
      providerId: 3n,
    });
    expect(revoke.events.some((e) => e.eventName === 'GroupActionExited')).toBe(false);
    await expect(ui(page, 'quota-impact')).toContainText(fmt(quotaAmount));
    await expect(ui(page, 'quota-impact')).toContainText(fmt(own));
    await quota(1n, 3n, 2n, 0n, 0n, 0n, revoke.block);
    expect(await wallet(actor, revoke.block)).toBe(ownBefore - own + quotaAmount);
    expect(await wallet(escrow, revoke.block)).toBe(pool + own - quotaAmount);
    expect(
      await read('GroupJoin', 'joinInfo', [token, joining, 1n, 2n], revoke.block),
    ).toMatchObject({ ownAmount: own, providerId: 0n, providerAmount: 0n, groupId: 1n });
    await roster(1n, 1n, true, revoke.block);
    await choose(page, 2n);
    await page.goto(url);
    await expect(ui(page, 'action-position')).toContainText('可用体验额度不足');
    await expect(ui(page, 'action-submit')).toBeDisabled();
    await expect(ui(page, 'action-amount')).toBeVisible();
  });
});

async function layerRewards(action: bigint, block: bigint) {
  const base = [token, history];
  const key = [...base, action];
  const [pool, totalVotes, votes, ratio, actorAmount, [actorScore, scored], own, denominator] =
    await Promise.all([
      read('Mint', 'proposalReward', base, block),
      read('Vote', 'totalVoteAmount', base, block),
      read('Vote', 'voteAmountByProposalId', key, block),
      read('Mint', 'PROPOSAL_REWARD_MIN_VOTE_RATIO', [], block),
      read('GroupJoin', 'joinedAmountByMemberId', [...key, 2n], block),
      read<[bigint, boolean]>('GroupActionExecutor', 'originScore', [...key, 2n], block),
      read('GroupJoin', 'ownAmountByMemberId', [...key, 1n, 3n], block),
      read('GroupActionExecutor', 'totalActionFinalScore', key, block),
    ]);
  expect(scored).toBe(true);
  expect(votes).toBeGreaterThanOrEqual((totalVotes * ratio + unit - 1n) / unit);
  const actionReward = (pool * votes) / totalVotes;
  expect(await read('GroupActionExecutor', 'generatedActionReward', key, block)).toBe(actionReward);
  const score = (actorAmount < own ? actorAmount : own) * actorScore;
  const external = (actionReward * score) / denominator;
  const owner = (actionReward * (denominator - score)) / denominator;
  const layers = [owner];
  const calculated = [external];
  expect(
    await read(
      'GroupActionExecutor',
      'providerGeneratedActionRewardsByGroupId',
      [...key, 1n, 3n],
      block,
    ),
  ).toEqual([1n, calculated]);
  expect(
    await read(
      'GroupActionExecutor',
      'providerGeneratedActionRewardsByGroupId',
      [...key, 1n, 1n],
      block,
    ),
  ).toEqual([1n, layers]);
  return { layers, calculated, actionReward };
}

test('成员关系和分层历史贡献 · 归属上限、跨行动逐项取整与群主余量，五主题中英文布局', async ({
  page,
}) => {
  await scenario(page, 3n, async () => {
    await ui(page, 'open-provider').click();
    await ui(page, 'quota-member-2').click();
    await ui(page, 'quota-adjust').fill('1');
    const award = await submit(page, 3n, 'quota', 'ProviderQuotaAdded', {
      ...providerKey,
      amount: unit,
      quotaAmount: 201n * unit,
    });
    await quota(1n, 3n, 2n, 201n * unit, 100n * unit, 1n, award.block);
    await expect(ui(page, 'group-receipt')).toContainText(fmt(unit));
    const [a, b] = await Promise.all([
      layerRewards(1n, award.block),
      layerRewards(2n, award.block),
    ]);
    const owner = a.layers.map((reward, i) => reward + b.layers[i]);
    const provider = a.calculated.map((reward, i) => reward + b.calculated[i]);
    expect(
      await read(
        'GroupActionExecutor',
        'totalProviderGeneratedActionRewardsByGroupId',
        [token, history, 1n, 1n],
        award.block,
      ),
    ).toEqual(owner);
    expect(
      await read(
        'GroupActionExecutor',
        'totalProviderGeneratedActionRewardsByGroupId',
        [token, history, 1n, 3n],
        award.block,
      ),
    ).toEqual(provider);
    await ui(page, 'quota-book').click();
    await ui(page, 'quota-relation').click();
    await expect(ui(page, 'relation-layer-1')).toContainText(role(1n).name + ' #1');
    await expect(ui(page, 'relation-group-1')).toContainText(role(2n).name + ' #2');
    expect(await read('GroupMemberRelation', 'parentPath', [1n, 2n, 2n], award.block)).toEqual([
      [3n, 1n],
      [history + 1n, history + 1n],
      2n,
    ]);
    await ui(page, 'quota-offered').click();
    await ui(page, 'quota-contribution').click();
    await expect(ui(page, 'contribution-round')).toHaveValue(String(history));
    const contribution = expectedNumber(provider[0]) + ' TestLOVE20';
    await expect(ui(page, 'contribution-total')).toContainText(contribution);
    await expect(ui(page, 'contribution-action-1')).toContainText(contribution);
    await expect(ui(page, 'contribution-action-2')).toHaveCount(0);
    await ui(page, 'contribution-round').fill(String(history - 1n));
    await expect(page.getByRole('main')).toContainText('这轮还没有归属行动激励');
    await choose(page, 2n);
    await ui(page, 'quota-relation').click();
    await expect(ui(page, 'relation-layer-1')).toContainText(role(3n).name + ' #3');
    await expect(ui(page, 'relation-layer-2')).toContainText(role(1n).name + ' #1');
    await ui(page, 'quota-received').click();
    await ui(page, 'quota-contribution').click();
    await ui(page, 'contribution-round').fill(String(history));
    await expect(page.getByRole('main')).toContainText('这轮还没有归属行动激励');
    await choose(page, 5n);
    await ui(page, 'quota-offered').click();
    await ui(page, 'quota-new').click();
    await page.getByRole('searchbox').fill('1');
    await ui(page, 'chat-add').click();
    await ui(page, 'quota-assign').click();
    await page.getByRole('searchbox').fill('6');
    await ui(page, 'chat-add').click();
    await ui(page, 'quota-amount-6').fill('1');
    await expect(page.getByRole('main')).toContainText('双方均未在本群建立成员关系');
    await expect(ui(page, 'quota-submit')).toBeDisabled();
    await rejected(
      5n,
      'GroupJoin',
      'addProviderQuotas',
      [token, 1n, 5n, [6n], [unit]],
      'ProviderNotInGroup',
      [1n, 5n, 6n],
    );
    await choose(page, 1n);
    for (const [index, skin] of ['dark', 'sun', 'sea', 'jade', 'iris'].entries()) {
      await open(page, 'appearance');
      await ui(page, 'theme-' + skin).click();
      const lang = index % 2 ? 'en' : 'zh';
      await ui(page, 'language-' + lang).click();
      await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
      await open(page, 'groups');
      await ui(page, 'group-action-1').click();
      await expect(ui(page, 'group-status')).toHaveText(lang === 'zh' ? '已激活' : 'Active');
      await width(page);
      await page.locator('a[href^="#/provider?"]').click();
      await ui(page, 'quota-contribution').click();
      await expect(ui(page, 'contribution-group-1')).toContainText(
        lang === 'zh' ? '本群合计' : 'Group total',
      );
      for (const [name, expected] of [
        ['total', [...owner, a.actionReward + b.actionReward]],
        ['action-1', [...a.layers, a.actionReward]],
        ['action-2', [...b.layers, b.actionReward]],
      ] as const) {
        const rows = ui(page, 'contribution-' + name).locator('.act-fact');
        await expect(rows).toHaveCount(expected.length);
        await expect(rows.last()).toContainText(
          lang === 'zh' ? '第 2 层起，每层' : 'Per layer from layer 2',
        );
        const amounts = rows.locator('strong');
        await expect(amounts).toHaveText(
          expected.map((value) => expectedNumber(value) + ' TestLOVE20'),
        );
        for (const [layer, value] of expected.entries()) {
          const [whole, fraction] = formatUnits(value, 18).split('.');
          if (!fraction) continue;
          const exact = BigInt(whole).toLocaleString('en-US') + '.' + fraction;
          const label = lang === 'zh' ? '完整数值 ' : 'Full precision ';
          await expect(amounts.nth(layer).getByRole('button')).toHaveAccessibleName(
            label + exact + ' TestLOVE20',
          );
        }
      }
      await width(page);
    }
  });
});

test('完整退出解绑定后改选同一代币的另一个行动，同一身份同时管理双向额度', async ({ page }) => {
  await scenario(page, 2n, async () => {
    const original = 200n * unit;
    const used = 100n * unit;
    const own = 80n * unit;
    const before = await wallet(address('GroupJoin'));
    const actor = await wallet(account(2n));
    await ui(page, 'open-provider').click();
    await ui(page, 'quota-from-3').getByRole('link').click();
    await ui(page, 'action-exit').click();
    const exited = await submit(page, 2n, 'action', 'GroupActionExited', {
      tokenAddress: token,
      groupId: 1n,
      memberId: 2n,
      round: joining,
      actionId: 1n,
    });
    expect(exited.events.find((e) => e.eventName === 'ProviderQuotaRestored')?.args).toEqual({
      quotaTokenAddress: token,
      groupId: 1n,
      memberId: 2n,
      providerId: 3n,
      amount: used,
    });
    await quota(1n, 3n, 2n, original, 0n, 0n, exited.block);
    expect(await wallet(address('GroupJoin'), exited.block)).toBe(before);
    await open(page, 'provider');
    await ui(page, 'quota-choose').click();
    await expect(ui(page, 'quota-choice-2')).toContainText(fmt(original));
    await ui(page, 'quota-choice-2').getByRole('link').click();
    await expect(ui(page, 'action-source')).toHaveValue('3');
    const amount = 12n * unit;
    await ui(page, 'action-amount').fill('12');
    const joined = await submit(page, 2n, 'action', 'GroupActionJoined', {
      tokenAddress: token,
      groupId: 1n,
      memberId: 2n,
      providerId: 3n,
      round: joining,
      actionId: 2n,
      amount,
      verificationValues: [],
    });
    await quota(1n, 3n, 2n, original, amount, 2n, joined.block);
    await expect(ui(page, 'action-total')).toContainText(fmt(own + amount));
    expect(await wallet(address('GroupJoin'), joined.block)).toBe(before);
    expect(await wallet(account(2n), joined.block)).toBe(actor);
    await rejected(
      2n,
      'GroupJoin',
      'join',
      [token, 1n, 1n, 2n, unit, 3n, ['再次参与']],
      'ProviderQuotaInUse',
      [3n, token, 2n],
    );
    await ui(page, 'action-tab-groups').click();
    await page.getByRole('link', { name: '体验代币管理' }).click();
    await expect(ui(page, 'quota-filter')).toHaveValue('1');
    await ui(page, 'quota-offered').click();
    await ui(page, 'quota-new').click();
    await ui(page, 'quota-assign').click();
    await page.getByRole('searchbox').fill('4');
    await ui(page, 'chat-add').click();
    await ui(page, 'quota-amount-4').fill('8');
    const deposit = 8n * unit;
    const added = await submit(page, 2n, 'quota', 'ProviderQuotaAdded', {
      quotaTokenAddress: token,
      groupId: 1n,
      providerId: 2n,
      memberId: 4n,
      amount: deposit,
      quotaAmount: deposit,
    });
    await quota(1n, 2n, 4n, deposit, 0n, 0n, added.block);
    expect(await wallet(address('GroupJoin'), added.block)).toBe(before + deposit);
    expect(await wallet(account(2n), added.block)).toBe(actor - deposit);
    await ui(page, 'quota-book').click();
    await expect(ui(page, 'quota-member-4')).toContainText('0 / 8');
    await ui(page, 'quota-received').click();
    await expect(ui(page, 'quota-from-3')).toContainText(fmt(original - amount));
    await expect(ui(page, 'quota-from-3')).toContainText('新成员答疑 #2');
  });
});

test('公示 · 参与与评分名单分开，停用前后按阶段核对质押、说明和实时参与反查', async ({ page }) => {
  await scenario(page, 1n, async () => {
    // Mine the boundary inside this snapshot. Long-running scenarios can prune
    // historical state from before the snapshot even after evm_revert.
    const phase = (await read('Phase', 'currentPhase', [])) + 1n;
    const action = 2n;
    const stake = 100n * unit;
    const amount = 80n * unit;
    const [start] = await read<[bigint, bigint]>('Phase', 'phaseInfo', [phase]);
    const previous = start - 1n;
    await rpc('anvil_mine', toHex(start - (await client.getBlockNumber())), '0x1');
    expect(await read('Phase', 'currentPhase', [])).toBe(phase);
    const joining = await read('GroupJoin', 'currentJoinRound', []);
    expect(joining).toBe(phase - 1n);
    await waitForHead(page);
    const key = [token, action, 1n];
    const initial = await wallet(account(1n));
    await ui(page, 'open-groups').click();
    await ui(page, 'group-action-2').click();
    await ui(page, 'group-edit').click();
    const text = '本阶段调整';
    await ui(page, 'group-input').fill(text);
    const edit = await submit(page, 1n, 'group', 'GroupDescriptionChanged', {
      tokenAddress: token,
      actionId: action,
      groupId: 1n,
      description: text,
      phase,
    });
    expect(await read('GroupManager', 'groupDescription', key, edit.block)).toBe(text);
    await expect(ui(page, 'group-description')).toHaveText(text);
    await ui(page, 'group-deactivate').click();
    const stop = await submit(page, 1n, 'group', 'GroupDeactivated', {
      tokenAddress: token,
      actionId: action,
      groupId: 1n,
      stakeAmount: stake,
      phase,
    });
    expect(await wallet(account(1n), stop.block)).toBe(initial + stake);
    await expect(ui(page, 'group-status')).toHaveText('已停用');
    await expect(page.getByText('本群跨行动成员')).toHaveCount(0);
    await page.getByRole('link', { name: '本群参与成员' }).click();
    await expect(ui(page, 'action-round')).toHaveValue(String(joining));
    await expect(ui(page, 'history-member-2')).toContainText(fmt(amount));
    await page.goBack();
    const totals = async (block: bigint, at: bigint, active: boolean, description: string) => {
      const remaining = active ? stake * 2n : stake;
      expect(
        await read('GroupManager', 'totalActivationStakeByPhase', [token, at], stop.block),
      ).toBe(remaining);
      expect(
        await read('GroupManager', 'activationStakeByPhaseByGroupId', [token, at, 1n], stop.block),
      ).toBe(remaining);
      expect(await read('GroupManager', 'activationStakeByActionId', [token, action], block)).toBe(
        active ? stake : 0n,
      );
      expect(await read('GroupManager', 'groupDescriptionByPhase', [...key, at], stop.block)).toBe(
        description,
      );
      await ui(page, 'stake-phase').fill(String(at));
      await expect(ui(page, 'stake-community')).toContainText(fmt(remaining));
      await expect(ui(page, 'stake-action')).toContainText(fmt(active ? stake : 0n));
      await expect(ui(page, 'stake-group')).toContainText(fmt(remaining));
      await expect(ui(page, 'stake-group')).toContainText(description);
      await expect(ui(page, 'stake-group')).toContainText(active ? '已激活' : '已停用');
    };
    await page.getByRole('link', { name: '历轮公示' }).click();
    await expect(ui(page, 'action-round')).toHaveValue(String(joining));
    expect(
      await read(
        'GroupJoin',
        'memberIdsByActionId',
        [token, joining, action, ...pageArgs],
        stop.block,
      ),
    ).toEqual([[2n], 1n]);
    expect(
      await read(
        'GroupJoin',
        'groupIdsByActionId',
        [token, joining, action, ...pageArgs],
        stop.block,
      ),
    ).toEqual([[1n], 1n]);
    expect(
      await read('GroupJoin', 'joinedAmountByActionId', [token, joining, action], stop.block),
    ).toBe(amount);
    await roster(action, 1n, false, stop.block, joining);
    const summary = ui(page, 'history-participation');
    await expect(summary).toContainText(fmt(amount));
    await expect(summary).toContainText('参与人数1');
    await expect(summary).toContainText('应评人数0');
    await ui(page, 'action-member').fill('2');
    await expect(ui(page, 'action-member-details')).toContainText('未列入验证');
    await page.getByText('激活质押公示', { exact: true }).click();
    await totals(stop.block, phase, false, text);
    await totals(previous, phase - 1n, true, '社群共建小组');
    await ui(page, 'stake-phase').fill(String(phase + 1n));
    await expect(page.getByRole('main')).toContainText('请输入已开始的阶段编号');
    await rejected(1n, 'GroupManager', 'deactivateGroup', key, 'GroupNotActive', [1n]);
    await page.getByText('当前参与成员', { exact: true }).click();
    await ui(page, 'current-second').selectOption('2');
    await expect(ui(page, 'current-actions')).toContainText(fmt(amount));
    await page.getByRole('button', { name: '按成员', exact: true }).click();
    await ui(page, 'current-first').selectOption('2');
    await expect(ui(page, 'current-actions')).toContainText('社群内容共创 #1');
    await expect(ui(page, 'current-actions')).toContainText('新成员答疑 #2');
    expect(
      await read(
        'GroupJoin',
        'currentTokenAddressesByGroupIdByMemberId',
        [1n, 2n, ...pageArgs],
        stop.block,
      ),
    ).toEqual([[token], 1n]);
    await width(page);
    await ui(page, 'action-round').fill(String(history));
    await expect(summary).toContainText('应评人数1');
    await expect(page.getByText('当前参与成员', { exact: true })).toHaveCount(0);
    await expect(page.getByText('激活质押公示', { exact: true })).toHaveCount(0);
    await ui(page, 'action-member').fill('2');
    await expect(ui(page, 'action-member-details')).toContainText('最终分8,000');
    await ui(page, 'action-member-details').getByText('得分计算').click();
    await expect(ui(page, 'action-member-details').getByText('80 × 100 = 8000')).toBeVisible();
    await ui(page, 'history-group-1').getByRole('link').click();
    await expect(ui(page, 'action-round')).toHaveValue(String(history));
    await expect(ui(page, 'history-member-2')).toContainText(fmt(amount));
    await ui(page, 'action-round').fill(String(joining + 1n));
    await expect(page.getByText('请输入已开始的参与轮次。')).toBeVisible();
    await expect(ui(page, 'group-members')).toHaveCount(0);
    await page.goBack();
    await expect(ui(page, 'action-round')).toHaveValue(String(history));
    await expect(ui(page, 'history-group-1')).toBeVisible();
  });
});

test('超过六人按群分配、查看全部并搜索，邀请复制失败保留可选中的完整链接', async ({ page }) => {
  await scenario(page, 1n, async () => {
    await ui(page, 'open-nft').click();
    for (const id of [7n, 8n]) {
      await ui(page, 'nft-create').click();
      await ui(page, 'nft-name').fill('体验新成员' + id);
      await ui(page, 'nft-mint').click();
      await expect(ui(page, 'nft-result')).toContainText('#' + id);
      await page.getByRole('link', { name: '查看我的 NFT' }).click();
    }
    const before = await wallet(account(1n));
    const pool = await wallet(address('GroupJoin'));
    await open(page, 'groups');
    await ui(page, 'group-action-2').click();
    await page.getByRole('link', { name: '体验代币管理' }).click();
    await ui(page, 'quota-new').click();
    await ui(page, 'quota-assign').click();
    const ids = [2n, 3n, 4n, 5n, 6n, 7n, 8n];
    const total = ids.reduce((sum, id) => sum + id * unit, 0n);
    await page.getByRole('button', { name: '批量粘贴' }).click();
    await ui(page, 'quota-batch').fill(ids.map((id) => id + ' ' + id).join('\n'));
    await expect(ui(page, 'quota-total')).toContainText(fmt(total));
    const deposit = await submit(page, 1n, 'quota', 'ProviderQuotaAdded', {
      quotaTokenAddress: token,
      groupId: 1n,
      providerId: 1n,
      memberId: 2n,
      amount: 2n * unit,
      quotaAmount: 2n * unit,
    });
    expect(await wallet(account(1n), deposit.block)).toBe(before - total);
    expect(await wallet(address('GroupJoin'), deposit.block)).toBe(pool + total);
    await approval(1n, 'GroupJoin', total, deposit.block);
    expect(
      deposit.events.filter((e) => e.eventName === 'ProviderQuotaAdded').map((e) => e.args),
    ).toEqual(
      ids.map((memberId) => ({
        quotaTokenAddress: token,
        groupId: 1n,
        providerId: 1n,
        memberId,
        amount: memberId * unit,
        quotaAmount: memberId * unit,
      })),
    );
    for (const id of ids) await quota(1n, 1n, id, id * unit, 0n, 0n, deposit.block);
    await expect(ui(page, 'invite-copy')).toHaveCount(6);
    await expect(ui(page, 'group-receipt')).toContainText(fmt(total));
    await ui(page, 'quota-book').click();
    await expect(ui(page, 'quota-counts')).toContainText('7 位成员');
    await expect(page.locator('[data-testid^="quota-member-"]')).toHaveCount(6);
    await page.getByRole('button', { name: /查看全部/ }).click();
    await expect(page.locator('[data-testid^="quota-member-"]')).toHaveCount(7);
    await page.getByRole('combobox', { name: '查找成员' }).selectOption('name');
    await page.getByRole('searchbox').fill('体验新成员8');
    await ui(page, 'chat-add').click();
    await expect(page.locator('[data-testid^="quota-member-"]')).toHaveCount(1);
    await ui(page, 'quota-member-8').click();
    await page.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }),
    );
    await ui(page, 'invite-copy').click();
    const expected = new URL(
      '#/actions?id=2&group=1&provider=1&member=8&chain=31337&token=' + token,
      page.url(),
    ).href;
    await expect(ui(page, 'invite-url')).toHaveValue(expected);
    expect(
      await ui(page, 'invite-url').evaluate((el: HTMLTextAreaElement) =>
        el.value.slice(el.selectionStart, el.selectionEnd),
      ),
    ).toBe(expected);
    await rejected(
      1n,
      'GroupJoin',
      'withdrawProviderQuotas',
      [token, 1n, 1n, [8n], [9n * unit]],
      'InsufficientProviderQuota',
      [1n, 8n, 9n * unit, 8n * unit],
    );
    await ui(page, 'quota-reclaim').click();
    await ui(page, 'quota-adjust').fill('9');
    await expect(ui(page, 'quota-submit')).toBeDisabled();
  });
});

test('社区 LP 与原参与代币分开归集，按实际参与代币筛选可邀请行动', async ({ page }) => {
  await scenario(page, 2n, async () => {
    const { pair, balance } = await createLpAction();
    const asset = (who: Address, blockNumber?: bigint) =>
      client.readContract({
        address: pair,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [who],
        blockNumber,
      });
    const pool = await asset(address('GroupJoin'));
    const baseBalance = await wallet(account(2n));
    const amount = 1_234_567_890_123n;
    expect(balance).toBeGreaterThan(amount);
    await waitForHead(page);
    await ui(page, 'open-provider').click();
    await ui(page, 'quota-offered').click();
    await ui(page, 'quota-new').click();
    await page.getByRole('searchbox').fill('1');
    await ui(page, 'chat-add').click();
    await page.getByRole('button', { name: '社区 LP' }).click();
    await expect(page.getByRole('textbox', { name: '自定义代币地址' })).toHaveValue(pair);
    await ui(page, 'quota-assign').click();
    await page.getByRole('searchbox').fill('4');
    await ui(page, 'chat-add').click();
    await ui(page, 'quota-amount-4').fill('0.000001234567890123');
    await expect(ui(page, 'quota-total')).toContainText('0.000001234567890123');
    const args = { quotaTokenAddress: pair, groupId: 1n, providerId: 2n, memberId: 4n, amount };
    const deposit = await submit(page, 2n, 'quota', 'ProviderQuotaAdded', {
      ...args,
      quotaAmount: amount,
    });
    expect(await asset(account(2n), deposit.block)).toBe(balance - amount);
    expect(await asset(address('GroupJoin'), deposit.block)).toBe(pool + amount);
    expect(await wallet(account(2n), deposit.block)).toBe(baseBalance);
    expect(
      await read('GroupJoin', 'providerQuota', [pair, 1n, 2n, 4n], deposit.block),
    ).toMatchObject({
      quotaAmount: amount,
      unusedAmount: amount,
      usedAmount: 0n,
      boundTokenAddress: zeroAddress,
    });
    const approvals = await client.getContractEvents({
      abi: erc20Abi,
      address: pair,
      eventName: 'Approval',
      args: { owner: account(2n), spender: address('GroupJoin') },
      fromBlock: deposit.block - 1n,
      toBlock: deposit.block - 1n,
    });
    expect(approvals.map((e) => e.args.value)).toEqual([amount]);
    await expect(page.getByRole('main')).toContainText('本群尚无已激活且使用该代币的行动');
    await expect(ui(page, 'invite-copy')).toHaveCount(0);
    await ui(page, 'quota-book').click();
    const lp = ui(page, 'quota-asset-' + pair);
    await expect(lp).toContainText('0 / 0.0{5}123456');
    await lp
      .getByTestId('quota-sums')
      .getByRole('button', { name: /完整数值/ })
      .first()
      .click();
    const full = page.getByRole('dialog', { name: '完整数值' });
    await expect(full.locator('.full-number b')).toHaveText(formatUnits(amount, 18));
    await expect(full).toContainText('{5} 表示小数点后连续有 5 个零');
    await width(page);
    await full.getByRole('button', { name: '关闭' }).click();
    await ui(page, 'quota-new').click();
    await ui(page, 'quota-assign').click();
    await page.getByRole('searchbox').fill('4');
    await ui(page, 'chat-add').click();
    await ui(page, 'quota-amount-4').fill('5');
    const base = await submit(page, 2n, 'quota', 'ProviderQuotaAdded', {
      ...args,
      quotaTokenAddress: token,
      quotaAmount: 5n * unit,
      amount: 5n * unit,
    });
    await quota(1n, 2n, 4n, 5n * unit, 0n, 0n, base.block);
    expect(await wallet(account(2n), base.block)).toBe(baseBalance - 5n * unit);
    expect(await asset(account(2n), base.block)).toBe(balance - amount);
    await expect(ui(page, 'invite-action').locator('option')).toHaveCount(2);
    await ui(page, 'quota-book').click();
    await expect(ui(page, 'quota-counts')).toHaveText('1 个链群 · 1 位成员');
    await expect(ui(page, 'quota-asset-' + token)).toContainText('0 / 5');
    await ui(page, 'quota-asset-' + pair)
      .getByTestId('quota-member-4')
      .click();
    await ui(page, 'quota-reclaim').click();
    await ui(page, 'quota-adjust').fill('1');
    await expect(ui(page, 'quota-submit')).toBeDisabled();
    await rejected(
      2n,
      'GroupJoin',
      'withdrawProviderQuotas',
      [pair, 1n, 2n, [4n], [unit]],
      'InsufficientProviderQuota',
      [2n, 4n, unit, amount],
    );
    await page.getByRole('button', { name: '全部', exact: true }).click();
    await expect(ui(page, 'quota-adjust')).toHaveValue('0.000001234567890123');
    const returned = await submit(page, 2n, 'quota', 'ProviderQuotaRemoved', {
      ...args,
      quotaAmount: 0n,
    });
    expect(await asset(account(2n), returned.block)).toBe(balance);
    expect(await asset(address('GroupJoin'), returned.block)).toBe(pool);
    await expect(ui(page, 'group-receipt')).toContainText('0.000001234567890123');
    await quota(1n, 2n, 4n, 5n * unit, 0n, 0n, returned.block);
    await ui(page, 'quota-book').click();
    await expect(ui(page, 'quota-asset-' + pair)).toHaveCount(0);
    await expect(ui(page, 'quota-asset-' + token)).toContainText('0 / 5');
  });
});
