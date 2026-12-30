import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { catalog, publish } from './catalog.mjs';

// Anvil's verification report is the only export with runtime code fingerprints.
function runtimeHashes(input, addresses) {
  const report = readFileSync(join(input, 'VERIFIED.md'), 'utf8');
  const hashes = {};
  for (const row of report.split('\n')) {
    const [, name, address, size, hash, status] = row.split('|').map((cell) => cell.trim());
    if (!Object.hasOwn(addresses, name)) continue;
    assert(
      !Object.hasOwn(hashes, name) &&
        address?.toLowerCase() === '`' + addresses[name].toLowerCase() + '`' &&
        /^[1-9][0-9]*$/.test(size) &&
        /^`0x[0-9a-fA-F]{64}`$/.test(hash) &&
        status === 'PASS',
      'VERIFIED.md 中的运行时代码记录无效: ' + name,
    );
    hashes[name] = hash.slice(1, -1).toLowerCase();
  }
  for (const name of Object.keys(addresses)) {
    assert(Object.hasOwn(hashes, name), 'VERIFIED.md 缺少运行时代码哈希: ' + name);
  }
  return hashes;
}

function configuration(bytes) {
  // Some exported token amounts are JSON integers above Number.MAX_SAFE_INTEGER.
  const integer = new Intl.NumberFormat('en-US', { useGrouping: false });
  const data = JSON.parse(bytes, (_, value, context) =>
    typeof value === 'number' && !Number.isSafeInteger(value)
      ? integer.format(context.source)
      : value,
  );
  delete data.rpcUrl;
  delete data.airdropDistributor.snapshotFile;
  delete data.provenance.repos;
  delete data.provenance.version;
  return data;
}

function plan({ root, anvilDir, port }, repair = false) {
  assert(
    Number.isInteger(port) && port > 0 && port <= 65535 && port !== 8545,
    '请选择独立的本地 Anvil 端口',
  );
  const input = join(anvilDir, '.anvil', String(port), 'export');
  if (!existsSync(input)) return { state: 'missing', detail: '缺少 Anvil 导出目录 ' + input };
  const options = { target: 'dev', root, dryRun: true, endpoint: 'http://127.0.0.1:' + port };
  const networks = resolve(root, 'networks');
  const directory = join(networks, 'dev');
  const manifest = join(directory, 'manifest.json');
  let source, runtimeKeccak256;
  try {
    source = catalog({ ...options, input });
    assert(source.scenarios.roles.length === 6, 'scenarios.json 缺少开发网场景角色');
    assert(source.snapshot, '缺少开发网空投快照');
    runtimeKeccak256 = runtimeHashes(input, source.deployment.addresses);
  } catch (cause) {
    throw new Error('Anvil 导出校验失败 (' + input + '): ' + cause.message, { cause });
  }

  let current;
  if (existsSync(manifest)) {
    try {
      current = catalog(options);
    } catch (cause) {
      if (!repair) throw new Error('开发网副本校验失败: ' + cause.message, { cause });
    }
  }
  const { files, pinned } = source;
  const changes = [];
  if (!current) {
    changes.push('开发网副本');
  } else {
    if (isDeepStrictEqual(configuration(current.bytes), configuration(source.bytes))) {
      // Preserve the existing raw manifest and lock when only export metadata changed.
      files.delete(manifest);
      pinned.manifestSha256 = current.pinned.manifestSha256;
    } else changes.push('部署配置或 ABI');
    if (!isDeepStrictEqual(current.scenarios, source.scenarios)) changes.push('场景');
    if (!isDeepStrictEqual(current.snapshot, source.snapshot)) changes.push('空投快照');
    const baseline = current.pinned.runtimeKeccak256;
    if (baseline !== undefined && !isDeepStrictEqual(baseline, runtimeKeccak256)) {
      changes.push('运行时代码哈希');
    }
  }
  const lock = join(directory, 'lock.json');
  const nextLock = { ...current?.pinned, ...pinned, runtimeKeccak256 };
  if (isDeepStrictEqual(current?.pinned, nextLock)) files.delete(lock);
  else files.set(lock, JSON.stringify(nextLock, null, 2) + '\n');
  const status = changes.length
    ? { state: 'different', detail: changes.join('、') + '与 Anvil 导出不一致' }
    : { state: 'current' };
  return { ...status, networks, files };
}

export async function inspectSync(options) {
  const { state, detail } = plan(options);
  return detail ? { state, detail } : { state };
}

export async function syncDeployment(options) {
  const { networks, files, detail } = plan(options, true);
  if (!files) throw new Error(detail);
  for (const [path, bytes] of files) {
    if (existsSync(path) && readFileSync(path).equals(Buffer.from(bytes))) files.delete(path);
  }
  if (files.size) publish(networks, files);
  return { state: 'current' };
}
