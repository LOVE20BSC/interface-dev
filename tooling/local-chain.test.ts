import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { chainStatus, ensureChain, stopChain } from './local-chain.mjs';

vi.mock('node:net', async (original) => ({
  ...(await original<typeof import('node:net')>()),
  createServer: vi.fn(),
}));

const options = { port: 8733, pinned: true, anvilDir: '' };
let pid: string;
let log: string;

beforeEach(() => {
  options.anvilDir = mkdtempSync(join(tmpdir(), 'love20-chain-'));
  const runtime = join(options.anvilDir, '.anvil', String(options.port));
  mkdirSync(runtime, { recursive: true });
  mkdirSync(join(options.anvilDir, 'script'));
  pid = join(runtime, 'anvil.pid');
  log = join(options.anvilDir, 'calls');
  writeFileSync(
    join(options.anvilDir, 'script/local.sh'),
    '[ "$1" = check-owner ] && [ "$2" = 8733 ]',
  );
  vi.mocked(createServer).mockImplementation(
    () =>
      Object.assign(new EventEmitter(), {
        listen: (_: unknown, ready: () => void) => ready(),
        close: (done: () => void) => done(),
      }) as Server,
  );
});

afterEach(() => {
  rmSync(options.anvilDir, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it.each([0, 8545, '8545', '8733', 8733.5, 65536, NaN])(
  'rejects port %s before probing',
  async (port) => {
    for (const operation of [chainStatus, ensureChain, stopChain])
      await expect(operation({ ...options, port })).rejects.toThrow('8545');
    expect(createServer).not.toHaveBeenCalled();
  },
);

it('refuses an occupied port even with an old PID file', async () => {
  writeFileSync(pid, 'stale');
  writeFileSync(join(options.anvilDir, 'script/local.sh'), 'exit 1');
  vi.mocked(createServer).mockImplementation(() => {
    const server = new EventEmitter();
    return Object.assign(server, {
      listen: () => server.emit('error', { code: 'EADDRINUSE' }),
    }) as Server;
  });
  expect(await chainStatus(options)).toMatchObject({ state: 'occupied' });
  await expect(ensureChain(options)).rejects.toThrow('占用');
  await expect(stopChain(options)).rejects.toThrow('占用');
  expect(readFileSync(pid, 'utf8')).toBe('stale');
});

function fakeMake(failure: 'bootstrap' | 'scenarios' | 'replace' | 'phase-resume') {
  writeFileSync(
    join(options.anvilDir, 'Makefile'),
    [
      'pid = .anvil/$(PORT)/anvil.pid',
      'bootstrap:',
      '\t@echo bootstrap $(PORT) $(PINNED) >> calls',
      '\t@echo 42 original > $(pid)',
      "\t@echo 'anvil up (pid 42, automine)'",
      ...(failure === 'bootstrap' ? ['\t@exit 1'] : []),
      'scenarios:',
      '\t@echo scenarios >> calls',
      ...(failure === 'replace' ? ['\t@echo 42 new-process > $(pid)'] : []),
      ...(failure === 'phase-resume' ? [] : ['\t@exit 1']),
      'scenarios-chat scenarios-check phase-resume:',
      '\t@echo $@ >> calls',
      '\t@test "$@" != phase-resume',
      'stop:',
      '\t@echo stop >> calls',
      '\t@rm $(pid)',
      '',
    ].join('\n'),
  );
}

it('restores timed mining after scenario checks and handles a failed resume', async () => {
  fakeMake('phase-resume');
  await expect(ensureChain({ ...options, timedMining: true })).rejects.toThrow('make phase-resume');
  expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual([
    'bootstrap 8733 1',
    'scenarios',
    'scenarios-chat',
    'scenarios-check',
    'phase-resume',
    'stop',
  ]);
});

it.each(['bootstrap', 'scenarios'] as const)(
  'stops its incomplete %s attempt so the next start can retry',
  async (failure) => {
    fakeMake(failure);
    for (let i = 0; i < 2; i++) {
      await expect(ensureChain(options)).rejects.toThrow('make ' + failure + ' PORT=8733');
      expect(existsSync(pid)).toBe(false);
    }
    const steps = failure === 'bootstrap' ? '' : 'scenarios\n';
    expect(readFileSync(log, 'utf8')).toBe(('bootstrap 8733 1\n' + steps + 'stop\n').repeat(2));
  },
);

it('leaves a replaced process and a pre-existing incomplete chain for explicit stop', async () => {
  fakeMake('replace');
  await expect(ensureChain(options)).rejects.toThrow('make scenarios PORT=8733');
  expect(await chainStatus(options)).toMatchObject({ state: 'incomplete' });
  await expect(stopChain(options, '42 original')).rejects.toThrow('更换进程');
  await expect(ensureChain(options)).rejects.toThrow('anvil31337_dev.json');
  expect(readFileSync(log, 'utf8')).toBe('bootstrap 8733 1\nscenarios\n');
  expect(await stopChain(options)).toEqual({ state: 'stopped' });
  expect(await stopChain(options)).toEqual({ state: 'stopped' });
  expect(readFileSync(log, 'utf8')).toBe('bootstrap 8733 1\nscenarios\nstop\n');
});
