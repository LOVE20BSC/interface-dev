import { readFileSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import {
  createPublicClient,
  decodeErrorResult,
  decodeFunctionData,
  encodeFunctionData,
  formatEther,
  getAddress,
  http,
  numberToHex,
  parseEventLogs,
  type Address,
  type Abi,
  type Hex,
} from 'viem';
import { recordedFetch, test, expect } from './evidence';
import { expectedNumber } from './numbers';
import { endpoint } from './endpoint';

const client = createPublicClient({
  transport: http(endpoint.href, { fetchFn: recordedFetch, retryCount: 0 }),
  cacheTime: 0,
});
const { contracts } = JSON.parse(
  readFileSync(new URL('../networks/dev/manifest.json', import.meta.url), 'utf8'),
);
const { roles, round: seed } = JSON.parse(
  readFileSync(new URL('../networks/dev/scenarios.json', import.meta.url), 'utf8'),
) as { roles: { id: string; memberId: string; address: Address }[]; round: string };
const addr = (name: string) => getAddress(contracts[name].address);
const abi = (name: string): Abi =>
  JSON.parse(readFileSync(new URL('../networks/abis/' + name + '.json', import.meta.url), 'utf8'));
const executor = 'GroupActionExecutor';
const token = addr('LOVE20Token');
const unit = 10n ** 18n;
const verifier = 6n;
const group = 1n;
const round = BigInt(seed) + 1n;
const phase = round + 2n;
const account = (id: bigint) =>
  getAddress(roles.find((item) => BigInt(item.memberId) === id)!.address);
function rpc<T>(method: string, ...params: unknown[]) {
  return client.request<{ Parameters: unknown[]; ReturnType: T }>({ method, params });
}
function read<T>(contract: string, method: string, args: unknown[] = [], blockNumber?: bigint) {
  return client.readContract({
    address: addr(contract),
    abi: abi(contract),
    functionName: method,
    args,
    blockNumber,
  }) as Promise<T>;
}
async function attach(name: string, data: unknown) {
  const path = test.info().outputPath(name + '.json');
  writeFileSync(
    path,
    JSON.stringify(data, (_, value) => (typeof value === 'bigint' ? String(value) : value), 2),
  );
  await test.info().attach(name + '.json', { path, contentType: 'application/json' });
}

async function isolated(page: Page, run: () => Promise<void>) {
  const [auto, interval, before] = await Promise.all([
    rpc<boolean>('anvil_getAutomine'),
    rpc<number | null>('anvil_getIntervalMining'),
    read(executor, 'currentVerifyRound'),
  ]);
  expect(before).toBe(round);
  await rpc('anvil_setIntervalMining', 0);
  let snapshot: Hex | undefined;
  let initialHash: Hex | undefined;
  try {
    expect((await client.getBlock({ blockTag: 'pending' })).transactions).toHaveLength(0);
    initialHash = (await client.getBlock()).hash;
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
    await page.goto('/#/verify', { waitUntil: 'domcontentloaded' });
    await select(page, 'verifier');
    await run();
  } finally {
    try {
      if (snapshot) {
        // A transaction can reach Anvil before its receipt reaches the test. Mine
        // any outstanding sends inside the snapshot so they cannot land after revert.
        try {
          if (!page.isClosed()) await page.route('**/*', (route) => route.abort());
          await rpc('anvil_setAutomine', false);
          await rpc('anvil_mine', '0x1');
        } finally {
          expect(await rpc('evm_revert', snapshot)).toBe(true);
        }
        expect((await client.getBlock()).hash).toBe(initialHash);
        expect((await client.getBlock({ blockTag: 'pending' })).transactions).toHaveLength(0);
      }
    } finally {
      if (interval) await rpc('anvil_setIntervalMining', interval);
      else await rpc('anvil_setAutomine', auto);
      if (auto && !interval && initialHash)
        expect((await client.getBlock()).hash).toBe(initialHash);
    }
  }
}
async function select(page: Page, role: string) {
  await page.getByTestId('identity-switch').click();
  await page.getByTestId('identity-' + role).click();
  await expect(page.getByTestId('identity-switch')).toContainText(
    '#' + roles.find((r) => r.id === role)!.memberId,
  );
}
async function screen(page: Page, name: string) {
  const path = test.info().outputPath(name + '.png');
  await page.screenshot({ path });
  await test.info().attach(name + '.png', { path, contentType: 'image/png' });
}
async function width(page: Page) {
  expect(await page.locator('html').evaluate((el) => el.scrollWidth)).toBe(320);
  const dialog = page.getByRole('dialog');
  if (await dialog.isVisible())
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
}
async function rejected(
  method: string,
  args: unknown[],
  errorName: string,
  details: unknown[],
  id = verifier,
) {
  const data = encodeFunctionData({ abi: abi(executor), functionName: method, args });
  await rejectedData(data, errorName, details, id);
}
async function rejectedData(data: Hex, errorName: string, details: unknown[], id = verifier) {
  const input = { from: account(id), to: addr(executor), data };
  const response = await recordedFetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'eth_call', params: [input, 'latest'] }),
  });
  const result = await response.json();
  expect(result.error?.data).toMatch(/^0x/);
  const decoded = decodeErrorResult({ abi: abi(executor), data: result.error.data });
  await attach(errorName, { input, result, decoded });
  expect(decoded.errorName).toBe(errorName);
  expect(decoded.args ?? []).toEqual(details);
}

async function receipt(page: Page, fn: string, args: unknown[], eventName: string) {
  const button = page.locator('.verify-root .address-copy').last();
  await expect(button).toHaveAttribute('title', /^0x[\da-f]{64}$/i);
  const hash = (await button.getAttribute('title')) as Hex;
  const [tx, receipt] = await Promise.all([
    client.getTransaction({ hash }),
    client.getTransactionReceipt({ hash }),
  ]);
  expect(receipt.status).toBe('success');
  expect(getAddress(tx.from)).toBe(account(verifier));
  expect(getAddress(tx.to!)).toBe(addr(executor));
  const call = decodeFunctionData({ abi: abi(executor), data: tx.input });
  expect(call).toEqual({ functionName: fn, args });
  const events = parseEventLogs({
    abi: abi(executor),
    eventName,
    strict: true,
    logs: receipt.logs.filter((log) => getAddress(log.address) === addr(executor)),
  });
  await attach(fn + '-' + receipt.blockNumber, { call, receipt, events });
  expect(events).toHaveLength(1);
  return { block: receipt.blockNumber, event: events[0].args };
}

const verifyCall = 'submitOriginScores';
const scoreArgs = (
  id: bigint,
  offset: bigint,
  scores: bigint[],
  expectedRound: bigint,
  sender = verifier,
) => [token, id, sender, group, offset, scores, expectedRound];
async function progression(
  id: bigint,
  selected: bigint,
  members: bigint[],
  weights: bigint[],
  scores: bigint[],
  blockNumber?: bigint,
) {
  const block = blockNumber ?? (await client.getBlockNumber());
  const key = [token, selected, id];
  const args = [...key, group];
  const groupRead = (method: string, suffix: unknown[] = []) =>
    read(executor, method, [...key, ...suffix], block);
  const done = scores.length === members.length;
  const total = scores.reduce((sum, score, i) => sum + weights[i] * score, 0n);
  const [roster, count, complete, all, actual, election, listed] = await Promise.all([
    read('GroupJoin', 'memberAmountsByGroupId', [...args, 0n, 64n, false], block),
    groupRead('verifiedMemberCount', [group]),
    groupRead('isGroupVerified', [group]),
    groupRead('isRoundVerified'),
    groupRead('totalActionFinalScore'),
    groupRead('verifierElectionByRound'),
    groupRead('verificationGroupIdsByActionId', [0n, 32n, false]),
  ]);
  expect(listed).toEqual([[group], 1n]);
  expect(roster).toEqual([members, weights, BigInt(members.length)]);
  expect(election).toEqual([verifier, (id === 1n ? 40n : 20n) * unit, done ? 3 : 2]);
  expect([count, complete, all, actual]).toEqual([BigInt(scores.length), done, done, total]);
  const results = await Promise.all(
    members.map(async (member, i) => {
      const [raw, final, fields] = await Promise.all([
        groupRead('originScore', [member]),
        groupRead('finalScore', [member]),
        read<[string[], string[]]>(
          'GroupJoin',
          'verificationInfosByRound',
          [...key, member],
          block,
        ),
      ]);
      const verified = i < scores.length;
      const score = scores[i] ?? 0n;
      expect(raw).toEqual([score, verified]);
      expect(final).toEqual([weights[i] * score, verified]);
      expect(fields[0]).toEqual(['贡献记录']);
      return { member, raw, final, fields };
    }),
  );
  await attach('round-' + selected + '-action-' + id + '-block-' + block, {
    members,
    weights,
    scores,
    total,
    actual,
    listed,
    roster,
    count,
    complete,
    all,
    election,
    results,
  });
  return total;
}
async function scored(
  page: Page,
  id: bigint,
  offset: bigint,
  scores: bigint[],
  expected: bigint,
  done: boolean,
) {
  const { block, event } = await receipt(
    page,
    verifyCall,
    scoreArgs(id, offset, scores, round),
    'OriginScoresSubmitted',
  );
  expect(event).toEqual({
    tokenAddress: token,
    actionId: id,
    groupId: group,
    round,
    verifierId: verifier,
    startIndex: offset,
    totalActionFinalScore: expected,
    verifiedGroupCount: done ? 1n : 0n,
    roundVerified: done,
    groupVerified: done,
    submittedMemberCount: BigInt(scores.length),
  });
  return block;
}

test('公共验证 · 逐人草稿、成员定位、零分、续评、输入纠错和待办清除', async ({ page }) => {
  await isolated(page, async () => {
    const ui = (name: string) => page.getByTestId('verify-' + name);
    const members = [1n, 3n, 2n];
    const weights = [300n * unit, 200n * unit, 100n * unit];
    const check = (scores: bigint[], block?: bigint) =>
      progression(1n, round, members, weights, scores, block);
    const [deadline] = await read<bigint[]>('Phase', 'phaseInfo', [phase + 1n]);
    const remaining = deadline - (await client.getBlockNumber());
    await test.step('核对阶段、剩余区块、本人两项验证职责和冻结顺序', async () => {
      expect(await read('Phase', 'currentPhase')).toBe(phase);
      expect(await read('Vote', 'currentRound')).toBe(phase);
      await expect(page.getByTestId('overview-round')).toHaveText('第 ' + phase + ' 阶段');
      await expect(page.getByTestId('overview-remaining')).toHaveText(
        remaining.toLocaleString('zh'),
      );
      await expect(ui('ballots')).toContainText('第 ' + phase + ' 轮');
      await expect(ui('duties')).toContainText('第 ' + round + ' 轮');
      await expect(ui('action-1')).toContainText('我当选 #6');
      await screen(page, 'board');
      await width(page);
      await page.getByTestId('nav-mine').click();
      await expect(ui('task-2')).toContainText('新成员答疑');
      await expect(ui('task-1')).toContainText('剩余区块 ' + remaining);
      await ui('task-1').click();
      expect(await check([])).toBe(0n);
      await expect(ui('groups')).toHaveText('0 / 1');
      await expect(ui('members')).toHaveText('0 / 3');
      await expect(ui('total')).toHaveText('0');
      await page.getByRole('button', { name: '已验完', exact: true }).click();
      await expect(ui('group-1')).toHaveCount(0);
      await page.getByRole('button', { name: '未验完', exact: true }).click();
      await expect(ui('group-1')).toContainText('余 3 人');
      await screen(page, 'queue');
      expect(await read('GroupJoin', 'memberPosition', [token, round, 1n, 2n])).toEqual([1n, 3n]);
      const search = page.getByRole('searchbox', { name: 'NFT 编号' });
      expect(await search.evaluate((input) => input.clientWidth)).toBeGreaterThan(150);
      await search.fill('#2');
      await page.getByRole('button', { name: '定位', exact: true }).click();
      await expect(ui('locate')).toContainText('第 3 人');
      await ui('locate').click();
      await expect(ui('member-2')).toHaveAttribute('data-located', 'true');
      await expect(ui('member-2')).toContainText('撰写行动参与流程');
      await expect(ui('member-1')).toContainText('整理社群指南目录');
      await expect(page.getByTestId('overview-remaining')).toHaveText(
        remaining.toLocaleString('zh'),
      );
      await width(page);
    });
    await test.step('满分只改一人，按身份保存，手动调整后从原下标提交', async () => {
      await ui('full-3').click();
      await expect(ui('score-1')).toHaveValue('');
      await expect(ui('score-3')).toHaveValue('100');
      await screen(page, 'manual');
      await expect(ui('submit')).toBeDisabled();
      await ui('score-3').fill('');
      await ui('full-1').click();
      await ui('score-1').fill('101');
      await expect(ui('submit')).toBeDisabled();
      await ui('score-1').fill('95');
      await page.getByRole('link', { name: '返回链群列表' }).click();
      await expect(ui('group-1')).toContainText('有草稿');
      await ui('group-1').click();
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(ui('score-1')).toHaveValue('95');
      await select(page, 'member');
      await expect(ui('member-1')).toContainText('未评分');
      await expect(ui('submit')).toHaveCount(0);
      await rejected(
        verifyCall,
        scoreArgs(1n, 0n, [100n], round, 2n),
        'VerifierNotElected',
        [2n, round],
        2n,
      );
      await select(page, 'verifier');
      await expect(ui('score-1')).toHaveValue('95');
      await rejected(verifyCall, scoreArgs(1n, 0n, [101n], round), 'ScoreLimitExceeded', [
        0n,
        101n,
        100n,
      ]);
      await rejected(verifyCall, scoreArgs(1n, 0n, [], round), 'OriginScoresEmpty', []);
      await ui('submit').click();
      await expect(ui('group-progress')).toHaveText('1 / 3');
      const first = weights[0] * 95n;
      const block = await scored(page, 1n, 0n, [95n], first, false);
      expect(await check([95n], block)).toBe(first);
      await expect(ui('score-1')).toHaveCount(0);
      await expect(ui('score-3')).toHaveValue('');
    });
    await test.step('校验粘贴顺序与行号，保留合法零分，复算 300×95 + 200×0 + 100×100', async () => {
      await rejected(verifyCall, scoreArgs(1n, 0n, [0n], round), 'StartIndexMismatch', [1n, 0n]);
      await ui('paste').click();
      await ui('input').fill('2 0');
      await expect(page.getByRole('alert')).toContainText('第 1 行');
      await expect(ui('submit')).toBeDisabled();
      await ui('input').fill('3 0\n3 100');
      await expect(page.getByRole('alert')).toContainText('第 2 行');
      await ui('input').fill('3 0\n2 100');
      await expect(ui('submit')).toHaveText('提交评分 · 2 人');
      await screen(page, 'batch');
      await width(page);
      await ui('submit').click();
      await expect(ui('group-progress')).toHaveText('3 / 3');
      const total = (300n * 95n + 200n * 0n + 100n * 100n) * unit;
      const block = await scored(page, 1n, 1n, [0n, 100n], total, true);
      expect(await check([95n, 0n, 100n], block)).toBe(total);
      await expect(ui('member-3')).toContainText('原始分 0');
      await expect(ui('member-2')).toContainText('加权得分 10,000');
      await expect(ui('submit')).toHaveCount(0);
      await rejected(
        verifyCall,
        scoreArgs(1n, 3n, [1n], round),
        'GroupVerificationAlreadyComplete',
        [group, round],
      );
      await page.getByRole('link', { name: '返回链群列表' }).click();
      await expect(ui('members')).toHaveText('3 / 3');
      await expect(ui('total')).toHaveText(expectedNumber(total));
      await expect(ui('status')).toHaveText('验证完成');
      await page.getByTestId('nav-mine').click();
      await expect(ui('task-2')).toBeVisible();
      await expect(ui('task-1')).toHaveCount(0);
      await select(page, 'owner');
      await expect(page.getByTestId('joined-action-1')).toBeVisible();
      await expect(ui('task-2')).toHaveCount(0);
    });
  });
});

async function advance(nextPhase: bigint, shift = 0n) {
  const [start] = await read<bigint[]>('Phase', 'phaseInfo', [nextPhase]);
  const blocks = start + shift - (await client.getBlockNumber());
  await rpc('anvil_mine', numberToHex(blocks));
  expect(await client.getBlockNumber()).toBe(start + shift);
  expect(await read('Phase', 'currentPhase')).toBe(shift < 0n ? nextPhase - 1n : nextPhase);
}

test('公共验证 · 同一验证者跨轮入块的旧评分回滚，按新名单重新提交成功', async ({ page }) => {
  await isolated(page, async () => {
    const ui = (name: string) => page.getByTestId('verify-' + name);
    const next = round + 1n;
    const scores = [83n];
    const args = scoreArgs(2n, 0n, scores, round);
    const expected = encodeFunctionData({ abi: abi(executor), functionName: verifyCall, args });
    await ui('action-2').click();
    await ui('group-1').click();
    await ui('score-2').fill('83');
    await progression(2n, round, [2n], [80n * unit], []);

    await test.step('预演成功后切换阶段，保留原交易数据并核对回退原因和新轮进度', async () => {
      let simulated = false;
      let delayed = false;
      await page.route(endpoint.href, async (route) => {
        const request = route.request();
        if (delayed || request.method() !== 'POST') return route.fallback();
        const calls = [request.postDataJSON()].flat();
        if (calls.some((call) => call.method === 'eth_call' && call.params[0].data === expected))
          simulated = true;
        if (calls.some((call) => call.method === 'eth_sendTransaction')) {
          expect(simulated).toBe(true);
          delayed = true;
          await advance(phase + 1n);
        }
        return route.fallback();
      });
      const sent = page.waitForResponse((response) => {
        const request = response.request();
        if (response.url() !== endpoint.href || request.method() !== 'POST') return false;
        return [request.postDataJSON()]
          .flat()
          .some((call) => call.method === 'eth_sendTransaction');
      });
      await ui('submit').click();
      const response = await sent;
      const request = [response.request().postDataJSON()]
        .flat()
        .find((call) => call.method === 'eth_sendTransaction');
      const hash = [await response.json()].flat().find((item) => item.id === request.id)
        .result as Hex;
      expect(hash).toMatch(/^0x[0-9a-f]{64}$/i);
      const result = await client.waitForTransactionReceipt({ hash, pollingInterval: 100 });
      const tx = await client.getTransaction({ hash });
      expect(getAddress(tx.from)).toBe(account(verifier));
      expect(getAddress(tx.to!)).toBe(addr(executor));
      expect(tx.input).toBe(expected);
      expect(result.status).toBe('reverted');
      expect(result.logs).toHaveLength(0);
      await rejectedData(tx.input, 'RoundNotCurrent', [round, next]);
      expect(await read(executor, 'verifiedMemberCount', [token, round, 2n, group])).toBe(0n);
      await progression(2n, next, [2n], [80n * unit], [], result.blockNumber);
      await expect(ui('member-2')).toContainText('未评分');
      await expect(page.getByRole('alert')).toContainText('验证轮已切换，请查看新一轮的名单。');
      await expect(ui('submit')).toHaveCount(0);
      await expect(ui('success')).toHaveCount(0);
    });

    await test.step('同一群和起点按新验证轮评分，核对事件和成员加权得分', async () => {
      await ui('round').selectOption(String(next));
      await ui('group-1').click();
      await expect(ui('score-2')).toHaveValue('');
      await ui('score-2').fill('83');
      await ui('submit').click();
      await expect(ui('success')).toHaveText('评分已确认');
      const { event, block } = await receipt(
        page,
        verifyCall,
        scoreArgs(2n, 0n, scores, next),
        'OriginScoresSubmitted',
      );
      expect(event).toMatchObject({
        round: next,
        verifierId: verifier,
        groupId: group,
        startIndex: 0n,
      });
      await progression(2n, next, [2n], [80n * unit], scores, block);
      await expect(ui('member-2')).toContainText('加权得分 6,640');
    });
  });
});

test('往期公示 · 核对当轮字段、只读评分、五种主题与验证截止区块', async ({ page }) => {
  await isolated(page, async () => {
    const ui = (name: string) => page.getByTestId('verify-' + name);
    const old = round - 1n;
    await test.step('审阅往期第 9 轮 80 × 100 的已完成分数和当选结果', async () => {
      const total = await progression(2n, old, [2n], [80n * unit], [100n]);
      expect(total).toBe(8000n * unit);
      await ui('action-2').click();
      await ui('round').selectOption(String(old));
      await expect(page).toHaveURL(new RegExp('verify[?]id=2&round=' + old + '$'));
      await expect(ui('status')).toHaveText('验证完成');
      await expect(ui('total')).toHaveText(expectedNumber(total));
      await expect(page.getByTestId('overview-remaining')).toHaveCount(0);
      await page.getByRole('button', { name: '已验完', exact: true }).click();
      await ui('group-1').click();
      await expect(ui('member-2')).toContainText('整理新成员提问和解答');
      await expect(ui('member-2')).toContainText('加权得分 8,000');
      await expect(ui('score-2')).toHaveCount(0);
      await expect(ui('submit')).toHaveCount(0);
      await width(page);
      await page.getByRole('link', { name: '返回链群列表' }).click();
      await page.getByRole('button', { name: '候选与得票' }).click();
      expect(await read(executor, 'voteAmountsByVerifierIds', [token, old, 2n, [6n]])).toEqual([
        20n * unit,
      ]);
      await expect(page.locator('.verify-candidate')).toContainText('20 票');
      await width(page);
    });
    await test.step('到截止前最后一块拦截旧交易，进入第 13 阶段后旧轮只读', async () => {
      await ui('round').selectOption(String(round));
      await ui('group-1').click();
      await ui('full-2').click();
      expect(await progression(2n, round, [2n], [80n * unit], [])).toBe(0n);
      await advance(phase + 1n, -1n);
      await expect(page.getByTestId('overview-remaining')).toHaveText('1');
      await ui('submit').click();
      await expect(page.getByRole('alert')).toContainText('验证轮');
      await advance(phase + 1n);
      await expect(ui('submit')).toHaveCount(0);
      await expect(ui('member-2')).toContainText('未评分');
      expect(await read(executor, 'currentVerifyRound')).toBe(round + 1n);
      expect(await read(executor, 'verifierElectionByRound', [token, round, 2n])).toEqual([
        6n,
        20n * unit,
        5,
      ]);
      expect(await read(executor, 'verifiedMemberCount', [token, round, 2n, 1n])).toBe(0n);
      await page.getByRole('link', { name: '返回链群列表' }).click();
      await expect(ui('status')).toHaveText('验证期已结束 · 未验完');
      await page.getByTestId('nav-mine').click();
      await expect(ui('task-2')).toContainText('第 ' + (round + 1n) + ' 轮');
      await ui('task-2').click();
      await ui('group-1').click();
      await expect(ui('score-2')).toHaveValue('');
      await ui('full-2').click();
      await ui('submit').click();
      await expect(ui('group-progress')).toHaveText('1 / 1');
      const { event, block } = await receipt(
        page,
        verifyCall,
        scoreArgs(2n, 0n, [100n], round + 1n),
        'OriginScoresSubmitted',
      );
      expect(event).toMatchObject({
        actionId: 2n,
        round: round + 1n,
        verifierId: 6n,
        groupId: 1n,
        startIndex: 0n,
        submittedMemberCount: 1n,
        groupVerified: true,
        roundVerified: true,
        totalActionFinalScore: 80n * 100n * unit,
      });
      await progression(2n, round + 1n, [2n], [80n * unit], [100n], block);
      await rejected(
        verifyCall,
        scoreArgs(2n, 0n, [0n], round + 1n),
        'GroupVerificationAlreadyComplete',
        [1n, round + 1n],
      );
    });
    await test.step('每款主题用 English 打开真实验证列表和成员详情，检查 320px 布局', async () => {
      for (const skin of ['dark', 'sun', 'sea', 'jade', 'iris']) {
        await page.goto('/#/appearance');
        await page.getByTestId('language-en').click();
        await page.getByTestId('theme-' + skin).click();
        await page.goto('/#/verify');
        await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
        await expect(ui('action-2')).toContainText('Verification complete');
        await width(page);
        await ui('action-2').click();
        await expect(ui('total')).toHaveText('8,000');
        await width(page);
        await ui('group-1').click();
        await expect(ui('member-2')).toContainText('Weighted score 8,000');
        if (skin === 'jade') await screen(page, 'english');
        await width(page);
      }
    });
  });
});

test('验证质押 · 本人汇总、候选人链接、退出保票及三次失职后的扣罚结清', async ({ page }) => {
  await isolated(page, async () => {
    const ui = (name: string) => page.getByTestId('verify-' + name);
    const key = [token, 2n, verifier];
    const status = () =>
      read<{
        stakeStartRound: bigint;
        failedRounds: bigint[];
        pendingRounds: bigint[];
        canWithdraw: boolean;
        punishmentAmount: bigint;
        refundAmount: bigint;
        blocker: number;
      }>(executor, 'verifierStakeWithdrawalStatus', key);
    const balance = () => read<bigint>('LOVE20Token', 'balanceOf', [account(verifier)]);
    const [first, second, ratio, wallet, supply, initial] = await Promise.all([
      read<bigint>(executor, 'requiredVerifierStake', [token, 1n]),
      read<bigint>(executor, 'requiredVerifierStake', [token, 2n]),
      read<bigint>(executor, 'verifierPunishmentRatio', [token, 2n]),
      balance(),
      read<bigint>('LOVE20Token', 'totalSupply'),
      status(),
    ]);
    const total = first + second;
    const totalStake = (join: bigint) =>
      read<bigint>(executor, 'totalVerifierStakeByRoundByVerifierId', [token, join, verifier]);
    await test.step('加入轮质押总额按两项求和，核对治理页指定票和本人参选记录', async () => {
      expect(initial.blocker).toBe(2);
      expect(await totalStake(phase - 1n)).toBe(total);
      expect(await read(executor, 'verifierStake', key)).toBe(second);
      await expect(ui('stake')).toContainText(expectedNumber(total));
      await ui('voting-2').click();
      await expect(page).toHaveURL(/governance[?]view=candidates&id=2$/);
      await expect(page.getByRole('dialog')).toContainText('Testdev-verifier #6');
      await expect(page.getByRole('dialog')).toContainText('20 票');
      await page.getByRole('button', { name: '关闭', exact: true }).click();
      await page.goBack();
      await ui('stake').click();
      await expect(page.getByRole('dialog')).toContainText('当前在押 · ' + expectedNumber(second));
      await page.getByRole('button', { name: '管理参选', exact: true }).last().click();
      await expect(page.getByTestId('gov-exit-2')).toBeVisible();
      await rejected('withdrawVerifierStake', key, 'VerifierCandidateStillListed', [verifier]);
      await width(page);
    });
    await test.step('主动退出保留得票、质押与职责，仍领先时无法结清', async () => {
      await page.getByTestId('gov-exit-2').click();
      await expect(page.getByTestId('gov-registration-success')).toContainText('退出参选');
      const { event, block } = await receipt(
        page,
        'exitVerifierCandidate',
        key,
        'VerifierCandidateExited',
      );
      expect(event).toEqual({
        tokenAddress: token,
        round: phase,
        actionId: 2n,
        verifierId: verifier,
      });
      expect(
        await read(executor, 'verifierCandidateByRound', [token, phase, 2n, verifier], block),
      ).toEqual([false, '核对贡献记录并公开评分']);
      expect(
        await read(executor, 'voteAmountsByVerifierIds', [token, phase, 2n, [verifier]], block),
      ).toEqual([20n * unit]);
      expect(await balance()).toBe(wallet);
      expect(await totalStake(phase - 1n)).toBe(total);
      expect((await status()).blocker).toBe(3);
      await expect(page.getByTestId('gov-withdraw-2')).toBeDisabled();
      await rejected('withdrawVerifierStake', key, 'VerifierLeadingCurrentRound', [
        verifier,
        phase,
      ]);
      await page.getByRole('button', { name: '关闭', exact: true }).click();
      await page.getByTestId('nav-mine').click();
      await expect(ui('task-2')).toContainText('待验证');
    });
    await test.step('按 3 次职责复算销毁和退款并核对钱包及总量', async () => {
      await advance(phase + 1n);
      const pending = await status();
      expect(pending.blocker).toBe(4);
      expect(pending.failedRounds).toEqual([round]);
      expect(pending.pendingRounds).toEqual([round + 1n, phase]);
      await rejected('withdrawVerifierStake', key, 'VerifierDutiesPending', [verifier, round + 1n]);
      await advance(phase + 3n);
      const failedRounds = [round, round + 1n, phase];
      const burn = (second * ratio * 3n) / (3n * unit);
      const refund = second - burn;
      const final = await status();
      expect(final).toMatchObject({
        canWithdraw: true,
        failedRounds,
        punishmentAmount: burn,
        refundAmount: refund,
      });
      await attach('verifier-settlement', {
        first,
        second,
        ratio,
        burn,
        refund,
        initial,
        pending,
        final,
      });
      await page.goto('/#/verify');
      await expect(page.getByTestId('overview-round')).toHaveText('第 ' + (phase + 3n) + ' 阶段');
      await ui('stake').click();
      await page.getByRole('button', { name: '管理参选', exact: true }).last().click();
      const registration = page.getByTestId('gov-registration-2');
      await expect(registration).toContainText('可退回' + expectedNumber(refund));
      await expect(registration).toContainText('将销毁' + expectedNumber(burn));
      await screen(page, 'settlement');
      await page.getByTestId('gov-withdraw-2').click();
      await expect(page.getByTestId('gov-registration-success')).toContainText('结清质押');
      const { event, block } = await receipt(
        page,
        'withdrawVerifierStake',
        key,
        'VerifierStakeWithdrawn',
      );
      expect(event).toEqual({
        tokenAddress: token,
        actionId: 2n,
        verifierId: verifier,
        round: phase + 3n,
        stakeStartRound: initial.stakeStartRound,
        refundedAmount: refund,
        burnedAmount: burn,
        failedRounds,
      });
      expect(await read(executor, 'verifierStake', key, block)).toBe(0n);
      expect(await balance()).toBe(wallet + refund);
      expect(await read('LOVE20Token', 'totalSupply')).toBe(supply - burn);
      expect(await totalStake(phase + 2n)).toBe(first);
      await page.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(ui('stake')).toContainText(expectedNumber(first));
      await width(page);
    });
  });
});

// Prepare real, paid memberships in the next join round without changing deployed code.
async function prepare(contract: string, functionName: string, args: unknown[], eventName: string) {
  const from = account(1n);
  const to = addr(contract);
  const data = encodeFunctionData({ abi: abi(contract), functionName, args });
  const estimate = await client.estimateGas({ account: from, to, data });
  const hash = await rpc<Hex>('eth_sendTransaction', {
    from,
    to,
    data,
    gas: numberToHex((estimate * 12n) / 10n),
  });
  const receipt = await client.waitForTransactionReceipt({
    hash,
    timeout: 12000,
    pollingInterval: 50,
  });
  expect(receipt.status).toBe('success');
  const logs = receipt.logs.filter((log) => getAddress(log.address) === to);
  const [event] = parseEventLogs({ abi: abi(contract), eventName, logs, strict: true });
  expect(event).toBeDefined();
  await attach('prepare-' + functionName + '-' + receipt.blockNumber, { from, to, args, event });
  return event.args as Record<string, unknown>;
}

test('多群验证 · 实际激活七个新群、连续加载、按名称定位与草稿置顶', async ({ page }) => {
  await isolated(page, async () => {
    const ui = (name: string) => page.getByTestId('verify-' + name);
    const id = 2n;
    const key = [token, id];
    const next = round + 1n;
    const action = [token, next, id];
    const [minimum, stake] = await Promise.all([
      read<bigint>('GroupJoin', 'minJoinAmount', key),
      read<bigint>('GroupManager', 'requiredGroupActivationStakeAmount', key),
    ]);
    const amount = minimum + 123_456_789_012_345_678n;
    const groups: bigint[] = [];
    const members: bigint[] = [];
    const name = (n: number) => 'Verify-roster-member-' + n;
    await test.step('通过常规合约调用构建 8 群 14 人，冻结后比对群顺序和第 7 人位置', async () => {
      await prepare('LOVE20Token', 'approve', [addr('GroupManager'), stake * 7n], 'Approval');
      await prepare('LOVE20Token', 'approve', [addr('GroupJoin'), amount * 13n], 'Approval');
      for (let i = 0; i < 13; i++) {
        const cost = await read<bigint>('MemberNFT', 'calculateMintCost', [name(i)]);
        await prepare('LOVE20Token', 'approve', [addr('MemberNFT'), cost], 'Approval');
        const minted = await prepare('MemberNFT', 'mint', [name(i)], 'MemberMinted');
        expect(minted).toMatchObject({ name: name(i), cost, owner: account(1n) });
        const member = minted.memberId as bigint;
        if (i < 7) {
          const active = await prepare(
            'GroupManager',
            'activateGroup',
            [...key, member, name(i)],
            'GroupActivated',
          );
          expect(active).toMatchObject({
            groupId: member,
            actionId: id,
            stakeAmount: stake,
            phase,
          });
          groups.push(member);
        }
        const target = groups.at(-1)!;
        const info = i === 12 ? 'https://example.org/records/12' : '第 ' + (i + 1) + ' 位的资料';
        const joined = await prepare(
          'GroupJoin',
          'join',
          [...key, target, member, amount, 0n, [info]],
          'GroupActionJoined',
        );
        expect(joined).toMatchObject({
          round: next,
          actionId: id,
          groupId: target,
          memberId: member,
          amount,
          verificationValues: [info],
        });
        if (i >= 6) members.push(member);
      }
      await advance(phase + 1n);
      expect(await read(executor, 'currentVerifyRound')).toBe(next);
      expect(
        await read(executor, 'verificationGroupIdsByActionId', [...action, 0n, 32n, false]),
      ).toEqual([[1n, ...groups], 8n]);
      expect(
        await read('GroupJoin', 'memberIdsByGroupId', [...action, groups[6], 0n, 32n, false]),
      ).toEqual([members, 7n]);
      expect(await read('GroupJoin', 'memberPosition', [...action, members[6]])).toEqual([
        groups[6],
        7n,
      ]);
    });
    await test.step('滚到底部自动加载第七、八个群，浏览 7 名成员并保存草稿', async () => {
      await expect(ui('duties')).toContainText('第 ' + next + ' 轮');
      await ui('action-2').click();
      await expect(ui('groups')).toHaveText('0 / 8');
      await expect(ui('members')).toHaveText('0 / 14');
      await expect(page.locator('.verify-group')).toHaveCount(6);
      await page.getByRole('button', { name: '加载更多' }).scrollIntoViewIfNeeded();
      await expect(page.locator('.verify-group')).toHaveCount(8);
      await ui('group-' + groups[6]).click();
      await expect(ui('group-progress')).toHaveText('0 / 7');
      await expect(page.locator('.verify-member')).toHaveCount(6);
      await expect(ui('member-' + members[0])).toContainText(
        '参与量 · ' + expectedNumber(amount) + ' TestLOVE20',
      );
      await page.mouse.wheel(0, 2000);
      await expect(ui('member-' + members[6]).getByRole('link')).toHaveAttribute(
        'href',
        'https://example.org/records/12',
      );
      await ui('full-' + members[0]).click();
      await page.getByRole('link', { name: '返回链群列表' }).click();
      await expect(page.locator('.verify-group')).toHaveCount(8);
      await expect(page.locator('.verify-group').first()).toContainText(name(6));
      await expect(page.locator('.verify-group').first()).toContainText('有草稿');
      await width(page);
    });
    await test.step('定位最后一位，仍按首位起连续评分，回读各分数和全轮未完成状态', async () => {
      await page.getByRole('combobox', { name: '查找成员' }).selectOption('name');
      await page.getByRole('searchbox', { name: '完整名称' }).fill(name(12));
      await page.getByRole('button', { name: '定位', exact: true }).click();
      await expect(ui('locate')).toContainText('第 7 人');
      await ui('locate').click();
      await expect(ui('score-' + members[0])).toHaveValue('100');
      await ui('paste').click();
      const scores = [100n, 90n, 80n, 70n, 60n, 50n, 0n];
      const total = amount * (100n + 90n + 80n + 70n + 60n + 50n + 0n);
      await ui('input').fill(members.map((member, i) => member + ' ' + scores[i]).join('\n'));
      await expect(ui('submit')).toContainText('7 人');
      await ui('submit').click();
      await expect(ui('group-progress')).toHaveText('7 / 7');
      const args = [token, id, verifier, groups[6], 0n, scores, next];
      const { event, block } = await receipt(page, verifyCall, args, 'OriginScoresSubmitted');
      expect(event).toEqual({
        tokenAddress: token,
        actionId: id,
        verifierId: verifier,
        groupId: groups[6],
        round: next,
        startIndex: 0n,
        submittedMemberCount: 7n,
        totalActionFinalScore: total,
        verifiedGroupCount: 1n,
        groupVerified: true,
        roundVerified: false,
      });
      for (const [index, member] of members.entries()) {
        expect(await read(executor, 'finalScore', [...action, member], block)).toEqual([
          scores[index] * amount,
          true,
        ]);
      }
      expect(await read(executor, 'totalActionFinalScore', action, block)).toBe(total);
      expect(await read(executor, 'isRoundVerified', action, block)).toBe(false);
      const weighted = ui('member-' + members[0])
        .locator('.verify-result')
        .getByRole('button');
      await expect(weighted).toHaveText(expectedNumber(amount * scores[0]));
      await weighted.click();
      const full = page.getByRole('dialog', { name: '完整数值' });
      await expect(full.locator('.full-number b')).toHaveText(formatEther(amount * scores[0]));
      await full.getByRole('button', { name: '关闭' }).click();
      await rejected(verifyCall, args, 'GroupVerificationAlreadyComplete', [groups[6], next]);
      await page.getByRole('link', { name: '返回链群列表' }).click();
      await expect(ui('groups')).toHaveText('1 / 8');
      await expect(ui('members')).toHaveText('7 / 14');
      await expect(ui('total')).toHaveText(expectedNumber(total));
      await expect(ui('group-' + groups[6])).toHaveCount(0);
      await page.getByRole('button', { name: '已验完', exact: true }).click();
      await expect(ui('group-' + groups[6])).toContainText('7 / 7');
      await width(page);
      await screen(page, 'long-list');
    });
  });
});
