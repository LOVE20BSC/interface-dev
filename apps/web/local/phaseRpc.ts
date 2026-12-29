import {
  encodeFunctionData,
  isAddressEqual,
  parseEventLogs,
  toHex,
  type Abi,
  type Address,
  type Hash,
  type PublicClient,
} from 'viem';
import phaseAbi from '../../../networks/abis/Phase.json';

export type PhaseAction = 'pause' | 'auto' | 'speed' | 'mine' | 'next' | 'sync' | 'sample';
type Block = { number: bigint; timestamp: bigint };
type Observation = readonly [readonly bigint[], readonly bigint[], bigint];
type PhaseInfo = readonly [bigint, bigint];
type Metadata = {
  chainId: number;
  clientVersion: string;
  forkedNetwork: unknown;
  instanceId: string;
};
const abi = phaseAbi as Abi;

// Commands such as anvil_mine or eth_sendTransaction must never be retried automatically.
function rpc<T>(client: PublicClient, method: string, ...params: unknown[]) {
  return client.request<{ Parameters: unknown[]; ReturnType: T }>(
    { method, params },
    { retryCount: 0 },
  );
}

async function verify(client: PublicClient) {
  const url = new URL(client.transport.url);
  if (
    !__LOCAL__ ||
    !['http:', 'https:'].includes(url.protocol) ||
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    !url.port ||
    url.port === '8545' ||
    url.port === '0' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw Error('endpoint');
  const [chain, metadata] = await Promise.all([
    client.getChainId(),
    rpc<Metadata>(client, 'anvil_metadata'),
  ]);
  if (
    chain !== 31337 ||
    metadata.chainId !== 31337 ||
    metadata.forkedNetwork ||
    !metadata.instanceId ||
    !/^anvil\//i.test(metadata.clientVersion)
  )
    throw Error('endpoint');
  return metadata.instanceId;
}

async function mode(client: PublicClient) {
  const [interval, auto] = await Promise.all([
    rpc<number | null>(client, 'anvil_getIntervalMining'),
    rpc<boolean>(client, 'anvil_getAutomine'),
  ]);
  return {
    interval,
    mode: interval ? ('speed' as const) : auto ? ('auto' as const) : ('pause' as const),
  };
}

async function readPhase(client: PublicClient, address: Address) {
  const { number, timestamp } = await client.getBlock({ blockTag: 'latest' });
  function read<T>(functionName: string, ...args: readonly unknown[]) {
    return client.readContract({
      abi,
      address,
      functionName,
      args,
      blockNumber: number,
    }) as Promise<T>;
  }
  const [phase, synced, observations, target, threshold, mining] = await Promise.all([
    read<bigint>('currentPhase'),
    read<bigint>('lastSyncPhase'),
    read<Observation>('observations', 0n, 1n, true),
    read<bigint>('TARGET_SECONDS'),
    read<bigint>('ADJUST_THRESHOLD'),
    mode(client),
  ]);
  const [current, [nextStart, nextLength]] = await Promise.all([
    phase ? read<PhaseInfo>('phaseInfo', phase) : undefined,
    read<PhaseInfo>('phaseInfo', phase + 1n),
  ]);
  const remaining = nextStart - number;
  const landing = remaining === 1n ? phase + 1n : phase;
  return {
    ...mining,
    number,
    timestamp,
    phase,
    synced,
    start: current?.[0],
    length: current?.[1],
    nextStart,
    nextLength,
    remaining,
    landing,
    target,
    threshold,
    lastBlock: observations[0][0],
    count: observations[2],
    eligible: landing > synced && landing !== 0n,
  };
}

export async function inspectPhase(client: PublicClient, address: Address) {
  const instance = await verify(client);
  return { ...(await readPhase(client, address)), instance };
}

export type PhaseState = Awaited<ReturnType<typeof inspectPhase>>;
type ControlResult = {
  state: Omit<PhaseState, 'instance'>;
  hash?: Hash;
  blocks?: bigint;
  elapsed?: bigint;
};

async function setMode(client: PublicClient, action: 'speed' | 'pause' | 'auto', seconds: number) {
  if (action === 'speed') {
    await rpc(client, 'anvil_setIntervalMining', seconds);
  } else {
    // setAutomine(false) alone leaves interval mining active on Anvil 1.8.1.
    await rpc(client, 'anvil_setIntervalMining', 0);
    await rpc(client, 'anvil_setAutomine', action === 'auto');
  }
  const actual = await mode(client);
  if (actual.mode !== action || (action === 'speed' && actual.interval !== seconds)) {
    throw Error('mode');
  }
}

async function mine(client: PublicClient, head: Block, blocks: bigint, step: bigint) {
  if (blocks < 1n) throw Error('boundary');
  // Pin the first block too, so a long pause does not inflate the observed interval.
  await rpc(client, 'evm_setNextBlockTimestamp', toHex(head.timestamp + step));
  await rpc(client, 'anvil_mine', toHex(blocks), toHex(step));
  const block = await client.getBlock({ blockTag: 'latest' });
  if (block.number !== head.number + blocks || block.timestamp !== head.timestamp + blocks * step) {
    throw Error('boundary');
  }
  return block;
}

async function record(client: PublicClient, address: Address, head: Block, step: bigint) {
  const [from] = await rpc<Address[]>(client, 'eth_accounts');
  if (!from) throw Error('account');
  const hash = await rpc<Hash>(client, 'eth_sendTransaction', {
    from,
    to: address,
    gas: toHex(1_000_000),
    data: encodeFunctionData({ abi, functionName: 'sync' }),
  });
  const block = await mine(client, head, 1n, step);
  const receipt = await client.getTransactionReceipt({ hash });
  const logs = parseEventLogs({ abi, eventName: 'PhaseSynchronized', logs: receipt.logs });
  if (
    receipt.status !== 'success' ||
    receipt.blockNumber !== block.number ||
    !logs.some((log) => isAddressEqual(log.address, address))
  )
    throw Error('receipt');
  const state = await readPhase(client, address);
  if (state.lastBlock !== block.number || state.synced !== state.phase) throw Error('boundary');
  return { state, hash };
}

async function synchronize(client: PublicClient, address: Address, sample: boolean, step: bigint) {
  const pool = await rpc<{ pending: string; queued: string }>(client, 'txpool_status');
  if (BigInt(pool.pending) || BigInt(pool.queued)) throw Error('pending');
  let state = await readPhase(client, address);
  if (!sample) {
    if (!state.eligible) throw Error('already');
    return record(client, address, state, step);
  }

  if (state.lastBlock !== state.number) {
    const head = state.eligible ? state : await mine(client, state, state.remaining - 1n, step);
    state = (await record(client, address, head, step)).state;
  }
  // The baseline itself can change the following length. Include the second tx in the gap.
  const earliest = state.number + state.nextLength + 1n;
  const target = earliest > state.nextStart ? earliest : state.nextStart;
  const head = await mine(client, state, target - state.number - 1n, step);
  const result = await record(client, address, head, step);
  const blocks = result.state.number - state.number;
  const elapsed = result.state.timestamp - state.timestamp;
  if (
    result.state.number !== target ||
    blocks <= (result.state.length ?? 0n) ||
    elapsed !== blocks * step ||
    result.state.count !== state.count + 1n
  )
    throw Error('boundary');
  return { ...result, blocks, elapsed };
}

export async function controlPhase(
  client: PublicClient,
  address: Address,
  action: PhaseAction,
  seconds: number,
  instance: string,
): Promise<ControlResult> {
  if ((await verify(client)) !== instance) throw Error('instance');
  if (
    !Number.isSafeInteger(seconds) ||
    seconds < 0 ||
    (!seconds && (action === 'speed' || action === 'sample'))
  ) {
    throw Error('seconds');
  }
  if (action === 'speed' || action === 'pause' || action === 'auto') {
    await setMode(client, action, seconds);
    return { state: await readPhase(client, address) };
  }
  await setMode(client, 'pause', 0);
  const step = BigInt(seconds);
  if (action === 'sync' || action === 'sample') {
    return synchronize(client, address, action === 'sample', step);
  }
  const state = await readPhase(client, address);
  await mine(client, state, action === 'next' ? state.remaining : 1n, step);
  const result = await readPhase(client, address);
  if (
    action === 'next' &&
    (result.phase !== state.phase + 1n || result.number !== state.nextStart)
  ) {
    throw Error('boundary');
  }
  return { state: result };
}
