import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { catalog } from './catalog.mjs';

const hash = (data: string) => createHash('sha256').update(data).digest('hex');
const read = (file: string) => readFileSync(file, 'utf8');
const devManifest = read('networks/dev/manifest.json');
const role = {
  id: 'member',
  address: '0x1111111111111111111111111111111111111111',
  name: 'Local participant',
  memberId: '1234567890123456789012',
};
let root: string;
let input: string;
let manifest: string;
let scenario: string;

beforeEach(() => {
  vi.stubEnv('LOVE20_TARGET', 'dev');
  vi.stubEnv('LOVE20_RPC', undefined);
  root = mkdtempSync(join(tmpdir(), 'love20-catalog-'));
  input = join(root, 'export');
  manifest = join(input, 'deployments/anvil31337_dev.json');
  scenario = join(input, 'scenarios.json');
  mkdirSync(join(input, 'deployments'), { recursive: true });
  cpSync('networks/abis', join(input, 'abis'), { recursive: true });
  writeFileSync(manifest, devManifest);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function snapshot() {
  const directory = join(root, 'networks');
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map(({ parentPath, name }) => [name, hash(read(join(parentPath, name)))])
    .sort();
}

it('publishes only the four public role fields and keeps the raw deployment pinned across retries', () => {
  const { chainId, deployBlock } = JSON.parse(devManifest);
  const source = {
    chainId,
    deployBlock,
    round: '9',
    roles: [{ ...role, privateKey: 'discard-me' }],
  };
  writeFileSync(scenario, JSON.stringify(source));
  catalog({ root, input });
  const first = snapshot();
  const stored = read(join(root, 'networks/dev/scenarios.json'));
  expect(JSON.parse(stored)).toEqual({ round: '9', roles: [role] });
  expect(catalog({ root }).deployment.digest).toBe(hash(devManifest));
  catalog({ root, input });
  expect(snapshot()).toEqual(first);
});

it('keeps the previous ABI, manifest, lock and empty role set on late validation errors', () => {
  catalog({ root, input });
  const previous = snapshot();
  const data = JSON.parse(devManifest);
  const phase = join(input, 'abis/Phase.json');
  writeFileSync(phase, read(phase) + '\n');
  expect(() => catalog({ root, input })).toThrow('ABI differs for Phase');
  data.provenance.abiSha256.Phase = hash(read(phase));
  writeFileSync(manifest, JSON.stringify(data));
  const source = { chainId: data.chainId, deployBlock: data.deployBlock, round: '9' };
  writeFileSync(scenario, JSON.stringify({ ...source, roles: [{ ...role, memberId: '0' }] }));
  expect(() => catalog({ root, input })).toThrow('Invalid member ID');
  writeFileSync(
    scenario,
    JSON.stringify({ ...source, deployBlock: data.deployBlock + 1, roles: [role] }),
  );
  expect(() => catalog({ root, input })).toThrow('Scenario deployment block differs');
  expect(snapshot()).toEqual(previous);
  expect(catalog({ root }).scenarios).toEqual({ round: '0', roles: [] });
});

it('rejects mismatched locks, the manual Anvil endpoint and public Anvil sync', () => {
  catalog({ root, input });
  vi.stubEnv('LOVE20_RPC', 'http://127.0.0.1:8545');
  expect(() => catalog({ root })).toThrow('isolated local Anvil port');
  expect(() => catalog({ root, input, target: 'test' })).toThrow('only to the dev target');
  writeFileSync(join(root, 'networks/dev/manifest.json'), devManifest + '\n');
  expect(() => catalog({ root })).toThrow('Deployment changed');
});

it.each(['test', 'prod'])('builds %s from its own pinned ABI and excludes local data', (target) => {
  catalog({ root, input });
  expect(() => catalog({ root, target })).toThrow('Missing ' + target + ' deployment file');
  const directory = join(root, 'networks', target);
  mkdirSync(directory);
  const data = JSON.parse(devManifest);
  data.network = 'bsc56_' + target;
  data.chainId = 56;
  data.rpcUrl = 'https://rpc.' + target + '.example';
  const marker = 'phase_' + target;
  const abi = JSON.stringify([{ type: 'function', name: marker }]);
  data.provenance.abiSha256.Phase = hash(abi);
  const bytes = JSON.stringify(data);
  writeFileSync(join(directory, 'manifest.json'), bytes);
  writeFileSync(
    join(directory, 'lock.json'),
    JSON.stringify({ profile: data.network, manifestSha256: hash(bytes) }),
  );
  expect(() => catalog({ root, target })).toThrow('Missing ' + target + ' deployment file');
  cpSync(join(input, 'abis'), join(directory, 'abis'), { recursive: true });
  writeFileSync(join(directory, 'abis/Phase.json'), abi);
  writeFileSync(join(directory, 'scenarios.json'), 'unreadable');
  writeFileSync(join(root, 'networks/dev/scenarios.json'), 'unreadable');
  expect(catalog({ root, target }).scenarios.roles).toEqual([]);
  mkdirSync(join(root, 'apps'));
  writeFileSync(join(root, 'index.html'), '<script type="module" src="/apps/main.js"></script>');
  writeFileSync(
    join(root, 'apps/main.js'),
    [
      "import phase from '../networks/abis/Phase.json';",
      'console.log(phase, __DEPLOYMENT__.rpc, __SCENARIOS__.roles);',
      "if (__LOCAL__) console.log('anvil_mine');",
    ].join('\n'),
  );
  execFileSync(
    process.execPath,
    [resolve('node_modules/vite/bin/vite.js'), 'build', '--config', resolve('vite.config.ts')],
    {
      cwd: root,
      env: { ...process.env, LOVE20_TARGET: target },
    },
  );
  const html = read(join(root, 'dist/index.html'));
  expect(html).toContain('src="./assets/');
  const assets = join(root, 'dist/assets');
  const code = readdirSync(assets)
    .map((file) => read(join(assets, file)))
    .join('');
  expect(code).toContain(marker);
  expect(code).toContain(data.rpcUrl);
  expect(code).not.toContain('anvil_mine');
});
