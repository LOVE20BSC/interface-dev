import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAddress, zeroAddress } from 'viem';

const required = [
  'Launch',
  'MemberNFT',
  'LOVE20Token',
  'Mint',
  'Vote',
  'Stake',
  'Phase',
  'Submit',
  'Multicall3',
  'GroupManager',
  'GroupJoin',
  'GroupActionExecutor',
  'LpExecutor',
  'GroupServiceExecutor',
  'GroupChat',
  'AirdropDistributor',
  'GroupMemberRelation',
  'GroupActionGovManager',
  'GroupActionMainManager',
  'GroupAdmin',
  'GroupMember',
  'GroupChatBanList',
  'AdminBanSource',
  'GovVotedBanSource',
  'GroupMemberScopeSource',
  'GroupJoinScopeSource',
  'TokenMainManager',
  'TokenGovManager',
  'BatchTransfer',
  'LOVE20Hub',
  'UniswapV2Factory',
  'UniswapV2Pair',
  'UniswapV2Router02',
  'WETH9',
];
const roleIds = new Set(['partner', 'member', 'owner', 'provider', 'governor', 'verifier']);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const formatted = (value) => JSON.stringify(value, null, 2) + '\n';

function read(file, target) {
  assert(existsSync(file), 'Missing ' + target + ' deployment file: ' + file);
  return readFileSync(file);
}

function decimal(value, field) {
  assert(typeof value === 'string' || Number.isSafeInteger(value), 'Invalid ' + field);
  assert(/^(0|[1-9]\d*)$/.test(value) && BigInt(value) < 2n ** 256n, 'Invalid ' + field);
  return String(value);
}

// A matching manifest hash alone can still describe the old six-argument deployment.
function verifyScoringAbi(abi) {
  const scores = abi.find((item) => item.type === 'function' && item.name === 'submitOriginScores');
  assert.deepEqual(
    scores?.inputs.map((input) => input.type),
    ['address', 'uint256', 'uint256', 'uint256', 'uint256', 'uint256[]', 'uint256'],
    'GroupActionExecutor.submitOriginScores requires a trailing uint256 expectedRound',
  );
  const mismatch = abi.find((item) => item.type === 'error' && item.name === 'RoundNotCurrent');
  assert.deepEqual(
    mismatch?.inputs.map((input) => input.type),
    ['uint256', 'uint256'],
    'GroupActionExecutor requires RoundNotCurrent(uint256,uint256)',
  );
}

function publicScenarios(source, deployment) {
  if (deployment) {
    assert.equal(source.chainId, deployment.chainId, 'Scenario chain ID differs');
    assert.equal(source.deployBlock, deployment.deployBlock, 'Scenario deployment block differs');
  }
  const round = decimal(source.round, 'scenario round');
  assert(Array.isArray(source.roles), 'Missing scenario roles');
  const seen = new Set();
  const roles = source.roles.map(({ id, address, name, memberId }) => {
    assert(roleIds.has(id) && !seen.has(id), 'Unknown or duplicate scenario role');
    seen.add(id);
    assert(getAddress(address) !== zeroAddress, 'Invalid role address');
    assert(typeof name === 'string' && name.trim(), 'Invalid role name');
    const member = decimal(memberId, 'member ID');
    assert(member !== '0', 'Invalid member ID');
    return { id, address, name, memberId: member };
  });
  return { round, roles };
}

function rpcUrl(target, deployment, endpoint = process.env.LOVE20_RPC) {
  const local = target === 'dev';
  const rpc = endpoint ?? (local ? 'http://127.0.0.1:8571' : deployment.rpcUrl);
  assert(URL.canParse(rpc), 'Missing or invalid ' + target + ' RPC URL');
  const url = new URL(rpc);
  assert(!url.username && !url.password && !url.hash, 'Use an RPC URL without credentials');
  if (local) {
    assert(
      ['http:', 'https:'].includes(url.protocol) &&
        ['127.0.0.1', 'localhost'].includes(url.hostname) &&
        url.port &&
        url.port !== '8545' &&
        url.pathname === '/' &&
        !url.search,
      'Choose an isolated local Anvil port',
    );
  } else {
    assert(
      url.protocol === 'https:' && !/^(localhost\.?$|127\.|0\.|\[::1\])/.test(url.hostname),
      'The ' + target + ' deployment needs a public HTTPS RPC',
    );
  }
  return rpc;
}

// Stage the complete verified set. A second sync cannot publish over a live transaction.
export function publish(networks, files) {
  mkdirSync(networks, { recursive: true });
  const stage = join(networks, '.sync-dev');
  mkdirSync(stage);
  const replaced = [];
  try {
    mkdirSync(join(networks, 'dev'), { recursive: true });
    mkdirSync(join(networks, 'abis'), { recursive: true });
    for (const [path, data] of files) {
      const staged = join(stage, basename(path));
      writeFileSync(staged, data, { flag: 'wx' });
      if (existsSync(path)) copyFileSync(path, staged + '.old');
    }
    for (const path of files.keys()) {
      renameSync(join(stage, basename(path)), path);
      replaced.push(path);
    }
  } catch (error) {
    for (const path of replaced.reverse()) {
      const backup = join(stage, basename(path) + '.old');
      if (existsSync(backup)) renameSync(backup, path);
      else rmSync(path);
    }
    throw error;
  } finally {
    rmSync(stage, { recursive: true });
  }
}

// CLI checks and Vite use the same lock, ABI bytes and scenario allowlist.
export function catalog({
  target = process.env.LOVE20_TARGET ?? 'dev',
  root = '.',
  input,
  endpoint,
  dryRun = false,
} = {}) {
  assert(['dev', 'test', 'prod'].includes(target), 'LOVE20_TARGET must be dev, test or prod');
  const local = target === 'dev';
  const sync = input !== undefined;
  if (sync) assert(local, 'Anvil exports belong only to the dev target');
  const networks = resolve(root, 'networks');
  const directory = join(networks, target);
  const abiDirectory = join(local ? networks : directory, 'abis');
  const manifest = join(directory, 'manifest.json');
  const lock = join(directory, 'lock.json');
  const bytes = read(sync ? join(input, 'deployments/anvil31337_dev.json') : manifest, target);
  const data = JSON.parse(bytes);
  const { network, chainId, deployBlock, contracts } = data;
  const digest = hash(bytes);
  assert(typeof network === 'string' && network.trim(), 'Invalid deployment network');
  assert(Number.isSafeInteger(chainId) && chainId > 0, 'Invalid chain ID');
  assert(Number.isSafeInteger(deployBlock) && deployBlock >= 0, 'Invalid deployment block');
  if (local) {
    assert.equal(chainId, 31337);
    assert.equal(network, 'anvil31337_dev');
  } else {
    assert(chainId !== 31337 && network !== 'anvil31337_dev', 'Choose a public deployment');
  }
  const pinned = sync
    ? { profile: network, manifestSha256: digest }
    : JSON.parse(read(lock, target));
  if (!sync) {
    assert.equal(pinned.profile, network, 'Deployment profile differs from lock');
    assert.equal(pinned.manifestSha256, digest, 'Deployment changed, resync its entire export');
  }
  const rpc = rpcUrl(target, data, endpoint);
  const fingerprints = data.provenance?.abiSha256;
  assert(contracts && fingerprints, 'Missing contracts or ABI fingerprints');
  for (const name of required) {
    assert(contracts[name] && fingerprints[name], 'Missing ' + name);
  }
  const seen = new Set();
  const addresses = {};
  for (const [name, record] of Object.entries(contracts)) {
    const address = getAddress(record.address);
    assert(address !== zeroAddress && !seen.has(address), 'Invalid or duplicated instance ' + name);
    const block = record.blockNumber;
    assert(
      Number.isSafeInteger(block) && block >= 0 && block <= deployBlock,
      'Invalid deployment block ' + name,
    );
    seen.add(address);
    addresses[name] = address;
  }
  const abis = new Map();
  const sourceAbis = sync ? join(input, 'abis') : abiDirectory;
  for (const [name, sha] of Object.entries(fingerprints)) {
    assert(/^[a-zA-Z][a-zA-Z0-9_]*$/.test(name), 'Invalid ABI name');
    const file = name + '.json';
    const abi = read(join(sourceAbis, file), target);
    assert.equal(hash(abi), sha, 'ABI differs for ' + name);
    const entries = JSON.parse(abi);
    assert(Array.isArray(entries), 'Invalid ABI for ' + name);
    if (name === 'GroupActionExecutor') verifyScoringAbi(entries);
    abis.set(file, abi);
  }
  let scenarios = { round: '0', roles: [] };
  const snapshotPath = join(directory, 'airdrop.json');
  const snapshotSource = sync ? join(input, 'airdrop', network + '.json') : snapshotPath;
  let snapshot = null;
  if (local) {
    if (existsSync(snapshotSource)) {
      const dataFile = JSON.parse(read(snapshotSource, target));
      if (dataFile) {
        assert.equal(
          dataFile.merkleRoot,
          data.airdropDistributor.merkleRoot,
          'Airdrop root differs from deployment',
        );
        assert.equal(
          dataFile.entries.length,
          Number(data.airdropDistributor.accountCount),
          'Incomplete airdrop',
        );
        const entries = dataFile.entries.map(({ account, share, proof }) => {
          assert(typeof share === 'string' && /^[1-9][0-9]*$/.test(share), 'Invalid airdrop share');
          assert(
            Array.isArray(proof) &&
              proof.every((node) => typeof node === 'string' && /^0x[0-9a-fA-F]{64}$/.test(node)),
            'Invalid proof bytes',
          );
          return { account: getAddress(account), share, proof };
        });
        snapshot = { merkleRoot: dataFile.merkleRoot, entries };
      }
    }
    const source = join(sync ? input : directory, 'scenarios.json');
    if (!sync || existsSync(source)) {
      scenarios = publicScenarios(JSON.parse(read(source, target)), sync ? data : undefined);
    }
  }
  const files = new Map();
  if (sync) {
    for (const [file, abi] of abis) files.set(join(abiDirectory, file), abi);
    files.set(manifest, bytes);
    files.set(snapshotPath, formatted(snapshot));
    files.set(join(directory, 'scenarios.json'), formatted(scenarios));
    files.set(lock, formatted(pinned));
    if (!dryRun) publish(networks, files);
  }
  const deployment = { target, network, chainId, rpc, addresses, block: deployBlock, digest };
  if (dryRun) return { deployment, scenarios, abis, snapshot, bytes, pinned, files };
  return { deployment, scenarios, abis };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, input = '../anvil/export'] = process.argv.slice(2).filter((arg) => arg !== '--');
  assert(command === 'sync' || command === 'check', 'Use catalog.mjs sync [export] or check');
  const { deployment, abis } = catalog(command === 'sync' ? { input } : {});
  console.log(
    deployment.network,
    Object.keys(deployment.addresses).length,
    'contracts and libraries,',
    abis.size,
    'verified ABIs',
  );
}
