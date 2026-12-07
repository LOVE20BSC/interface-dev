import { describe, expect, it } from 'vitest';
import { EMPTY_CALLDATA, calldataByteLength, parseCalldata } from './calldata';

describe('parseCalldata', () => {
  it('空输入与单独的 0x 都是空载荷，不算错误', () => {
    expect(parseCalldata('')).toEqual({ kind: 'empty' });
    expect(parseCalldata('   ')).toEqual({ kind: 'empty' });
    expect(parseCalldata('0x')).toEqual({ kind: 'empty' });
    expect(parseCalldata('0X')).toEqual({ kind: 'empty' });
  });

  it('接受成对十六进制，按字节计数', () => {
    expect(parseCalldata('0x')).toEqual({ kind: 'empty' });
    expect(parseCalldata('0xab')).toEqual({ kind: 'ok', value: '0xab', bytes: 1 });
    expect(parseCalldata('0xAbCd')).toEqual({ kind: 'ok', value: '0xAbCd', bytes: 2 });
  });

  it('去掉粘贴带进来的空白（换行、空格、制表符）', () => {
    expect(parseCalldata(' 0x12 34\n56\t78 ')).toEqual({
      kind: 'ok',
      value: '0x12345678',
      bytes: 4,
    });
  });

  it('没有 0x 前缀不猜，直接报 missing-prefix', () => {
    expect(parseCalldata('1234')).toEqual({ kind: 'invalid', issue: 'missing-prefix' });
    expect(parseCalldata('12 34')).toEqual({ kind: 'invalid', issue: 'missing-prefix' });
  });

  it('非十六进制字符与奇数位分别报错', () => {
    expect(parseCalldata('0xzz')).toEqual({ kind: 'invalid', issue: 'non-hex' });
    expect(parseCalldata('0x12g4')).toEqual({ kind: 'invalid', issue: 'non-hex' });
    expect(parseCalldata('0xabc')).toEqual({ kind: 'invalid', issue: 'odd-length' });
  });
});

describe('calldataByteLength', () => {
  it('空载荷是 0 字节，其余按字符数的一半算', () => {
    expect(calldataByteLength(EMPTY_CALLDATA)).toBe(0);
    expect(calldataByteLength('0xab')).toBe(1);
    expect(calldataByteLength('0xabcdef')).toBe(3);
  });
});
