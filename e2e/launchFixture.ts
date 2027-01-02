import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import {
  toHex,
  createPublicClient,
  encodeFunctionData,
  getAddress,
  http,
  parseEventLogs,
  type Hex,
  type Abi,
} from 'viem';
import { endpoint } from './endpoint';
import { recordedFetch, expect, test } from './evidence';
import manifest from '../networks/dev/manifest.json' with { type: 'json' };
import roles from '../networks/dev/scenarios.json' with { type: 'json' };
export const address = (name: keyof typeof manifest.contracts) =>
  getAddress(manifest.contracts[name].address);
export const token = address('LOVE20Token');
export const account = (id: string) => getAddress(roles.roles.find((r) => r.id === id)!.address);
export const client = createPublicClient({
  cacheTime: 0,
  transport: http(endpoint.href, { fetchFn: recordedFetch, retryCount: 0 }),
});
const abis = new Map<string, Abi>();
export function abi(name: string) {
  if (!abis.has(name))
    abis.set(
      name,
      JSON.parse(
        readFileSync(new URL('../networks/abis/' + name + '.json', import.meta.url), 'utf8'),
      ),
    );
  return abis.get(name)!;
}
export function read<T = bigint>(
  name: keyof typeof manifest.contracts,
  fn: string,
  args: unknown[] = [],
  target = address(name),
) {
  return client.readContract({
    address: target,
    abi: abi(name),
    functionName: fn,
    args,
  }) as Promise<T>;
}
export function rpc<T>(method: string, ...params: unknown[]) {
  return client.request<{ Parameters: unknown[]; ReturnType: T }>({ method, params });
}

export async function connectRejectingWallet(page: Page) {
  const requests: unknown[] = [];
  await connectOwnerWallet(page, (tx) => {
    requests.push(tx);
  });
  return requests;
}

export async function connectOwnerWallet(
  page: Page,
  send: (tx: { from: Hex; to: Hex; data: Hex; gas?: Hex }) => Promise<Hex> | void,
) {
  await page.exposeFunction('readWalletBlock', (params: unknown[]) =>
    rpc('eth_getBlockByNumber', ...params),
  );
  await page.exposeFunction('sendWalletTransaction', send);
  await page.evaluate((owner) => {
    const wallet = window as typeof window & {
      readWalletBlock: (params: unknown[]) => Promise<unknown>;
      sendWalletTransaction: (transaction: unknown) => Promise<Hex | undefined>;
    };
    Object.assign(window, {
      ethereum: {
        on() {},
        removeListener() {},
        async request({ method, params }: { method: string; params: unknown[] }) {
          if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [owner];
          if (method === 'eth_chainId') return '0x7a69';
          if (method === 'eth_getBlockByNumber') return wallet.readWalletBlock(params);
          if (method === 'eth_sendTransaction') {
            const hash = await wallet.sendWalletTransaction(params[0]);
            if (hash) return hash;
            throw { code: 4001 };
          }
          throw Error(method);
        },
      },
    });
  }, account('owner'));
  await page.getByTestId('identity-switch').click();
  await page.getByRole('button', { name: '连接钱包', exact: true }).click();
  await page.getByRole('button', { name: /^#1 · / }).click();
}

// A second instance linked to the same libraries and GroupJoin. Use only inside
// a disposable Anvil snapshot. Use the creation transaction at the recorded block.
export async function deployExtraExecutor() {
  const original = address('GroupActionExecutor');
  const block = await client.getBlock({
    blockNumber: BigInt(manifest.contracts.GroupActionExecutor.blockNumber),
    includeTransactions: true,
  });
  const creations = block.transactions.filter((tx) => !tx.to);
  const matches = await Promise.all(
    creations.map((tx) => client.getTransactionReceipt({ hash: tx.hash })),
  );
  const source =
    creations[
      matches.findIndex((r) => r.contractAddress && getAddress(r.contractAddress) === original)
    ];
  if (!source) throw Error('Missing executor deployment');
  const hash = await rpc<Hex>('eth_sendTransaction', {
    from: account('governor'),
    gas: toHex(12000000n),
    data: source.input,
  });
  const receipt = await client.waitForTransactionReceipt({ hash, pollingInterval: 50 });
  expect(receipt.status).toBe('success');
  const deployed = getAddress(receipt.contractAddress!);
  expect(deployed).not.toBe(original);
  const codes = await Promise.all(
    [original, deployed].map((address) =>
      client.getCode({ address, blockNumber: receipt.blockNumber }),
    ),
  );
  expect(codes[0]).toBeTruthy();
  expect(codes[1]).toBe(codes[0]);
  expect(await read('GroupActionExecutor', 'GROUP_JOIN_ADDRESS', [], deployed)).toBe(
    address('GroupJoin'),
  );
  await test.info().attach('executor-instance.json', {
    body: JSON.stringify({ original, deployed, createdFrom: source.hash, hash }),
  });
  return deployed;
}

// Earn launch rights through the same submit/vote/mint sequence used by a real member.
// No storage injection, impersonation, or alternate deployment parameters.
export async function earnLaunchRight() {
  const from = account('governor');
  const id = 5n;
  const unit = 10n ** 18n;
  const receipts: Hex[] = [];
  async function send(target: keyof typeof manifest.contracts, method: string, args: unknown[]) {
    const data = encodeFunctionData({ abi: abi(target), functionName: method, args });
    const hash = await rpc<Hex>('eth_sendTransaction', {
      from,
      to: address(target),
      gas: toHex(4500000n),
      data,
    });
    const receipt = await client.waitForTransactionReceipt({
      hash,
      pollingInterval: 40,
      timeout: 5000,
    });
    expect(receipt.status, method + ' ' + hash).toBe('success');
    receipts.push(hash);
    return receipt;
  }
  const block = await client.getBlock();
  await send('LOVE20Token', 'approve', [address('Stake'), unit]);
  await send('Stake', 'stakeBoost', [token, unit, 2n, id, block.timestamp + 6000n]);
  const ratio = await read('Launch', 'LAUNCH_COUNT_THRESHOLD_RATIO');
  const max = await read('LOVE20Token', 'MAX_SUPPLY');
  let supply = await read('LOVE20Token', 'totalSupply');
  let round = await read('Phase', 'currentPhase');
  let credit = await read('Mint', 'launchCredit', [token, id]);
  const funds = await read('LOVE20Token', 'balanceOf', [from]);
  let earned = 0n;
  let proposal = 0n;
  async function next() {
    round++;
    const [height] = await read<bigint[]>('Phase', 'phaseInfo', [round]);
    const remaining = height - (await client.getBlockNumber());
    expect(remaining).toBeGreaterThan(0n);
    await rpc('anvil_mine', toHex(remaining), '0x1');
  }
  await next();
  for (let i = 0; i < 300; i++) {
    if (!proposal) {
      await send('Submit', 'submitNewProposal', [
        token,
        id,
        { title: '开放读书会', details: '', executor: from, executorMode: 0, creationData: '0x' },
        '0x',
        round,
      ]);
      proposal = await read('Submit', 'proposalIdBySubmitterId', [token, round, id]);
    } else await send('Submit', 'submit', [token, id, proposal, '0x', round]);
    await send('Vote', 'vote', [token, id, [proposal], [unit], [], round]);
    const amount = await read('Mint', 'govReward', [token, round]);
    const threshold = ((max - supply) * ratio + unit - 1n) / unit;
    await next();
    const receipt = await send('Mint', 'mintGovReward', [token, round - 1n, id, from]);
    const event = parseEventLogs({ abi: abi('Mint'), logs: receipt.logs }).find(
      (log) => log.eventName === 'GovRewardMinted',
    );
    expect(event?.args).toMatchObject({
      round: round - 1n,
      memberId: id,
      voteReward: amount / 2n,
      boostReward: amount - amount / 2n,
    });
    credit += amount;
    supply += amount;
    earned += amount;
    if (credit >= threshold) {
      expect(await read('Launch', 'remainingLaunchCount', [token, id])).toBe(credit / threshold);
      expect(await read('Mint', 'launchCredit', [token, id])).toBe(credit % threshold);
      expect(await read('LOVE20Token', 'balanceOf', [from])).toBe(funds + earned);
      const record = parseEventLogs({ abi: abi('Launch'), logs: receipt.logs }).find(
        (log) => log.eventName === 'LaunchCountAdded',
      );
      expect(record?.args).toMatchObject({
        tokenAddress: token,
        memberId: id,
        count: 1n,
        memberRemaining: 1n,
      });
      return { round, receipts, threshold, credit };
    }
  }
  throw Error('Did not earn a launch right');
}
