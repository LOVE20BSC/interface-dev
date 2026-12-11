import { describe, expect, it } from 'vitest';
import { EMPTY_CALLDATA, type HexData } from './calldata';
import {
  EMPTY_EXECUTOR_PAYLOAD_ADAPTERS,
  findExecutorPayloadAdapter,
  findExecutorPayloadFieldIssues,
  isExecutorPayloadComplete,
  parseDecimalToWei,
  parseMultiplierToWei,
  parsePercentLayers,
  parsePercentToWei,
  parseStringList,
  parseUint256List,
  resolvePayload,
  executorPayloadFieldValue,
  serializePercentLayers,
  validateExecutorPayloadField,
  type ExecutorPayloadAdapter,
  type ExecutorPayloadField,
} from './executor-payload';

/**
 * 假的执行器适配器：只用来证明「注册一个适配器就能接管结构化填写」这条通路，
 * 不代表任何真实执行器的载荷格式（真实编码放在 feature 层用 viem 做）。
 */
const FAKE_ADAPTER: ExecutorPayloadAdapter = {
  id: 'fake',
  fields: [
    { name: 'pair', kind: 'address' },
    { name: 'amount', kind: 'uint256' },
  ],
  matches: (executor) => executor.toLowerCase() === '0x00000000000000000000000000000000000000ff',
  encode: (values) => {
    const amount = values.amount?.trim() ?? '';
    if (!/^[0-9]+$/.test(amount)) return null;
    const address = (values.pair ?? '').trim().toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(address)) return null;
    return `0x${address.slice(2)}${BigInt(amount).toString(16).padStart(64, '0')}` as HexData;
  },
};

describe('executor payload adapters', () => {
  it('现在没有注册任何执行器适配器：所有地址都回落到通用填写', () => {
    expect(EMPTY_EXECUTOR_PAYLOAD_ADAPTERS).toHaveLength(0);
    expect(findExecutorPayloadAdapter(undefined)).toBeUndefined();
    expect(
      findExecutorPayloadAdapter('0x00000000000000000000000000000000000000ff'),
    ).toBeUndefined();
  });

  it('注册后按地址命中（大小写不敏感），其它地址不命中', () => {
    expect(
      findExecutorPayloadAdapter('0x00000000000000000000000000000000000000FF', [FAKE_ADAPTER])?.id,
    ).toBe('fake');
    expect(
      findExecutorPayloadAdapter('0x00000000000000000000000000000000000000fe', [FAKE_ADAPTER]),
    ).toBeUndefined();
  });
});

describe('resolvePayload', () => {
  it('通用文本：空输入给空载荷，合法十六进制给字节数', () => {
    expect(resolvePayload({ kind: 'raw', text: '' })).toEqual({
      kind: 'empty',
      value: EMPTY_CALLDATA,
    });
    expect(resolvePayload({ kind: 'raw', text: '0x1234' })).toEqual({
      kind: 'ok',
      value: '0x1234',
      bytes: 2,
    });
    expect(resolvePayload({ kind: 'raw', text: '0x123' })).toEqual({
      kind: 'invalid',
      issue: 'odd-length',
    });
  });

  it('结构化草稿走适配器编码，编码失败单独报 adapter-invalid', () => {
    const pair = '0x00000000000000000000000000000000000000aa';
    expect(
      resolvePayload({ kind: 'structured', adapterId: 'fake', values: { pair, amount: '1' } }, [
        FAKE_ADAPTER,
      ]),
    ).toEqual({
      kind: 'ok',
      value: `0x${pair.slice(2)}${'0'.repeat(63)}1`,
      bytes: 52,
    });
    expect(
      resolvePayload({ kind: 'structured', adapterId: 'fake', values: { pair, amount: '' } }, [
        FAKE_ADAPTER,
      ]),
    ).toEqual({ kind: 'invalid', issue: 'adapter-invalid' });
  });

  it('草稿记住的适配器不在注册表里时报 adapter-unknown，不静默传空载荷', () => {
    expect(resolvePayload({ kind: 'structured', adapterId: 'gone', values: {} })).toEqual({
      kind: 'invalid',
      issue: 'adapter-unknown',
    });
  });
});

describe('结构化载荷的字段级校验', () => {
  const ADDRESS_FIELD: ExecutorPayloadField = { name: 'pair', kind: 'address' };
  const UINT_FIELD: ExecutorPayloadField = { name: 'amount', kind: 'uint256' };
  const BYTES_FIELD: ExecutorPayloadField = { name: 'data', kind: 'bytes' };
  const PAIR = '0x1111111111111111111111111111111111111111';

  it('空值报 required（结构化载荷每个字段都要填）', () => {
    expect(validateExecutorPayloadField(ADDRESS_FIELD, '')).toBe('required');
    expect(validateExecutorPayloadField(UINT_FIELD, '   ')).toBe('required');
  });

  it('地址：只判 0x + 40 位十六进制，不判有没有代码', () => {
    expect(validateExecutorPayloadField(ADDRESS_FIELD, PAIR)).toBeNull();
    expect(
      validateExecutorPayloadField(ADDRESS_FIELD, PAIR.toUpperCase().replace('0X', '0x')),
    ).toBeNull();
    expect(validateExecutorPayloadField(ADDRESS_FIELD, '0x1234')).toBe('address-invalid');
    expect(validateExecutorPayloadField(ADDRESS_FIELD, PAIR.slice(2))).toBe('address-invalid');
  });

  it('uint256：只收十进制整数，上限 2^256 − 1', () => {
    expect(validateExecutorPayloadField(UINT_FIELD, '0')).toBeNull();
    expect(validateExecutorPayloadField(UINT_FIELD, '1000000000000000000')).toBeNull();
    expect(validateExecutorPayloadField(UINT_FIELD, (2n ** 256n - 1n).toString())).toBeNull();
    expect(validateExecutorPayloadField(UINT_FIELD, (2n ** 256n).toString())).toBe(
      'uint256-too-large',
    );
    expect(validateExecutorPayloadField(UINT_FIELD, '1.5')).toBe('uint256-invalid');
    expect(validateExecutorPayloadField(UINT_FIELD, '-1')).toBe('uint256-invalid');
    expect(validateExecutorPayloadField(UINT_FIELD, '0x10')).toBe('uint256-invalid');
    expect(validateExecutorPayloadField(UINT_FIELD, '1e18')).toBe('uint256-invalid');
  });

  it('bytes：复用 parseCalldata 的口径（前缀 / 字符集 / 成对）', () => {
    expect(validateExecutorPayloadField(BYTES_FIELD, '0xab') === null).toBe(true);
    expect(validateExecutorPayloadField(BYTES_FIELD, 'ab')).toBe('bytes-invalid');
    expect(validateExecutorPayloadField(BYTES_FIELD, '0xabc')).toBe('bytes-invalid');
    expect(validateExecutorPayloadField(BYTES_FIELD, '0xzz')).toBe('bytes-invalid');
  });

  it('只列出有问题的字段；全部通过才算填完', () => {
    const fields = [ADDRESS_FIELD, UINT_FIELD];
    expect(findExecutorPayloadFieldIssues(fields, { pair: PAIR, amount: '1' })).toEqual({});
    expect(isExecutorPayloadComplete(fields, { pair: PAIR, amount: '1' })).toBe(true);

    expect(findExecutorPayloadFieldIssues(fields, { pair: '0x1234', amount: '1' })).toEqual({
      pair: 'address-invalid',
    });
    expect(findExecutorPayloadFieldIssues(fields, { pair: PAIR })).toEqual({ amount: 'required' });
    expect(isExecutorPayloadComplete(fields, { pair: PAIR })).toBe(false);
  });
});

describe('清单类字段（uint256[] / string[]）', () => {
  const UINT_LIST: ExecutorPayloadField = { name: 'ratios', kind: 'uint256[]' };
  const OPTIONAL_LIST: ExecutorPayloadField = { name: 'ratios', kind: 'uint256[]', optional: true };
  const STRING_LIST: ExecutorPayloadField = { name: 'keys', kind: 'string[]' };

  it('uint256[] 用逗号或空白分隔，解析成整数数组', () => {
    expect(parseUint256List('1,2, 3')).toEqual([1n, 2n, 3n]);
    expect(parseUint256List(' 4\n5 ')).toEqual([4n, 5n]);
    expect(parseUint256List('')).toEqual([]);
  });

  it('uint256[] 逐个校验：非整数报 uint256-list-invalid，超上限报 uint256-too-large', () => {
    expect(validateExecutorPayloadField(UINT_LIST, '1,2')).toBeNull();
    expect(validateExecutorPayloadField(UINT_LIST, '1,abc')).toBe('uint256-list-invalid');
    expect(validateExecutorPayloadField(UINT_LIST, '1,1.5')).toBe('uint256-list-invalid');
    expect(validateExecutorPayloadField(UINT_LIST, `${2n ** 256n}`)).toBe('uint256-too-large');
  });

  it('清单必填 / 可选的差别：留空时分别报 required 与放行', () => {
    expect(validateExecutorPayloadField(UINT_LIST, '')).toBe('required');
    expect(validateExecutorPayloadField(OPTIONAL_LIST, '')).toBeNull();
    expect(validateExecutorPayloadField(STRING_LIST, '')).toBe('required');
  });

  it('string[] 一行一条，去掉首尾空白与空行', () => {
    expect(parseStringList(' 完成情况 \n\n 活跃度\n')).toEqual(['完成情况', '活跃度']);
    expect(validateExecutorPayloadField(STRING_LIST, '完成情况\n活跃度')).toBeNull();
    expect(validateExecutorPayloadField(STRING_LIST, '   ')).toBe('required');
  });
});

describe('人话单位 → 链上整数（owner 2026-12-06：比例按百分比填）', () => {
  it('百分比按 1% = 1e16 换算', () => {
    expect(parsePercentToWei('5')).toBe(5n * 10n ** 16n);
    expect(parsePercentToWei('0.03')).toBe(3n * 10n ** 14n);
    expect(parsePercentToWei('0.1')).toBe(10n ** 15n);
    expect(parsePercentToWei('100')).toBe(10n ** 18n);
  });

  it('倍数按 1 倍 = 1e18 换算', () => {
    expect(parseMultiplierToWei('5')).toBe(5n * 10n ** 18n);
    expect(parseMultiplierToWei('0.5')).toBe(5n * 10n ** 17n);
    expect(parseMultiplierToWei('0')).toBe(0n);
  });

  it('小数位超过精度、负数、科学计数法一律拒绝（不静默截断）', () => {
    expect(parseDecimalToWei('1.2345678901234567', 16)).toBe(12345678901234567n);
    expect(parseDecimalToWei('1.23456789012345678', 16)).toBeNull();
    expect(parseDecimalToWei('-1', 18)).toBeNull();
    expect(parseDecimalToWei('1e3', 18)).toBeNull();
    expect(parseDecimalToWei('', 18)).toBeNull();
    expect(parseDecimalToWei('.5', 18)).toBeNull();
  });

  it('千分位写法与不带逗号等价（owner 2026-12-07：示例按 100,000 显示）', () => {
    expect(parseDecimalToWei('100,000', 18)).toBe(100000n * 10n ** 18n);
    expect(parseDecimalToWei('600,000.5', 18)).toBe(6000005n * 10n ** 17n);
    expect(parseDecimalToWei('100，000', 18)).toBe(100000n * 10n ** 18n);
    expect(parsePercentToWei('1,000')).toBe(1000n * 10n ** 16n);
    expect(parsePercentToWei('1,000.5')).toBe(10005000n * 10n ** 12n);

    const depth = { name: 'd', kind: 'uint256' as const };
    expect(validateExecutorPayloadField(depth, '1,000')).toBeNull();
    expect(validateExecutorPayloadField(depth, '1,000.5')).toBe('uint256-invalid');

    // 清单字段的逗号是分隔符，不是千分位：`1,000` 在这里是两项。
    const list = { name: 'l', kind: 'uint256[]' as const };
    expect(validateExecutorPayloadField(list, '1,000')).toBeNull();
  });

  it('字段判定：百分比 0–100、倍数 ≥ 0、代币数量看精度', () => {
    const percent = { name: 'p', kind: 'percent' as const };
    expect(validateExecutorPayloadField(percent, '0.03')).toBeNull();
    expect(validateExecutorPayloadField(percent, '101')).toBe('percent-invalid');
    expect(validateExecutorPayloadField(percent, 'abc')).toBe('percent-invalid');

    const multiplier = { name: 'm', kind: 'multiplier' as const };
    expect(validateExecutorPayloadField(multiplier, '5')).toBeNull();
    expect(validateExecutorPayloadField(multiplier, '-1')).toBe('multiplier-invalid');

    const amount = { name: 'a', kind: 'token-amount' as const };
    expect(validateExecutorPayloadField(amount, '100000', { tokenDecimals: 18 })).toBeNull();
    expect(validateExecutorPayloadField(amount, '1.5', { tokenDecimals: 0 })).toBe(
      'amount-invalid',
    );
    expect(validateExecutorPayloadField(amount, '1')).toBe('decimals-unknown');

    const percentList = { name: 'pl', kind: 'percent[]' as const };
    expect(validateExecutorPayloadField(percentList, '20, 10')).toBeNull();
    expect(validateExecutorPayloadField(percentList, '20, 101')).toBe('percent-list-invalid');
  });

  it('静态缺省值参与同一份取值口径；固定两层必须保留两个位置', () => {
    const layered = {
      name: 'ratios',
      kind: 'percent[]' as const,
      defaultValue: serializePercentLayers(['0', '0']),
      percentLayers: { count: 2, omitTrailingZeros: true },
    };
    const context = { tokenDecimals: undefined };
    const defaults = serializePercentLayers(['0', '0']);
    expect(executorPayloadFieldValue(layered, {}, context)).toBe(defaults);
    expect(executorPayloadFieldValue(layered, { ratios: '' }, context)).toBe(defaults);
    expect(
      executorPayloadFieldValue(
        layered,
        { ratios: serializePercentLayers(['20.5', '0']) },
        context,
      ),
    ).toBe(serializePercentLayers(['20.5', '0']));
    expect(parsePercentLayers(defaults, 2)).toEqual(['0', '0']);
    expect(validateExecutorPayloadField(layered, defaults)).toBeNull();
    expect(validateExecutorPayloadField(layered, serializePercentLayers(['20.5', '0']))).toBeNull();
    expect(validateExecutorPayloadField(layered, '20.5')).toBe('percent-layer-invalid');
    expect(validateExecutorPayloadField(layered, ',10')).toBe('percent-layer-invalid');
    // 逗号仍留在该层；固定比例只允许单值，半角与全角逗号都不能被千分位规则静默吞掉。
    for (const invalid of ['2,5', '2，5']) {
      expect(parsePercentLayers(serializePercentLayers([invalid, '0']), 2)).toEqual([invalid, '0']);
      expect(validateExecutorPayloadField(layered, serializePercentLayers([invalid, '0']))).toBe(
        'percent-layer-invalid',
      );
    }
  });
});
