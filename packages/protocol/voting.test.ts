import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, maxUint256, parseAbiParameters, parseEther } from 'viem';
import {
  allocate,
  availableVotes,
  parseAmount,
  previewLeader,
  quickAmount,
  shareOf,
  threshold,
} from './voting';
import { decodeConfig, encodeConfig, type ActionConfig } from './voteProposal';

const unit = 10n ** 18n;
const proposals = ['group', 'group', 'lp', 'service', 'other', 'other'].map((kind, i) => ({
  kind,
  head: { id: BigInt(i + 1) },
  body: { executorMode: i === 5 ? 0 : 1 },
}));

describe('governance arithmetic and callback ordering', () => {
  it('rounds thresholds up at the smallest on-chain unit and never subtracts below zero', () => {
    expect(threshold(2350n, 3n * 10n ** 15n)).toBe(8n);
    expect(threshold(2350n, 3n * 10n ** 16n)).toBe(71n);
    expect(threshold(2350n * unit, 3n * 10n ** 16n)).toBe(parseEther('70.5'));
    expect(threshold(0n, unit)).toBe(0n);
    expect(availableVotes(0n, 15n)).toBe(0n);
    expect(shareOf(90n, 2350n)).toBe('3.82%');
    expect(shareOf(20n, 3060n)).toBe('0.65%');
    expect(shareOf(0n, 0n)).toBe('—');
    expect(shareOf(0n, 1n)).toBe('0%');
    expect(shareOf(1n, 10001n)).toBe('<0.01%');
  });
  it('reserves all other rows and keeps voting power to 18 decimals', () => {
    expect(quickAmount(120n * unit, 0n, 0n, 25)).toBe('30');
    expect(quickAmount(120n * unit, 30n * unit, 10n * unit, 75)).toBe('75');
    expect(quickAmount(100n * unit, 130n * unit, 30n * unit, 100)).toBe('0');
    expect(quickAmount(7n, 0n, 0n, 50)).toBe('0.000000000000000003');
    expect(parseAmount('0.0000000000000000001')).toBeUndefined();
    expect(parseAmount('0.000000000000000001')).toBe(1n);
    expect(parseAmount(String(maxUint256 + 1n), 0)).toBeUndefined();
    expect(parseAmount('1e8')).toBeUndefined();
  });
  it('requires a choice only on funded group rows, and never leaks a verifier into the next callback', () => {
    const a = allocate(proposals, { 1: { amount: '1' }, 2: { verifier: 8n }, 3: { amount: '0' } });
    expect(a).toEqual({ items: [], allocated: unit, missing: 1n });
    const b = allocate(proposals, {
      1: { amount: '13', verifier: 207n },
      2: { amount: '12', verifier: 128n },
      3: { amount: '15' },
      4: { amount: '0' },
      5: { amount: '1', data: '0xAAAA' },
      6: { amount: '1', data: '0xff' },
    });
    expect(b.items.map((i) => i.data)).toEqual(
      [207n, 128n]
        .map((id) => encodeAbiParameters(parseAbiParameters('uint256'), [id]))
        .concat(['0x', '0xAAAA', '0x']),
    );
    expect(b.allocated).toBe(42n * unit);
    expect(allocate(proposals, { 1: { amount: '1', verifier: 0n } }).items[0].data).toBe('0x');
    expect(allocate(proposals, { 5: { amount: '1', data: '0x1' } }).invalid).toBe(5n);
    expect(allocate(proposals, { 3: { amount: '-2' } }).invalid).toBe(3n);
  });
  it('keeps the earlier leader on a tie and transfers leadership only above that total', () => {
    const leader = { id: 62n, votes: 76n },
      challenger = { id: 207n, votes: 64n };
    expect(previewLeader(leader, challenger, 12n)).toEqual({
      after: 76n,
      leads: false,
      difference: 0n,
    });
    expect(previewLeader(leader, challenger, 13n)).toEqual({
      after: 77n,
      leads: true,
      difference: 1n,
    });
  });
});

const config: ActionConfig = {
  asset: '0x0000000000000000000000000000000000000001',
  multiplier: '1.5',
  verifierRatio: '12.5',
  providers: ['10', '20'],
  minAmount: '0.123456',
  maxRatio: '5',
  activation: '5',
  deposit: '10',
  punishment: '50',
  layers: '2',
  fields: [{ name: '主页', description: '公开地址' }],
};
it('encodes executor tuples with the token precision, UTF-8 schema and layer limits', () => {
  expect(decodeConfig('group', encodeConfig('group', config, 6))).toMatchObject({
    minJoinAmount: 123456n,
    providerTraceDepth: 2n,
    activationStakeAmount: 5n * unit,
    verifierStakeAmount: 10n * unit,
    verificationKeys: ['主页'],
    verificationDescriptions: ['公开地址'],
  });
  expect(decodeConfig('lp', encodeConfig('lp', config, 18))).toMatchObject({
    govRatioMultiplier: parseEther('1.5'),
  });
  expect(decodeConfig('service', encodeConfig('service', config, 18))).toMatchObject({
    providerIncentiveRatios: [10n, 20n].map((v) => v * 10n ** 16n),
  });
  expect(() =>
    encodeConfig('group', { ...config, fields: [...config.fields, ...config.fields] }, 6),
  ).toThrow('invalidField');
  expect(() =>
    encodeConfig('group', { ...config, fields: [{ name: '图'.repeat(342), description: '' }] }, 6),
  ).toThrow('invalidField');
  expect(() => encodeConfig('group', { ...config, minAmount: '0.0000001' }, 6)).toThrow(
    'invalidParams',
  );
  const service = (providers: string[]) => encodeConfig('service', { ...config, providers }, 18);
  expect(() => service(['90', '10.1'])).toThrow('invalidLayers');
  expect(() => service(['10', ''])).toThrow('invalidLayers');
  expect(() => service(Array(3).fill('0'))).toThrow('invalidLayers');
  expect(() => encodeConfig('group', { ...config, layers: '3' }, 6)).toThrow('invalidParams');
  for (const layers of ['', '0', '1', '2']) {
    expect(decodeConfig('group', encodeConfig('group', { ...config, layers }, 6))).toMatchObject({
      providerTraceDepth: BigInt(layers || '0'),
    });
  }
  expect(decodeConfig('service', service([]))).toMatchObject({ providerIncentiveRatios: [] });
  expect(decodeConfig('service', service(['20']))).toMatchObject({
    providerIncentiveRatios: [unit / 5n],
  });
  expect(decodeConfig('service', service(['100', '0']))).toMatchObject({
    providerIncentiveRatios: [unit, 0n],
  });
});
