import { encodeFunctionData, erc20Abi, getAddress, parseEventLogs, toHex, type Hex } from 'viem';
import { expect, test } from './evidence';
import { isolated, unit } from './governanceFixture';
import { account, client, read, rpc, token } from './launchFixture';
import snapshot from '../networks/dev/airdrop.json' with { type: 'json' };
import roles from '../networks/dev/scenarios.json' with { type: 'json' };

const member = account('member');
const recipient = getAddress(snapshot.entries[1].account);
const identity = roles.roles.find((role) => role.id === 'member')!;
const transfer = (amount: bigint) =>
  encodeFunctionData({
    abi: erc20Abi,
    functionName: 'transfer',
    args: [recipient, amount],
  });

for (const reason of ['repriced', 'replaced', 'cancelled'] as const) {
  test('同一 nonce 下的转账回执和钱包记录 · ' + reason, async ({ page }) => {
    await isolated(page, async () => {
      const nonce = await client.getTransactionCount({ address: member });
      const before = await read('LOVE20Token', 'balanceOf', [recipient]);
      const gasPrice = (await client.getGasPrice()) + 1_000_000_000n;
      const fees = { nonce: toHex(nonce), gas: toHex(150000) };
      let original: Hex | undefined;
      // The injected wallet sends the page's reviewed request to the real pending pool.
      await page.exposeFunction(
        'walletRequest',
        async ({ method, params = [] }: { method: string; params?: unknown[] }) => {
          if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [member];
          if (method === 'eth_chainId' || method === 'eth_getBlockByNumber')
            return rpc(method, ...params);
          if (method !== 'eth_sendTransaction' || original)
            throw Error('Unexpected wallet request');
          const tx = params[0] as { from: Hex; to: Hex; data: Hex };
          expect(tx).toEqual({ from: member, to: token, data: transfer(unit) });
          // Pause at broadcast so the reviewed transaction stays pending for replacement.
          await rpc('anvil_setAutomine', false);
          original = await rpc<Hex>(method, { ...tx, ...fees, gasPrice: toHex(gasPrice) });
          return original;
        },
      );
      await page.evaluate(() => {
        const wallet = window as typeof window & {
          walletRequest: (payload: unknown) => Promise<unknown>;
        };
        Object.assign(window, {
          ethereum: {
            on() {},
            removeListener() {},
            request: (payload: unknown) => wallet.walletRequest(payload),
          },
        });
      });
      await page.goto('/#/transfer');
      await page.getByTestId('identity-switch').click();
      await page.getByRole('button', { name: '连接钱包', exact: true }).click();
      await page
        .getByRole('button', { name: '#' + identity.memberId + ' · ' + identity.name })
        .click();
      const ui = (id: string) => page.getByTestId('transfer-' + id);
      await ui('to').fill(recipient);
      await ui('amount').fill('1');
      await ui('review').click();
      // viem must observe the original transaction before the node drops it.
      const seen = page.waitForResponse((response) => {
        if (!original || response.request().method() !== 'POST') return false;
        const body = response.request().postDataJSON();
        return [body]
          .flat()
          .some(
            (item) => item.method === 'eth_getTransactionByHash' && item.params[0] === original,
          );
      });
      await ui('submit').click();
      await (await seen).finished();
      const pending = await client.getTransaction({ hash: original! });
      expect(pending.blockNumber).toBeNull();
      expect(pending.input).toBe(transfer(unit));
      const amount = reason === 'cancelled' ? 0n : reason === 'repriced' ? unit : 2n * unit;
      const final = await rpc<Hex>('eth_sendTransaction', {
        ...fees,
        from: member,
        to: amount ? token : member,
        data: amount ? transfer(amount) : '0x',
        gasPrice: toHex(gasPrice * 2n),
      });
      await rpc('anvil_mine', '0x1');
      const [tx, receipt, after] = await Promise.all([
        client.getTransaction({ hash: final }),
        client.getTransactionReceipt({ hash: final }),
        read('LOVE20Token', 'balanceOf', [recipient]),
      ]);
      expect(final).not.toBe(original);
      expect(tx.nonce).toBe(pending.nonce);
      expect(getAddress(tx.from)).toBe(member);
      expect(receipt.status).toBe('success');
      expect(after - before).toBe(amount);
      const events = parseEventLogs({ abi: erc20Abi, eventName: 'Transfer', logs: receipt.logs });
      expect(events.map((log) => log.args)).toEqual(
        amount ? [{ from: member, to: recipient, value: amount }] : [],
      );
      if (reason === 'repriced') {
        await expect(ui('receipt')).toHaveAttribute('data-hash', final);
        await expect(ui('receipt')).toHaveAttribute('role', 'status');
      } else {
        await expect(page.getByRole('alert')).toContainText(
          reason === 'cancelled' ? '已取消签名' : '交易未完成',
        );
        await expect(ui('receipt')).toHaveCount(0);
        await expect(ui('amount')).toHaveValue('1');
      }
      await page.goto('/#/history');
      await expect(page.locator('.tx-item')).toHaveCount(1);
      await expect(page.locator('.tx-item')).toContainText('已确认');
      await expect(page.getByTitle(final)).toBeVisible();
      await expect(page.getByTitle(original!)).toHaveCount(0);
      await page.goto('/#/network');
      await expect(page.getByTitle(final)).toBeVisible();
      await expect(page.getByText('已确认')).toBeVisible();
    });
  });
}
