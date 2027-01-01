import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(import.meta.url);
const root = dirname(dirname(script));
const host = '127.0.0.1';
const header = 'x-love20-web';
const record = (dir) => join(dir, 'web.json');
const stopFile = (dir, id) => join(dir, 'stop-' + id);

function instance({ pid, id, port, rpc }, dir) {
  return createHash('sha256')
    .update(JSON.stringify([root, dir, pid, id, port, rpc]))
    .digest('hex');
}

// Only the detached Vite process sets this header, on the real app response.
async function serve(dir, port, id) {
  const { createServer } = await import('vite');
  const identity = instance({ pid: process.pid, id, port, rpc: process.env.LOVE20_RPC }, dir);
  const server = await createServer({
    root,
    mode: 'development',
    server: {
      host,
      port,
      strictPort: true,
      headers: { [header]: identity },
      watch: { ignored: ['**/.local/**'] },
    },
  });
  // Let this instance close itself. A PID in a stale file may have been reused.
  const marker = stopFile(dir, id);
  const timer = setInterval(async () => {
    if (!existsSync(marker)) return;
    clearInterval(timer);
    await server.close();
    rmSync(marker, { force: true });
    process.exit(0);
  }, 200);
  timer.unref();
  await server.listen();
  server.printUrls();
}

function probe(port) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535 || port === 8545) {
    throw Error('无效的前端端口 ' + port);
  }
  return new Promise((resolve) => {
    const req = request(
      {
        host,
        port,
        method: 'HEAD',
        path: '/index.html',
        agent: false,
        signal: AbortSignal.timeout(1500),
      },
      (response) => {
        response.resume();
        resolve(response.statusCode === 200 ? response.headers[header] : undefined);
      },
    );
    // A timeout, a non-HTTP listener or an unexpected response all mean occupied.
    req.on('error', (error) => resolve(error.code === 'ECONNREFUSED' ? null : undefined));
    req.end();
  });
}

function readRecord(dir) {
  try {
    return JSON.parse(readFileSync(record(dir), 'utf8')) ?? {};
  } catch (error) {
    if (error.code === 'ENOENT') return;
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}

async function inspect({ port, rpc, dir }, saved) {
  const current = await probe(port);
  if (current === null) return { state: saved === undefined ? 'stopped' : 'stale' };
  if (
    !current ||
    saved?.root !== root ||
    saved.port !== port ||
    !Number.isSafeInteger(saved.pid) ||
    saved.pid <= 0 ||
    typeof saved.id !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(saved.id) ||
    current !== instance(saved, dir)
  ) {
    return { state: 'occupied', detail: '端口 ' + port + ' 已由其他服务占用' };
  }
  if (saved.rpc !== rpc) {
    return { state: 'mismatch', pid: saved.pid, detail: '当前前端 RPC 为 ' + saved.rpc };
  }
  return { state: 'running', pid: saved.pid };
}

export async function webStatus(options) {
  return inspect(options, readRecord(options.dir));
}

export async function startWeb({ port, rpc, dir }) {
  const options = { port, rpc, dir };
  const status = await webStatus(options);
  if (status.state === 'running') return status;
  if (status.state === 'occupied' || status.state === 'mismatch') throw Error(status.detail);
  mkdirSync(dir, { recursive: true });
  const id = randomUUID();
  const log = join(dir, 'web.log');
  const fd = openSync(log, 'a');
  let child;
  try {
    child = spawn(process.execPath, [script, 'serve', dir, String(port), id], {
      cwd: root,
      detached: true,
      stdio: ['ignore', fd, fd],
      // Vite normally shuts down on EOF from stdin.
      env: {
        ...process.env,
        CI: 'true',
        E2E_PORT: '',
        NODE_ENV: 'development',
        LOVE20_TARGET: 'dev',
        LOVE20_RPC: rpc,
      },
    });
    await once(child, 'spawn');
    child.unref();
  } finally {
    closeSync(fd);
  }
  try {
    const file = record(dir);
    writeFileSync(file + '.tmp', JSON.stringify({ root, id, port, rpc, pid: child.pid }));
    renameSync(file + '.tmp', file);
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
      await delay(100);
      const ready = await webStatus(options);
      if (ready.state === 'running' && ready.pid === child.pid) return ready;
    }
    throw Error('前端启动失败，请查看 ' + log);
  } catch (error) {
    child.kill();
    throw error;
  }
}

export async function stopWeb(options) {
  const { dir } = options;
  const saved = readRecord(dir);
  const status = await inspect(options, saved);
  if (status.state === 'occupied' || status.state === 'stopped') return status;
  if (status.pid) {
    const marker = stopFile(dir, saved.id);
    writeFileSync(marker, '', { flag: 'a' });
    const deadline = Date.now() + 10_000;
    while (existsSync(marker)) {
      if (Date.now() >= deadline) throw Error('前端停止超时，请查看 ' + join(dir, 'web.log'));
      await delay(100);
    }
  }
  rmSync(record(dir), { force: true });
  return { state: 'stopped' };
}

if (process.argv[1] === script && process.argv[2] === 'serve') {
  await serve(process.argv[3], Number(process.argv[4]), process.argv[5]);
}
