import { recordedFetch, test, expect } from './evidence';
import type { Page } from '@playwright/test';
import { expectedNumber } from './numbers';
import { endpoint } from './endpoint';
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  getAddress,
  http,
  parseAbi,
  type Hex,
} from 'viem';
import manifest from '../networks/dev/manifest.json' with { type: 'json' };
import scenarios from '../networks/dev/scenarios.json' with { type: 'json' };

const client = createPublicClient({
  cacheTime: 0,
  transport: http(endpoint.href, { fetchFn: recordedFetch, retryCount: 0 }),
});
const account = getAddress(scenarios.roles.find((x) => x.id === 'member')!.address);
const nft = {
  address: getAddress(manifest.contracts.MemberNFT.address),
  abi: parseAbi([
    'function ownerOf(uint256) view returns (address)',
    'function memberId(string) view returns (uint256)',
    'function totalSupply() view returns (uint256)',
    'function totalBurnedForMint() view returns (uint256)',
    'function calculateMintCost(string) view returns (uint256)',
    'function BASE_DIVISOR() view returns (uint256)',
    'function MULTIPLIER() view returns (uint256)',
    'function BYTES_THRESHOLD() view returns (uint256)',
    'function mint(string) returns (uint256,uint256)',
    'error NameAlreadyExists(uint256 existingId)',
    'event MemberMinted(uint256 indexed memberId,address indexed owner,uint256 cost,uint256 totalBurnedForMint,string name,string normalizedName)',
  ]),
};
const token = {
  address: getAddress(manifest.contracts.LOVE20Token.address),
  abi: [...erc20Abi, ...parseAbi(['function MAX_SUPPLY() view returns (uint256)'])],
};
function rpc<T>(method: string, ...params: unknown[]) {
  return client.request<{ Parameters: unknown[]; ReturnType: T }>({ method, params });
}
async function snapshot() {
  const blockNumber = await client.getBlockNumber();
  const [balance, supply, total, burned] = await Promise.all([
    client.readContract({ ...token, functionName: 'balanceOf', args: [account], blockNumber }),
    client.readContract({ ...token, functionName: 'totalSupply', blockNumber }),
    client.readContract({ ...nft, functionName: 'totalSupply', blockNumber }),
    client.readContract({ ...nft, functionName: 'totalBurnedForMint', blockNumber }),
  ]);
  return { blockNumber, balance, supply, total, burned };
}
function display(v: bigint) {
  const [whole, part] = formatUnits(v, 18).split('.');
  return BigInt(whole).toLocaleString('zh-CN') + (part ? '.' + part : '');
}

// Only forward the exact allowance and mint calls quoted for this isolated account.
async function installMintWallet(page: Page, name: string, cost: bigint) {
  const allowance = await client.readContract({
    ...token,
    functionName: 'allowance',
    args: [account, nft.address],
  });
  const approve = (amount: bigint) => ({
    to: token.address,
    data: encodeFunctionData({
      abi: erc20Abi,
      functionName: 'approve',
      args: [nft.address, amount],
    }),
  });
  const calls = [];
  if (allowance < cost) {
    if (allowance) calls.push(approve(0n));
    calls.push(approve(cost));
  }
  calls.push({
    to: nft.address,
    data: encodeFunctionData({ abi: nft.abi, functionName: 'mint', args: [name] }),
  });
  await page.addInitScript(
    ({ account, rpc, calls }) => {
      const ethereum = {
        on() {},
        removeListener() {},
        async request({ method, params = [] }: { method: string; params?: unknown[] }) {
          if (method === 'eth_accounts') return [account];
          if (method === 'eth_sendTransaction') {
            const expected = calls.shift();
            const [tx] = params as [{ from: string; to: string; data: string; value?: string }];
            if (
              !expected ||
              tx.from !== account ||
              tx.to !== expected.to ||
              tx.data !== expected.data ||
              tx.value
            )
              throw Error('Unexpected NFT transaction');
            sessionStorage.setItem('walletMintRemaining', String(calls.length));
          } else if (method !== 'eth_getBlockByNumber' && method !== 'eth_chainId') {
            throw Error('Unexpected wallet method: ' + method);
          }
          const response = await fetch(rpc, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
          });
          const result = await response.json();
          if (result.error) throw Error(result.error.message);
          return result.result;
        },
      };
      Object.assign(window, { ethereum });
    },
    { account, rpc: endpoint.href, calls },
  );
}

test('成员 #2 按字节报价、检查重复名、铸造新身份、切换及回执复核', ({ page }) =>
  mintIdentity(page, false));
test('已持有 NFT 的注入钱包未选身份时铸造并切换，核对持有人与销毁', ({ page }) =>
  mintIdentity(page, true));

async function mintIdentity(page: Page, injected: boolean) {
  const backup = await rpc<Hex>('evm_snapshot');
  const auto = await rpc<boolean>('anvil_getAutomine');
  const interval = await rpc<number | null>('anvil_getIntervalMining');
  try {
    await rpc('anvil_setIntervalMining', 0);
    await rpc('anvil_setAutomine', true);
    const name = '晴日读书社A';
    const before = await snapshot();
    const [max, divisor, multiplier, threshold, cost] = await Promise.all([
      client.readContract({ ...token, functionName: 'MAX_SUPPLY' }),
      client.readContract({ ...nft, functionName: 'BASE_DIVISOR' }),
      client.readContract({ ...nft, functionName: 'MULTIPLIER' }),
      client.readContract({ ...nft, functionName: 'BYTES_THRESHOLD' }),
      client.readContract({ ...nft, functionName: 'calculateMintCost', args: [name] }),
    ]);
    const bytes = BigInt(Buffer.byteLength(name));
    expect(cost).toBe(
      ((max - before.supply) / divisor) *
        (bytes < threshold ? multiplier ** (threshold - bytes) : 1n),
    );
    await page.setViewportSize({ width: 320, height: 720 });
    if (injected) await installMintWallet(page, name, cost);
    await page.goto('/#/apps');
    const button = (key: string) => page.getByTestId(key);
    async function checkFullValue(key: string, amount: bigint) {
      if (expectedNumber(amount) === display(amount)) return;
      await button(key)
        .getByRole('button', { name: /完整数值/ })
        .click();
      const value = page.getByRole('dialog', { name: '完整数值' });
      await expect(value.locator('.full-number b')).toHaveText(formatUnits(amount, 18));
      await value.getByRole('button', { name: '关闭' }).click();
    }
    await button('identity-switch').click();
    if (injected) {
      const sheet = page.getByRole('dialog', { name: '切换身份' });
      await sheet.getByRole('button', { name: '连接钱包', exact: true }).click();
      await expect(sheet.getByRole('button', { name: '#2 · Testdev-member-1' })).toBeVisible();
      await sheet.getByTestId('identity-mint').click();
      await expect(button('identity-switch')).toHaveText('选择 NFT');
    } else {
      await button('identity-member').click();
      await button('edit-apps').click();
      await button('add-governance').click();
      await button('add-nominate').click();
      await expect(button('add-nominate')).toBeDisabled();
      await button('sort-nominate').press('ArrowLeft');
      await button('edit-apps').click();
      await expect(button('suggest-governance')).toHaveCount(0);
      await expect(button('open-governance')).toBeVisible();
      await button('nav-mine').click();
      await expect(page.locator('[data-testid^=pin-]').last()).toHaveAttribute(
        'data-testid',
        'pin-governance',
      );
      await button('pin-nft').click();
      await button('nft-create').click();
    }
    const duplicate = 'TESTDEV-member-1';
    await button('nft-name').fill(duplicate);
    await expect(page.getByRole('alert')).toContainText('已被使用 #2');
    await expect(button('nft-mint')).toBeDisabled();
    const error = await client
      .simulateContract({ ...nft, account, functionName: 'mint', args: [duplicate] })
      .catch((e: BaseError) => e.walk((v) => v instanceof ContractFunctionRevertedError));
    expect(error).toMatchObject({ data: { errorName: 'NameAlreadyExists', args: [2n] } });
    await button('nft-name').fill(name);
    await expect(button('nft-cost')).toHaveText(expectedNumber(cost) + ' TestLOVE20');
    await checkFullValue('nft-cost', cost);
    await button('nft-mint').click();
    await expect(button('nft-result')).toContainText(name, { timeout: 25000 });
    if (injected) {
      expect(await page.evaluate(() => sessionStorage.getItem('walletMintRemaining'))).toBe('0');
      await expect(button('identity-switch')).toHaveText('选择 NFT');
    }
    const after = await snapshot();
    const id = await client.readContract({ ...nft, functionName: 'memberId', args: [name] });
    expect(await client.readContract({ ...nft, functionName: 'ownerOf', args: [id] })).toBe(
      account,
    );
    expect(after.total).toBe(before.total + 1n);
    expect(after.balance).toBe(before.balance - cost);
    expect(after.supply).toBe(before.supply - cost);
    expect(after.burned).toBe(before.burned + cost);
    const events = await client.getContractEvents({
      ...nft,
      eventName: 'MemberMinted',
      fromBlock: before.blockNumber + 1n,
      strict: true,
    });
    expect(events.map((e) => e.args)).toEqual([
      {
        owner: account,
        memberId: id,
        cost,
        totalBurnedForMint: after.burned,
        name,
        normalizedName: name.toLowerCase(),
      },
    ]);
    const stats = button('nft-stats');
    await expect(stats).toContainText(expectedNumber(after.burned));
    await checkFullValue('nft-stats', after.burned);
    await page.getByRole('button', { name: '设为当前身份' }).click();
    await expect(button('identity-switch')).toContainText('#' + id);
    await page.reload();
    await expect(button('identity-switch')).toContainText('#' + id);
    await button('nav-apps').click();
    await button('open-history').click();
    await page.locator('.tx-summary').first().click();
    await expect(page.locator('.tx-read')).toContainText('MemberNFT.MemberMinted');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  } finally {
    expect(await rpc('evm_revert', backup)).toBe(true);
    if (interval) await rpc('anvil_setIntervalMining', interval);
    else await rpc('anvil_setAutomine', auto);
  }
}
