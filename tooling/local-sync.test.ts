import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { inspectSync, syncDeployment } from './local-sync.mjs';

const read = (file: string) => readFileSync(file, 'utf8');
const json = (file: string) => JSON.parse(read(file));
const port = 8726;
const hash = '0x' + '1'.repeat(64);
let options: { root: string; anvilDir: string; port: number };
let input: string, dev: string, manifest: string, report: string, lock: string;

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), 'love20-local-sync-'));
  const anvilDir = join(root, 'anvil');
  options = { root, anvilDir, port };
  input = join(anvilDir, '.anvil', String(port), 'export');
  dev = join(root, 'networks/dev');
  manifest = join(input, 'deployments/anvil31337_dev.json');
  report = join(input, 'VERIFIED.md');
  lock = join(dev, 'lock.json');
  mkdirSync(join(input, 'deployments'), { recursive: true });
  mkdirSync(join(input, 'airdrop'));
  cpSync('networks/dev', dev, { recursive: true });
  cpSync('networks/abis', join(root, 'networks/abis'), { recursive: true });
  cpSync('networks/abis', join(input, 'abis'), { recursive: true });
  cpSync(join(dev, 'airdrop.json'), join(input, 'airdrop/anvil31337_dev.json'));
  const { profile, manifestSha256 } = json(lock);
  writeFileSync(lock, JSON.stringify({ profile, manifestSha256 }));
  const data = json(join(dev, 'manifest.json'));
  data.provenance.repos = { core: { commit: 'other' } };
  data.airdropDistributor.snapshotFile = '/another/export/airdrop.json';
  data.rpcUrl = 'http://127.0.0.1:' + port;
  writeFileSync(manifest, JSON.stringify(data));
  const { chainId, deployBlock } = data;
  const scenarios = json(join(dev, 'scenarios.json'));
  scenarios.roles[0].localOnly = 'discard';
  writeFileSync(
    join(input, 'scenarios.json'),
    JSON.stringify({ chainId, deployBlock, ...scenarios }),
  );
  const entries: Record<string, { address: string }> = data.contracts;
  const rows = Object.entries(entries).map(
    ([name, { address }]) => '| ' + name + ' | `' + address + '` | 10 | `' + hash + '` | PASS |',
  );
  writeFileSync(report, rows.join('\n'));
});

afterEach(() => rmSync(options.root, { recursive: true, force: true }));

it('keeps inspection read-only and pins runtime hashes on explicit sync only', async () => {
  const copy = join(dev, 'manifest.json');
  const before = [copy, lock].map((file) => statSync(file).ino);
  expect(await inspectSync(options)).toEqual({ state: 'current' });
  expect([copy, lock].map((file) => statSync(file).ino)).toEqual(before);
  await syncDeployment(options);
  const baseline = json(lock);
  expect(baseline.runtimeKeccak256.Launch).toBe(hash);
  expect(statSync(copy).ino).toBe(before[0]);
  expect(read(join(dev, 'scenarios.json'))).not.toContain('discard');
  const inode = statSync(lock).ino;
  await syncDeployment(options);
  expect(statSync(lock).ino).toBe(inode);
  writeFileSync(report, read(report).replace(hash, '0x' + '2'.repeat(64)));
  expect(await inspectSync(options)).toMatchObject({ state: 'different', detail: /运行时代码/ });
  expect(json(lock)).toEqual(baseline);
  await syncDeployment(options);
  expect(await inspectSync(options)).toEqual({ state: 'current' });
  expect(statSync(copy).ino).toBe(before[0]);
});

it('distinguishes an absent export, an incomplete export and an empty client checkout', async () => {
  const other = { ...options, port: port + 1 };
  expect(await inspectSync(other)).toMatchObject({ state: 'missing' });
  await expect(syncDeployment(other)).rejects.toThrow('缺少 Anvil');
  await expect(inspectSync({ ...options, port: 8545 })).rejects.toThrow('独立');
  rmSync(join(options.root, 'networks'), { recursive: true });
  expect(await inspectSync(options)).toMatchObject({ state: 'different' });
  expect(existsSync(dev)).toBe(false);
  await syncDeployment(options);
  expect(await inspectSync(options)).toEqual({ state: 'current' });
  rmSync(join(input, 'scenarios.json'));
  await expect(inspectSync(options)).rejects.toThrow('scenarios.json');
});

it('syncs public scenarios and snapshot entries independently of manifest provenance', async () => {
  const scenarioFile = join(input, 'scenarios.json');
  const snapshotFile = join(input, 'airdrop/anvil31337_dev.json');
  const scenarios = json(scenarioFile);
  scenarios.round = String(BigInt(scenarios.round) + 1n);
  writeFileSync(scenarioFile, JSON.stringify(scenarios));
  const snapshot = json(snapshotFile);
  snapshot.entries.reverse();
  writeFileSync(snapshotFile, JSON.stringify(snapshot));
  expect(await inspectSync(options)).toMatchObject({ state: 'different', detail: /场景、空投/ });
  await syncDeployment(options);
  expect(json(join(dev, 'scenarios.json')).round).toBe(scenarios.round);
  expect(read(join(dev, 'scenarios.json'))).not.toContain('discard');
  expect(json(join(dev, 'airdrop.json'))).toEqual(snapshot);
  expect(await inspectSync(options)).toEqual({ state: 'current' });
});

it('detects changes in one atomic unit, ABI fingerprints and deployment parameters', async () => {
  const raw = read(join(dev, 'manifest.json'));
  const changed = raw.replace(
    /("remainingAmount": )(\d+)/,
    (_, prefix, n) => prefix + (BigInt(n) + 1n),
  );
  writeFileSync(manifest, changed);
  expect(await inspectSync(options)).toMatchObject({ state: 'different' });
  const data = JSON.parse(raw);
  data.params.phaseTargetSeconds++;
  writeFileSync(manifest, JSON.stringify(data));
  expect(await inspectSync(options)).toMatchObject({ state: 'different' });
  const abi = join(input, 'abis/Phase.json');
  writeFileSync(abi, read(abi) + '\n');
  await expect(syncDeployment(options)).rejects.toThrow('ABI differs for Phase');
  expect(read(join(dev, 'manifest.json'))).toBe(raw);
  const next = JSON.parse(raw);
  next.provenance.abiSha256.Phase = createHash('sha256').update(read(abi)).digest('hex');
  writeFileSync(manifest, JSON.stringify(next));
  expect(await inspectSync(options)).toMatchObject({ state: 'different', detail: /ABI/ });
  await syncDeployment(options);
  expect(await inspectSync(options)).toEqual({ state: 'current' });
});

it('rejects incomplete verification and a report for another deployment before publishing', async () => {
  const original = read(lock);
  const rows = read(report);
  writeFileSync(report, rows.split('\n').slice(1).join('\n'));
  await expect(inspectSync(options)).rejects.toThrow('VERIFIED.md');
  writeFileSync(
    report,
    rows.replace(json(manifest).contracts.Launch.address, '0x' + 'f'.repeat(40)),
  );
  await expect(syncDeployment(options)).rejects.toThrow('Launch');
  expect(read(lock)).toBe(original);
});

it('reports a corrupt client copy and repairs it only on explicit sync', async () => {
  const phase = join(options.root, 'networks/abis/Phase.json');
  writeFileSync(phase, 'broken');
  await expect(inspectSync(options)).rejects.toThrow('ABI differs for Phase');
  expect(read(phase)).toBe('broken');
  await syncDeployment(options);
  expect(read(phase)).toBe(read(join(input, 'abis/Phase.json')));
  expect(await inspectSync(options)).toEqual({ state: 'current' });
});
