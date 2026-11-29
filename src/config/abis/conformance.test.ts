import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ADDRESS_KEYS, abiSha256 } from '../../../scripts/lib/anvil-export.mjs';

/**
 * 前端 ABI / 地址簿 与已部署产物的**一致性守门**（2026-11-27）。
 *
 * 起因：兄弟仓的 `Launch.launchToken` 从 `bytes[]` 改成了 `bytes`（破坏性接口变更），
 * 前端 ABI 与链上合约对不上。这个漂移是靠**跑 40 分钟全量 e2e** 才暴露的：e2e 的
 * fixture 调 `cast send ... launchToken(...,bytes)` 直接 revert。而它 1 秒就能查出来：
 *
 *   前端 ABI 里用到的每个 selector  ⊆  已部署产物的 selector
 *
 * 这个测试把「前端 ABI 与合约不匹配」从 e2e 级别降到 `pnpm test` 级别。
 *
 * 两层检查，覆盖范围不同（ADR-0015 §Decision 2 / Consequences）：
 *
 * 1. **离线自校验（CI / 干净检出也执行）**：`manifest.json` 记录着每个 ABI 的部署
 *    provenance（sha256 + entries），模块文件集合也必须与 `manifest.modules` 双向相等。
 *    它不能证明「与上游仓库当前源码一致」，但能保证**提交的 ABI 模块、清单与错误目录
 *    之间自洽**，且不依赖任何兄弟仓。
 * 2. **跨仓比对（只有多仓工作区才执行）**：有 `../anvil/export` 时，前端 ABI selector
 *    必须 ⊆ 部署导出的 ABI，地址簿必须**按槽位**与部署导出逐槽相等。没有导出时整组
 *    `skipIf`——这是 CI（只 checkout 本仓）的已知边界，见 ADR-0015。
 */

const ROOT = process.cwd();
const ANVIL_EXPORT = resolve(ROOT, '../anvil/export');
const EXPORT_ABIS = resolve(ANVIL_EXPORT, 'abis');
const MANIFEST_PATH = resolve(ROOT, 'src/config/abis/manifest.json');
const NETWORK_PATH = resolve(ROOT, 'src/config/network/anvil31337_dev/network.json');
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const HEX_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

const siblingAvailable = existsSync(EXPORT_ABIS);

interface AbiEntry {
  readonly type?: string;
  readonly name?: string;
  readonly inputs?: readonly {
    readonly type?: string;
    readonly components?: readonly AbiEntryInput[];
  }[];
}
interface AbiEntryInput {
  readonly type?: string;
  readonly components?: readonly AbiEntryInput[];
}

interface AbiSourceEntry {
  /** Number of ABI entries recorded for the export (constructor/functions/events/errors). */
  readonly entries: number;
  /** sha256 of the canonical export ABI JSON (`canonicalAbiText`). */
  readonly sha256: string;
}

interface Manifest {
  readonly modules: Record<string, { readonly file: string; readonly entries: number }>;
  readonly sources: Record<
    string,
    { readonly abis?: Readonly<Record<string, AbiSourceEntry>> } | undefined
  >;
}

/** `ADDRESS_KEYS` is a JS module; keep the index signature explicit for the TS test. */
const ADDRESS_SLOTS = ADDRESS_KEYS as Readonly<Record<string, string>>;

function readManifest(): Manifest {
  return JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Manifest;
}

/**
 * Canonical Solidity signature: tuples expand to their component list, because
 * that is what the selector is computed from (`(address,uint256)` not `tuple`).
 */
function canonicalType(input: AbiEntryInput): string {
  if (input.type === 'tuple' && input.components !== undefined) {
    return `(${input.components.map(canonicalType).join(',')})`;
  }
  if (input.type === 'tuple[]' && input.components !== undefined) {
    return `(${input.components.map(canonicalType).join(',')})[]`;
  }
  return input.type ?? '';
}

function signatureOf(entry: AbiEntry): string | undefined {
  if (entry.type !== 'function' && entry.type !== 'event' && entry.type !== 'error')
    return undefined;
  if (entry.name === undefined) return undefined;
  const args = (entry.inputs ?? []).map(canonicalType);
  return `${entry.name}(${args.join(',')})`;
}

function selectorsOf(abi: readonly AbiEntry[]): Set<string> {
  const out = new Set<string>();
  for (const entry of abi) {
    const signature = signatureOf(entry);
    if (signature !== undefined) out.add(signature);
  }
  return out;
}

function readExportAbi(contract: string): readonly AbiEntry[] | undefined {
  const path = resolve(EXPORT_ABIS, `${contract}.json`);
  if (!existsSync(path)) return undefined;
  return JSON.parse(readFileSync(path, 'utf8')) as readonly AbiEntry[];
}

/** `network.json` 的 `addresses` 槽位名 = `ADDRESS_KEYS` 的 lowerCamel key。 */
function readNetworkAddresses(): Record<string, string> {
  const parsed = JSON.parse(readFileSync(NETWORK_PATH, 'utf8')) as {
    addresses?: Record<string, string>;
  };
  if (parsed.addresses === undefined) throw new Error(`${NETWORK_PATH} has no "addresses" object`);
  return parsed.addresses;
}

/**
 * All generated ABI modules, loaded eagerly. `import.meta.glob` is Vite-native,
 * so the test picks up a newly generated module without another hand-kept list
 * (a static import map would drift the moment `pnpm sync:anvil` adds a contract).
 */
const MODULES = import.meta.glob('/src/config/abis/*.ts', { eager: true }) as Record<
  string,
  Record<string, unknown>
>;

/** `/src/config/abis/x.ts` → `src/config/abis/x.ts`. */
function repoPathOfGlobKey(key: string): string {
  return key.replace(/^\//, '');
}

/**
 * `import.meta.glob('/src/config/abis/*.ts')` also sees the hand-maintained
 * `index.ts` and this test file. Neither is a generated ABI module; everything
 * else under that directory must be accounted for by `manifest.modules`.
 */
function isGeneratedModulePath(path: string): boolean {
  if (!path.startsWith('src/config/abis/')) return false;
  const basename = path.slice('src/config/abis/'.length);
  return basename !== 'index.ts' && !basename.endsWith('.test.ts');
}

/** Return the single ABI array exported by a generated module file. */
function loadFrontendAbi(file: string): readonly AbiEntry[] {
  const key = `/src/${file.replace(/^src\//, '').replace(/\\/g, '/')}`;
  const module = MODULES[key];
  if (module === undefined) throw new Error(`${file}: 没有被 import.meta.glob 收录`);
  const arrays = Object.values(module).filter((value): value is AbiEntry[] => Array.isArray(value));
  if (arrays.length !== 1) {
    throw new Error(`${file}: expected exactly one ABI array export, found ${arrays.length}`);
  }
  return arrays[0] ?? [];
}

/** contract → { repo, entries, sha256 } from the manifest's deployment provenance. */
function sourceEntriesByContract(
  manifest: Manifest,
): Map<string, AbiSourceEntry & { readonly repo: string }> {
  const byContract = new Map<string, AbiSourceEntry & { readonly repo: string }>();
  for (const [repo, source] of Object.entries(manifest.sources ?? {})) {
    for (const [contract, entry] of Object.entries(source?.abis ?? {})) {
      byContract.set(contract, { ...entry, repo });
    }
  }
  return byContract;
}

// ------------------------------------------------------------------------------------------------
// 离线自校验：不需要兄弟仓，CI / 干净检出也跑（W-IF-02a、W-IF-05）
// ------------------------------------------------------------------------------------------------

describe('ABI manifest 与生成模块自校验（无兄弟仓 / CI 也能跑）', () => {
  it('模块文件集合与 manifest.modules 双向相等，且 ABI entries 数与清单一致', () => {
    const manifest = readManifest();
    const manifestFiles = new Set(
      Object.values(manifest.modules).map((module) => module.file.replace(/\\/g, '/')),
    );
    const generatedFiles = new Set(
      Object.keys(MODULES).map(repoPathOfGlobKey).filter(isGeneratedModulePath),
    );

    // 反向：新增一个 sync:anvil 没登记的 ABI 模块（或改名后的旧文件）必须红。
    const missingFromManifest = [...generatedFiles].filter((file) => !manifestFiles.has(file));
    // 正向：清单里的文件必须真实存在（loadFrontendAbi 会抛错，不用等 existsSync）。
    const missingOnDisk = [...manifestFiles].filter((file) => !generatedFiles.has(file));
    expect(
      missingFromManifest,
      `生成了但 manifest.modules 没登记的 ABI 模块：${missingFromManifest.join(', ')}`,
    ).toEqual([]);
    expect(
      missingOnDisk,
      `manifest.modules 登记了但磁盘/glob 里没有的 ABI 模块：${missingOnDisk.join(', ')}`,
    ).toEqual([]);

    // 每个模块必须导出唯一 ABI 数组，且条目数与清单一致（防手改坏文件后假绿）。
    for (const [contract, { file, entries }] of Object.entries(manifest.modules)) {
      const abi = loadFrontendAbi(file);
      expect(abi.length, `${contract} (${file}) ABI 条目数与 manifest 不一致`).toBe(entries);
      expect(abi.length, `${contract} (${file}) 的 ABI 是空的`).toBeGreaterThan(0);
    }
  });

  it('每个模块的 canonical sha256 与 manifest 记录的部署导出 sha256 一致', () => {
    const manifest = readManifest();
    const sourceByContract = sourceEntriesByContract(manifest);
    const problems: string[] = [];

    for (const [contract, { file, entries }] of Object.entries(manifest.modules)) {
      const source = sourceByContract.get(contract);
      if (source === undefined) {
        problems.push(`${contract}: manifest.sources.*.abis 里没有这条 ABI（无法离线校验）`);
        continue;
      }
      if (source.entries !== entries) {
        problems.push(
          `${contract}: manifest.modules.entries=${entries} 与 sources.${source.repo}.abis.entries=${source.entries} 不一致`,
        );
      }
      // 复用 scripts/lib/anvil-export.mjs 的 canonical 序列化/哈希，避免第二份实现漂移。
      const actual = abiSha256(loadFrontendAbi(file));
      if (actual !== source.sha256) {
        problems.push(
          `${contract} (${file}): canonical sha256=${actual} ≠ manifest.sources.${source.repo}.abis.${contract}.sha256=${source.sha256}`,
        );
      }
    }

    expect(problems, problems.join('\n')).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------
// 跨仓比对：需要 brother anvil 仓的部署导出；干净检出 / CI 整组跳过（ADR-0015 已注明边界）
// ------------------------------------------------------------------------------------------------

describe.skipIf(!siblingAvailable)('ABI/地址簿 与已部署产物一致', () => {
  it('每个前端 ABI 模块的 selector 都存在于已部署合约的 ABI 里', () => {
    const { modules } = readManifest();
    const problems: string[] = [];

    for (const [contract, { file }] of Object.entries(modules)) {
      const deployed = readExportAbi(contract);
      if (deployed === undefined) {
        problems.push(`${contract}: 兄弟仓导出里没有 abis/${contract}.json`);
        continue;
      }
      const deployedSelectors = selectorsOf(deployed);
      const frontendSelectors = selectorsOf(loadFrontendAbi(file));
      const missing = [...frontendSelectors].filter((selector) => !deployedSelectors.has(selector));
      for (const selector of missing) {
        problems.push(`${contract} (${file}): 前端有、已部署合约没有的 selector → ${selector}`);
      }
    }

    expect(problems, problems.join('\n')).toEqual([]);
  });

  it('地址簿按槽位与部署导出逐槽相等（stake ↔ vote 互换必须红）', () => {
    const deploymentPath = resolve(ANVIL_EXPORT, 'deployments/anvil31337_dev.json');
    if (!existsSync(deploymentPath)) {
      // 导出目录存在但缺部署文件：这是异常，不是跳过的情形。
      throw new Error('anvil/export/deployments/anvil31337_dev.json is missing');
    }
    const deployment = JSON.parse(readFileSync(deploymentPath, 'utf8')) as {
      addresses?: Record<string, string>;
    };
    const deployed = deployment.addresses ?? {};
    const addresses = readNetworkAddresses();
    const problems: string[] = [];

    // 槽位集合自校验：network.json 必须是 ADDRESS_KEYS 的完整投影（多一个或少一个都红）。
    for (const slot of Object.keys(ADDRESS_SLOTS)) {
      if (!(slot in addresses)) problems.push(`network.json 缺少地址槽 ${slot}`);
    }

    // 逐槽比对：值必须等于同一契约在部署导出里的地址，而不是"出现在导出里任意位置"。
    // 旧实现的集合 membership（地址值 ∈ 导出全部地址）能通过 stake↔vote 互换，已被这条取代。
    for (const [slot, address] of Object.entries(addresses)) {
      const exportSlot = ADDRESS_SLOTS[slot];
      if (exportSlot === undefined) {
        problems.push(`network.json addresses.${slot} 没有对应的部署导出槽位（ADDRESS_KEYS）`);
        continue;
      }
      if (!HEX_ADDRESS.test(address)) {
        problems.push(`network.json addresses.${slot}=${address} 不是 0x 开头的 20 字节地址`);
        continue;
      }
      if (address.toLowerCase() === ZERO_ADDRESS) continue;
      const expected = deployed[exportSlot];
      if (expected === undefined) {
        problems.push(`部署导出缺少 export.addresses.${exportSlot}（network.json 的 ${slot}）`);
        continue;
      }
      if (expected.toLowerCase() !== address.toLowerCase()) {
        problems.push(
          `槽位错配：network.json addresses.${slot}=${address} ≠ 部署导出 addresses.${exportSlot}=${expected}`,
        );
      }
    }

    expect(problems, problems.join('\n')).toEqual([]);
  });
});
