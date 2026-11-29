import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { keccak256, stringToHex, toFunctionSelector } from 'viem';
import {
  CONTRACT_ERROR_CATALOG,
  CONTRACT_ERROR_MESSAGES,
  CONTRACT_ERROR_NAMES,
} from '@/config/errors.generated';
import { copy } from '@/shared/config/copy';
import { getContractErrorMessage } from './errors';

/**
 * Guards the committed snapshot in `errors.generated.ts`.
 *
 * - 离线自校验（CI / 干净检出也执行）：`signature` 重算 selector 必须与 `selector`
 *   字段、selector→文案、selector→名字两张表一致。它不比对上游 registry，但能保证
 *   生成物内部自洽、文案不会错位（W-IF-02b）。
 * - 跨仓比对（只有多仓工作区才执行）：有兄弟 `matt-gov` 仓时，registry 是真相源，
 *   漂移必须在这里红。没有 registry 时整组 `skipIf`——这是 CI 的已知边界（ADR-0015）。
 */

/** Same override the generator accepts, so tests and `pnpm gen:errors` agree. */
const REGISTRY_PATH =
  process.env.LOVE20_ERRORS_JSON ?? resolve(process.cwd(), '../matt-gov/registry/errors.json');

const registryAvailable = existsSync(REGISTRY_PATH);

/** The generator's own placeholder; a real sentence must never equal it. */
const GENERATED_PLACEHOLDER = '操作没有完成，请稍后重试。';

interface RegistryError {
  readonly signature: string;
  readonly selector: string;
}

function readRegistry(): readonly RegistryError[] {
  if (!registryAvailable) return [];
  const parsed: unknown = JSON.parse(readFileSync(REGISTRY_PATH, 'utf8'));
  const errors = (parsed as { errors?: unknown }).errors;
  if (!Array.isArray(errors)) throw new Error(`${REGISTRY_PATH} has no "errors" array`);
  return errors as readonly RegistryError[];
}

function errorName(signature: string): string {
  return signature.replace(/\(.*$/, '');
}

// ------------------------------------------------------------------------------------------------
// 离线自校验：不需要 matt-gov 仓，CI / 干净检出也跑（W-IF-02b）
// ------------------------------------------------------------------------------------------------

describe('generated error catalog 自校验（无 registry / CI 也能跑）', () => {
  it('catalog 的 signature 重算 selector 与 selector/name 字段一致', () => {
    const problems: string[] = [];
    const seenSelectors = new Set<string>();
    for (const entry of CONTRACT_ERROR_CATALOG) {
      const selector = entry.selector.toLowerCase();
      // EVM：selector = keccak256(签名文本) 前 4 字节；toFunctionSelector 与手算必须一致。
      const viaFunctionSelector = toFunctionSelector(`function ${entry.signature}`).toLowerCase();
      const viaKeccak = keccak256(stringToHex(entry.signature)).slice(0, 10).toLowerCase();
      if (viaFunctionSelector !== selector) {
        problems.push(
          `${entry.name}: toFunctionSelector(${entry.signature})=${viaFunctionSelector} ≠ ${selector}`,
        );
      }
      if (viaKeccak !== selector) {
        problems.push(`${entry.name}: keccak256(${entry.signature})=${viaKeccak} ≠ ${selector}`);
      }
      if (!entry.signature.startsWith(`${entry.name}(`)) {
        problems.push(`${entry.name}: signature "${entry.signature}" 与 name 字段不符`);
      }
      if (seenSelectors.has(selector)) problems.push(`${entry.name}: selector ${selector} 重复`);
      seenSelectors.add(selector);
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });

  it('selector→文案 / selector→名字两张表与 catalog 一一对应', () => {
    const bySelector = new Map(
      CONTRACT_ERROR_CATALOG.map((entry) => [entry.selector.toLowerCase(), entry]),
    );
    expect(CONTRACT_ERROR_CATALOG.length).toBeGreaterThan(0);
    expect(Object.keys(CONTRACT_ERROR_MESSAGES)).toHaveLength(CONTRACT_ERROR_CATALOG.length);
    expect(Object.keys(CONTRACT_ERROR_NAMES)).toHaveLength(CONTRACT_ERROR_CATALOG.length);

    const problems: string[] = [];
    for (const [selector, entry] of bySelector) {
      if (CONTRACT_ERROR_MESSAGES[selector] !== entry.message) {
        problems.push(`${entry.name}: CONTRACT_ERROR_MESSAGES[${selector}] 文案与 catalog 不一致`);
      }
      if (CONTRACT_ERROR_NAMES[selector] !== entry.name) {
        problems.push(`${entry.name}: CONTRACT_ERROR_NAMES[${selector}] 与 catalog name 不一致`);
      }
    }
    for (const selector of Object.keys(CONTRACT_ERROR_MESSAGES)) {
      if (!bySelector.has(selector.toLowerCase())) {
        problems.push(`CONTRACT_ERROR_MESSAGES 里有 catalog 没有的 selector ${selector}`);
      }
    }
    for (const selector of Object.keys(CONTRACT_ERROR_NAMES)) {
      if (!bySelector.has(selector.toLowerCase())) {
        problems.push(`CONTRACT_ERROR_NAMES 里有 catalog 没有的 selector ${selector}`);
      }
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------
// 跨仓比对：需要兄弟 matt-gov 仓的错误 registry；干净检出 / CI 整组跳过
// ------------------------------------------------------------------------------------------------

describe.skipIf(!registryAvailable)('generated error catalog vs protocol registry', () => {
  const registry = readRegistry();
  const names = [...new Set(registry.map((error) => errorName(error.signature)))].sort();
  const selectors = [...new Set(registry.map((error) => error.selector.toLowerCase()))].sort();

  it('declares one Chinese sentence for every registry error name', () => {
    expect(names.length).toBeGreaterThan(0);
    const byName = new Map(CONTRACT_ERROR_CATALOG.map((entry) => [entry.name, entry]));
    const missing = names.filter((name) => {
      const entry = byName.get(name);
      return entry === undefined || entry.message.trim().length === 0;
    });
    expect(missing, `names without Chinese copy: ${missing.join(', ')}`).toEqual([]);
    for (const name of names) {
      expect(byName.get(name)?.message, name).toMatch(/[\u4e00-\u9fff]/);
    }
  });

  it('resolves every registry selector to its specific sentence, never the fallback', () => {
    expect(selectors).toHaveLength(Object.keys(CONTRACT_ERROR_MESSAGES).length);
    for (const selector of selectors) {
      const mapped = getContractErrorMessage(selector);
      expect(mapped, selector).not.toBeNull();
      expect(mapped, selector).not.toBe(copy.errors.contractGeneric);
      expect(mapped, selector).not.toBe(GENERATED_PLACEHOLDER);
      expect(mapped, selector).toBe(CONTRACT_ERROR_MESSAGES[selector]);
    }
  });

  it('matches generation from the registry map', () => {
    // The check compares the selector map only; the registry revision recorded in
    // the generated file is provenance, not something a check can keep fresh.
    expect(
      execFileSync(process.execPath, ['scripts/gen-errors.mjs', '--check'], { encoding: 'utf8' }),
    ).toContain('selector(s) match the registry map');
  });
});
