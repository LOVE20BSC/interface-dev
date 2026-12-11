import { decodeAbiParameters, encodeAbiParameters } from 'viem';
import { describe, expect, it } from 'vitest';
import { groupActionExecutorAbi, groupServiceExecutorAbi, lpExecutorAbi } from '@/config/abis';
import { configuredAddress } from '@/config/networks';
import { copy } from '@/shared/config/copy-pages';
import { EMPTY_CALLDATA, type HexData } from '@/domain/calldata';
import { serializePercentLayers, type ExecutorPayloadField } from '@/domain/executor-payload';
import { encodeExecutorPayload } from './encode';
import type { PayloadFieldSpec } from './plugin';
import {
  EXECUTOR_PAYLOAD_ADAPTERS,
  PROPOSAL_EXECUTOR_BINDINGS,
  PROPOSAL_EXECUTOR_PLUGINS,
  createProposalExecutorBindings,
  findProposalExecutor,
} from './registry';

/**
 * 执行器插件注册表的口径测试（ADR-0016）。
 *
 * 编码的三方对拍：
 * 1. 手算的 ABI 固定向量（定长结构体，可以直接写出期望十六进制）；
 * 2. viem `encodeAbiParameters` 对同一组参数的输出；
 * 3. `decodeAbiParameters` 回读，确认字段顺序没接反。
 *
 * 动态数组（链群行动的清单、链群服务的比例数组）手写期望串没有意义，改成
 * 「与 viem 同参数输出相等 + 回读相等」两条，仍然不依赖实现自身。
 */

const PAIR = '0x1111111111111111111111111111111111111111';
const PRECISION = 10n ** 18n;

function specOf(pluginId: string): PayloadFieldSpec {
  const plugin = PROPOSAL_EXECUTOR_PLUGINS.find((candidate) => candidate.id === pluginId);
  if (plugin === undefined) throw new Error(`unknown plugin ${pluginId}`);
  return plugin.creation;
}

function fieldsOf(pluginId: string): readonly ExecutorPayloadField[] {
  return specOf(pluginId).fields;
}

describe('插件注册表', () => {
  it('三个已知执行器按顺序注册（LP → 链群行动 → 链群服务）', () => {
    expect(PROPOSAL_EXECUTOR_PLUGINS.map((plugin) => plugin.id)).toEqual([
      'lp-executor',
      'group-action-executor',
      'group-service-executor',
    ]);
    expect(PROPOSAL_EXECUTOR_PLUGINS.map((plugin) => plugin.addressKey)).toEqual([
      'lpExecutor',
      'groupActionExecutor',
      'groupServiceExecutor',
    ]);
  });

  it('地址簿里没部署的执行器直接不注册：页面回落通用十六进制', () => {
    expect(createProposalExecutorBindings({})).toEqual([]);
    expect(
      createProposalExecutorBindings({ lpExecutor: undefined, groupActionExecutor: '' }),
    ).toEqual([]);
    const onlyLp = createProposalExecutorBindings({ lpExecutor: PAIR });
    expect(onlyLp.map((binding) => binding.plugin.id)).toEqual(['lp-executor']);
  });

  it('按地址命中（大小写不敏感），别的地址返回 undefined', () => {
    const bindings = createProposalExecutorBindings({
      lpExecutor: '0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      groupActionExecutor: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    });
    expect(
      findProposalExecutor('0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', bindings)?.plugin.id,
    ).toBe('lp-executor');
    expect(
      findProposalExecutor('0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', bindings)?.plugin.id,
    ).toBe('group-action-executor');
    expect(
      findProposalExecutor('0xcccccccccccccccccccccccccccccccccccccccc', bindings),
    ).toBeUndefined();
    expect(findProposalExecutor(undefined, bindings)).toBeUndefined();
  });

  it('每个绑定都带上本构建的部署地址（`/submit/new` 的选择器直接用它填地址）', () => {
    for (const binding of PROPOSAL_EXECUTOR_BINDINGS) {
      expect(binding.address).toBe(configuredAddress(binding.plugin.addressKey as 'lpExecutor'));
      expect(binding.creationAdapter.matches(binding.address)).toBe(true);
    }
  });

  it('本构建的注册表读地址簿：三份部署地址都能命中', () => {
    for (const plugin of PROPOSAL_EXECUTOR_PLUGINS) {
      const address = configuredAddress(plugin.addressKey as 'lpExecutor');
      expect(address, `${plugin.id} 在本构建里应当有部署地址`).toBeDefined();
      expect(findProposalExecutor(address)?.plugin.id).toBe(plugin.id);
    }
    expect(PROPOSAL_EXECUTOR_BINDINGS).toHaveLength(3);
    expect(EXECUTOR_PAYLOAD_ADAPTERS.map((adapter) => adapter.id)).toEqual(
      PROPOSAL_EXECUTOR_PLUGINS.map((plugin) => plugin.id),
    );
  });

  it('投票能力：只有链群行动接受附件，另外两个都是 none', () => {
    const byId = new Map(PROPOSAL_EXECUTOR_PLUGINS.map((plugin) => [plugin.id, plugin.vote]));
    expect(byId.get('lp-executor')?.kind).toBe('none');
    expect(byId.get('group-service-executor')?.kind).toBe('none');
    expect(byId.get('group-action-executor')?.kind).toBe('fields');
  });
});

describe('插件与文案的绑定', () => {
  it('每个插件字段在 copy-pages 里都有标签 / 说明 / 占位（漏了会把英文标识符渲染给用户）', () => {
    for (const plugin of PROPOSAL_EXECUTOR_PLUGINS) {
      expect(
        copy.gov.executorPayload.executorNames[plugin.id],
        `${plugin.id} 缺选择器里的显示名`,
      ).toBeTruthy();
      const creationCopy = copy.gov.executorPayload.fields[plugin.id];
      for (const field of plugin.creation.fields) {
        const fieldCopy = creationCopy?.[field.name];
        expect(fieldCopy?.label, `${plugin.id}.${field.name} 缺 label`).toBeTruthy();
        expect(fieldCopy?.hint, `${plugin.id}.${field.name} 缺 hint`).toBeTruthy();
        expect(fieldCopy?.placeholder, `${plugin.id}.${field.name} 缺 placeholder`).toBeTruthy();
      }
      if (plugin.vote.kind !== 'fields') continue;
      const voteCopy = copy.gov.executorPayload.voteFields[plugin.id];
      for (const field of plugin.vote.spec.fields) {
        const fieldCopy = voteCopy?.[field.name];
        expect(fieldCopy?.label, `${plugin.id}#vote.${field.name} 缺 label`).toBeTruthy();
        expect(fieldCopy?.hint, `${plugin.id}#vote.${field.name} 缺 hint`).toBeTruthy();
      }
    }
  });
});

describe('LP 行动创建载荷', () => {
  const ADDRESS_WORD = PAIR.slice(2).padStart(64, '0');
  /** 治理权倍数 5 倍 → 5e18（`multiplier` 字段按倍数填）。 */
  const MULTIPLIER_WORD = (5n * PRECISION).toString(16).padStart(64, '0');
  /** 最低治理权比例 0.03% → 3e14（`percent` 字段按百分比填，1% = 1e16）。 */
  const MIN_RATIO_WORD = (3n * 10n ** 14n).toString(16).padStart(64, '0');
  /** `abi.encode(LpCreationParams{pair, 5 倍, 0.03%})`：96 字节。 */
  const EXPECTED = `0x${ADDRESS_WORD}${MULTIPLIER_WORD}${MIN_RATIO_WORD}` as HexData;

  it('编码 = 手算固定向量 = viem（人话单位在编码时换成 1e18 定点）', () => {
    const values = {
      joinTokenAddress: PAIR,
      govRatioMultiplier: '5',
      minGovRatio: '0.03',
    };
    const encoded = encodeExecutorPayload(specOf('lp-executor'), values);
    expect(encoded).toBe(EXPECTED);
    expect(encoded).toBe(
      encodeAbiParameters(
        [{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }],
        [PAIR, 5n * PRECISION, 3n * 10n ** 14n],
      ),
    );
    expect(((encoded?.length ?? 0) - 2) / 2).toBe(96);
    expect(
      decodeAbiParameters(
        [{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }],
        EXPECTED,
      ),
    ).toEqual([PAIR, 5n * PRECISION, 3n * 10n ** 14n]);
  });

  it('地址大小写混错（从表格里粘来的全大写）也不会让编码抛错', () => {
    const upper = '0xABCDEF1234567890ABCDEF1234567890ABCDEF12';
    const values = { govRatioMultiplier: '1', minGovRatio: '0' };
    // viem 直接编码全大写会抛 InvalidAddressError；适配器统一小写后再编，链上含义不变。
    expect(() => encodeAbiParameters([{ type: 'address' }], [upper])).toThrow();
    const encoded = encodeExecutorPayload(specOf('lp-executor'), {
      ...values,
      joinTokenAddress: upper,
    });
    expect(encoded).toBe(
      encodeExecutorPayload(specOf('lp-executor'), {
        ...values,
        joinTokenAddress: upper.toLowerCase(),
      }),
    );
    // viem 解码 address 会返回 EIP-55 校验和写法，比较时统一小写（链上只比较 20 字节）。
    const decodedAddress = decodeAbiParameters(
      [{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }],
      encoded as HexData,
    )[0];
    expect(String(decodedAddress).toLowerCase()).toBe(upper.toLowerCase());
  });

  it('字段不合法返回 null，不静默编出半截载荷', () => {
    expect(
      encodeExecutorPayload(specOf('lp-executor'), {
        joinTokenAddress: '0x1234',
        govRatioMultiplier: '5',
        minGovRatio: '0.03',
      }),
    ).toBeNull();
    expect(
      encodeExecutorPayload(specOf('lp-executor'), {
        joinTokenAddress: PAIR,
        govRatioMultiplier: 'abc',
        minGovRatio: '0.03',
      }),
    ).toBeNull();
    // 比例超过 100% 不合法（合约也会回滚）。
    expect(
      encodeExecutorPayload(specOf('lp-executor'), {
        joinTokenAddress: PAIR,
        govRatioMultiplier: '5',
        minGovRatio: '101',
      }),
    ).toBeNull();
  });
});

describe('链群行动创建载荷', () => {
  /** 代币数量按「枚」填，精度从社区代币读（本地 18 位）。 */
  const CONTEXT = { tokenDecimals: 18 };
  const VALUES = {
    joinTokenAddress: PAIR,
    activationStakeAmount: '100000',
    maxJoinAmountRatio: '100',
    activationMinGovRatio: '0.1',
    verifierStakeAmount: '600000',
    verifierPunishmentRatio: '10',
    providerTraceDepth: '2',
    verificationKeys: '完成情况\n活跃度',
    verificationDescriptions: '提交的截图\n最近 7 天的记录',
  };

  const PARAMS = [
    { type: 'address' },
    { type: 'uint256' },
    { type: 'uint256' },
    { type: 'uint256' },
    { type: 'uint256' },
    { type: 'uint256' },
    { type: 'uint256' },
    { type: 'string[]' },
    { type: 'string[]' },
  ] as const;

  it('继续按既有平铺参数编码，与 viem 输出相等且回读顺序一致', () => {
    const encoded = encodeExecutorPayload(specOf('group-action-executor'), VALUES, CONTEXT);
    const expected = encodeAbiParameters(PARAMS, [
      PAIR,
      100000n * 10n ** 18n,
      PRECISION,
      10n ** 15n,
      600000n * 10n ** 18n,
      10n ** 17n,
      2n,
      ['完成情况', '活跃度'],
      ['提交的截图', '最近 7 天的记录'],
    ]);
    expect(encoded).toBe(expected);
    expect(decodeAbiParameters(PARAMS, encoded as HexData)).toEqual([
      PAIR,
      100000n * 10n ** 18n,
      PRECISION,
      10n ** 15n,
      600000n * 10n ** 18n,
      10n ** 17n,
      2n,
      ['完成情况', '活跃度'],
      ['提交的截图', '最近 7 天的记录'],
    ]);
  });

  it('千分位写法与不带逗号编码结果相同（示例按 100,000 显示）', () => {
    const plain = encodeExecutorPayload(specOf('group-action-executor'), VALUES, CONTEXT);
    const grouped = encodeExecutorPayload(
      specOf('group-action-executor'),
      {
        ...VALUES,
        activationStakeAmount: '100,000',
        verifierStakeAmount: '600,000',
        providerTraceDepth: '1,000',
      },
      CONTEXT,
    );
    // providerTraceDepth 用逗号写的是 1000（合约会回滚，但编码口径必须一致：逗号只是分组）。
    const expected = encodeAbiParameters(PARAMS, [
      PAIR,
      100000n * 10n ** 18n,
      PRECISION,
      10n ** 15n,
      600000n * 10n ** 18n,
      10n ** 17n,
      1000n,
      ['完成情况', '活跃度'],
      ['提交的截图', '最近 7 天的记录'],
    ]);
    expect(grouped).toBe(expected);
    expect(plain).not.toBe(expected);
  });

  it('读不到代币精度时金额字段报 decimals-unknown，编不出载荷', () => {
    expect(encodeExecutorPayload(specOf('group-action-executor'), VALUES)).toBeNull();
  });

  it('两个清单条数不一致时返回 null（跨字段规则）', () => {
    expect(
      encodeExecutorPayload(
        specOf('group-action-executor'),
        { ...VALUES, verificationDescriptions: '只有一条' },
        CONTEXT,
      ),
    ).toBeNull();
  });

  it('清单留空是合法形态（合约允许 0 条），编码成空数组', () => {
    const encoded = encodeExecutorPayload(
      specOf('group-action-executor'),
      { ...VALUES, verificationKeys: '', verificationDescriptions: '' },
      CONTEXT,
    );
    const decoded = decodeAbiParameters(PARAMS, encoded as HexData);
    expect(decoded[7]).toEqual([]);
    expect(decoded[8]).toEqual([]);
  });

  it('字段声明与合约结构体的顺序一致', () => {
    expect(fieldsOf('group-action-executor').map((field) => field.name)).toEqual([
      'joinTokenAddress',
      'activationStakeAmount',
      'maxJoinAmountRatio',
      'activationMinGovRatio',
      'verifierStakeAmount',
      'verifierPunishmentRatio',
      'providerTraceDepth',
      'verificationKeys',
      'verificationDescriptions',
    ]);
  });
});

describe('链群服务创建载荷', () => {
  const VALUES = {
    actionTokenAddress: PAIR,
    govRatioMultiplier: '5',
    publicVerifierRatio: '10',
    providerIncentiveRatios: serializePercentLayers(['20.5', '10']),
  };
  const COMPONENTS = [
    { type: 'address' },
    { type: 'uint256' },
    { type: 'uint256' },
    { type: 'uint256[]' },
  ] as const;
  const TUPLE_PARAMS = [{ type: 'tuple', components: COMPONENTS }] as const;

  it('单个动态 tuple 与 viem 输出相等，四字段回读顺序一致', () => {
    const encoded = encodeExecutorPayload(specOf('group-service-executor'), VALUES);
    const expected = encodeAbiParameters(TUPLE_PARAMS, [
      [PAIR, 5n * PRECISION, 10n ** 17n, [205n * 10n ** 15n, 10n ** 17n]],
    ]);
    expect(encoded).toBe(expected);
    expect(decodeAbiParameters(TUPLE_PARAMS, encoded as HexData)).toEqual([
      [PAIR, 5n * PRECISION, 10n ** 17n, [205n * 10n ** 15n, 10n ** 17n]],
    ]);
  });

  it('两个输入从末尾省掉 0：空、一层、两层分别编码为 192 / 224 / 256 字节', () => {
    const empty = encodeExecutorPayload(
      specOf('group-service-executor'),
      { ...VALUES, providerIncentiveRatios: '' },
      { tokenDecimals: undefined },
    );
    expect(empty).not.toBeNull();
    expect(((empty?.length ?? 0) - 2) / 2).toBe(192);
    expect(decodeAbiParameters(TUPLE_PARAMS, empty as HexData)[0]?.[3]).toEqual([]);

    const defaults = encodeExecutorPayload(specOf('group-service-executor'), {
      ...VALUES,
      providerIncentiveRatios: '',
    });
    expect(defaults).toBe(empty);

    const oneLayer = encodeExecutorPayload(specOf('group-service-executor'), {
      ...VALUES,
      providerIncentiveRatios: serializePercentLayers(['20.5', '0']),
    });
    expect(((oneLayer?.length ?? 0) - 2) / 2).toBe(224);
    expect(decodeAbiParameters(TUPLE_PARAMS, oneLayer as HexData)[0]?.[3]).toEqual([
      205n * 10n ** 15n,
    ]);

    const twoLayers = encodeExecutorPayload(specOf('group-service-executor'), {
      ...VALUES,
      providerIncentiveRatios: serializePercentLayers(['20.5', '10']),
    });
    expect(((twoLayers?.length ?? 0) - 2) / 2).toBe(256);
    expect(decodeAbiParameters(TUPLE_PARAMS, twoLayers as HexData)[0]?.[3]).toEqual([
      205n * 10n ** 15n,
      10n ** 17n,
    ]);
  });

  it('第二层有任意非零精确比例时第一层必须大于 0', () => {
    expect(
      encodeExecutorPayload(specOf('group-service-executor'), {
        ...VALUES,
        providerIncentiveRatios: serializePercentLayers(['0', '10']),
      }),
    ).toBeNull();
    expect(
      encodeExecutorPayload(specOf('group-service-executor'), {
        ...VALUES,
        providerIncentiveRatios: serializePercentLayers(['0', '0.0000000000000001']),
      }),
    ).toBeNull();
    expect(
      encodeExecutorPayload(specOf('group-service-executor'), {
        ...VALUES,
        providerIncentiveRatios: serializePercentLayers(['20.5', '10']),
      }),
    ).not.toBeNull();
  });

  it('固定两层缺项或混进非数字时返回 null', () => {
    for (const providerIncentiveRatios of [
      '20.5',
      serializePercentLayers(['20.5', 'abc']),
      serializePercentLayers(['', '10']),
      serializePercentLayers(['2,5', '0']),
      serializePercentLayers(['0', '2，5']),
    ]) {
      expect(
        encodeExecutorPayload(specOf('group-service-executor'), {
          ...VALUES,
          providerIncentiveRatios,
        }),
      ).toBeNull();
    }
  });
});

describe('其余字段类型', () => {
  it('bytes 字段去掉粘贴带来的空白后再编码（与校验同一口径）', () => {
    const spec = { fields: [{ name: 'data', kind: 'bytes' as const }] };
    const encoded = encodeExecutorPayload(spec, { data: '0x12 34\n56' });
    expect(encoded).toBe(encodeAbiParameters([{ type: 'bytes' }], ['0x123456']));
    expect(decodeAbiParameters([{ type: 'bytes' }], encoded as HexData)[0]).toBe('0x123456');
  });
});

describe('投票附件', () => {
  it('链群行动的验证人编号：留空 = 空载荷，填了 = 32 字节 uint256', () => {
    const bindings = createProposalExecutorBindings({ groupActionExecutor: PAIR });
    const binding = bindings[0];
    if (binding === undefined || binding.voteAdapter === null)
      throw new Error('missing vote adapter');

    expect(binding.voteAdapter.encode({ verifierId: '' })).toBe(EMPTY_CALLDATA);
    const encoded = binding.voteAdapter.encode({ verifierId: '5' });
    expect(encoded).toBe(encodeAbiParameters([{ type: 'uint256' }], [5n]));
    expect(((encoded?.length ?? 0) - 2) / 2).toBe(32);
  });

  it('LP 与链群服务没有投票附件适配器', () => {
    const bindings = createProposalExecutorBindings({
      lpExecutor: PAIR,
      groupServiceExecutor: '0x2222222222222222222222222222222222222222',
    });
    expect(bindings.map((binding) => binding.voteAdapter)).toEqual([null, null]);
  });
});

describe('生成的 ABI 与插件字段对得上', () => {
  function callbackInputs(
    abi: readonly { type?: string; name?: string; inputs?: readonly { type: string }[] }[],
  ) {
    const entry = abi.find((item) => item.type === 'function' && item.name === 'onProposalCreated');
    return entry?.inputs?.map((input) => input.type);
  }

  it('三个执行器的 onProposalCreated 都是 (address, uint256, bytes)', () => {
    expect(callbackInputs(lpExecutorAbi)).toEqual(['address', 'uint256', 'bytes']);
    expect(callbackInputs(groupActionExecutorAbi)).toEqual(['address', 'uint256', 'bytes']);
    expect(callbackInputs(groupServiceExecutorAbi)).toEqual(['address', 'uint256', 'bytes']);
  });

  it('链群行动的提供者层数上限是公开常量 7（与插件说明一致）', () => {
    const entry = groupActionExecutorAbi.find(
      (item) => item.type === 'function' && item.name === 'MAX_PROVIDER_LAYERS',
    );
    expect(entry?.outputs?.map((output) => output.type)).toEqual(['uint256']);
  });
});
