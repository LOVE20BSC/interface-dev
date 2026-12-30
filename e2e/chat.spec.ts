import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  encodeFunctionData,
  formatUnits,
  getAddress,
  http,
  parseEventLogs,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
} from 'viem';
import { recordedFetch, test, expect } from './evidence';
import { endpoint } from './endpoint';
import { expectedNumber } from './numbers';

const client = createPublicClient({
  cacheTime: 0,
  transport: http(endpoint.href, { fetchFn: recordedFetch, retryCount: 0, timeout: 5000 }),
});
const { contracts } = JSON.parse(
  readFileSync(new URL('../networks/dev/manifest.json', import.meta.url), 'utf8'),
);
const address = (name: string) => getAddress(contracts[name].address);
const token = address('LOVE20Token');
const abi = (name: string): Abi =>
  JSON.parse(readFileSync(new URL('../networks/abis/' + name + '.json', import.meta.url), 'utf8'));
const chat = 'GroupChat';
const banList = 'GroupChatBanList';
const voteSource = 'GovVotedBanSource';
const read = <T>(
  contract: string,
  functionName: string,
  args: unknown[] = [],
  blockNumber?: bigint,
) =>
  client.readContract({
    address: address(contract),
    abi: abi(contract),
    functionName,
    args,
    blockNumber,
  }) as Promise<T>;
const rpc = <T>(method: string, ...params: unknown[]) =>
  client.request<{ Parameters: unknown[]; ReturnType: T }>({ method, params });
const canPost = (member: bigint, group = 1n) =>
  read<[boolean, number]>(chat, 'canPost', [group, member]);
const holder = (id: bigint) => read<Address>('MemberNFT', 'ownerOf', [id]);
const config = (group = 1n) =>
  read<{
    owner: Address;
    activated: boolean;
    postingAllowed: boolean;
    scopeSource: Address;
    banSource: Address;
  }>(chat, 'chatInfo', [group]);
const message = (group: bigint, id: bigint) =>
  read<{
    messageId: bigint;
    content: string;
    senderId: bigint;
    blockNumber: bigint;
    mentionedSenderIds: bigint[];
    mentionAll: boolean;
    quotedMessageId: bigint;
  }>(chat, 'message', [group, id]);
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const control = (page: Page, id: string) => page.getByTestId('chat-' + id);
const dialog = (page: Page) => page.getByRole('dialog');
const close = async (page: Page) => dialog(page).getByRole('button', { name: '关闭' }).click();
async function select(page: Page, role: string) {
  await page.getByTestId('identity-switch').click();
  await page.getByTestId('identity-' + role).click();
  await expect(dialog(page)).toHaveCount(0);
}
async function connectWithoutNft(page: Page, id: bigint) {
  await page.getByTestId('identity-switch').click();
  await button(page, '连接钱包').click();
  await expect(
    dialog(page).getByRole('button', { name: new RegExp('^#' + id + ' · ') }),
  ).toBeVisible();
  await close(page);
  await expect(page.getByTestId('identity-switch')).toHaveText('选择 NFT');
}
async function injectWallet(page: Page, account: Address, refreshData?: Hex) {
  await page.evaluate(
    ({ account, rpc, source, refreshData }) => {
      const ethereum = {
        async request({ method, params }: { method: string; params: unknown[] }) {
          if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [account];
          if (method === 'eth_chainId') return '0x7a69';
          if (method === 'eth_sendTransaction') {
            if (!refreshData) throw Object.assign(Error('Signature rejected'), { code: 4001 });
            const tx = params[0] as { from: string; to: string; data: string; value?: string };
            if (tx.from !== account || tx.to !== source || tx.data !== refreshData || tx.value)
              throw Error('Unexpected transaction');
          } else if (method !== 'eth_getBlockByNumber') throw Error(method);
          const response = await fetch(rpc, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
          });
          const result = await response.json();
          if (result.error) throw Error(result.error.message);
          return result.result;
        },
        on() {},
        removeListener() {},
      };
      Object.assign(window, { ethereum });
    },
    { account, rpc: endpoint.href, source: address(voteSource), refreshData },
  );
}
async function width(page: Page) {
  expect(
    await page.evaluate(() => [
      document.documentElement.clientWidth,
      document.documentElement.scrollWidth,
    ]),
  ).toEqual([320, 320]);
  for (const panel of await page.locator('dialog[open],.chat-messages').all())
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
}
async function scenario(page: Page, run: () => Promise<void>) {
  test.setTimeout(135000);
  page.setDefaultTimeout(12000);
  await page.setViewportSize({ width: 320, height: 720 });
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
  try {
    await rpc('anvil_setIntervalMining', 0);
    await rpc('anvil_setAutomine', true);
    await page.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.port === '8545' || (request.method() === 'POST' && url.origin !== endpoint.origin))
        return route.abort();
      return route.continue();
    });
    await page.goto('/#/chats', { waitUntil: 'domcontentloaded' });
    await run();
  } finally {
    try {
      await rpc('anvil_setAutomine', false);
      expect(await rpc<boolean>('evm_revert', snapshot)).toBe(true);
    } finally {
      if (interval) await rpc('anvil_setIntervalMining', interval);
      else await rpc('anvil_setAutomine', auto);
    }
  }
}
async function events(contract: string, eventName: string, fromBlock: bigint) {
  const logs = await client.getLogs({ address: address(contract), fromBlock, toBlock: 'latest' });
  return parseEventLogs({ abi: abi(contract), eventName, logs, strict: true }).map(
    (log) => log.args,
  );
}
async function revert(
  contract: string,
  method: string,
  actor: bigint,
  args: unknown[],
  expected: string,
  values: unknown[],
) {
  const account = await holder(actor);
  try {
    await client.simulateContract({
      account,
      address: address(contract),
      abi: abi(contract),
      functionName: method,
      args,
    });
    throw Error('Expected ' + expected);
  } catch (err) {
    const error =
      err instanceof BaseError ? err.walk((e) => e instanceof ContractFunctionRevertedError) : err;
    if (!(error instanceof ContractFunctionRevertedError)) throw err;
    const data = error.data;
    expect(data?.errorName).toBe(expected);
    expect(data?.args ?? []).toEqual(values);
    await test.info().attach(expected + '.json', {
      body: JSON.stringify(
        {
          contract,
          address: address(contract),
          account,
          method,
          args,
          block: String(await client.getBlockNumber()),
          raw: error.raw,
          data,
        },
        (_key, item) => (typeof item === 'bigint' ? item.toString() : item),
      ),
      contentType: 'application/json',
    });
  }
}
async function post(page: Page, content: string, id: bigint) {
  await control(page, 'content').fill(content);
  await control(page, 'send').click();
  await expect(control(page, 'tx')).toContainText('交易已确认');
  await expect(control(page, 'message-' + id)).toContainText(content);
  await expect(control(page, 'content')).toHaveValue('');
}
async function open(page: Page, role: string) {
  await select(page, role);
  await page.getByRole('button', { name: /Testdev-member-0.*#1/ }).click();
  await expect(page.locator('.ov-message')).toHaveCount(3);
}

test('链群发言、引用与两类提及按身份定位，黑名单启用、禁言、解除后恢复发言', async ({ page }) => {
  await scenario(page, async () => {
    const owner = 1n,
      member = 2n;
    const start = await client.getBlockNumber();
    const operator = await holder(owner);
    const [initial, count] = await read<[{ messageId: bigint; senderId: bigint }[], bigint]>(
      chat,
      'messages',
      [owner, 0n, 20n, false],
    );
    const phase = await read<bigint>('Phase', 'currentPhase');
    expect(initial.map((m) => [m.messageId, m.senderId])).toEqual([
      [1n, 1n],
      [2n, 2n],
      [3n, 3n],
    ]);
    const next = count + 1n;
    const text = '已收到修改，请确认第二条。';
    const original = await message(owner, 2n);
    await test.step('按 UTF-8 字节校验并保留草稿，#2 关注群 #1', async () => {
      await open(page, 'member');
      await button(page, '关注').click();
      await expect(button(page, '取消关注')).toBeVisible();
      const max = await read<bigint>(chat, 'MAX_CONTENT_LENGTH');
      expect(max).toBe(4096n);
      const tooLong = '汉'.repeat(1365) + 'ab';
      expect(Buffer.byteLength(tooLong)).toBe(Number(max) + 1);
      await control(page, 'content').fill(tooLong);
      await expect(control(page, 'send')).toBeDisabled();
      await revert(
        chat,
        'post',
        member,
        [owner, member, tooLong, [], false, 0n],
        'ContentTooLong',
        [max + 1n, max],
      );
      await revert(
        chat,
        'post',
        member,
        [owner, member, 'reply', [], true, 0n],
        'MentionAllUnauthorized',
        [owner, member],
      );
      await control(page, 'content').fill('解除禁言后补充说明');
      await width(page);
      await select(page, 'owner');
      await expect(control(page, 'content')).toHaveValue('');
    });
    await test.step('群主引用 #2，按名称提及成员并 @所有人，索引与事件核对同一条消息', async () => {
      const before = await client.getBlockNumber();
      await control(page, 'message-2').locator('.chat-text').click();
      await button(page, '引用回复').click();
      await control(page, 'mention').click();
      await dialog(page).getByRole('combobox').selectOption('name');
      await page.getByPlaceholder('完整名称').fill('testdev-MEMBER-1');
      await expect(dialog(page)).toContainText('Testdev-member-1 #2');
      await control(page, 'add').click();
      await control(page, 'mention').click();
      await button(page, '@所有人').click();
      await post(page, text, next);
      const actual = await message(owner, next);
      expect(actual).toMatchObject({
        messageId: next,
        senderId: owner,
        content: text,
        quotedMessageId: 2n,
        mentionedSenderIds: [member],
        mentionAll: true,
      });
      expect(actual.blockNumber).toBeGreaterThan(before);
      expect(await events(chat, 'MessagePosted', before + 1n)).toEqual([
        {
          groupId: owner,
          messageId: next,
          senderId: owner,
          sender: operator,
          phase,
          quotedMessageId: 2n,
          hasQuote: true,
          mentionAll: true,
          mentionedSenderCount: 1n,
          content: text,
        },
      ]);
      expect(await events(chat, 'SenderMentioned', before + 1n)).toEqual([
        { groupId: owner, messageId: next, mentionedSenderId: member },
      ]);
      expect(
        await read(chat, 'messageIdsByMentionedSenderId', [owner, member, 0n, 6n, false]),
      ).toEqual([[next], 1n]);
      expect(await read(chat, 'mentionAllMessageIds', [owner, 0n, 6n, false])).toEqual([
        [next],
        1n,
      ]);
      await control(page, 'message-' + next)
        .locator('.chat-quote')
        .click();
      await expect(control(page, 'message-2')).toHaveAttribute('aria-current', 'true');
      await width(page);
    });
    await test.step('按群合并两种提及，首页定位未读消息并恢复成员草稿', async () => {
      await page.getByTestId('nav-mine').click();
      await select(page, 'member');
      await expect(control(page, 'badge')).toHaveText('@我');
      const mention = control(page, 'room-1');
      await expect(mention).toHaveCount(1);
      await expect(mention).toContainText('@所有人');
      await expect(mention).toContainText(text);
      await mention.click();
      await expect(page).toHaveURL(new RegExp('chats\\?id=1&message=' + next + '$'));
      await expect(control(page, 'message-' + next)).toHaveAttribute('aria-current', 'true');
      await expect(control(page, 'content')).toHaveValue('解除禁言后补充说明');
      await expect(control(page, 'badge')).toHaveCount(0);
      await control(page, 'settings').click();
      await button(page, '查找群消息').click();
      await dialog(page).getByRole('combobox').selectOption('personal');
      await dialog(page).getByText(text, { exact: false }).click();
      await expect(control(page, 'message-' + next)).toHaveAttribute('aria-current', 'true');
      await expect(control(page, 'content')).toHaveValue('解除禁言后补充说明');
    });
    await test.step('启用禁言来源后禁言 #2，按事件还原设置人及状态，回退不增加消息', async () => {
      await select(page, 'owner');
      const before = await client.getBlockNumber();
      expect((await config()).banSource).toBe(zeroAddress);
      await control(page, 'message-2').locator('.chat-portrait').click();
      await button(page, '启用黑名单').click();
      await expect(control(page, 'mute')).toHaveText('禁言');
      expect((await config()).banSource).toBe(address('AdminBanSource'));
      expect(await events(chat, 'BanSourceChanged', before + 1n)).toEqual([
        {
          groupId: owner,
          sourceAddress: address('AdminBanSource'),
          operatorId: owner,
          operator,
          prevSourceAddress: zeroAddress,
        },
      ]);
      expect(await canPost(member)).toEqual([true, 0]);
      await control(page, 'mute').click();
      await expect(control(page, 'mute')).toHaveText('解除禁言');
      expect(await read(banList, 'senderIdBanDetails', [owner, [member]])).toEqual([
        [true],
        [operator],
        [owner],
      ]);
      expect(await events(banList, 'AdminSenderBanChanged', before + 1n)).toEqual([
        { groupId: owner, targetSenderId: member, operatorId: owner, operator, listed: true },
      ]);
      expect(await canPost(member)).toEqual([false, 6]);
      await close(page);
      await select(page, 'member');
      await expect(control(page, 'rejected')).toHaveText('当前身份已被禁言');
      await expect(control(page, 'message-2')).toContainText(original.content);
      await revert(chat, 'post', member, [owner, member, 'blocked', [], false, 0n], 'BanRejected', [
        owner,
        member,
        address('AdminBanSource'),
      ]);
      expect((await read<[unknown[], bigint]>(chat, 'messages', [owner, 0n, 1n, true]))[1]).toBe(
        next,
      );
      expect(await message(owner, 2n)).toEqual(original);
    });
    await test.step('群主从名单解除禁言，恢复原草稿并实际发言', async () => {
      await select(page, 'owner');
      await control(page, 'settings').click();
      await control(page, 'banned').click();
      await expect(dialog(page)).toContainText('设置者 Testdev-member-0 #1');
      await dialog(page).getByRole('checkbox').check();
      await control(page, 'remove').click();
      await expect(dialog(page)).toContainText('暂无记录');
      expect(await read(banList, 'senderIdBanDetails', [owner, [member]])).toEqual([
        [false],
        [zeroAddress],
        [0n],
      ]);
      const changes = await events(banList, 'AdminSenderBanChanged', start + 1n);
      expect(changes).toEqual(
        [true, false].map((listed) => ({
          groupId: owner,
          targetSenderId: member,
          operatorId: owner,
          operator,
          listed,
        })),
      );
      expect(await canPost(member)).toEqual([true, 0]);
      await close(page);
      await select(page, 'member');
      await expect(control(page, 'content')).toHaveValue('解除禁言后补充说明');
      await control(page, 'send').click();
      await expect(control(page, 'message-' + (next + 1n))).toContainText('解除禁言后补充说明');
      const sent = await message(owner, next + 1n);
      expect(sent.senderId).toBe(member);
      expect(await events(chat, 'MessagePosted', sent.blockNumber)).toEqual([
        expect.objectContaining({ messageId: next + 1n, senderId: member, content: sent.content }),
      ]);
      await width(page);
    });
  });
});

async function addById(page: Page, id: bigint) {
  await page.getByPlaceholder('NFT 编号').fill(String(id));
  await control(page, 'add').click();
}

test('链群按成员 NFT 激活，批量设置管理员、发言名单、资格来源和发言开关', async ({ page }) => {
  await scenario(page, async () => {
    const owner = 2n,
      admin = 3n,
      target = 4n;
    const operator = await holder(owner);
    const admins = [admin, 5n, 6n];
    const start = await client.getBlockNumber();
    const minted = await read<bigint>('MemberNFT', 'totalSupply');
    await test.step('复用群主 NFT 激活，群编号等于 #2，不产生额外铸造', async () => {
      await select(page, 'member');
      expect(await canPost(target, owner)).toEqual([false, 3]);
      await control(page, 'room-2').click();
      await control(page, 'activate').click();
      await expect(control(page, 'settings')).toBeVisible();
      await expect(page.locator('.chat-header')).toContainText('Testdev-member-1 · 链群 #2');
      expect(await config(owner)).toMatchObject({
        owner: operator,
        activated: true,
        postingAllowed: true,
        scopeSource: zeroAddress,
        banSource: address('AdminBanSource'),
      });
      expect(await read('MemberNFT', 'totalSupply')).toBe(minted);
      expect(await events(chat, 'GroupChatActivated', start + 1n)).toEqual([
        {
          groupId: owner,
          ownerId: owner,
          owner: operator,
          postingAllowed: true,
          scopeSource: zeroAddress,
          banSource: address('AdminBanSource'),
          beforePostPlugin: zeroAddress,
          afterPostPlugin: zeroAddress,
        },
      ]);
      await width(page);
    });
    await test.step('三名管理员逐个录入再统一提交，受限发言时管理员仍能管理名单', async () => {
      await control(page, 'settings').click();
      await control(page, 'admins').click();
      const limit = await read<bigint>('GroupAdmin', 'MAX_ADMIN_IDS');
      await expect(dialog(page)).toContainText('0 / ' + limit);
      for (const id of admins) await addById(page, id);
      await expect(control(page, 'confirm-add')).toContainText('(3)');
      await control(page, 'confirm-add').click();
      await expect(dialog(page).getByRole('checkbox')).toHaveCount(3);
      expect(await read('GroupAdmin', 'adminIds', [owner])).toEqual(admins);
      expect(await events('GroupAdmin', 'AdminChanged', start + 1n)).toEqual(
        admins.map((adminId) => ({
          groupId: owner,
          adminId,
          operatorId: owner,
          operator,
          listed: true,
        })),
      );
      await width(page);
      await close(page);
      await control(page, 'settings').click();
      await control(page, 'scope').click();
      await button(page, '仅名单').click();
      await expect(button(page, '仅名单')).toBeDisabled();
      await expect(control(page, 'tx')).toContainText('交易已确认');
      expect((await config(owner)).scopeSource).toBe(address('GroupMemberScopeSource'));
      expect(await canPost(owner, owner)).toEqual([true, 0]);
      expect(await canPost(admin, owner)).toEqual([false, 5]);
      await revert(
        chat,
        'post',
        target,
        [owner, target, 'blocked', [], false, 0n],
        'ScopeRejected',
        [owner, target, address('GroupMemberScopeSource')],
      );
      await close(page);
      await select(page, 'provider');
      await expect(control(page, 'rejected')).toHaveText('当前身份暂不符合发言资格');
      await control(page, 'settings').click();
      await control(page, 'members').click();
      await addById(page, target);
      await control(page, 'confirm-add').click();
      await expect(dialog(page).getByRole('checkbox')).toHaveCount(1);
      expect(await read('GroupMember', 'memberIds', [owner, 0n, 6n, true])).toEqual([[target], 1n]);
      expect(await events('GroupMember', 'MemberStatusChanged', start + 1n)).toEqual([
        {
          groupId: owner,
          memberId: target,
          operatorId: admin,
          operator: await holder(admin),
          listed: true,
        },
      ]);
      expect(await canPost(target, owner)).toEqual([true, 0]);
      await close(page);
      await select(page, 'partner');
      await post(page, '名单成员可以发言', 1n);
      expect((await message(owner, 1n)).senderId).toBe(target);
      await select(page, 'provider');
      await control(page, 'message-1').locator('.chat-portrait').click();
      await control(page, 'mute').click();
      await expect(control(page, 'mute')).toHaveText('解除禁言');
      expect(await canPost(target, owner)).toEqual([false, 6]);
      await close(page);
      await select(page, 'member');
      await control(page, 'message-1').locator('.chat-portrait').click();
      await control(page, 'mute').click();
      await expect(control(page, 'mute')).toHaveText('禁言');
      expect(await canPost(target, owner)).toEqual([true, 0]);
      expect(await events(banList, 'AdminSenderBanChanged', start + 1n)).toEqual([
        {
          groupId: owner,
          targetSenderId: target,
          operatorId: admin,
          operator: await holder(admin),
          listed: true,
        },
        { groupId: owner, targetSenderId: target, operatorId: owner, operator, listed: false },
      ]);
      await close(page);
    });
    await test.step('发言开关覆盖群主权限，批量移除管理员后管理禁言会回退', async () => {
      await control(page, 'settings').click();
      await control(page, 'toggle-post').click();
      await expect(control(page, 'toggle-post')).toHaveText('恢复发言');
      expect(await canPost(owner, owner)).toEqual([false, 4]);
      await revert(
        chat,
        'post',
        owner,
        [owner, owner, 'paused', [], false, 0n],
        'PostingNotAllowed',
        [owner],
      );
      await control(page, 'toggle-post').click();
      await expect(control(page, 'toggle-post')).toHaveText('暂停发言');
      expect(await canPost(owner, owner)).toEqual([true, 0]);
      expect(await events(chat, 'PostingAllowedChanged', start + 1n)).toEqual(
        [false, true].map((postingAllowed) => ({
          groupId: owner,
          operatorId: owner,
          operator,
          postingAllowed,
        })),
      );
      await control(page, 'admins').click();
      const checks = dialog(page).getByRole('checkbox');
      await expect(checks).toHaveCount(3);
      for (const box of await checks.all()) await box.check();
      await expect(control(page, 'remove')).toContainText('(3)');
      await control(page, 'remove').click();
      await expect(checks).toHaveCount(0);
      expect(await read('GroupAdmin', 'adminIds', [owner])).toEqual([]);
      await revert(banList, 'banBySenderIds', admin, [owner, admin, [target]], 'NotGroupOperator', [
        owner,
        admin,
      ]);
      expect((await events('GroupAdmin', 'AdminChanged', start + 1n)).slice(3)).toEqual(
        admins.map((adminId) => ({
          groupId: owner,
          operatorId: owner,
          adminId,
          operator,
          listed: false,
        })),
      );
    });
  });
});

async function activateManaged(page: Page, manager: string, payer: bigint, action?: bigint) {
  const before = await client.getBlockNumber();
  const wallet = await holder(payer);
  const [max, supply, base, threshold, size, minted, burned, balance] = await Promise.all([
    read<bigint>('LOVE20Token', 'MAX_SUPPLY'),
    read<bigint>('LOVE20Token', 'totalSupply'),
    read<bigint>('MemberNFT', 'BASE_DIVISOR'),
    read<bigint>('MemberNFT', 'BYTES_THRESHOLD'),
    read<bigint>('MemberNFT', 'MAX_NAME_LENGTH'),
    read<bigint>('MemberNFT', 'totalSupply'),
    read<bigint>('MemberNFT', 'totalBurnedForMint'),
    read<bigint>('LOVE20Token', 'balanceOf', [wallet]),
  ]);
  expect(size).toBeGreaterThanOrEqual(threshold);
  const fee = (max - supply) / base;
  const groupId = minted + 1n;
  expect(await read('MemberNFT', 'calculateMintCost', ['x'.repeat(Number(size))])).toBe(fee);
  await control(page, 'room-' + manager + '-' + (action ?? 0n)).click();
  await expect(dialog(page).getByText('群 NFT 铸造费用').locator('..').locator('b')).toHaveText(
    expectedNumber(fee) + ' TestLOVE20',
  );
  await expect(dialog(page).getByText('钱包余额').locator('..').locator('b')).toHaveText(
    expectedNumber(balance) + ' TestLOVE20',
  );
  await expect(control(page, 'activate')).toHaveText('授权并激活');
  await width(page);
  await control(page, 'activate').click();
  await expect(control(page, 'settings')).toBeVisible();
  await expect(page.locator('.chat-header')).toContainText('#' + groupId);
  expect(await holder(groupId)).toBe(address(manager));
  expect(await read('MemberNFT', 'totalSupply')).toBe(groupId);
  expect(await read('MemberNFT', 'totalBurnedForMint')).toBe(burned + fee);
  expect(await read('LOVE20Token', 'totalSupply')).toBe(supply - fee);
  expect(await read('LOVE20Token', 'balanceOf', [wallet])).toBe(balance - fee);
  expect(await read('LOVE20Token', 'allowance', [wallet, address(manager)])).toBe(0n);
  expect(await events('LOVE20Token', 'Approval', before + 1n)).toContainEqual({
    owner: wallet,
    spender: address(manager),
    value: fee,
  });
  expect(await events('MemberNFT', 'MemberMinted', before + 1n)).toEqual([
    expect.objectContaining({
      memberId: groupId,
      owner: address(manager),
      cost: fee,
      totalBurnedForMint: burned + fee,
    }),
  ]);
  const info = await config(groupId);
  expect(info).toMatchObject({
    activated: true,
    owner: address(manager),
    scopeSource: address(manager),
    banSource: address(voteSource),
  });
  expect(await events(chat, 'GroupChatActivated', before + 1n)).toEqual([
    expect.objectContaining({
      groupId,
      ownerId: groupId,
      scopeSource: info.scopeSource,
      banSource: info.banSource,
    }),
  ]);
  if (action) {
    expect(await read(manager, 'groupIdByActionId', [token, action])).toBe(groupId);
    expect(await events(manager, 'GroupActionChatActivated', before + 1n)).toEqual([
      { groupId, tokenAddress: token, actionId: action, operator: wallet },
    ]);
  } else {
    expect(await read(manager, 'groupIdByTokenAddress', [token])).toBe(groupId);
    expect(await events(manager, 'TokenGroupActivated', before + 1n)).toEqual([
      { groupId, tokenAddress: token, operator: wallet },
    ]);
  }
  return groupId;
}

test('社区共治群费用、禁言表决的支持和反对门槛、撤回与多投票人刷新', async ({ page }) => {
  await scenario(page, async () => {
    const target = 2n,
      governor = 5n,
      owner = 1n;
    const manager = 'TokenMainManager';
    const phase = await read<bigint>('Phase', 'currentPhase');
    const powers = await Promise.all(
      [1n, 2n, 3n, 4n, 5n, 6n].map((id) => read<bigint>('Stake', 'govPower', [token, phase, id])),
    );
    const total = powers.reduce((sum, x) => sum + x, 0n);
    const [multiplier, threshold, precision] = await Promise.all(
      ['MIN_SUPPORT_TO_OPPOSE_MULTIPLIER', 'BAN_THRESHOLD_RATIO', 'PRECISION'].map((key) =>
        read<bigint>(voteSource, key),
      ),
    );
    const banned = (yes: bigint, no: bigint) =>
      total > 0n && yes > no * multiplier && yes * precision >= threshold * total;
    const group = await test.step('从推荐激活社区群，按剩余供应量复算实际铸造销毁', async () => {
      await select(page, 'governor');
      const id = await activateManaged(page, manager, governor);
      expect(await read(manager, 'totalVoteWeight', [id])).toBe(total);
      expect(await read(manager, 'voteWeight', [id, governor])).toBe(powers[4]);
      expect(await canPost(target, id)).toEqual([true, 0]);
      await select(page, 'member');
      await post(page, '在社区群讨论费用', 1n);
      expect((await message(id, 1n)).senderId).toBe(target);
      return id;
    });
    const status = () => read(voteSource, 'voteStatusBySenderId', [group, target]);
    const first = (await client.getBlockNumber()) + 1n;
    await test.step('治理者支持禁言，当前权重达到门槛，重复投票与零权重均回退', async () => {
      await select(page, 'governor');
      await control(page, 'message-1').locator('.chat-portrait').click();
      await expect(control(page, 'vote-status')).toHaveText('未禁言');
      await expect(dialog(page).getByText('总治理权', { exact: true }).locator('..')).toHaveText(
        '总治理权' + expectedNumber(total),
      );
      await expect(dialog(page).getByText('我的当前权重').locator('..')).toHaveText(
        '我的当前权重' + expectedNumber(powers[4]),
      );
      await expect(dialog(page)).toContainText(
        '且达到总治理权的 ' + formatUnits((threshold * 10_000n) / precision, 2) + '%',
      );
      await button(page, '支持禁言').click();
      const expected = banned(powers[4], 0n);
      expect(expected).toBe(true);
      await expect(control(page, 'vote-status')).toHaveText('已禁言');
      expect(await status()).toEqual([expected, powers[4], 0n]);
      expect(await events(voteSource, 'SenderBanVoteCast', first)).toEqual([
        {
          groupId: group,
          targetSenderId: target,
          voterId: governor,
          supportBan: true,
          settledWeight: powers[4],
          supportWeight: powers[4],
          opposeWeight: 0n,
        },
      ]);
      expect(await canPost(target, group)).toEqual([false, 6]);
      await revert(
        voteSource,
        'voteByTargetSenderId',
        governor,
        [group, target, governor, true],
        'VoteUnchanged',
        [group, target, governor],
      );
      await revert(
        voteSource,
        'voteByTargetSenderId',
        target,
        [group, target, target, false],
        'ZeroVoteWeight',
        [group, target],
      );
      await width(page);
      await close(page);
    });
    await test.step('未选身份的钱包可以刷新权重，不能投票或发言', async () => {
      const account = await holder(target);
      const refreshData = encodeFunctionData({
        abi: abi(voteSource),
        functionName: 'refreshVotesByTargetSenderId',
        args: [group, target, [governor]],
      });
      await injectWallet(page, account, refreshData);
      await connectWithoutNft(page, target);
      await control(page, 'message-1').locator('.chat-portrait').click();
      await expect(control(page, 'vote-status')).toHaveText('已禁言');
      await expect(dialog(page).getByText('我的当前权重')).toHaveCount(0);
      await expect(
        dialog(page).getByRole('button', { name: /支持禁言|反对禁言|撤回表决/ }),
      ).toHaveCount(0);
      await dialog(page).getByRole('checkbox').check();
      const before = await client.getBlockNumber();
      await button(page, '刷新权重 (1)').click();
      await expect(control(page, 'tx')).toContainText('交易已确认');
      await expect(button(page, '刷新权重 (0)')).toBeDisabled();
      const hash = (await control(page, 'tx').getByRole('button').getAttribute('title')) as Hex;
      const receipt = await client.getTransactionReceipt({ hash });
      expect(receipt).toMatchObject({ blockNumber: before + 1n, status: 'success' });
      expect(getAddress(receipt.from)).toBe(account);
      expect(getAddress(receipt.to!)).toBe(address(voteSource));
      expect((await client.getTransaction({ hash })).input).toBe(refreshData);
      expect(receipt.logs).toHaveLength(0);
      expect(await status()).toEqual([true, powers[4], 0n]);
      await close(page);
      await expect(control(page, 'content')).toHaveCount(0);
      await expect(button(page, '选择身份')).toBeVisible();
    });
    await test.step('另一身份反对后解除，按目标多选刷新，再分别撤回', async () => {
      await select(page, 'owner');
      await control(page, 'message-1').locator('.chat-portrait').click();
      await button(page, '反对禁言').click();
      await expect(control(page, 'vote-status')).toHaveText('未禁言');
      expect(await status()).toEqual([banned(powers[4], powers[0]), powers[4], powers[0]]);
      expect(await canPost(target, group)).toEqual([true, 0]);
      const checks = dialog(page).getByRole('checkbox');
      await expect(checks).toHaveCount(2);
      for (const check of await checks.all()) await check.check();
      const refresh = (await client.getBlockNumber()) + 1n;
      await button(page, '刷新权重 (2)').click();
      await expect(button(page, '刷新权重 (0)')).toBeDisabled();
      expect(await client.getBlockNumber()).toBe(refresh);
      expect(await events(voteSource, 'SenderBanVoteCast', refresh)).toEqual([]);
      expect(await read(voteSource, 'votersBySenderId', [group, target, 0n, 6n, false])).toEqual([
        [governor, owner],
        [powers[4], 0n],
        [0n, powers[0]],
        2n,
      ]);
      await button(page, '撤回表决').click();
      await expect(control(page, 'vote-status')).toHaveText('已禁言');
      expect(await status()).toEqual([banned(powers[4], 0n), powers[4], 0n]);
      await close(page);
      await select(page, 'governor');
      await control(page, 'message-1').locator('.chat-portrait').click();
      await button(page, '撤回表决').click();
      await expect(control(page, 'vote-status')).toHaveText('未禁言');
      expect(await status()).toEqual([false, 0n, 0n]);
      expect(await read(voteSource, 'votedSenderIds', [group, 0n, 6n, false])).toEqual([
        [],
        [],
        [],
        [],
        0n,
      ]);
      expect(await events(voteSource, 'SenderBanVoteCleared', first)).toEqual([
        expect.objectContaining({ voterId: owner, prevSettledWeight: powers[0] }),
        expect.objectContaining({ voterId: governor, prevSettledWeight: powers[4] }),
      ]);
      const changes = await events(voteSource, 'GovSenderBanChanged', first);
      expect(changes).toEqual(
        [
          [powers[4], 0n],
          [powers[4], powers[0]],
          [powers[4], 0n],
          [0n, 0n],
        ].map(([supportWeight, opposeWeight]) => ({
          groupId: group,
          targetSenderId: target,
          totalVoteWeight: total,
          supportWeight,
          opposeWeight,
          listed: banned(supportWeight, opposeWeight),
        })),
      );
    });
  });
});

test('行动主群、行动治理群与社区治理群分别核查发言资格、投票权和禁言范围', async ({ page }) => {
  await scenario(page, async () => {
    const action = 1n,
      member = 2n,
      governor = 5n;
    const [phase, recent] = await Promise.all([
      read<bigint>('Vote', 'currentRound'),
      read<bigint>('GroupActionGovManager', 'RECENT_ROUNDS'),
    ]);
    const voted = async (id: bigint) => {
      const amounts = [];
      for (let i = 0n; i < recent && i < phase; i++)
        amounts.push(
          await read<bigint>('Vote', 'voteAmountByMemberIdByProposalId', [
            token,
            phase - i,
            id,
            action,
          ]),
        );
      return amounts;
    };
    const [joined, memberVotes, govVotes] = await Promise.all([
      read<boolean>('GroupJoin', 'isJoined', [token, action, member]),
      voted(member),
      voted(governor),
    ]);
    expect(joined).toBe(true);
    expect(memberVotes.some(Boolean)).toBe(false);
    expect(govVotes[0]).toBe(40n * 10n ** 18n);
    const main = await test.step('行动参与者激活主群并发言，治理者凭近期投票发言', async () => {
      await select(page, 'member');
      const group = await activateManaged(page, 'GroupActionMainManager', member, action);
      await expect(page.locator('.chat-header')).toContainText('社群内容共创 · 主群 #' + group);
      await expect(page.locator('.chat-header')).toContainText('提案 #1');
      expect(await canPost(member, group)).toEqual([joined || memberVotes.some(Boolean), 0]);
      expect(await canPost(governor, group)).toEqual([govVotes.some(Boolean), 0]);
      await post(page, '参与者在主群留言', 1n);
      expect((await message(group, 1n)).senderId).toBe(member);
      await width(page);
      await select(page, 'governor');
      await post(page, '支持者回复参与者', 2n);
      await control(page, 'message-1').locator('.chat-portrait').click();
      const first = (await client.getBlockNumber()) + 1n;
      await button(page, '支持禁言').click();
      await expect(button(page, '撤回表决')).toBeVisible();
      expect(await read('GroupActionMainManager', 'voteWeight', [group, governor])).toBe(
        govVotes[0],
      );
      const total = await read<bigint>('Stake', 'totalGovPower', [token, phase]);
      const ratio = await read<bigint>(voteSource, 'BAN_THRESHOLD_RATIO');
      const precision = await read<bigint>(voteSource, 'PRECISION');
      const muted = govVotes[0] * precision >= total * ratio;
      expect(await read(voteSource, 'voteStatusBySenderId', [group, member])).toEqual([
        muted,
        govVotes[0],
        0n,
      ]);
      expect(await events(voteSource, 'SenderBanVoteCast', first)).toEqual([
        {
          groupId: group,
          targetSenderId: member,
          voterId: governor,
          supportBan: true,
          settledWeight: govVotes[0],
          supportWeight: govVotes[0],
          opposeWeight: 0n,
        },
      ]);
      await close(page);
      return group;
    });
    await test.step('同一提案的治理群独立计票，参与者缺少近期支持票时被拒绝', async () => {
      await page.getByTestId('nav-chats').click();
      const group = await activateManaged(page, 'GroupActionGovManager', governor, action);
      expect(group).not.toBe(main);
      await expect(page.locator('.chat-header')).toContainText('社群内容共创 · 治理群 #' + group);
      expect(await read(voteSource, 'voteStatusBySenderId', [group, member])).toEqual([
        false,
        0n,
        0n,
      ]);
      expect(await read('GroupActionGovManager', 'voteWeight', [group, governor])).toBe(
        govVotes[0],
      );
      await post(page, '本轮行动治理记录', 1n);
      await select(page, 'member');
      expect(await canPost(member, group)).toEqual([false, 5]);
      await expect(control(page, 'rejected')).toHaveText('当前身份暂不符合发言资格');
      await revert(chat, 'post', member, [group, member, 'fail', [], false, 0n], 'ScopeRejected', [
        group,
        member,
        address('GroupActionGovManager'),
      ]);
      expect((await message(group, 1n)).senderId).toBe(governor);
    });
    await test.step('社区治理群按当前社区治理权准入，持币用户不能代替治理者发言', async () => {
      await page.getByTestId('nav-chats').click();
      await select(page, 'governor');
      const group = await activateManaged(page, 'TokenGovManager', governor);
      const weight = await read<bigint>('Stake', 'govPower', [token, phase, governor]);
      expect(await read('TokenGovManager', 'voteWeight', [group, governor])).toBe(weight);
      expect(await canPost(governor, group)).toEqual([weight > 0n, 0]);
      await post(page, '社区治理讨论', 1n);
      expect(await read('Stake', 'govPower', [token, phase, member])).toBe(0n);
      await select(page, 'member');
      await expect(control(page, 'rejected')).toHaveText('当前身份暂不符合发言资格');
      await revert(chat, 'post', member, [group, member, 'fail', [], false, 0n], 'ScopeRejected', [
        group,
        member,
        address('TokenGovManager'),
      ]);
      await width(page);
    });
  });
});

test('发言资格来源、插件回退恢复与两种语言五套主题下的群消息搜索', async ({ page }) => {
  await scenario(page, async () => {
    const owner = 1n;
    const phase = await read<bigint>('Phase', 'currentPhase');
    const start = (await client.getBlockNumber()) + 1n;
    const initial = (await read<[unknown[], bigint]>(chat, 'messages', [owner, 0n, 0n, true]))[1];
    const next = initial + 1n;
    await open(page, 'owner');
    await test.step('切换成名单或当前群成员，参与量和名单决定资格', async () => {
      await control(page, 'settings').click();
      await control(page, 'scope').click();
      await button(page, '名单或当前链群成员').click();
      await expect(control(page, 'tx')).toContainText('交易已确认');
      await expect(button(page, '名单或当前链群成员')).toBeDisabled();
      expect((await config()).scopeSource).toBe(address('GroupJoinScopeSource'));
      for (const id of [2n, 3n, 4n, 5n]) {
        const listed = await read<boolean>('GroupMember', 'isMemberId', [owner, id]);
        const joined = await read<boolean>('GroupJoin', 'isGroupMember', [owner, id]);
        const allowed = listed || joined;
        expect(await read('GroupJoinScopeSource', 'isSenderAllowed', [owner, id])).toBe(allowed);
        expect(await canPost(id)).toEqual([allowed, allowed ? 0 : 5]);
      }
      expect(await events(chat, 'ScopeSourceChanged', start)).toEqual([
        {
          groupId: owner,
          operatorId: owner,
          operator: await holder(owner),
          sourceAddress: address('GroupJoinScopeSource'),
          prevSourceAddress: zeroAddress,
        },
      ]);
      await close(page);
    });
    const plugin = address('GroupAdmin');
    const setPlugin = async (before: boolean, clear = false) => {
      await control(page, 'settings').click();
      await control(page, 'plugins').click();
      const field = dialog(page)
        .locator('.chat-field')
        .nth(before ? 0 : 1);
      const input = field.getByRole('textbox');
      if (clear) await field.getByText('清除').click();
      else await input.fill(plugin);
      await field.getByText('保存').click();
      await expect(dialog(page).getByTestId('chat-tx')).toContainText('交易已确认');
      await expect
        .poll(() => read(chat, before ? 'beforePostPlugin' : 'afterPostPlugin', [owner]))
        .toBe(clear ? zeroAddress : plugin);
      await close(page);
    };
    await test.step('无前置插件接口会中止发言，原草稿可在清除后继续提交', async () => {
      await setPlugin(true);
      expect(await events(chat, 'BeforePostPluginChanged', start)).toEqual([
        expect.objectContaining({
          groupId: owner,
          pluginAddress: plugin,
          prevPluginAddress: zeroAddress,
        }),
      ]);
      await control(page, 'content').fill('插件失败后核对原草稿');
      await control(page, 'send').click();
      await expect(control(page, 'tx')).toContainText('交易失败');
      await expect(control(page, 'content')).toHaveValue('插件失败后核对原草稿');
      expect((await read<[unknown[], bigint]>(chat, 'messages', [owner, 0n, 0n, true]))[1]).toBe(
        initial,
      );
      await setPlugin(true, true);
    });
    await test.step('后置插件失败仍保留消息，核对回执事件并清除插件', async () => {
      await setPlugin(false);
      await control(page, 'send').click();
      await expect(control(page, 'tx')).toContainText('消息已发布，后置插件执行失败。');
      await expect(control(page, 'content')).toHaveValue('');
      const posted = await message(owner, next);
      expect(posted.content).toBe('插件失败后核对原草稿');
      expect(await events(chat, 'AfterPostPluginFailed', posted.blockNumber)).toEqual([
        expect.objectContaining({ groupId: owner, phase, messageId: next, pluginAddress: plugin }),
      ]);
      expect(await events(chat, 'MessagePosted', start)).toEqual([
        expect.objectContaining({ groupId: owner, messageId: next, content: posted.content }),
      ]);
      await setPlugin(false, true);
      for (const event of ['AfterPostPluginChanged', 'BeforePostPluginChanged']) {
        expect(await events(chat, event, start)).toEqual([
          expect.objectContaining({ pluginAddress: plugin, prevPluginAddress: zeroAddress }),
          expect.objectContaining({ pluginAddress: zeroAddress, prevPluginAddress: plugin }),
        ]);
      }
      await post(page, '清除插件后发言', next + 1n);
      await button(page, '关注').click();
    });
    await test.step('按阶段、编号、发言人检索，五种主题下链上原文及编号保持一致', async () => {
      const [byPhase, phaseCount] = await read<[{ messageId: bigint }[], bigint]>(
        chat,
        'messagesByPhase',
        [owner, phase, 0n, 6n, true],
      );
      expect(phaseCount).toBe(next + 1n);
      expect(byPhase.map((row) => row.messageId)).toEqual([5n, 4n, 3n, 2n, 1n]);
      await control(page, 'settings').click();
      await button(page, '查找群消息').click();
      await dialog(page).getByRole('combobox').selectOption('phase');
      await dialog(page).getByPlaceholder('阶段').fill(String(phase));
      await expect(dialog(page).locator('.chat-result')).toHaveCount(Number(phaseCount));
      await dialog(page).locator('.chat-result').first().click();
      await expect(control(page, 'message-' + (next + 1n))).toHaveAttribute('aria-current', 'true');
      for (const [index, skin] of ['dark', 'sun', 'sea', 'jade', 'iris'].entries()) {
        await page.getByTestId('nav-apps').click();
        await page.getByTestId('open-appearance').click();
        const english = index % 2 === 1;
        await page.getByTestId(english ? 'language-en' : 'language-zh').click();
        await page.getByTestId('theme-' + skin).click();
        await page.getByTestId('nav-chats').click();
        await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
        await expect(control(page, 'room-1')).toHaveCount(1);
        await width(page);
        await control(page, 'room-1').click();
        await expect(button(page, english ? 'Unfollow' : '取消关注')).toBeVisible();
        await expect(control(page, 'message-' + next)).toContainText('插件失败后核对原草稿');
        await width(page);
      }
      await control(page, 'message-2').locator('.chat-portrait').click();
      await button(page, '查看该成员发言').click();
      await expect(dialog(page).locator('.chat-result')).toHaveCount(1);
      await dialog(page).locator('.chat-result').first().click();
      await expect(control(page, 'message-2')).toHaveAttribute('aria-current', 'true');
      await control(page, 'settings').click();
      await button(page, '查找群消息').click();
      await dialog(page).getByPlaceholder('消息编号').fill('1');
      await dialog(page).locator('.chat-result').first().click();
      await expect(control(page, 'message-1')).toHaveAttribute('aria-current', 'true');
      await button(page, '取消关注').click();
      await expect(button(page, '关注')).toBeVisible();
    });
  });
});

test('普通未读、全体和个人提及去重定位第 7 条，拒签后从草稿恢复', async ({ page }) => {
  const owner = await holder(1n);
  await scenario(page, async () => {
    await injectWallet(page, owner);
    const start = (await client.getBlockNumber()) + 1n;
    const room = control(page, 'room-1');
    const badge = control(page, 'badge');
    const readCount = async () =>
      (await read<[unknown[], bigint]>(chat, 'messages', [1n, 0n, 0n, false]))[1];
    const initial = await readCount();
    expect(initial).toBe(3n);
    const mine = async () => {
      await page.getByTestId('nav-mine').click();
      await select(page, 'member');
    };
    const resume = async () => {
      await select(page, 'owner');
      await page.getByTestId('nav-chats').click();
      await room.click();
    };
    await test.step('钱包拒签不产生消息，身份和群相同的草稿可再次提交', async () => {
      await open(page, 'member');
      await button(page, '关注').click();
      await connectWithoutNft(page, 1n);
      await button(page, '关注').click();
      await expect(button(page, '取消关注')).toBeVisible();
      await expect(control(page, 'content')).toHaveCount(0);
      await control(page, 'settings').click();
      await expect(control(page, 'toggle-post')).toHaveCount(0);
      await close(page);
      await page.getByTestId('identity-switch').click();
      await button(page, '#1 · Testdev-member-0').click();
      await expect(button(page, '关注')).toBeVisible();
      await control(page, 'content').fill('签名前保留草稿');
      const nonce = await client.getTransactionCount({ address: owner });
      await control(page, 'send').click();
      await expect(control(page, 'tx')).toContainText('已取消签名');
      await expect(control(page, 'content')).toHaveValue('签名前保留草稿');
      expect(await client.getTransactionCount({ address: owner })).toBe(nonce);
      expect(await readCount()).toBe(initial);
      await page.getByTestId('nav-chats').click();
      await select(page, 'owner');
      await room.click();
      await expect(control(page, 'content')).toHaveValue('签名前保留草稿');
      await control(page, 'send').click();
      await expect(control(page, 'message-4')).toContainText('签名前保留草稿');
      await mine();
      await expect(badge).toHaveText('1');
      await expect(room).toHaveCount(0);
    });
    await test.step('全员提及定位 #5，新增个人提及定位 #7，普通消息 #8 保持未读', async () => {
      await resume();
      await control(page, 'mention').click();
      await button(page, '@所有人').click();
      await post(page, '所有人请查看更新', 5n);
      await mine();
      await expect(badge).toHaveText('@所有人');
      await expect(room).toContainText('#5');
      await resume();
      await post(page, '补充说明', 6n);
      await control(page, 'mention').click();
      await page.getByPlaceholder('NFT 编号').fill('  #2  ');
      await expect(dialog(page)).toContainText('Testdev-member-1 #2');
      await control(page, 'add').click();
      await post(page, '请成员二核对内容', 7n);
      await post(page, '下一条不含提及', 8n);
      expect(await readCount()).toBe(initial + 5n);
      expect(await read(chat, 'messageIdsByMentionedSenderId', [1n, 2n, 0n, 6n, true])).toEqual([
        [7n],
        1n,
      ]);
      expect(await read(chat, 'mentionAllMessageIds', [1n, 0n, 6n, true])).toEqual([[5n], 1n]);
      const posted = await events(chat, 'MessagePosted', start);
      expect(posted).toEqual(
        [4n, 5n, 6n, 7n, 8n].map((messageId) =>
          expect.objectContaining({
            groupId: 1n,
            messageId,
            senderId: 1n,
            mentionAll: messageId === 5n,
            mentionedSenderCount: messageId === 7n ? 1n : 0n,
          }),
        ),
      );
      expect(await events(chat, 'SenderMentioned', start)).toEqual([
        { groupId: 1n, messageId: 7n, mentionedSenderId: 2n },
      ]);
      await mine();
      await expect(badge).toHaveText('@我');
      await expect(room).toHaveCount(1);
      await expect(room).toContainText('#7');
      await expect(room).toContainText('请成员二核对内容');
      await room.click();
      await expect(control(page, 'message-7')).toHaveAttribute('aria-current', 'true');
      await expect(control(page, 'message-7')).toBeInViewport();
      await expect(control(page, 'message-6')).toBeVisible();
      await expect(control(page, 'message-8')).toBeVisible();
      await expect(badge).toHaveText('1');
      await button(page, '最新消息').click();
      await expect(badge).toHaveCount(0);
      await page.getByTestId('nav-mine').click();
      await expect(page.getByText('已关注群聊暂无未读提及')).toBeVisible();
    });
    await test.step('同一钱包未选择 NFT 的关注与已读位置独立，只定位全体提及', async () => {
      await connectWithoutNft(page, 1n);
      await expect(badge).toHaveText('@所有人');
      await expect(badge).toHaveAttribute('aria-label', '@所有人 · 未读 5');
      await expect(room).toContainText('#5 · 所有人请查看更新');
      await room.click();
      await expect(control(page, 'message-5')).toHaveAttribute('aria-current', 'true');
      await expect(badge).toHaveText('3');
      await button(page, '最新消息').click();
      await expect(badge).toHaveCount(0);
      await page.getByTestId('nav-chats').click();
      await expect(room).toContainText('下一条不含提及');
      await room.click();
      await button(page, '取消关注').click();
      await page.getByTestId('nav-chats').click();
      await expect(page.getByText('还没有关注群聊')).toBeVisible();
      await expect(room).toHaveCount(0);
    });
  });
});
