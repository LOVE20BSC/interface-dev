// Shared reader/adaptor for the anvil31337_dev export.
//
// `scripts/sync-anvil.mjs` writes the frontend artifacts from this module;
// `scripts/check-abis.mjs` regenerates the same bytes in memory and compares them with the
// committed files. Keeping both on one implementation is what makes "generate then commit" and
// the drift gate agree by construction (ADR-0002 §3, ADR-0004 §6).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { format, resolveConfig } from 'prettier';
import { encodeAbiParameters, keccak256 } from 'viem';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** The sibling anvil checkout and the export directory produced by `make bootstrap`. */
export const ANVIL_REPO_DIR = process.env.ANVIL_REPO_DIR
  ? resolve(process.env.ANVIL_REPO_DIR)
  : resolve(ROOT, '../anvil');
/** A copied export carries the same deployment provenance as the original. */
export const ANVIL_EXPORT_DIR = process.env.ANVIL_EXPORT_DIR
  ? resolve(process.env.ANVIL_EXPORT_DIR)
  : resolve(ANVIL_REPO_DIR, 'export');

export const PROFILE = 'anvil31337_dev';
export const DEPLOYMENT_FILE = resolve(ANVIL_EXPORT_DIR, 'deployments', `${PROFILE}.json`);
export const ABIS_DIR = resolve(ANVIL_EXPORT_DIR, 'abis');
export const AIRDROP_FILE = resolve(ANVIL_EXPORT_DIR, 'airdrop', `${PROFILE}.json`);

export const FRONTEND_DEPLOYMENT_FILE = resolve(
  ROOT,
  'src/config/network/anvil31337_dev/network.json',
);
export const FRONTEND_ABIS_DIR = resolve(ROOT, 'src/config/abis');
export const FRONTEND_INDEX_FILE = resolve(FRONTEND_ABIS_DIR, 'index.ts');
export const FRONTEND_MANIFEST_FILE = resolve(FRONTEND_ABIS_DIR, 'manifest.json');
export const FRONTEND_AIRDROP_FILE = resolve(
  ROOT,
  'src/config/network/anvil31337_dev/airdrop.json',
);

const PRETTIER_CONFIG = (await resolveConfig(resolve(ROOT, 'src/config/abis/index.ts'))) ?? {};

/**
 * The app consumes these ABI modules (`src/config/abis/index.ts` re-exports them). The export
 * also carries ABIs the app does not call today (executors, ...): they stay in the
 * anvil export and in the manifest entry counts, but generating unused modules would only add dead
 * bytes. Add an entry here when a page starts using one.
 */
export const ABI_MODULES = [
  { file: 'member-nft.ts', exportName: 'memberNftAbi', contract: 'MemberNFT' },
  { file: 'love20-token.ts', exportName: 'love20TokenAbi', contract: 'LOVE20Token' },
  { file: 'launch.ts', exportName: 'launchAbi', contract: 'Launch' },
  { file: 'stake.ts', exportName: 'stakeAbi', contract: 'Stake' },
  { file: 'phase.ts', exportName: 'phaseAbi', contract: 'Phase' },
  { file: 'vote.ts', exportName: 'voteAbi', contract: 'Vote' },
  { file: 'submit.ts', exportName: 'submitAbi', contract: 'Submit' },
  { file: 'mint.ts', exportName: 'mintAbi', contract: 'Mint' },
  {
    file: 'airdrop-distributor.ts',
    exportName: 'airdropDistributorAbi',
    contract: 'AirdropDistributor',
  },
  {
    file: 'uniswap-v2-router02.ts',
    exportName: 'uniswapV2Router02Abi',
    contract: 'UniswapV2Router02',
  },
  { file: 'uniswap-v2-pair.ts', exportName: 'uniswapV2PairAbi', contract: 'UniswapV2Pair' },
  {
    file: 'uniswap-v2-factory.ts',
    exportName: 'uniswapV2FactoryAbi',
    contract: 'UniswapV2Factory',
  },
  { file: 'weth9.ts', exportName: 'weth9Abi', contract: 'WETH9' },
  { file: 'multicall3.ts', exportName: 'multicall3Abi', contract: 'Multicall3' },
  { file: 'batch-transfer.ts', exportName: 'batchTransferAbi', contract: 'BatchTransfer' },
  { file: 'love20-hub.ts', exportName: 'love20HubAbi', contract: 'LOVE20Hub' },
  // 已知执行器插件的结构化载荷（`/submit/new`、`/vote/:id`）用它核对回调接口，见 ADR-0016。
  { file: 'lp-executor.ts', exportName: 'lpExecutorAbi', contract: 'LpExecutor' },
  {
    file: 'group-action-executor.ts',
    exportName: 'groupActionExecutorAbi',
    contract: 'GroupActionExecutor',
  },
  {
    file: 'group-service-executor.ts',
    exportName: 'groupServiceExecutorAbi',
    contract: 'GroupServiceExecutor',
  },
];

/**
 * Which repository supplies each export ABI. `libs` contributes linked code without its own ABI.
 */
const REPO_ABIS = {
  core: [
    'LOVE20Token',
    'Phase',
    'Launch',
    'MemberNFT',
    'Stake',
    'Submit',
    'Vote',
    'Mint',
    'AirdropDistributor',
  ],
  action: ['LpExecutor', 'GroupActionExecutor', 'GroupServiceExecutor'],
  'group-chat': ['GroupActionMainManager', 'GroupActionGovManager', 'GroupChat'],
  libs: [],
  dex: ['UniswapV2Factory', 'UniswapV2Router02', 'UniswapV2Pair'],
  anvil: ['WETH9', 'Multicall3'],
  periphery: ['LOVE20Hub'],
  tools: ['BatchTransfer'],
};

export const ADDRESS_KEYS = {
  tokenAddress: 'LOVE20_TOKEN_ADDRESS',
  memberNFT: 'MEMBER_NFT_ADDRESS',
  stake: 'STAKE_ADDRESS',
  submit: 'SUBMIT_ADDRESS',
  vote: 'VOTE_ADDRESS',
  mint: 'MINT_ADDRESS',
  phase: 'PHASE_ADDRESS',
  launch: 'LAUNCH_ADDRESS',
  groupActionExecutor: 'GROUP_ACTION_EXECUTOR_ADDRESS',
  groupServiceExecutor: 'GROUP_SERVICE_EXECUTOR_ADDRESS',
  lpExecutor: 'LP_EXECUTOR_ADDRESS',
  groupChat: 'GROUP_CHAT_ADDRESS',
  groupChatMember: 'GROUP_MEMBER_ADDRESS',
  groupChatAdmin: 'GROUP_ADMIN_ADDRESS',
  weth: 'WETH_ADDRESS',
  factory: 'UNISWAP_V2_FACTORY_ADDRESS',
  router: 'UNISWAP_V2_ROUTER02_ADDRESS',
  multicall3: 'MULTICALL3_ADDRESS',
  airdropDistributor: 'AIRDROP_DISTRIBUTOR_ADDRESS',
  firstTokenAddress: 'LOVE20_TOKEN_ADDRESS',
  pair: 'UNISWAP_V2_PAIR_ADDRESS',
  batchTransfer: 'BATCH_TRANSFER_ADDRESS',
  hub: 'HUB_ADDRESS',
};

const HEX_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const GIT_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SHA256 = /^[0-9a-f]{64}$/;

export class ExportError extends Error {}

/**
 * Canonical serialization of an ABI array. The anvil exporter writes each
 * `export/abis/<Contract>.json` as exactly this text (2-space JSON + trailing
 * newline) and the deployment provenance hashes those bytes with sha256, so
 * this is the single definition of "ABI content fingerprint" in the repo:
 * `loadAnvilExport` and the offline conformance test both go through it instead
 * of keeping a second JSON.stringify/sha256 implementation that could drift.
 */
export function canonicalAbiText(abi) {
  return `${JSON.stringify(abi, null, 2)}\n`;
}

/** sha256 of {@link canonicalAbiText}(abi) — the value in `manifest.sources.*.abis.*.sha256`. */
export function abiSha256(abi) {
  return createHash('sha256').update(canonicalAbiText(abi)).digest('hex');
}

function fail(message) {
  throw new ExportError(message);
}

function readJsonText(path, label) {
  if (!existsSync(path)) {
    fail(
      `missing ${label}: ${path}\n` +
        '  Build the sibling chain first: make -C ../anvil bootstrap\n' +
        '  (then run `pnpm sync:anvil`).',
    );
  }
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    fail(`cannot read ${label}: ${path}\n  ${error.message}`);
  }
}

export function readJson(path, label) {
  return parseJson(readJsonText(path, label), path, label);
}

function parseJson(text, path, label) {
  try {
    return JSON.parse(text);
  } catch (error) {
    fail(`${label} is not valid JSON: ${path}\n  ${error.message}`);
  }
}

/**
 * Quotes JSON integer literals that cannot be represented exactly by `Number`
 * so `JSON.parse` keeps their decimal digits. The export writes uint256 values
 * (shares, amounts) as JSON numbers; a plain parse would round
 * 500000000000000000000000000 to 5e+26 and corrupt the deployment metadata.
 * Only literals outside strings are touched, and only plain integers (no
 * fraction/exponent).
 */
function quoteUnsafeIntegers(text) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === '-' || (char >= '0' && char <= '9')) {
      const start = index;
      if (char === '-') index += 1;
      while (index + 1 < text.length && text[index + 1] >= '0' && text[index + 1] <= '9') {
        index += 1;
      }
      const next = text[index + 1];
      const token = text.slice(start, index + 1);
      const digits = token.replace(/^-/, '');
      const plainlyIntegral = next !== '.' && next !== 'e' && next !== 'E';
      if (plainlyIntegral && digits.replace(/^0+/, '').length > 15) {
        out += `"${token}"`;
      } else {
        out += token;
      }
      continue;
    }
    out += char;
  }
  return out;
}

/** `readJson` for documents whose uint256 values must keep their exact digits. */
function readJsonExact(path, label) {
  const text = readJsonText(path, label);
  try {
    return JSON.parse(quoteUnsafeIntegers(text));
  } catch (error) {
    fail(`${label} is not valid JSON: ${path}\n  ${error.message}`);
  }
}

function requireString(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    fail(`${label} is missing or empty in the anvil export`);
  }
  return value;
}

function requireAddress(value, label) {
  if (typeof value !== 'string' || !HEX_ADDRESS.test(value)) {
    fail(`${label} is not a 0x-prefixed 20-byte address: ${JSON.stringify(value)}`);
  }
  return value;
}

function requireUint(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    fail(`${label} is not a non-negative safe integer: ${JSON.stringify(value)}`);
  }
  return value;
}

function requireHash(value, label) {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
    fail(`${label} is not a 0x-prefixed 32-byte hash: ${JSON.stringify(value)}`);
  }
  return value;
}

export function loadAnvilExport() {
  if (!existsSync(ANVIL_EXPORT_DIR)) {
    fail(
      `anvil export not found: ${ANVIL_EXPORT_DIR}\n` +
        '  Run `make -C ../anvil bootstrap` first; this script never invents addresses.',
    );
  }

  const deployment = readJsonExact(DEPLOYMENT_FILE, 'anvil deployment export');
  const { provenance } = deployment;
  if (provenance?.version !== 1) {
    fail('export has no supported deployment provenance. Bootstrap Anvil on a fresh local chain.');
  }
  const snapshot = readJson(AIRDROP_FILE, 'anvil airdrop snapshot');

  const chainId = requireUint(deployment.chainId, 'export.chainId');
  const deployBlock = requireUint(deployment.deployBlock, 'export.deployBlock');
  const network = requireString(deployment.network, 'export.network');
  const rpcUrl = requireString(deployment.rpcUrl, 'export.rpcUrl');
  const addresses = deployment.addresses;
  if (typeof addresses !== 'object' || addresses === null || Array.isArray(addresses)) {
    fail('export.addresses must be an object');
  }

  for (const [key, sourceKey] of Object.entries(ADDRESS_KEYS)) {
    requireAddress(addresses[sourceKey], `export.addresses.${sourceKey} (${key})`);
  }
  for (const [name, contract] of Object.entries(deployment.contracts ?? {})) {
    requireAddress(contract.address, `export.contracts.${name}.address`);
  }

  const abis = {};
  for (const contract of Object.values(REPO_ABIS).flat()) {
    const path = resolve(ABIS_DIR, `${contract}.json`);
    const text = readJsonText(path, `ABI ${contract}`);
    const abi = parseJson(text, path, `ABI ${contract}`);
    if (provenance.abiSha256?.[contract] !== abiSha256(abi)) {
      fail(`ABI ${contract} does not match the deployment provenance: ${path}`);
    }
    if (!Array.isArray(abi) || abi.length === 0) {
      fail(`ABI ${contract} must be a non-empty array (${path})`);
    }
    abis[contract] = abi;
  }

  return {
    deployment,
    provenance,
    snapshot,
    abis,
    chainId,
    deployBlock,
    network,
    rpcUrl,
    addresses,
  };
}

function requireDecimal(value, label) {
  const text =
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      ? String(value)
      : typeof value === 'string' && /^\d+$/.test(value)
        ? value
        : null;
  if (text === null) {
    fail(`${label} is not a non-negative decimal integer: ${JSON.stringify(value)}`);
  }
  return text;
}

/**
 * The export's `airdropDistributor` block is *bootstrap metadata*, not a runtime
 * data source: the UI always reads `airdropInfo(token)` from the chain. It is
 * recorded in the deployment book so the committed metadata and the exported
 * block stay comparable, and uint256 values are plain decimal strings so no
 * precision is lost in JSON (see `quoteUnsafeIntegers`).
 */
function airdropDistributorMetadata(deployment) {
  const block = deployment.airdropDistributor;
  if (typeof block !== 'object' || block === null || Array.isArray(block)) {
    fail('export.airdropDistributor must be an object');
  }
  const label = (field) => `export.airdropDistributor.${field}`;
  if (typeof block.snapshotUri !== 'string') {
    fail(`${label('snapshotUri')} must be a string`);
  }
  return {
    address: requireAddress(block.address, label('address')),
    token: requireAddress(block.token, label('token')),
    merkleRoot: requireHash(block.merkleRoot, label('merkleRoot')),
    totalShare: requireDecimal(block.totalShare, label('totalShare')),
    accountCount: requireDecimal(block.accountCount, label('accountCount')),
    claimDelayRounds: requireUint(block.claimDelayRounds, label('claimDelayRounds')),
    claimableFromRound: requireDecimal(block.claimableFromRound, label('claimableFromRound')),
    totalClaimedShare: requireDecimal(block.totalClaimedShare, label('totalClaimedShare')),
    totalRemainingShare: requireDecimal(block.totalRemainingShare, label('totalRemainingShare')),
    totalClaimedAmount: requireDecimal(block.totalClaimedAmount, label('totalClaimedAmount')),
    remainingAmount: requireDecimal(block.remainingAmount, label('remainingAmount')),
    snapshotUri: block.snapshotUri,
    intendedSnapshotUri: requireString(block.intendedSnapshotUri, label('intendedSnapshotUri')),
    snapshotFile: requireString(block.snapshotFile, label('snapshotFile')),
  };
}

export function buildAddressBook(exportData, existing) {
  if (typeof existing !== 'object' || existing === null || Array.isArray(existing)) {
    fail(`existing frontend deployment ${FRONTEND_DEPLOYMENT_FILE} must be an object`);
  }

  const addresses = {};
  for (const [targetKey, sourceKey] of Object.entries(ADDRESS_KEYS)) {
    addresses[targetKey] = requireAddress(
      exportData.addresses[sourceKey],
      `export.addresses.${sourceKey}`,
    );
  }

  return {
    ...existing,
    chainId: exportData.chainId,
    rpcUrls: [exportData.rpcUrl],
    deployment: {
      ...(typeof existing.deployment === 'object' && existing.deployment !== null
        ? existing.deployment
        : {}),
      blockNumber: exportData.deployBlock,
    },
    // Bootstrap metadata from the export; runtime reads still go to the chain.
    airdropDistributor: airdropDistributorMetadata(exportData.deployment),
    addresses,
  };
}

/**
 * The vendored Airdrop uses double-hashed leaves and sorted pairs; this mirrors
 * anvil/script/gen_airdrop_fixture.py exactly and re-verifies every proof. A mismatch means the
 * snapshot, the export metadata and the on-chain constructor argument disagree, and the copied
 * root would make the UI show wrong eligibility.
 */
function leafHash(account, share) {
  const encoded = encodeAbiParameters(
    [{ type: 'address' }, { type: 'uint256' }],
    [account, BigInt(share)],
  );
  return keccak256(keccak256(encoded));
}

function nodeHash(left, right) {
  const [a, b] = [left.toLowerCase(), right.toLowerCase()].sort();
  return keccak256(`${a}${b.slice(2)}`);
}

export function verifyMerkle(snapshot, expectedRoot) {
  const entries = snapshot.entries;
  if (!Array.isArray(entries) || entries.length === 0) {
    fail('airdrop snapshot has no entries');
  }
  if (String(snapshot.accountCount) !== String(entries.length)) {
    fail(
      `airdrop snapshot accountCount=${snapshot.accountCount} but has ${entries.length} entries`,
    );
  }

  const totalShare = BigInt(snapshot.totalShare);
  if (totalShare !== 10n ** 18n) fail('airdrop totalShare must equal 1e18');
  const sum = entries.reduce((acc, entry) => acc + BigInt(entry.share), 0n);
  if (sum !== totalShare) {
    fail(`airdrop snapshot shares sum to ${sum} but totalShare is ${totalShare}`);
  }

  const root = snapshot.merkleRoot;
  if (typeof root !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(root)) {
    fail(`airdrop snapshot merkleRoot is malformed: ${JSON.stringify(root)}`);
  }
  if (root.toLowerCase() !== String(expectedRoot).toLowerCase()) {
    fail(
      `airdrop snapshot merkleRoot ${root} disagrees with export airdrop.merkleRoot ${expectedRoot}`,
    );
  }
  const accounts = new Set();
  for (const entry of entries) {
    requireAddress(entry.account, 'airdrop entry account');
    const account = entry.account.toLowerCase();
    if (accounts.has(account)) fail(`duplicate airdrop account: ${entry.account}`);
    accounts.add(account);
    if (BigInt(entry.share) <= 0n) fail('airdrop share must be positive');
    if (!Array.isArray(entry.proof)) fail(`airdrop entry ${entry.account} has no proof array`);
    let computed = leafHash(entry.account, entry.share);
    for (const sibling of entry.proof) {
      requireHash(sibling, 'airdrop proof element');
      computed = nodeHash(computed, sibling);
    }
    if (computed.toLowerCase() !== root.toLowerCase()) {
      fail(
        `airdrop proof does not verify for ${entry.account} (computed ${computed}, root ${root})`,
      );
    }
  }
  return root;
}

export function validateAirdrop(exportData) {
  const { snapshot, deployment } = exportData;
  const exportAirdrop = deployment.airdropDistributor ?? {};
  if (exportAirdrop.address !== exportData.addresses.AIRDROP_DISTRIBUTOR_ADDRESS) {
    fail(
      'export.airdropDistributor.address disagrees with export.addresses.AIRDROP_DISTRIBUTOR_ADDRESS',
    );
  }
  if (exportAirdrop.token !== exportData.addresses.LOVE20_TOKEN_ADDRESS) {
    fail('export.airdropDistributor.token disagrees with export.addresses.LOVE20_TOKEN_ADDRESS');
  }
  if (
    String(exportAirdrop.merkleRoot).toLowerCase() !== String(snapshot.merkleRoot).toLowerCase()
  ) {
    fail(
      `export.airdropDistributor.merkleRoot ${exportAirdrop.merkleRoot} disagrees with ` +
        `snapshot merkleRoot ${snapshot.merkleRoot}`,
    );
  }
  if (String(exportAirdrop.totalShare) !== String(snapshot.totalShare)) {
    fail('export.airdropDistributor.totalShare disagrees with the snapshot');
  }
  return verifyMerkle(snapshot, exportAirdrop.merkleRoot);
}

function requireGitSource(repo, source) {
  if (source?.kind === 'commit' && GIT_COMMIT.test(source.commit)) {
    return { kind: source.kind, commit: source.commit };
  }
  if (
    source?.kind === 'working-tree' &&
    GIT_COMMIT.test(source.baseCommit) &&
    SHA256.test(source.sha256)
  ) {
    return { kind: source.kind, baseCommit: source.baseCommit, sha256: source.sha256 };
  }
  fail(`invalid deployment source record for ${repo}`);
}

export function assertManifestSources(manifest, { allowWorkingTree = false } = {}) {
  if (manifest?.schemaVersion !== 2) {
    fail('ABI manifest has no supported deployment provenance. Run `pnpm sync:anvil`.');
  }
  const drafts = Object.keys(REPO_ABIS).filter(
    (repo) => requireGitSource(repo, manifest.sources?.[repo]).kind === 'working-tree',
  );
  if (drafts.length > 0 && !allowWorkingTree) {
    fail(
      `deployment includes uncommitted sources: ${drafts.join(', ')}.\n` +
        '  For local review run `pnpm abis:check --allow-working-tree`. ' +
        'For a commit-ready export, bootstrap from committed sources.',
    );
  }
  return drafts;
}

export function buildManifest(exportData) {
  const { provenance } = exportData;
  const sources = {};
  for (const [repo, contracts] of Object.entries(REPO_ABIS)) {
    sources[repo] = {
      ...requireGitSource(repo, provenance.repos?.[repo]),
      abis: Object.fromEntries(
        contracts.map((contract) => [
          contract,
          { entries: exportData.abis[contract].length, sha256: provenance.abiSha256[contract] },
        ]),
      ),
    };
  }
  const dexArtifactSha256 = Object.fromEntries(
    REPO_ABIS.dex.map((contract) => {
      const hash = provenance.dexArtifactSha256?.[contract];
      if (!SHA256.test(hash)) fail(`invalid deployment build hash for ${contract}`);
      return [contract, hash];
    }),
  );

  return {
    schemaVersion: 2,
    generatedBy: 'pnpm sync:anvil',
    anvilExport: {
      profile: exportData.network,
      path: '../anvil/export',
      chainId: exportData.chainId,
      deployBlock: exportData.deployBlock,
    },
    dexArtifactSha256,
    sources,
    modules: Object.fromEntries(
      ABI_MODULES.map(({ file, contract }) => [
        contract,
        {
          file: `src/config/abis/${file}`,
          entries: exportData.abis[contract].length,
        },
      ]),
    ),
  };
}

function abiModuleSource(module, abi) {
  return `/**
 * ${module.contract} ABI, copied verbatim from the anvil31337_dev export
 * (anvil/export/abis/${module.contract}.json). Generated by \`pnpm sync:anvil\`; do not hand-edit.
 */
export const ${module.exportName} = ${JSON.stringify(abi, null, 2)} as const;
`;
}

function abiIndexSource() {
  const lines = ABI_MODULES.map(
    ({ file, exportName }) => `export { ${exportName} } from './${file.replace(/\.ts$/, '')}';`,
  );
  return `/**
 * Generated ABI index. Sources: anvil/export/abis/*.json (anvil31337_dev).
 * Generated by \`pnpm sync:anvil\`; do not hand-edit.
 */

${lines.join('\n')}
`;
}

async function formatText(source, parser) {
  return format(source, { ...PRETTIER_CONFIG, parser });
}

/**
 * Build every file `pnpm sync:anvil` owns. Nothing is written here, so the drift gate can reuse it.
 * Returns a Map<absolute path, utf8 contents>.
 */
export async function buildSyncOutputs() {
  const exportData = loadAnvilExport();
  const existingBook = readJson(FRONTEND_DEPLOYMENT_FILE, 'frontend deployment book');
  const book = buildAddressBook(exportData, existingBook);
  const manifest = buildManifest(exportData);
  const root = validateAirdrop(exportData);

  const outputs = new Map();
  outputs.set(
    FRONTEND_DEPLOYMENT_FILE,
    await formatText(`${JSON.stringify(book, null, 2)}\n`, 'json'),
  );

  for (const module of ABI_MODULES) {
    const source = abiModuleSource(module, exportData.abis[module.contract]);
    outputs.set(resolve(FRONTEND_ABIS_DIR, module.file), await formatText(source, 'typescript'));
  }
  outputs.set(FRONTEND_INDEX_FILE, await formatText(abiIndexSource(), 'typescript'));
  outputs.set(
    FRONTEND_MANIFEST_FILE,
    await formatText(`${JSON.stringify(manifest, null, 2)}\n`, 'json'),
  );

  // The snapshot is copied byte-for-byte: the contract, the proofs and the file served to the
  // browser must be the same artifact, not a re-serialisation of it.
  outputs.set(FRONTEND_AIRDROP_FILE, readFileSync(AIRDROP_FILE, 'utf8'));

  return { outputs, manifest, root, exportData };
}
