import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { createPublicClient, http, isAddressEqual } from 'viem';

const run = promisify(execFile);
const host = '127.0.0.1';
const profile = 'anvil31337_dev';
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));

function runtime({ anvilDir, port, pinned }) {
  assert(
    Number.isInteger(port) && port > 0 && port <= 65535 && port !== 8545,
    '请选择独立 Anvil 端口（1–65535，排除 8545）',
  );
  assert(isAbsolute(anvilDir) && typeof pinned === 'boolean', 'Anvil 目录或 PINNED 参数无效');
  return join(anvilDir, '.anvil', String(port));
}

function pidRecord(options) {
  const file = join(runtime(options), 'anvil.pid');
  try {
    return readFileSync(file, 'utf8').trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

// Use the same PID, start identity and exact endpoint check as make phase and make stop.
async function owner(options) {
  const record = pidRecord(options);
  if (!record) return;
  try {
    await run('bash', ['script/local.sh', 'check-owner', String(options.port)], {
      cwd: options.anvilDir,
      timeout: 5000,
    });
    if (pidRecord(options) === record) return record;
  } catch (error) {
    if (error.code !== 1) throw error;
  }
}

// Check availability without sending RPCs to another service. Bootstrap itself
// rechecks both the endpoint and any stale PID file before starting Anvil.
async function available(port) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', (error) => {
      if (error.code === 'EADDRINUSE') resolve(false);
      else reject(error);
    });
    server.listen({ host, port, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

async function inspect(options, record) {
  const dir = runtime(options);
  const files = join(dir, 'export');
  const deployment = read(join(files, 'deployments', profile + '.json'));
  const { chainId, contracts, deployBlock } = deployment;
  const url = 'http://' + host + ':' + options.port;
  const client = createPublicClient({
    transport: http(url, { retryCount: 0, timeout: 3000, fetchOptions: { redirect: 'error' } }),
  });
  const [id, node, blockNumber, interval, auto] = await Promise.all([
    client.getChainId(),
    client.request({ method: 'anvil_metadata', params: [] }),
    client.getBlockNumber(),
    client.request({ method: 'anvil_getIntervalMining', params: [] }),
    client.request({ method: 'anvil_getAutomine', params: [] }),
  ]);
  assert(
    id === 31337 &&
      chainId === id &&
      deployment.network === profile &&
      node.chainId === id &&
      node.instanceId &&
      !node.forkedNetwork &&
      /^anvil\//i.test(node.clientVersion),
    '节点与本地 Anvil 部署不符',
  );

  // Deterministic contract addresses also occur on earlier runs on this port.
  // Bind the current node to this run's actual deployment block hash.
  const { receipts } = read(
    join(dir, 'broadcast', 'DeployLocal.s.sol', '31337', 'runLocal-latest.json'),
  );
  const receipt = receipts.find((item) => Number(item.blockNumber) === deployBlock);
  assert(receipt?.blockHash && blockNumber >= BigInt(deployBlock), '缺少本次部署区块');
  const block = await client.getBlock({ blockNumber: BigInt(deployBlock) });
  assert(block.hash === receipt.blockHash, '当前链与部署回执的区块哈希不符');

  function call(name, functionName, ...args) {
    return client.readContract({
      address: contracts[name].address,
      abi: read(join(files, 'abis', name + '.json')),
      blockNumber,
      functionName,
      args,
    });
  }
  const [current, token] = await Promise.all([
    call('Phase', 'currentPhase'),
    call('Launch', 'tokenAddressBySymbol', deployment.params.tokenSymbol),
  ]);
  assert(isAddressEqual(token, contracts.LOVE20Token.address), '创世代币与部署地址不符');
  const snapshot = { height: Number(blockNumber), phase: Number(current) };
  const scenarioFile = join(files, 'scenarios.json');
  const detail = '请在 anvil 执行 make scenarios scenarios-chat PORT=' + options.port;
  if (!existsSync(scenarioFile)) return { state: 'incomplete', ...snapshot, detail };

  // Check historical facts. Current NFT holders, rewards, mining mode and phase
  // may all have changed legitimately since scenarios-check first passed.
  const scenario = read(scenarioFile);
  const members = ['owner', 'member', 'provider', 'partner', 'governor', 'verifier'];
  const [created, [messages], accounts] = await Promise.all([
    call('Submit', 'proposalCreatedRound', token, 1n),
    call('GroupChat', 'messages', 1n, 0n, 3n, false),
    client.request({ method: 'eth_accounts', params: [] }),
  ]);
  assert(
    scenario.chainId === id &&
      scenario.deployBlock === deployBlock &&
      scenario.roles.length === members.length &&
      members.every((id, index) =>
        scenario.roles.some(
          (role) =>
            role.id === id &&
            role.memberId === String(index + 1) &&
            role.name?.trim() &&
            isAddressEqual(role.address, accounts[0]),
        ),
      ),
    '场景角色与本次部署不符',
  );
  if (
    !created ||
    String(created) !== scenario.round ||
    current < created + 3n ||
    messages.length < 3 ||
    messages.some((message, i) => message.senderId !== BigInt(i + 1))
  )
    return { state: 'incomplete', ...snapshot, detail };
  assert(pidRecord(options) === record, '检查期间 Anvil 进程已变更');
  return { state: 'ready', ...snapshot, interval, auto };
}

export async function chainStatus(options) {
  const record = await owner(options);
  if (!record) {
    if (await available(options.port)) return { state: 'stopped' };
    return { state: 'occupied', detail: '端口 ' + options.port + ' 已被占用，无法确认 Anvil 归属' };
  }
  try {
    return await inspect(options, record);
  } catch (error) {
    return { state: 'incomplete', detail: error.shortMessage ?? error.message };
  }
}

async function make(options, target, onLine) {
  const { port, pinned, anvilDir } = options;
  const args = [
    target,
    'PORT=' + port,
    'HOST=' + host,
    'PINNED=' + Number(pinned),
    'PROFILE=' + profile,
  ];
  const env = { ...process.env, CHAIN_ID: '31337', EXPORT_DIR: join(runtime(options), 'export') };
  for (const key of ['MAKEFLAGS', 'MFLAGS', 'GNUMAKEFLAGS', 'MAKEFILES', 'MAKEOVERRIDES'])
    delete env[key];
  const child = spawn('make', args, { cwd: anvilDir, env, stdio: ['ignore', 'pipe', 'inherit'] });
  const output = createInterface({ input: child.stdout });
  output.on('line', (line) => {
    console.error(line);
    onLine?.(line);
  });
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  if (code !== 0) throw Error('make ' + target + ' PORT=' + port + ' 执行失败');
}

export async function ensureChain(options, onCreated) {
  const existing = pidRecord(options);
  const status = await chainStatus(options);
  if (status.state === 'ready') {
    if (!options.timedMining || status.interval) return status;
    assert(existing && (await owner(options)) === existing, '恢复出块前 Anvil 进程已变更');
    await make(options, 'phase-resume');
    const resumed = await chainStatus(options);
    assert(resumed.state === 'ready' && resumed.interval, resumed.detail ?? '未恢复定时出块');
    return resumed;
  }
  if (status.state !== 'stopped') throw Error(status.detail);

  let started;
  try {
    await make(options, 'bootstrap', (line) => {
      const pid = line.match(/anvil up \(pid (\d+),/)?.[1];
      if (pid) {
        const record = pidRecord(options);
        if (record?.startsWith(pid + ' ')) started = record;
      }
    });
    started ??= await owner(options);
    // Chat seeding requires automine. Restore the configured interval only after seeding.
    const targets = ['scenarios', 'scenarios-chat', 'scenarios-check'];
    if (options.timedMining) targets.push('phase-resume');
    for (const target of targets) {
      assert(started && (await owner(options)) === started, '初始化期间 Anvil 进程已变更');
      await make(options, target);
    }
    const result = await chainStatus(options);
    if (result.state !== 'ready') throw Error(result.detail ?? 'Anvil 已退出');
    assert((await owner(options)) === started, '初始化期间 Anvil 进程已变更');
    onCreated?.(started);
    return result;
  } catch (error) {
    // A failed bootstrap may leave a live node. Only stop the process started
    // by this attempt, never an existing chain or another process on this port.
    if (started && (await owner(options)) === started) await make(options, 'stop');
    throw error;
  }
}

export async function stopChain(options, expected) {
  const current = await owner(options);
  if (current && expected !== undefined && current !== expected)
    throw Error('本地链已更换进程，停止操作已取消');
  if (current) await make(options, 'stop');
  const status = await chainStatus(options);
  if (status.state !== 'stopped') throw Error(status.detail ?? 'Anvil 仍在运行');
  return status;
}
