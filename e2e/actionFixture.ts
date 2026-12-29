import { readFileSync } from 'node:fs';
import {
  createPublicClient,
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  http,
  parseEventLogs,
  parseAbiParameters,
  toHex,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
} from 'viem';
import Submit from '../networks/abis/Submit.json' with { type: 'json' };
import Vote from '../networks/abis/Vote.json' with { type: 'json' };
import Phase from '../networks/abis/Phase.json' with { type: 'json' };
import Launch from '../networks/abis/Launch.json' with { type: 'json' };
import LpExecutor from '../networks/abis/LpExecutor.json' with { type: 'json' };
import UniswapV2Factory from '../networks/abis/UniswapV2Factory.json' with { type: 'json' };
import UniswapV2Pair from '../networks/abis/UniswapV2Pair.json' with { type: 'json' };
import UniswapV2Router02 from '../networks/abis/UniswapV2Router02.json' with { type: 'json' };
import { endpoint } from './endpoint';
import { recordedFetch, test, expect } from './evidence';

const { contracts } = JSON.parse(
  readFileSync(new URL('../networks/dev/manifest.json', import.meta.url), 'utf8'),
);
const { roles }: typeof __SCENARIOS__ = JSON.parse(
  readFileSync(new URL('../networks/dev/scenarios.json', import.meta.url), 'utf8'),
);
const client = createPublicClient({
  cacheTime: 0,
  transport: http(endpoint.href, { fetchFn: recordedFetch, retryCount: 0 }),
});
const abis: Record<string, Abi> = {
  Submit: Submit as Abi,
  Vote: Vote as Abi,
  Phase: Phase as Abi,
  Launch: Launch as Abi,
  LpExecutor: LpExecutor as Abi,
  UniswapV2Factory: UniswapV2Factory as Abi,
  UniswapV2Pair: UniswapV2Pair as Abi,
  UniswapV2Router02: UniswapV2Router02 as Abi,
  LOVE20Token: erc20Abi,
};
const addr = (contract: string) => getAddress(contracts[contract].address);
const token = addr('LOVE20Token');
const unit = 10n ** 18n;
const read = <T>(
  contract: string,
  functionName: string,
  args: unknown[] = [],
  address = addr(contract),
) => client.readContract({ abi: abis[contract], address, functionName, args }) as Promise<T>;
async function advance() {
  const round = await read<bigint>('Phase', 'currentPhase');
  const [start, length] = await read<[bigint, bigint]>('Phase', 'phaseInfo', [round + 1n]);
  await client.request<{ Parameters: [Hex]; ReturnType: null }>({
    method: 'anvil_mine',
    params: [toHex(start - (await client.getBlockNumber()))],
  });
  expect(await read('Phase', 'currentPhase')).toBe(round + 1n);
  return { round: round + 1n, start, length };
}

async function send(
  from: Address,
  contract: string,
  functionName: string,
  args: unknown[],
  value = 0n,
) {
  const to = addr(contract);
  const data = encodeFunctionData({ abi: abis[contract], functionName, args });
  const gas = await client.estimateGas({ account: from, to, data, value });
  const request = { from, to, data, value: toHex(value), gas: toHex(gas + gas / 5n) };
  const hash = await client.request<{ Parameters: [typeof request]; ReturnType: Hex }>(
    { method: 'eth_sendTransaction', params: [request] },
    { retryCount: 0 },
  );
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 12000 });
  expect(receipt.status).toBe('success');
  const events = parseEventLogs({ abi: Object.values(abis).flat(), logs: receipt.logs });
  await test.info().attach('fixture-' + functionName + '.json', {
    contentType: 'application/json',
    body: JSON.stringify({ request, receipt, events }, (_k, v) =>
      typeof v === 'bigint' ? String(v) : v,
    ),
  });
  return events;
}

// Caller owns an automining snapshot. The first free proposal slot is next phase.
export async function createLpAction(multiplier = 0n) {
  const metadata = await client.request<{
    Parameters: [];
    ReturnType: { chainId: number; clientVersion: string; forkedNetwork: unknown };
  }>({ method: 'anvil_metadata', params: [] });
  expect(metadata.chainId).toBe(31337);
  expect(metadata.forkedNetwork).toBeNull();
  expect(metadata.clientVersion).toMatch(/^anvil\//i);
  const governor = roles.find((role) => role.id === 'governor')!;
  const member = roles.find((role) => role.id === 'member')!;
  const governorId = BigInt(governor.memberId);
  const parent = await read<Address>('Launch', 'parentToken', [token]);
  const pair = await read<Address>('UniswapV2Factory', 'getPair', [token, parent]);
  expect(pair).not.toBe(zeroAddress);
  expect(await read('UniswapV2Router02', 'WETH')).toBe(parent);
  const [[r0, r1], first, supply, before] = await Promise.all([
    read<[bigint, bigint, number]>('UniswapV2Pair', 'getReserves', [], pair),
    read<Address>('UniswapV2Pair', 'token0', [], pair),
    read<bigint>('UniswapV2Pair', 'totalSupply', [], pair),
    read<bigint>('UniswapV2Pair', 'balanceOf', [member.address], pair),
  ]);
  const [reserve, wrapped] = first === token ? [r0, r1] : [r1, r0];
  const value = unit;
  const desired = (value * reserve) / wrapped;
  await send(member.address, 'LOVE20Token', 'approve', [addr('UniswapV2Router02'), desired]);
  const { timestamp } = await client.getBlock();
  await send(
    member.address,
    'UniswapV2Router02',
    'addLiquidityETH',
    [token, desired, desired, value, member.address, timestamp + 3600n],
    value,
  );
  const balance = await read<bigint>('UniswapV2Pair', 'balanceOf', [member.address], pair);
  expect(balance - before).toBe((value * supply) / wrapped);
  const { round } = await advance();
  const title = '共建社区流动性池';
  const executor = addr('LpExecutor');
  const creationData = encodeAbiParameters(
    parseAbiParameters('(address joinTokenAddress,uint256 govRatioMultiplier)'),
    [{ joinTokenAddress: pair, govRatioMultiplier: multiplier }],
  );
  const proposal = {
    title,
    details: '按在池时间计算本轮有效 LP 份额',
    executor,
    executorMode: 1,
    creationData,
  };
  const logs = await send(governor.address, 'Submit', 'submitNewProposal', [
    token,
    governorId,
    proposal,
    '0x',
    round,
  ]);
  const id = await read<bigint>('Submit', 'proposalIdBySubmitterId', [token, round, governorId]);
  expect(id).toBeGreaterThan(0n);
  expect(logs.find((log) => log.eventName === 'LpActionCreated')?.args).toMatchObject({
    actionId: id,
    joinTokenAddress: pair,
    govRatioMultiplier: multiplier,
  });
  const vote = await send(governor.address, 'Vote', 'vote', [
    token,
    governorId,
    [id],
    [unit],
    [],
    round,
  ]);
  expect(vote.find((log) => log.eventName === 'VoteCast')?.args).toMatchObject({
    proposalId: id,
    voteAmount: unit,
    round,
  });
  const { start, length } = await advance();
  expect(await read('LpExecutor', 'currentJoinRound')).toBe(round);
  return { token, pair, id, round, balance, executor, member, start, length, title };
}
