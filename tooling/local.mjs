import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chainStatus, ensureChain, stopChain } from './local-chain.mjs';
import { inspectSync, syncDeployment } from './local-sync.mjs';
import { startWeb, stopWeb, webStatus } from './local-web.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const local = join(root, '.local');
const anvilDir = resolve(root, '../anvil');
const url = (port) => 'http://127.0.0.1:' + port;

export function options([command, ...args]) {
  if (!['start', 'status', 'stop', 'reset', 'test', 'sync'].includes(command)) {
    throw Error('请使用 pnpm local:start、status、stop、reset、sync 或 test');
  }
  const test = command === 'test';
  const rpcKey = test ? 'test-port' : 'port';
  const webKey = test ? 'e2e-port' : 'web-port';
  const { values } = parseArgs({
    args: args[0] === '--' ? args.slice(1) : args,
    options: {
      [rpcKey]: { type: 'string', default: test ? '8614' : '8571' },
      [webKey]: { type: 'string', default: test ? '5191' : '5190' },
      ...(command === 'reset' && { yes: { type: 'boolean' } }),
      ...(['start', 'reset', 'test'].includes(command) && { pinned: { type: 'boolean' } }),
    },
  });
  const reserved = test ? [8571, 5190] : [8614, 5191];
  function portOf(key) {
    const port = Number(values[key]);
    if (
      !/^[1-9][0-9]{3,4}$/.test(values[key]) ||
      port < 1024 ||
      port > 65535 ||
      port === 8545 ||
      reserved.includes(port)
    ) {
      throw Error('请为 --' + key + ' 指定独立端口，当前值为 ' + values[key]);
    }
    return port;
  }
  const port = portOf(rpcKey);
  const webPort = portOf(webKey);
  if (port === webPort) throw Error('前端和 Anvil 需要不同的端口');
  if (command === 'reset' && !values.yes) {
    throw Error('重建会清除 ' + port + ' 上的本机链状态，确认请加 --yes');
  }
  return {
    command,
    chain: {
      root,
      anvilDir,
      port,
      pinned: values.pinned ?? false,
      timedMining: command === 'start' || command === 'reset',
    },
    web: { port: webPort, rpc: url(port), dir: join(local, 'web-' + webPort) },
  };
}

// Serialise deployment, syncing and acceptance runs sharing this checkout.
async function exclusive(run) {
  mkdirSync(local, { recursive: true });
  const lock = join(local, 'command.pid');
  try {
    writeFileSync(lock, String(process.pid), { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw Error('本机命令正在执行。若进程已退出，核实后移除 ' + lock);
  }
  const release = () => rmSync(lock, { force: true });
  process.once('exit', release);
  try {
    await run();
  } finally {
    process.off('exit', release);
    release();
  }
}

function describe(chain, web, node, client) {
  const mining = node.interval
    ? `每 ${node.interval} 秒出块`
    : node.auto
      ? '交易触发出块'
      : '手动出块';
  const stats =
    node.state === 'ready'
      ? ` · 区块 ${node.height} · 第 ${node.phase} 阶段 · ${mining} · 6 个身份和群聊已就绪`
      : '';
  console.log('Anvil ' + url(chain.port), node.state + stats, node.detail ?? '');
  console.log(
    '前端 ' + url(web.port) + '/#/mine',
    client.state,
    client.detail ?? (client.pid ? 'PID ' + client.pid : ''),
  );
}

async function checkDeployment(chain) {
  const sync = await inspectSync(chain);
  if (sync.state !== 'current') {
    throw Error(sync.detail + '。请先核对开发网配置，在体验链上执行 pnpm local:sync');
  }
  console.log('开发网部署、ABI、空投快照和场景已核对');
}

async function acceptance(chain, web) {
  // Only run mutating browser cases on a new, dedicated deployment.
  let started;
  try {
    await ensureChain(chain, (record) => {
      started = record;
    });
    if (!started) throw Error('验收链已占用，请用 --test-port 指定空闲端口');
    await checkDeployment(chain);
    const env = {
      ...process.env,
      LOVE20_TARGET: 'dev',
      LOVE20_RPC: web.rpc,
      E2E_PORT: String(web.port),
    };
    for (const task of ['check', 'build', 'e2e']) {
      const child = spawn('pnpm', [task], { cwd: root, stdio: 'inherit', env });
      const [code] = await once(child, 'close');
      if (code !== 0) throw Error('pnpm ' + task + ' 执行失败');
    }
  } finally {
    if (started) await stopChain(chain, started);
  }
}

async function manage({ command, chain, web }) {
  const [node, client] = await Promise.all([chainStatus(chain), webStatus(web)]);
  if (command === 'status') {
    describe(chain, web, node, client);
    if (node.state === 'ready') await checkDeployment(chain);
    return;
  }
  if (client.state === 'occupied' || client.state === 'mismatch') throw Error(client.detail);
  if (node.state === 'occupied') throw Error(node.detail);
  if (command === 'test') {
    if (node.state !== 'stopped' || client.state === 'running') {
      throw Error('请用 --test-port 和 --e2e-port 指定两个空闲的验收端口');
    }
    return acceptance(chain, web);
  }
  if (command === 'sync') {
    if (node.state !== 'ready') throw Error(node.detail ?? '请先运行 pnpm local:start');
    await syncDeployment(chain);
    await checkDeployment(chain);
    if (client.state !== 'running') return;
    await stopWeb(web);
  }
  const marker = join(local, 'chain-' + chain.port + '.pid');
  if (command === 'stop' || command === 'reset') {
    const record = existsSync(marker) ? readFileSync(marker, 'utf8') : undefined;
    if (node.state !== 'stopped') {
      const actual = readFileSync(
        join(anvilDir, '.anvil', String(chain.port), 'anvil.pid'),
        'utf8',
      ).trim();
      if (record !== actual) {
        if (command === 'reset') throw Error('此链由其他命令启动。请在 anvil 仓核对后手动停止');
        await stopWeb(web);
        console.log('前端已停止，保留外部启动的 Anvil ' + chain.port);
        return;
      }
    }
    await stopWeb(web);
    if (node.state !== 'stopped') await stopChain(chain, record);
    rmSync(marker, { force: true });
    if (command === 'stop') {
      console.log('本机前端和体验链已停止');
      return;
    }
  }
  const ready = await ensureChain(chain, (record) => writeFileSync(marker, record));
  if (command !== 'sync') await checkDeployment(chain);
  describe(chain, web, ready, await startWeb(web));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const config = options(process.argv.slice(2));
    if (config.command === 'status') await manage(config);
    else await exclusive(() => manage(config));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
