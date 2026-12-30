import {
  BaseError,
  ContractFunctionRevertedError,
  decodeFunctionData,
  encodeFunctionData,
  formatEther,
  getAddress,
  parseEventLogs,
  toHex,
  type Address,
  type Hex,
} from 'viem';
import { endpoint } from './endpoint';
import { expect, test } from './evidence';
import { expectedNumber } from './numbers';
import { abi, account, address, client, read, rpc, token } from './launchFixture';
import { createLpAction } from './actionFixture';

const owner = account('owner');
const verifier = account('verifier');
const executor = 'GroupActionExecutor';
const unit = 10n ** 18n;
const id = 2n;
const key = [token, id];
const group = 135n;
const last = 144n;
const members = Array.from({ length: 138 }, (_, i) => 7n + BigInt(i));
const groups = members.filter((member) => member <= group);
const label = (member: bigint) => 'Round-history-member-' + member;

type Call = {
  contract: Parameters<typeof address>[0];
  name: string;
  args: unknown[];
  eventName: string;
  expected: Record<string, unknown>;
  target?: Address;
};

// Queue ordinary transactions from one unlocked test account. Mining a group
// of requests per block lets the roster fit into the actual joining phase.
async function submit(calls: Call[], from = owner) {
  const events = [];
  let nonce = await client.getTransactionCount({ address: from });
  for (let i = 0; i < calls.length; i += 9) {
    const page = calls.slice(i, i + 9);
    const hashes: Hex[] = [];
    for (const { contract, name, args, target } of page) {
      const data = encodeFunctionData({ abi: abi(contract), functionName: name, args });
      hashes.push(
        await rpc<Hex>('eth_sendTransaction', {
          from,
          to: target ?? address(contract),
          data,
          nonce: toHex(nonce++),
          gas: toHex(5_000_000n),
        }),
      );
    }
    await rpc('anvil_mine', '0x1');
    const receipts = await Promise.all(
      hashes.map((hash) => client.getTransactionReceipt({ hash })),
    );
    for (const [index, receipt] of receipts.entries()) {
      const { contract, name, eventName, target, expected } = page[index];
      expect(receipt.status, name + ' ' + receipt.transactionHash).toBe('success');
      const logs = receipt.logs.filter(
        (log) => getAddress(log.address) === (target ?? address(contract)),
      );
      const [event] = parseEventLogs({ abi: abi(contract), logs, eventName, strict: true });
      expect(event?.args).toMatchObject(expected);
      events.push(event);
    }
  }
  return events;
}

function approve(spender: Address, value: bigint, target?: Address): Call {
  return {
    contract: 'LOVE20Token',
    name: 'approve',
    args: [spender, value],
    eventName: 'Approval',
    expected: { owner, spender, value },
    target,
  };
}

function attach(name: string, data: unknown) {
  return test.info().attach(name + '.json', {
    contentType: 'application/json',
    body: JSON.stringify(data, (_, value) => (typeof value === 'bigint' ? String(value) : value)),
  });
}

test('历轮公示 · 130 群 139 人、停用保留余额、交错评分、跨页定位与 LP 名单', async ({ page }) => {
  test.setTimeout(150000);
  const [auto, interval] = await Promise.all([
    rpc<boolean>('anvil_getAutomine'),
    rpc<number | null>('anvil_getIntervalMining'),
  ]);
  await rpc('anvil_setIntervalMining', 0);
  await rpc('anvil_setAutomine', false);
  const before = await client.getBlock();
  const snapshot = await rpc<Hex>('evm_snapshot');
  const ui = (testId: string) => page.getByTestId(testId);
  const rows = page.locator('section[data-testid^="history-group-"]');
  const width = async () =>
    expect(await page.locator('html').evaluate((el) => el.scrollWidth)).toBe(320);
  const calls: string[] = [];
  try {
    await page.setViewportSize({ width: 320, height: 720 });
    await page.route('**/*', (route) => {
      const req = route.request();
      if (req.method() !== 'POST') return route.continue();
      if (new URL(req.url()).origin !== endpoint.origin) return route.abort();
      const body = req.postDataJSON();
      for (const { method, params } of Array.isArray(body) ? body : [body]) {
        if (method !== 'eth_call') continue;
        const { to, data } = params[0];
        const batch =
          getAddress(to) === address('Multicall3')
            ? (decodeFunctionData({ abi: abi('Multicall3'), data }).args![0] as {
                target: Address;
                callData: Hex;
              }[])
            : [{ target: to, callData: data }];
        for (const { target, callData } of batch) {
          const contract = (['GroupJoin', executor, 'LpExecutor'] as const).find(
            (c) => address(c) === getAddress(target),
          );
          if (contract)
            calls.push(decodeFunctionData({ abi: abi(contract), data: callData }).functionName);
        }
      }
      return route.continue();
    });
    const [round, stake, minimum, supply, limit, divisor] = await Promise.all([
      read('GroupJoin', 'currentJoinRound'),
      read('GroupManager', 'requiredGroupActivationStakeAmount', key),
      read('GroupJoin', 'minJoinAmount', key),
      read('LOVE20Token', 'totalSupply'),
      read('LOVE20Token', 'MAX_SUPPLY'),
      read('MemberNFT', 'BASE_DIVISOR'),
    ]);
    const scope = [token, round, id];
    const amount = minimum + 1n;
    const path = '/#/actions?id=2&tab=history&round=' + round;
    const expectedAmount = 80n * unit + BigInt(members.length) * amount;
    await test.step('同轮逐笔铸造成员、激活并参与，原群停用后余额保留', async () => {
      expect(await read('MemberNFT', 'totalSupply')).toBe(6n);
      let burned = 0n;
      const mint = members.map((member): Call => {
        const cost = (limit - supply + burned) / divisor;
        burned += cost;
        return {
          contract: 'MemberNFT',
          name: 'mint',
          args: [label(member)],
          eventName: 'MemberMinted',
          expected: { memberId: member, cost, owner },
        };
      });
      const events = await submit([
        approve(address('MemberNFT'), burned),
        approve(address('GroupManager'), stake * BigInt(groups.length)),
        approve(address('GroupJoin'), amount * BigInt(members.length)),
        {
          contract: 'GroupManager',
          name: 'deactivateGroup',
          args: [...key, 1n],
          eventName: 'GroupDeactivated',
          expected: { groupId: 1n, stakeAmount: stake },
        },
        ...mint,
        ...groups.map((groupId): Call => ({
          contract: 'GroupManager',
          name: 'activateGroup',
          args: [...key, groupId, label(groupId)],
          eventName: 'GroupActivated',
          expected: { groupId, stakeAmount: stake, phase: round + 1n },
        })),
        ...members.map((memberId): Call => {
          const groupId = memberId > group ? group : memberId;
          return {
            contract: 'GroupJoin',
            name: 'join',
            args: [...key, groupId, memberId, amount, 0n, [label(memberId)]],
            eventName: 'GroupActionJoined',
            expected: { memberId, groupId, amount, round },
          };
        }),
      ]);
      await attach('positions', events);
      expect(await read('LOVE20Token', 'totalSupply')).toBe(supply - burned);
      expect(await read('GroupJoin', 'joinedAmountByActionId', scope)).toBe(expectedAmount);
      expect(await read('GroupJoin', 'groupIdsByActionId', [...scope, 0n, 140n, false])).toEqual([
        [1n, ...groups],
        130n,
      ]);
      expect(
        await read(executor, 'verificationGroupIdsByActionId', [...scope, 0n, 140n, false]),
      ).toEqual([groups, 129n]);
      expect(
        await read('GroupJoin', 'memberAmountsByGroupId', [...scope, group, 0n, 12n, false]),
      ).toEqual([members.slice(-10), Array(10).fill(amount), 10n]);
    });
    await test.step('只取首屏 6 个群，展开前不读名册，按编号跨两页索引直查', async () => {
      await page.goto(path);
      const summary = ui('history-participation');
      await expect(summary).toContainText(expectedNumber(expectedAmount) + ' TestLOVE20');
      await expect(summary).toContainText('有余额的链群130');
      await expect(summary).toContainText('应验链群129');
      await expect(summary).toContainText('参与人数139');
      await expect(summary).toContainText('应评人数138');
      await expect(ui('action-member-details')).toContainText('未列入验证');
      await expect(rows).toHaveCount(6);
      expect(calls.filter((name) => name === 'joinedAmountByGroupId')).toHaveLength(6);
      expect(calls.filter((name) => name === 'finalScore')).toHaveLength(1);
      expect(calls).not.toContain('memberAmountsByGroupId');
      await attach('first-page', calls);
      await page.getByRole('button', { name: '加载更多' }).scrollIntoViewIfNeeded();
      await expect(rows).toHaveCount(12);
      await ui('action-member').fill(String(last));
      await expect(ui('action-member-details')).toContainText(label(last));
      await ui('history-group-input').fill(String(group));
      await expect(rows).toHaveCount(1);
      await rows.getByRole('button', { name: label(group) + ' #' + group }).click();
      const roster = rows.locator('[data-testid^="history-member-"]');
      await page.getByRole('button', { name: '加载更多' }).scrollIntoViewIfNeeded();
      await expect(roster).toHaveCount(10);
      await ui('history-member-143').click();
      await expect(ui('action-member-details')).toContainText(label(143n));
      await expect(ui('action-member')).toBeInViewport();
      await page.getByText('当前参与成员', { exact: true }).click();
      await expect(ui('current-first').locator('option')).toHaveCount(8);
      await page.getByRole('searchbox', { name: 'NFT 编号' }).fill(String(group));
      await ui('chat-add').click();
      await expect(ui('current-first')).toHaveValue(String(group));
      await expect(ui('current-second').locator('option')).toHaveCount(8);
      await page.getByRole('searchbox', { name: 'NFT 编号' }).last().fill(String(last));
      await ui('chat-add').click();
      await expect(ui('current-second')).toHaveValue(String(last));
      await expect(ui('current-actions')).toContainText('新成员答疑 #2');
      await page.getByText('当前参与成员', { exact: true }).click();
      await page.getByText('激活质押公示', { exact: true }).click();
      await expect(ui('stake-disclosure')).toContainText('激活群数129');
      await expect(ui('stake-action')).toContainText(expectedNumber(stake * BigInt(groups.length)));
      await ui('stake-disclosure')
        .getByRole('button', { name: '加载更多' })
        .scrollIntoViewIfNeeded();
      await expect(
        ui('stake-disclosure').getByRole('button', { name: label(21n) + ' #21' }),
      ).toBeVisible();
      await width();
    });
    await test.step('不同群交错评分，零分计入已评分人数，已验群拒绝二次提交', async () => {
      const [next] = await read<bigint[]>('Phase', 'phaseInfo', [round + 2n]);
      await rpc('anvil_mine', toHex(next - (await client.getBlockNumber())));
      let total = 0n;
      const score = (
        groupId: bigint,
        startIndex: bigint,
        scores: bigint[],
        verifiedGroupCount: bigint,
      ): Call => {
        total += scores.reduce((sum, value) => sum + value * amount, 0n);
        return {
          contract: executor,
          name: 'submitOriginScores',
          args: [...key, 6n, groupId, startIndex, scores, round],
          eventName: 'OriginScoresSubmitted',
          expected: {
            round,
            groupId,
            startIndex,
            submittedMemberCount: BigInt(scores.length),
            verifiedGroupCount,
            totalActionFinalScore: total,
            roundVerified: false,
          },
        };
      };
      const batch = [
        score(group, 0n, [0n, 60n], 0n),
        score(7n, 0n, [11n], 1n),
        score(group, 2n, [10n], 1n),
      ];
      const events = await submit(batch, verifier);
      expect(await read(executor, 'totalActionFinalScore', scope)).toBe(total);
      expect(await read(executor, 'verifiedMemberCount', [...scope, group])).toBe(3n);
      expect(await read(executor, 'isGroupVerified', [...scope, 7n])).toBe(true);
      expect(await read(executor, 'finalScore', [...scope, group])).toEqual([0n, true]);
      const failure = await client
        .simulateContract({
          address: address(executor),
          abi: abi(executor),
          functionName: batch[1].name,
          args: batch[1].args,
          account: verifier,
        })
        .catch((err: unknown) => err);
      if (!(failure instanceof BaseError)) throw Error('Expected a rejected duplicate');
      const error = failure.walk(
        (e) => e instanceof ContractFunctionRevertedError,
      ) as ContractFunctionRevertedError;
      expect(error.data?.errorName).toBe('GroupVerificationAlreadyComplete');
      expect(error.data?.args).toEqual([7n, round]);
      await attach('scores', { events, batch, error: error.data });
      await page.reload();
      await expect(ui('history-progress')).toContainText('1 / 129');
      await page.getByRole('button', { name: '已验完', exact: true }).click();
      await expect(rows).toHaveCount(1);
      await expect(rows).toContainText(label(7n));
      await ui('history-group-input').fill(String(group));
      await expect(rows).toContainText('3 / 10');
      const weighted = rows.locator('.act-fact').filter({ hasText: '加权得分' });
      await expect(weighted).toHaveText('加权得分' + expectedNumber(70n * amount));
      await weighted.getByRole('button').click();
      const full = page.getByRole('dialog', { name: '完整数值' });
      await expect(full.locator('.full-number b')).toHaveText(formatEther(70n * amount));
      await full.getByRole('button', { name: '关闭' }).click();
      await ui('action-member').fill(String(group));
      const details = ui('action-member-details');
      await expect(details).toContainText('最终分0');
      await details.getByText('得分计算').click();
      await expect(details.getByText(formatEther(amount) + ' × 0 = 0')).toBeVisible();
      await ui('action-member').fill(String(group + 1n));
      await expect(details).toContainText(label(group + 1n));
      await expect(details.locator('.act-fact').filter({ hasText: '最终分' })).toHaveText(
        '最终分' + expectedNumber(amount * 60n),
      );
      await details.getByText('得分计算').click();
      await expect(
        details.getByText(formatEther(amount) + ' × 60 = ' + formatEther(amount * 60n)),
      ).toBeVisible();
      await page.getByText('候选与得票', { exact: true }).click();
      await expect(ui('action-history')).toContainText('Testdev-verifier #6');
      await page.getByText(/^投票人 ·/).click();
      await expect(ui('action-history')).toContainText('Testdev-member-4 #5');
      await page.getByRole('link', { name: '公共验证' }).click();
      await expect(ui('verify-groups')).toContainText('1 / 129');
      await expect(ui('verify-total')).toHaveText(expectedNumber(total));
      await ui('verify-round').selectOption(String(round - 2n));
      await expect(ui('verify-status')).toHaveText('验证完成');
    });
    await test.step('五主题与中英文 320px 显示，已完成轮使用合约群总分', async () => {
      for (const [index, skin] of ['dark', 'sun', 'sea', 'jade', 'iris'].entries()) {
        const lang = index % 2 ? 'en' : 'zh';
        await page.goto('/#/appearance');
        await ui('language-' + lang).click();
        await ui('theme-' + skin).click();
        await page.goto(path);
        await expect(ui('history-progress')).toContainText('1 / 129');
        await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
        await expect(rows.first()).toContainText(lang === 'zh' ? '已验证' : 'Verified');
        await rows.first().scrollIntoViewIfNeeded();
        await width();
        await test
          .info()
          .attach(skin + '.png', { body: await page.screenshot(), contentType: 'image/png' });
      }
      await ui('action-round').fill(String(round - 2n));
      await expect(ui('history-group-1')).toContainText('加权得分8,000');
      expect(calls).toContain('providerScoreAtLayer');
    });
    await test.step('LP 参与者分页，单独查看末位的时间扣减', async () => {
      await rpc('anvil_setAutomine', true);
      const lp = await createLpAction();
      await rpc('anvil_setAutomine', false);
      const all = 9n * unit;
      await submit(
        [
          {
            contract: 'LOVE20Token',
            target: lp.pair,
            name: 'transfer',
            args: [owner, all],
            eventName: 'Transfer',
            expected: { to: owner, value: all },
          },
        ],
        lp.member.address,
      );
      const events = await submit([
        approve(lp.executor, all, lp.pair),
        ...members.slice(-9).map((memberId): Call => ({
          contract: 'LpExecutor',
          name: 'join',
          args: [token, lp.id, memberId, unit],
          eventName: 'LpJoined',
          expected: { round: lp.round, amount: unit, memberId },
        })),
      ]);
      const deduction = (unit * (events.at(-1)!.blockNumber! - lp.start)) / lp.length;
      expect(await read('LpExecutor', 'deduction', [token, lp.round, lp.id, last])).toEqual([
        deduction,
        [events.at(-1)!.blockNumber],
        [unit],
      ]);
      await attach('lp', events);
      await page.goto('/#/actions?id=' + lp.id + '&tab=history');
      await page.reload();
      const items = page.locator('[data-testid^="history-member-"]');
      await expect(items).toHaveCount(8);
      await ui('action-member').fill(String(last));
      await expect(ui('action-lp-details')).toContainText(expectedNumber(deduction) + ' LP');
      await page.getByRole('button', { name: '加载更多' }).scrollIntoViewIfNeeded();
      await expect(items).toHaveCount(9);
      await width();
    });
  } finally {
    try {
      await rpc('anvil_setAutomine', false);
      await rpc('anvil_mine', '0x1');
      expect(await rpc('evm_revert', snapshot)).toBe(true);
      const after = await client.getBlock();
      expect([after.hash, after.stateRoot]).toEqual([before.hash, before.stateRoot]);
      expect((await client.getBlock({ blockTag: 'pending' })).transactions).toHaveLength(0);
      await attach('restored', {
        block: after.number,
        hash: after.hash,
        stateRoot: after.stateRoot,
      });
    } finally {
      if (interval) await rpc('anvil_setIntervalMining', interval);
      else await rpc('anvil_setAutomine', auto);
    }
  }
});
