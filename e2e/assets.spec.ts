import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  decodeFunctionData,
  encodeFunctionData,
  erc20Abi,
  formatEther,
  formatUnits,
  getAddress,
  http,
  keccak256,
  maxUint256,
  parseEventLogs,
  toHex,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
} from 'viem';
import manifest from '../networks/dev/manifest.json' with { type: 'json' };
import snapshotAccounts from '../networks/dev/airdrop.json' with { type: 'json' };
import scenario from '../networks/dev/scenarios.json' with { type: 'json' };
import { recordedFetch, test, expect } from './evidence';
import { endpoint } from './endpoint';
import { expectedNumber } from './numbers';

const client = createPublicClient({
  cacheTime: 0,
  transport: http(endpoint.href, { fetchFn: recordedFetch, retryCount: 0 }),
});
const role = (name: string) => scenario.roles.find((item) => item.id === name)!;
const member = getAddress(role('member').address);
// Payment recipients must be distinct even though all six identities share a signer.
const provider = getAddress(snapshotAccounts.entries[1].account);
const recipient = getAddress(snapshotAccounts.entries[2].account);
type Contract = keyof typeof manifest.contracts;
const addr = (contract: Contract) => getAddress(manifest.contracts[contract].address);
const abi = (contract: Contract) =>
  JSON.parse(
    readFileSync(new URL('../networks/abis/' + contract + '.json', import.meta.url), 'utf8'),
  ) as Abi;
const token = addr('LOVE20Token');
const wrapped = addr('WETH9');
const batch = addr('BatchTransfer');
const pair = addr('UniswapV2Pair');
const unit = 10n ** 18n;
const compactToken = (amount: bigint) => expectedNumber(amount) + ' TestLOVE20';
const read = <T = bigint>(
  contract: Contract,
  functionName: string,
  args: unknown[] = [],
  blockNumber?: bigint,
) =>
  client.readContract({
    address: addr(contract),
    abi: abi(contract),
    functionName,
    args,
    blockNumber,
  }) as Promise<T>;
const balance = (asset: Address, who: Address, blockNumber?: bigint) =>
  asset === zeroAddress
    ? client.getBalance({ address: who, blockNumber })
    : client.readContract({
        address: asset,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [who],
        blockNumber,
      });
const approved = (asset = token, spender = batch) =>
  client.readContract({
    address: asset,
    abi: erc20Abi,
    functionName: 'allowance',
    args: [member, spender],
  });
function rpc<T>(method: string, ...params: unknown[]) {
  return client.request<{ Parameters: unknown[]; ReturnType: T }>(
    { method, params },
    { retryCount: 0 },
  );
}
async function evidence(label: string, data: unknown) {
  await test.info().attach(label + '.json', {
    contentType: 'application/json',
    body: JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? String(v) : v)),
  });
}
async function choose(page: Page, id: string) {
  await page.getByTestId('identity-switch').click();
  await page.getByTestId('identity-' + id).click();
  await expect(page.getByTestId('identity-switch')).toContainText('#' + role(id).memberId);
}
async function width(page: Page) {
  expect(await page.locator('html').evaluate((el) => el.scrollWidth)).toBe(320);
}
async function isolated(page: Page, path: string, run: () => Promise<void>) {
  const [interval, auto] = await Promise.all([
    rpc<number | null>('anvil_getIntervalMining'),
    rpc<boolean>('anvil_getAutomine'),
  ]);
  expect(await rpc('txpool_status')).toMatchObject({ pending: '0x0', queued: '0x0' });
  const snapshot = await rpc<Hex>('evm_snapshot');
  try {
    await rpc('anvil_setIntervalMining', 0);
    await rpc('anvil_setAutomine', true);
    await page.setViewportSize({ width: 320, height: 730 });
    await page.route('**/*', async (route) => {
      const request = route.request();
      const target = new URL(request.url());
      if (
        target.port === '8545' ||
        (request.method() === 'POST' && target.origin !== endpoint.origin)
      )
        return route.abort();
      await route.continue();
    });
    await page.goto('/#/' + path, { waitUntil: 'domcontentloaded' });
    await choose(page, 'member');
    await run();
    await width(page);
    expect(await rpc('txpool_status')).toMatchObject({ pending: '0x0', queued: '0x0' });
  } finally {
    await page.goto('about:blank').catch(() => undefined);
    try {
      await rpc('anvil_setAutomine', false);
      expect(await rpc('evm_revert', snapshot)).toBe(true);
      expect(await rpc('txpool_status')).toMatchObject({ pending: '0x0', queued: '0x0' });
    } finally {
      if (interval) await rpc('anvil_setIntervalMining', interval);
      else await rpc('anvil_setAutomine', auto);
    }
  }
}

async function reject(
  functionName: string,
  args: unknown[],
  errorName: string,
  errorArgs: unknown[] = [],
  contract: Contract = 'BatchTransfer',
  account = member,
) {
  const result = await client
    .simulateContract({
      account,
      address: addr(contract),
      abi: abi(contract),
      functionName,
      args,
    })
    .catch((error: unknown) => error);
  if (!(result instanceof BaseError)) throw Error('Expected simulation rejection');
  const revert = result.walk(
    (error) => error instanceof ContractFunctionRevertedError,
  ) as ContractFunctionRevertedError;
  expect(revert.data?.errorName).toBe(errorName);
  expect(revert.data?.args ?? []).toEqual(errorArgs);
  await evidence(errorName, {
    contract,
    account,
    functionName,
    args,
    block: await client.getBlockNumber(),
    error: revert.data,
  });
}

// Only setup or an independent concurrent wallet uses this helper. Transfers under test go through the page.
async function fixture(
  from: Address,
  contract: Contract,
  functionName: string,
  args: unknown[],
  value = 0n,
) {
  const to = addr(contract);
  const data = encodeFunctionData({ abi: abi(contract), functionName, args });
  const gas = await client.estimateGas({ account: from, to, data, value });
  const hash = await rpc<Hex>('eth_sendTransaction', {
    from,
    to,
    data,
    value: toHex(value),
    gas: toHex((gas * 12n) / 10n),
  });
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 12000 });
  expect(receipt.status).toBe('success');
  const logs = parseEventLogs({ abi: abi(contract), logs: receipt.logs });
  await evidence('setup-' + functionName, { receipt, logs });
  return logs;
}

function controls(page: Page) {
  const ui = (key: string) => page.getByTestId('transfer-' + key);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const asset = page.getByTestId('asset-token');
  async function submit(
    coin: Address,
    targets: Address[],
    amounts: bigint[],
    gas?: bigint,
    drift = 0n,
  ) {
    const total = amounts.reduce((sum, amount) => sum + amount, 0n);
    const wallets = [...new Set([member, ...targets])];
    const native = coin === zeroAddress;
    async function balancesAt(blockNumber: bigint) {
      const balances = await Promise.all(
        wallets.map((address) => balance(coin, address, blockNumber)),
      );
      if (native) {
        const batchBalances = await read<bigint[]>(
          'BatchTransfer',
          'nativeBalances',
          [wallets],
          blockNumber,
        );
        expect(batchBalances).toEqual(balances);
      }
      return balances;
    }
    const beforeBlock = await client.getBlockNumber();
    const before = await balancesAt(beforeBlock);
    const to = gas ? batch : native ? targets[0] : coin;
    await expect(ui('submit')).toBeVisible();
    await width(page);
    await ui('submit').click();
    const card = ui('receipt');
    await expect(card).toHaveAttribute('role', drift ? 'alert' : 'status');
    const hash = (await card.getAttribute('data-hash')) as Hex;
    const [receipt, tx] = await Promise.all([
      client.getTransactionReceipt({ hash }),
      client.getTransaction({ hash }),
    ]);
    expect(receipt.status).toBe('success');
    expect(getAddress(tx.from)).toBe(member);
    expect(getAddress(tx.to!)).toBe(to);
    expect(tx.value).toBe(native ? total : 0n);
    if (gas) {
      const payload = decodeFunctionData({ abi: abi('BatchTransfer'), data: tx.input });
      expect(payload.functionName).toBe(native ? 'batchTransferNative' : 'batchTransferERC20');
      expect(payload.args).toEqual(
        native ? [targets, amounts, gas] : [coin, targets, amounts, gas],
      );
      const events = parseEventLogs({
        abi: abi('BatchTransfer'),
        logs: receipt.logs.filter((log) => getAddress(log.address) === batch),
      });
      expect(
        events.find(
          (e) => e.eventName === (native ? 'NativeBatchTransferred' : 'ERC20BatchTransferred'),
        )?.args,
      ).toEqual({
        ...(native ? {} : { tokenAddress: coin }),
        sender: member,
        totalAmount: total,
        recipientCount: BigInt(targets.length),
      });
    } else if (native) expect(tx.input).toBe('0x');
    else
      expect(decodeFunctionData({ abi: erc20Abi, data: tx.input })).toEqual({
        functionName: 'transfer',
        args: [targets[0], total],
      });
    if (!native) {
      const events = parseEventLogs({
        abi: erc20Abi,
        logs: receipt.logs.filter((log) => getAddress(log.address) === coin),
        eventName: 'Transfer',
      });
      expect(events.map((e) => e.args)).toEqual(
        targets.map((target, i) => ({ from: member, to: target, value: amounts[i] })),
      );
    }
    const after = await balancesAt(receipt.blockNumber);
    const fee = receipt.effectiveGasPrice * receipt.gasUsed;
    for (const [i, address] of wallets.entries()) {
      const credit = amounts.reduce(
        (sum, amount, j) => sum + (targets[j] === address ? amount : 0n),
        0n,
      );
      const delta =
        credit -
        (address === member ? total + (native ? fee : 0n) : 0n) +
        (address === provider ? drift : 0n);
      expect(after[i] - before[i]).toBe(delta);
      const result = ui('result-' + address);
      await expect(result).toContainText('转账前' + formatEther(before[i]));
      await expect(result).toContainText('转账后' + formatEther(after[i]));
      await expect(result).toContainText('净变化' + formatEther(delta));
      await expect(result).toContainText(
        drift && address === provider ? '差额 ' + formatEther(drift) : '余额相符',
      );
    }
    await evidence('balances-' + hash, {
      coin,
      targets,
      amounts,
      gas,
      wallets,
      beforeBlock,
      afterBlock: receipt.blockNumber,
      before,
      after,
      fee,
      drift,
    });
    const symbol = await asset.locator('option:checked').innerText();
    await expect(ui('balance').locator('strong')).toHaveText(
      expectedNumber(after[0]) + ' ' + symbol,
    );
    await width(page);
    return receipt;
  }
  return { ui, button, asset, submit };
}
test('资产 · 六种 NFT 的钱包、治理和链群质押及自有与体验投入', async ({ page }) => {
  await isolated(page, 'assets', async () => {
    const block = await client.getBlockNumber();
    const phase = await read('Phase', 'currentPhase', [], block);
    const joining = await read('GroupActionExecutor', 'currentJoinRound', [], block);
    expect(joining).toBe(phase - 1n);
    await reject(
      'totalVerifierStakeByRoundByVerifierId',
      [token, phase, 6n],
      'RoundNotStarted',
      [phase, joining],
      'GroupActionExecutor',
    );
    const ui = (key: string) => page.getByTestId('asset-' + key);
    for (const identity of scenario.roles) {
      const id = BigInt(identity.memberId);
      const account = getAddress(identity.address);
      await choose(page, identity.id);
      const [stake, activation, verifier, [ids], native, community, parent] = await Promise.all([
        read<bigint[]>('Stake', 'memberStake', [token, id], block),
        read('GroupManager', 'activationStakeByGroupId', [token, id], block),
        read(
          'GroupActionExecutor',
          'totalVerifierStakeByRoundByVerifierId',
          [token, joining, id],
          block,
        ),
        read<[bigint[], bigint]>(
          'GroupJoin',
          'currentActionIdsByMemberId',
          [token, id, 0n, 32n, false],
          block,
        ),
        balance(zeroAddress, account, block),
        balance(token, account, block),
        balance(wrapped, account, block),
      ]);
      await evidence(identity.id, {
        block,
        phase,
        joining,
        id,
        stake,
        activation,
        verifier,
        ids,
        native,
        community,
        parent,
      });
      const balances = [
        [zeroAddress, native],
        [token, community],
        [wrapped, parent],
      ] as const;
      for (const [asset, quantity] of balances) {
        await expect(ui('wallet-' + asset).locator('strong')).toHaveText(expectedNumber(quantity));
      }
      await expect(page.locator('main')).not.toContainText('USDT');
      await expect(ui('liquidity')).toContainText(expectedNumber(stake[0]) + ' 份');
      await expect(ui('liquidity')).toContainText(
        compactToken(stake[4]) + ' + ' + expectedNumber(stake[5]) + ' TestWETH',
      );
      await expect(ui('boost')).toContainText(expectedNumber(stake[1]) + ' 份');
      await expect(ui('activation')).toContainText(compactToken(activation));
      await expect(ui('verifier')).toContainText(compactToken(verifier));
      await expect(ui('liquidity')).toHaveAttribute('href', '#/stake');
      await expect(ui('activation')).toHaveAttribute('href', '#/groups');
      await expect(ui('verifier')).toHaveAttribute('href', '#/verify');
      if (!ids.length) await expect(page.getByText('这个身份还没有参与行动')).toBeVisible();
      for (const action of ids) {
        const key = [token, joining, action, id];
        const [info, sum] = await Promise.all([
          read<{ ownAmount: bigint; providerAmount: bigint }>('GroupJoin', 'joinInfo', key, block),
          read('GroupJoin', 'joinedAmountByMemberId', key, block),
        ]);
        expect(info.ownAmount + info.providerAmount).toBe(sum);
        await expect(ui('action-' + action)).toContainText(
          '自有资金' + compactToken(info.ownAmount),
        );
        await expect(ui('action-' + action)).toContainText(
          '已用体验代币' + compactToken(info.providerAmount),
        );
        await expect(ui('action-' + action)).toHaveAttribute('href', '#/actions?id=' + action);
      }
      await width(page);
      await page.getByRole('button', { name: '完整数值', exact: true }).click();
      for (const [asset, quantity] of balances) {
        const text = await ui('wallet-' + asset)
          .locator('strong')
          .innerText();
        expect(text.replaceAll(',', '')).toBe(formatEther(quantity));
      }
      const shares = await ui('liquidity').locator('strong').innerText();
      expect(shares.replaceAll(',', '')).toBe(formatEther(stake[0]) + ' 份');
      await width(page);
      await page.getByRole('button', { name: '简略', exact: true }).click();
    }
  });
});

test('钱包已持有 NFT 但未选择身份 · 账户资产、转账与交易历史独立可用', async ({ page }) => {
  const data = encodeFunctionData({
    abi: erc20Abi,
    functionName: 'transfer',
    args: [provider, unit],
  });
  await page.addInitScript(
    ({ account, rpc, token, data }) => {
      const ethereum = {
        sent: undefined as Hex | undefined,
        on() {},
        removeListener() {},
        async request({ method, params = [] }: { method: string; params?: unknown[] }) {
          if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [account];
          if (method === 'eth_sendTransaction') {
            const tx = params[0] as { from: string; to: string; data: string; value?: string };
            if (
              ethereum.sent ||
              tx.from !== account ||
              tx.to !== token ||
              tx.data !== data ||
              tx.value
            )
              throw Error('Unexpected transfer');
          } else if (method !== 'eth_chainId' && method !== 'eth_getBlockByNumber')
            throw Error('Unexpected wallet method: ' + method);
          const response = await fetch(rpc, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 10002, method, params }),
          });
          const result = await response.json();
          if (result.error) throw Error(result.error.message);
          if (method === 'eth_sendTransaction') ethereum.sent = result.result;
          return result.result;
        },
      };
      Object.assign(window, { ethereum });
    },
    { account: member, rpc: endpoint.href, token, data },
  );
  await isolated(page, 'assets', async () => {
    const { ui, button, submit } = controls(page);
    const identity = page.getByTestId('identity-switch');
    const main = page.locator('main');
    const id = BigInt(role('member').memberId);
    const block = await client.getBlockNumber();
    const [holder, funds, lp, airdrop, nonce] = await Promise.all([
      read<Address>('MemberNFT', 'ownerOf', [id], block),
      balance(token, member, block),
      balance(pair, member, block),
      read('AirdropDistributor', 'claimedAmount', [token, member], block),
      client.getTransactionCount({ address: member, blockNumber: block }),
    ]);
    expect(holder).toBe(member);
    expect(airdrop).toBeGreaterThan(0n);
    await expect(page.getByTestId('asset-liquidity')).toBeVisible();
    await identity.click();
    await button('连接钱包').click();
    await expect(button('#' + id + ' · ' + role('member').name)).toBeVisible();
    await button('关闭').click();
    await expect(identity).toHaveText('选择 NFT');
    await expect(page.getByTestId('asset-wallet-' + token).locator('strong')).toHaveText(
      expectedNumber(funds),
    );
    await expect(main.getByRole('button', { name: '选择 NFT' })).toBeVisible();
    await expect(main.getByText(/治理质押资产|链群行动质押资产|行动参与/)).toHaveCount(0);
    await page.goto('/#/history');
    await expect(main).toContainText('此钱包在这台设备上还没有交易记录');
    await page.goto('/#/approval');
    await expect(main.getByRole('switch')).toBeEnabled();
    await expect(main.getByTitle(member)).toBeVisible();
    await page.goto('/#/swap');
    await expect(page.getByTestId('dex-balance-pay')).toContainText(expectedNumber(funds));
    await page.getByTestId('dex-pay').fill('1');
    await expect(page.getByTestId('dex-review')).toHaveText('兑换');
    await expect(page.getByTestId('dex-review')).toBeEnabled();
    await page.goto('/#/pools');
    await expect(page.getByTestId('dex-position')).toContainText(expectedNumber(lp) + ' LP');
    await page.goto('/#/airdrop');
    await expect(page.getByTestId('airdrop-received')).toHaveText(compactToken(airdrop));
    await page.goto('/#/maintain');
    await page.getByTestId('maintain-Phase-sync').click();
    await expect(page.getByTestId('maintain-send')).toHaveText('发起交易');
    await expect(page.getByTestId('maintain-send')).toBeEnabled();
    await page.goto('/#/launch');
    await expect(main).toContainText('社区已发放次数');
    await expect(main.getByText(/可发射次数|待折算的治理激励/)).toHaveCount(0);
    await expect(page.getByTestId('launch-symbol')).toHaveCount(0);
    await expect(main.getByRole('button', { name: '选择 NFT' })).toBeVisible();
    await page.goto('/#/transfer');
    await ui('to').fill(provider);
    await ui('amount').fill('1');
    await ui('review').click();
    const receipt = await submit(token, [provider], [unit]);
    expect(
      await page.evaluate(() => (window.ethereum as typeof window.ethereum & { sent?: Hex }).sent),
    ).toBe(receipt.transactionHash);
    expect(await client.getTransactionCount({ address: member })).toBe(nonce + 1);
    expect(await balance(token, member, receipt.blockNumber)).toBe(funds - unit);
    await page.goto('/#/history');
    await expect(identity).toHaveText('选择 NFT');
    await expect(main.locator('.tx-item')).toHaveCount(1);
    await expect(main.getByTitle(receipt.transactionHash)).toBeVisible();
    await main.getByRole('button', { name: /LOVE20Token.*已确认/ }).click();
    await expect(main.getByText('transfer', { exact: true })).toBeVisible();
    await main.getByText('LOVE20Token.Transfer').click();
    await expect(main.locator('pre')).toContainText(member);
    await expect(main.locator('pre')).toContainText(provider);
    await expect(main.locator('pre')).toContainText(String(unit));
    await identity.click();
    await expect(page.getByTestId('identity-mint')).toBeVisible();
    const native = await balance(zeroAddress, member, receipt.blockNumber);
    await expect(page.getByTestId('identity-balance')).toHaveText(expectedNumber(native) + ' ETH');
    await button('#' + id + ' · ' + role('member').name).click();
    await expect(main.getByTitle(receipt.transactionHash)).toBeVisible();
    await page.goto('/#/launch');
    const count = await read('Launch', 'remainingLaunchCount', [token, id]);
    await expect(page.getByTestId('launch-count')).toHaveText(String(count));
  });
});

test('按 NFT 和名称单笔转账 · 变更持有人后退回重查，确认地址、回执和草稿', async ({ page }) => {
  await isolated(page, 'assets', async () => {
    await fixture(member, 'MemberNFT', 'transferFrom', [member, provider, 3n]);
    await page.getByRole('link', { name: '转账', exact: true }).click();
    const { ui, asset, submit, button } = controls(page);
    await expect(asset.locator('option')).toHaveCount(4);
    await ui('to').fill(provider);
    await ui('amount').fill('2');
    await button('按 NFT').click();
    await ui('to').fill('#2');
    await expect(ui('recipient')).toContainText('当前钱包');
    await ui('to').fill('999999');
    await expect(ui('recipient')).toHaveCount(0);
    await reject('ownerOf', [999999n], 'ERC721NonexistentToken', [999999n], 'MemberNFT');
    await expect(page.getByRole('alert')).toContainText('未找到该成员');
    await ui('to').fill('3');
    await expect(ui('recipient')).toContainText(provider);
    await ui('to').clear();
    await expect(ui('recipient')).toHaveCount(0);
    await page.getByLabel('查找成员').selectOption('name');
    await ui('to').fill(role('provider').name);
    await expect(ui('recipient')).toContainText(role('provider').name + ' #3');
    await ui('amount').fill('1.0000000000000000001');
    await expect(ui('review')).toBeDisabled();
    await ui('amount').fill('1.25');
    await asset.selectOption(wrapped);
    await expect(ui('to')).toHaveValue('');
    await asset.selectOption(token);
    await expect(ui('amount')).toHaveValue('1.25');
    await ui('review').click();
    await expect(ui('recipient')).toContainText(provider);
    await button('取消').click();
    await expect(ui('amount')).toHaveValue('1.25');
    await ui('review').click();
    const before = await balance(token, member);
    expect(await read('MemberNFT', 'ownerOf', [3n])).toBe(provider);
    const events = await fixture(provider, 'MemberNFT', 'transferFrom', [provider, recipient, 3n]);
    expect(events.find((e) => e.eventName === 'Transfer')?.args).toMatchObject({
      from: provider,
      to: recipient,
      tokenId: 3n,
    });
    expect(await read('MemberNFT', 'ownerOf', [3n])).toBe(recipient);
    await ui('submit').click();
    await expect(page.getByText(/NFT 持有人已变更/)).toBeVisible();
    await expect(ui('recipient')).toContainText(recipient);
    await expect(ui('amount')).toHaveValue('1.25');
    expect(await balance(token, member)).toBe(before);
    await ui('review').click();
    await expect(ui('recipient')).toContainText(recipient);
    await submit(token, [recipient], [(unit * 5n) / 4n]);
    await expect(ui('receipt')).toContainText(role('provider').name + ' #3');
    await expect(ui('receipt')).toContainText(recipient);
    await button('按地址').click();
    await expect(ui('to')).toHaveValue(provider);
    await expect(ui('amount')).toHaveValue('2');
    await ui('review').click();
    await submit(token, [provider], [2n * unit]);
  });
});

test('批量 NFT 转账 · 按需授权、重复地址、自转净额以及单笔 Gas', async ({ page }) => {
  await isolated(page, 'transfer', async () => {
    await fixture(member, 'MemberNFT', 'transferFrom', [member, provider, 3n]);
    const { ui, button, submit } = controls(page);
    expect(await approved()).toBe(0n);
    const block = await client.getBlockNumber();
    const recipients = [provider, member, provider];
    const amounts = [unit, 2n * unit, unit / 2n];
    const gas = 120000n;
    await reject(
      'batchTransferERC20',
      [token, recipients, amounts, gas],
      'ERC20InsufficientAllowance',
      [token, member, batch, (7n * unit) / 2n, 0n],
    );
    await button('批量转账').click();
    await ui('rows').fill(provider + ' 4');
    await button('按 NFT 编号').click();
    await ui('rows').fill('3 1\n0 2\n4 -1');
    await expect(ui('review')).toBeDisabled();
    await expect(page.getByText(/第 2, 3 行/)).toBeVisible();
    await ui('rows').fill('3 ' + formatEther(1n));
    await expect(ui('total').locator('strong')).toHaveText(compactToken(1n));
    await expect(page.locator('.asset-rows')).toContainText(compactToken(1n));
    await ui('total').getByRole('button').click();
    const full = page.getByRole('dialog', { name: '完整数值' });
    await expect(full.getByText(formatEther(1n), { exact: true })).toBeVisible();
    await full.getByRole('button', { name: '关闭' }).click();
    await ui('review').click();
    await expect(page.locator('.asset-rows')).toContainText(formatEther(1n) + ' TestLOVE20');
    await button('取消').click();
    await ui('rows').fill('3 1\n2,2\n#3，0.5');
    await expect(page.getByText(/第 1, 3 行.*重复收款地址/)).toBeVisible();
    await expect(ui('total')).toContainText('3 笔合计3.5 TestLOVE20');
    const before = await balance(token, provider);
    await expect(page.locator('.asset-rows')).toContainText('转账前' + compactToken(before));
    await expect(ui('gas')).not.toBeVisible();
    await page.getByText('高级设置').click();
    await expect(ui('gas')).toHaveValue('100000');
    await ui('gas').fill('0');
    await expect(ui('review')).toBeDisabled();
    await ui('gas').fill(String(gas));
    await ui('review').click();
    await expect(page.getByText(/按本次数量授权/)).toBeVisible();
    await expect(ui('recipient')).toHaveCount(3);
    const receipt = await submit(token, recipients, amounts, gas);
    expect(await approved()).toBe(0n);
    const events = await client.getContractEvents({
      address: token,
      abi: erc20Abi,
      eventName: 'Approval',
      fromBlock: block + 1n,
      toBlock: receipt.blockNumber,
    });
    expect(events.map((e) => e.args)).toContainEqual({
      owner: member,
      spender: batch,
      value: (7n * unit) / 2n,
    });
    await expect(ui('receipt').locator('[data-testid^="transfer-result-"]')).toHaveCount(2);
    await button('按地址').click();
    await expect(ui('rows')).toHaveValue(provider + ' 4');
  });
});
test('原生币单笔与批量按地址 · 调用参数、交易费、余额与重复项', async ({ page }) => {
  await isolated(page, 'transfer', async () => {
    const { ui, asset, button, submit } = controls(page);
    await asset.selectOption(zeroAddress);
    await ui('to').fill(recipient);
    await ui('amount').fill('0.25');
    await ui('review').click();
    await submit(zeroAddress, [recipient], [unit / 4n]);
    await button('批量转账').click();
    await reject('batchTransferNative', [[provider], [unit], 0n], 'ZeroGasLimit');
    await reject('batchTransferNative', [[provider], [unit], 100000n], 'NativeValueMismatch', [
      unit,
      0n,
    ]);
    const available = await balance(zeroAddress, member);
    await ui('rows').fill(provider + ' ' + formatEther(available + 1n));
    await expect(page.getByText('钱包余额不足。')).toBeVisible();
    await expect(ui('review')).toBeDisabled();
    await ui('rows').fill(
      [provider + ' 0.1', member + ',0.2', provider.toLowerCase() + ' 0.3'].join('\n'),
    );
    await expect(ui('total')).toContainText('3 笔合计0.6 ETH');
    await expect(page.getByText(/第 1, 3 行.*重复收款地址/)).toBeVisible();
    await ui('review').click();
    await submit(
      zeroAddress,
      [provider, member, provider],
      [unit / 10n, unit / 5n, (unit * 3n) / 10n],
      100000n,
    );
  });
});

test('钱包授权开关 · 最大授权、关闭保留、按合约清零', async ({ page }) => {
  await isolated(page, 'approval', async () => {
    const { ui, button, submit, asset } = controls(page);
    const toggle = page.getByRole('switch', { name: '无限额度授权' });
    await reject(
      'approve',
      [zeroAddress, unit],
      'ERC20InvalidSpender',
      [zeroAddress],
      'LOVE20Token',
    );
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    const dialog = page.getByRole('dialog', { name: '无限额度授权' });
    await expect(dialog).toContainText('以后收到');
    await dialog.getByRole('button', { name: '保留按需授权' }).click();
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await dialog.getByRole('button', { name: '确认开启无限额度授权' }).click();
    await expect(toggle).toBeChecked();
    await choose(page, 'owner');
    await expect(toggle).toBeChecked();
    await choose(page, 'member');
    await expect(toggle).toBeChecked();
    await page.goto('/#/transfer');
    await button('批量转账').click();
    await ui('rows').fill(recipient + ' 0.125');
    await ui('review').click();
    const preview = page.getByTestId('approval-preview');
    await expect(preview).toContainText('无限额度授权');
    await expect(preview).toContainText('0.125 TestLOVE20');
    await expect(preview).toContainText(batch);
    await expect(preview).toContainText(token);
    await expect(preview).toContainText('直至撤销授权');
    const receipt = await submit(token, [recipient], [unit / 8n], 100000n);
    const approvals = await client.getContractEvents({
      address: token,
      abi: erc20Abi,
      eventName: 'Approval',
      fromBlock: receipt.blockNumber - 1n,
      toBlock: receipt.blockNumber,
    });
    expect(approvals.map((e) => e.args)).toContainEqual({
      owner: member,
      spender: batch,
      value: maxUint256,
    });
    expect(await approved()).toBe(maxUint256);
    await page.goto('/#/approval');
    await expect(toggle).toBeChecked();
    await toggle.click();
    expect(await approved()).toBe(maxUint256);
    const item = page.getByTestId('approval-BatchTransfer');
    await expect(item).toContainText('无限额度授权');
    await asset.selectOption(wrapped);
    await expect(item).toHaveCount(0);
    await asset.selectOption(token);
    const otherBefore = await approved(token, addr('GroupJoin'));
    await item.getByRole('button', { name: '撤销授权' }).click();
    const proof = page.getByTestId('approval-receipt');
    await expect(proof).toContainText('授权已清零');
    const revoke = await client.getTransactionReceipt({
      hash: (await proof.getAttribute('data-hash')) as Hex,
    });
    const cleared = parseEventLogs({ abi: erc20Abi, eventName: 'Approval', logs: revoke.logs });
    expect(getAddress(revoke.to!)).toBe(token);
    expect(cleared.map((e) => e.args)).toEqual([{ owner: member, spender: batch, value: 0n }]);
    expect(await approved()).toBe(0n);
    expect(await approved(token, addr('GroupJoin'))).toBe(otherBefore);
    await expect(item).toHaveCount(0);
    await expect(toggle).not.toBeChecked();
  });
});

test('钱包 LP 双币折算 · 真实组池后转出 LP 和封装币', async ({ page }) => {
  await isolated(page, 'assets', async () => {
    const router = addr('UniswapV2Router02');
    expect(await read('UniswapV2Factory', 'getPair', [token, wrapped])).toBe(pair);
    const first = await read<Address>('UniswapV2Pair', 'token0');
    const [r0, r1] = await read<bigint[]>('UniswapV2Pair', 'getReserves');
    const [reserve, base] = first === token ? [r0, r1] : [r1, r0];
    const desired = (unit * reserve) / base;
    const supply = await read('UniswapV2Pair', 'totalSupply');
    const before = await balance(pair, member);
    await reject(
      'batchTransferERC20',
      [pair, [recipient], [before + 1n], 100000n],
      'ERC20InsufficientBalance',
      [pair, member, before + 1n, before],
    );
    await fixture(member, 'LOVE20Token', 'approve', [router, desired]);
    expect(await approved(token, router)).toBe(desired);
    await page.goto('/#/approval');
    await expect(page.getByTestId('approval-UniswapV2Router02')).toContainText(
      compactToken(desired),
    );
    const { timestamp } = await client.getBlock();
    await fixture(
      member,
      'UniswapV2Router02',
      'addLiquidityETH',
      [token, desired, desired, unit, member, timestamp + 1200n],
      unit,
    );
    const minted = await balance(pair, member);
    expect(minted - before).toBe((unit * supply) / base);
    await page.goto('/#/assets');
    const pool = page.getByTestId('asset-pool-' + pair);
    async function checkPool(expected: bigint) {
      const block = await client.getBlockNumber();
      const [x, y] = await read<bigint[]>('UniswapV2Pair', 'getReserves', [], block);
      const [a, b] = first === token ? [x, y] : [y, x];
      const issued = await read('UniswapV2Pair', 'totalSupply', [], block);
      const owned = await balance(pair, member, block);
      expect(owned).toBe(expected);
      const hundredths = (owned * 10000n) / issued;
      const share = owned && !hundredths ? '<0.01%' : formatUnits(hundredths, 2) + '%';
      await expect(pool.locator('strong')).toHaveText(expectedNumber(owned));
      await expect(pool).toContainText('占全池 ' + share);
      await expect(pool).toContainText(
        compactToken((owned * a) / issued) +
          ' + ' +
          expectedNumber((owned * b) / issued) +
          ' TestWETH',
      );
      await expect(pool).toHaveAttribute('href', '#/pools?lp=' + pair);
      await evidence('LP-' + block, { block, x, y, issued, owned, share });
    }
    await checkPool(minted);
    const { ui, asset, submit } = controls(page);
    await page.getByRole('link', { name: '转账', exact: true }).click();
    await asset.selectOption(pair);
    await ui('to').fill(provider);
    await ui('amount').fill('1');
    await ui('review').click();
    await submit(pair, [provider], [unit]);
    await page.goto('/#/assets');
    await checkPool(minted - unit);
    const deposit = await fixture(member, 'WETH9', 'deposit', [], unit);
    expect(deposit.find((e) => e.eventName === 'Deposit')?.args).toMatchObject({
      dst: member,
      wad: unit,
    });
    await page.goto('/#/transfer');
    await asset.selectOption(wrapped);
    await ui('to').fill(provider);
    await ui('amount').fill('0.01');
    await ui('review').click();
    await submit(wrapped, [provider], [unit / 100n]);
  });
});
test('同时到账 · 批量转账按钱包列出真实差额', async ({ page }) => {
  await isolated(page, 'transfer', async () => {
    const { ui, button, submit } = controls(page);
    await reject(
      'batchTransferERC20',
      [token, [provider, recipient], [unit], 100000n],
      'ArrayLengthMismatch',
      [2n, 1n],
    );
    await button('批量转账').click();
    await ui('rows').fill(provider + ' 2\n' + recipient + ' 3');
    await ui('review').click();
    await page.route(endpoint.href, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const payload = route.request().postDataJSON();
      const requests = Array.isArray(payload) ? payload : [payload];
      // Let a third wallet send a real transfer after the browser's checks and before inclusion.
      if (
        requests.some(
          (call) =>
            call.method === 'eth_sendTransaction' && getAddress(call.params[0].to) === batch,
        )
      ) {
        const third = getAddress(snapshotAccounts.entries[3].account);
        const transfer = await fixture(third, 'LOVE20Token', 'transfer', [provider, unit]);
        expect(transfer.find((e) => e.eventName === 'Transfer')?.args).toEqual({
          from: third,
          to: provider,
          value: unit,
        });
      }
      return route.fallback();
    });
    await submit(token, [provider, recipient], [2n * unit, 3n * unit], 100000n, unit);
    await expect(ui('result-' + provider).getByRole('alert')).toHaveText('差额 1 TestLOVE20');
    await expect(ui('result-' + recipient)).toContainText('余额相符');
  });
});

test('钱包在授权后拒签 · 保留草稿和授权，重试只发送转账', async ({ page }) => {
  type WalletCall = { method: string; params: unknown[]; code?: number; result?: Hex };
  const walletCalls = () =>
    page.evaluate(
      () => (window.ethereum as typeof window.ethereum & { calls: WalletCall[] }).calls,
    );
  const approve = encodeFunctionData({
    abi: erc20Abi,
    functionName: 'approve',
    args: [batch, unit],
  });
  const transfer = encodeFunctionData({
    abi: abi('BatchTransfer'),
    functionName: 'batchTransferERC20',
    args: [token, [provider], [unit], 100000n],
  });
  await page.addInitScript(
    ({ account, rpc, approve, token, transfer, batch, multicall }) => {
      const calls: WalletCall[] = [];
      let declineNext = true;
      const ethereum = {
        calls,
        on() {},
        removeListener() {},
        async request({ method, params = [] }: { method: string; params?: unknown[] }) {
          if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [account];
          const entry: WalletCall = { method, params };
          if (method !== 'eth_chainId') calls.push(entry);
          const request = params[0] as { to?: string; data?: string };
          if (method === 'eth_getBlockByNumber') {
            entry.code = -32002;
            throw Object.assign(Error('Resource unavailable'), { code: entry.code });
          }
          if (method === 'eth_call') {
            if (request.to?.toLowerCase() !== multicall.toLowerCase() || params[1] !== 'pending')
              throw Error('Unexpected wallet verification');
          } else if (method === 'eth_sendTransaction') {
            if (request.to?.toLowerCase() === batch.toLowerCase()) {
              if (request.data !== transfer) throw Error('Unexpected transfer');
              if (declineNext) {
                declineNext = false;
                entry.code = 4001;
                throw Object.assign(Error('User rejected request'), { code: entry.code });
              }
            } else if (
              request.data !== approve ||
              request.to?.toLowerCase() !== token.toLowerCase()
            )
              throw Error('Unexpected approval');
          } else if (method !== 'eth_chainId') throw Error('Unexpected provider method');
          const response = await fetch(rpc, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 10001, method, params }),
          });
          const result = await response.json();
          if (result.error) throw Error(result.error.message);
          entry.result = result.result;
          return result.result;
        },
      };
      Object.assign(window, { ethereum });
    },
    {
      account: member,
      rpc: endpoint.href,
      approve,
      token,
      transfer,
      batch,
      multicall: addr('Multicall3'),
    },
  );
  await isolated(page, 'transfer', async () => {
    const { ui, button, submit } = controls(page);
    await page.getByTestId('identity-switch').click();
    await button('连接钱包').click();
    await button('#2 · ' + role('member').name).click();
    await expect(page.getByTestId('identity-switch')).toContainText(role('member').name);
    expect(await walletCalls()).toEqual([]);
    const before = await balance(token, member);
    const nonce = await client.getTransactionCount({ address: member });
    await reject(
      'batchTransferERC20',
      [token, [provider], [unit], 100000n],
      'ERC20InsufficientAllowance',
      [token, member, batch, unit, 0n],
    );
    await button('批量转账').click();
    await ui('rows').fill(provider + ' 1');
    await ui('review').click();
    const beforeApproval = await client.getBlock();
    await ui('submit').click();
    await expect(page.getByText(/钱包已取消签名/)).toBeVisible();
    await expect(ui('approval')).toContainText('授权交易已确认');
    await expect(ui('rows')).toHaveValue(provider + ' 1');
    expect(await approved()).toBe(unit);
    expect(await balance(token, member)).toBe(before);
    expect(await client.getTransactionCount({ address: member })).toBe(nonce + 1);
    const afterApproval = await client.getBlock();
    const declined = (await walletCalls()).find((call) => call.code === 4001)!.params[0] as {
      data: Hex;
    };
    await evidence('declined', { declined, nonce, before, approved: await approved() });
    expect(decodeFunctionData({ abi: abi('BatchTransfer'), data: declined.data })).toEqual({
      functionName: 'batchTransferERC20',
      args: [token, [provider], [unit], 100000n],
    });
    await ui('review').click();
    await expect(page.getByTestId('approval-preview')).toContainText('沿用已有额度');
    const receipt = await submit(token, [provider], [unit], 100000n);
    expect(await approved()).toBe(0n);
    expect(await client.getTransactionCount({ address: member })).toBe(nonce + 2);
    const calls = await walletCalls();
    await evidence('wallet-block-fallback', calls);
    const signatures = calls.filter((call) => call.method === 'eth_sendTransaction');
    expect(signatures).toHaveLength(3);
    expect(signatures[1].code).toBe(4001);
    expect(signatures[2].params).toEqual(signatures[1].params);
    const approval = await client.getTransactionReceipt({ hash: signatures[0].result! });
    expect(approval.status).toBe('success');
    expect(approval.blockHash).toBe(afterApproval.hash);
    expect(
      parseEventLogs({ abi: erc20Abi, logs: approval.logs, eventName: 'Approval' }),
    ).toMatchObject([{ args: { owner: member, spender: batch, value: unit } }]);
    expect(signatures[2].result).toBe(receipt.transactionHash);
    let start = 0;
    for (const [i, head] of [beforeApproval, afterApproval, afterApproval].entries()) {
      const end = calls.indexOf(signatures[i]);
      const reads = calls.slice(start, end);
      expect(reads[0]).toMatchObject({
        method: 'eth_getBlockByNumber',
        params: [toHex(head.number), false],
        code: -32002,
      });
      expect(reads.filter((call) => call.method === 'eth_call')).toHaveLength(1);
      expect(reads.at(-1)).toMatchObject({
        method: 'eth_call',
        params: [
          {
            data: encodeFunctionData({
              abi: abi('Multicall3'),
              functionName: 'getBlockHash',
              args: [head.number],
            }),
          },
          'pending',
        ],
        result: head.hash,
      });
      start = end + 1;
    }
  });
});

test('治理质押 · 解锁阶段的前一块与首块，五种主题和中英文资产入口', async ({ page }) => {
  await isolated(page, 'assets', async () => {
    await choose(page, 'owner');
    const stake = await read<bigint[]>('Stake', 'memberStake', [token, 1n]);
    const phase = await read('Phase', 'currentPhase');
    const until = phase + stake[2] + 1n;
    const logs = await fixture(member, 'Stake', 'unstake', [token, 1n]);
    expect(logs.find((e) => e.eventName === 'Unstaked')?.args).toMatchObject({
      tokenAddress: token,
      memberId: 1n,
      round: phase,
      promisedWaitingPhases: stake[2],
      liquidityShares: stake[0],
      govPowerRemoved: stake[0] * stake[2],
    });
    const [start] = await read<bigint[]>('Phase', 'phaseInfo', [until]);
    await rpc('anvil_mine', toHex(start - 1n - (await client.getBlockNumber())));
    expect(await read('Stake', 'canWithdraw', [token, 1n])).toBe(false);
    await reject(
      'withdraw',
      [token, 1n, maxUint256],
      'UnlockRoundNotReached',
      [until - 1n, until - 1n],
      'Stake',
      member,
    );
    await expect(page.getByText('解锁中 · 第 ' + until + ' 阶段可取回')).toBeVisible();
    await expect(page.getByTestId('asset-liquidity')).toContainText(
      expectedNumber(stake[0]) + ' 份',
    );
    await rpc('anvil_mine', '0x1');
    expect(await read('Stake', 'canWithdraw', [token, 1n])).toBe(true);
    await expect(page.getByText('可取回', { exact: true })).toBeVisible();
    for (const [i, theme] of ['dark', 'sun', 'sea', 'jade', 'iris'].entries()) {
      const en = i % 2 === 0;
      await page.goto('/#/appearance');
      await page.getByTestId(en ? 'language-en' : 'language-zh').click();
      await page.getByTestId('theme-' + theme).click();
      await expect(page.locator('html')).toHaveAttribute('data-skin', theme);
      await page.goto('/#/assets');
      await expect(page.getByTestId('asset-liquidity')).toContainText(
        en ? 'Liquidity stake' : '流动性质押',
      );
      await width(page);
      await page.getByRole('link', { name: en ? 'Send' : '转账', exact: true }).click();
      await page.getByRole('button', { name: en ? 'By NFT' : '按 NFT', exact: true }).click();
      await page.getByTestId('transfer-to').fill('3');
      await expect(page.getByTestId('transfer-recipient')).toContainText(member);
      await width(page);
      await page.goto('/#/approval');
      await expect(page.getByRole('switch')).toHaveText(en ? 'Unlimited approval' : '无限额度授权');
      await width(page);
    }
  });
});

test('跨阶段批量转账 · 每笔调用 Gas 不足时保留授权与输入，再次提交', async ({ page }) => {
  await isolated(page, 'transfer', async () => {
    const { ui, button, submit } = controls(page);
    const phase = await read('Phase', 'currentPhase');
    const [next] = await read<bigint[]>('Phase', 'phaseInfo', [phase + 1n]);
    const blocks = next - 1n - (await client.getBlockNumber());
    if (blocks > 0n) await rpc('anvil_mine', toHex(blocks));
    const before = await balance(token, member);
    const nonce = await client.getTransactionCount({ address: member });
    await button('批量转账').click();
    await ui('rows').fill(provider + ' 2');
    await page.getByText('高级设置').click();
    await ui('gas').fill('1');
    await ui('review').click();
    await ui('submit').click();
    await expect(page.getByText(/转账调用失败/)).toBeVisible();
    await expect(ui('approval')).toContainText('授权交易已确认');
    await expect(ui('rows')).toHaveValue(provider + ' 2');
    expect(await approved()).toBe(unit * 2n);
    expect(await read('Phase', 'currentPhase')).toBe(phase + 1n);
    expect(await balance(token, member)).toBe(before);
    await reject(
      'batchTransferERC20',
      [token, [provider], [unit * 2n], 1n],
      'ERC20TransferFailed',
      [token, 0n, provider, unit * 2n, keccak256('0x'), 0n],
    );
    await page.getByText('高级设置').click();
    await expect(ui('gas')).toHaveValue('1');
    await ui('gas').fill('100000');
    await ui('review').click();
    await submit(token, [provider], [unit * 2n], 100000n);
    expect(await client.getTransactionCount({ address: member })).toBe(nonce + 2);
    expect(await approved()).toBe(0n);
  });
});
