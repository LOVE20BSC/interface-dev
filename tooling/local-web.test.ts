import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startWeb, stopWeb, webStatus } from './local-web.mjs';

// Unit tests use no sockets or child processes, even when a port happens to be in use.
let response: string | null;
vi.mock('node:http', () => ({
  request: vi.fn((_, send) => {
    const req = new EventEmitter();
    return Object.assign(req, {
      end() {
        if (response === null) req.emit('error', { code: 'ECONNREFUSED' });
        else send({ statusCode: 200, headers: { 'x-love20-web': response }, resume() {} });
      },
    });
  }),
}));

const port = 5377;
const rpc = 'http://127.0.0.1:5378';
const root = resolve('.');
const pid = process.pid;
const id = randomUUID();
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'love20-web-'));
  response = null;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('clears an abandoned or interrupted record and leaves repeated stops harmless', async () => {
  const options = { port, rpc, dir };
  expect(await webStatus(options)).toEqual({ state: 'stopped' });
  writeFileSync(join(dir, 'web.json'), '{');
  expect(await webStatus(options)).toEqual({ state: 'stale' });
  expect(await stopWeb(options)).toEqual({ state: 'stopped' });
  expect(await stopWeb(options)).toEqual({ state: 'stopped' });
  expect(readdirSync(dir)).toEqual([]);
});

it('reuses only the matching project, PID, port and instance, and reports RPC conflicts', async () => {
  const options = { port, rpc, dir };
  const file = join(dir, 'web.json');
  const saved = { root, pid, id, port, rpc };
  response = createHash('sha256')
    .update(JSON.stringify([root, dir, pid, id, port, rpc]))
    .digest('hex');
  expect(await stopWeb(options)).toMatchObject({ state: 'occupied' });
  for (const change of [
    { root: tmpdir() },
    { port: port + 1 },
    { pid: pid + 1 },
    { id: randomUUID() },
  ]) {
    writeFileSync(file, JSON.stringify({ ...saved, ...change }));
    expect(await stopWeb(options)).toMatchObject({ state: 'occupied' });
    expect(readdirSync(dir)).toEqual(['web.json']);
    await expect(startWeb(options)).rejects.toThrow(/5377/);
  }
  writeFileSync(file, JSON.stringify(saved));
  expect(await startWeb(options)).toEqual({ state: 'running', pid });
  const other = { ...options, rpc: 'http://localhost:5378' };
  expect(await webStatus(other)).toMatchObject({ state: 'mismatch', pid });
  await expect(startWeb(other)).rejects.toThrow(/RPC/);
});

it('rejects the manual chain port before making an HTTP request', async () => {
  await expect(webStatus({ port: 8545, rpc, dir })).rejects.toThrow(/8545/);
});
