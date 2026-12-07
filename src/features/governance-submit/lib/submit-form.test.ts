import { describe, expect, it } from 'vitest';
import { copy } from '@/shared/config/copy-pages';
import { createProposalExecutorBindings } from '@/entities/proposal-executor/lib/registry';
import {
  EMPTY_SUBMIT_DRAFT,
  buildSubmit,
  creationPayloadDraft,
  creationPayloadMode,
  submitRatioPercent,
  type SubmitDraft,
} from './submit-form';
import { PRECISION, type ProposalLimits } from '@/domain/gov-core';

const LIMITS: ProposalLimits = {
  maxTitleLength: 1024n,
  maxDetailsLength: 1024n,
  maxCreationDataBytes: 16_384n,
};

const EXECUTOR = '0x0000000000000000000000000000000000000001';

function draft(patch: Partial<SubmitDraft> = {}): SubmitDraft {
  return { ...EMPTY_SUBMIT_DRAFT, title: '提案', details: '正文', executor: EXECUTOR, ...patch };
}

describe('buildSubmit', () => {
  it('不回调：executorMode 固定 0，两段载荷都是 0x', () => {
    expect(buildSubmit(draft(), LIMITS)).toEqual({
      kind: 'ok',
      request: {
        body: {
          title: '提案',
          details: '正文',
          executor: EXECUTOR,
          executorMode: 0,
          creationData: '0x',
        },
        submitData: '0x',
      },
    });
  });

  it('回调：两段载荷原样进合约参数，executorMode = 1', () => {
    expect(
      buildSubmit(draft({ executorMode: 1, creationData: '0x1234', submitData: '0xab' }), LIMITS),
    ).toEqual({
      kind: 'ok',
      request: {
        body: {
          title: '提案',
          details: '正文',
          executor: EXECUTOR,
          executorMode: 1,
          creationData: '0x1234',
        },
        submitData: '0xab',
      },
    });
  });

  it('回调但载荷留空：仍传 0x（合约允许空载荷，由执行合约决定要不要）', () => {
    const built = buildSubmit(draft({ executorMode: 1 }), LIMITS);
    expect(built.kind).toBe('ok');
    if (built.kind !== 'ok') return;
    expect(built.request.body.creationData).toBe('0x');
    expect(built.request.submitData).toBe('0x');
  });

  it('载荷格式不对时分别报 creation-data-invalid / submit-data-invalid', () => {
    expect(buildSubmit(draft({ executorMode: 1, creationData: '0xabc' }), LIMITS)).toEqual({
      kind: 'invalid',
      issue: 'creation-data-invalid',
    });
    expect(buildSubmit(draft({ executorMode: 1, submitData: '12' }), LIMITS)).toEqual({
      kind: 'invalid',
      issue: 'submit-data-invalid',
    });
  });

  it('创建数据超过上限时按字节数报 creation-data-too-large', () => {
    expect(
      buildSubmit(draft({ executorMode: 1, creationData: `0x${'ab'.repeat(16_385)}` }), LIMITS),
    ).toEqual({ kind: 'invalid', issue: 'creation-data-too-large' });
  });

  it('正文问题优先于载荷格式问题（与填表顺序一致）', () => {
    expect(buildSubmit(draft({ title: '', executorMode: 1, creationData: 'zz' }), LIMITS)).toEqual({
      kind: 'invalid',
      issue: 'title-empty',
    });
  });

  it('地址不合法时不会把未校验字符串断言成地址', () => {
    expect(buildSubmit(draft({ executor: '0x0' }), LIMITS)).toEqual({
      kind: 'invalid',
      issue: 'executor-invalid',
    });
  });
});

/**
 * 走查 2026-11-21（P1）：资格句曾经把 `SUBMIT_MIN_RATIO` 渲染成「0.5」，
 * 读起来像「0.5 倍（50%）」，而真实门槛是 0.5%。百分比必须带单位。
 */
describe('submitRatioPercent', () => {
  it('SUBMIT_MIN_RATIO = 5e15（0.5%）→ 带百分号的文案', () => {
    expect(submitRatioPercent(5n * 10n ** 15n)).toBe('0.5%');
  });

  it('读不到常量时返回 undefined（页面用「—」兜底，不显示 0）', () => {
    expect(submitRatioPercent(undefined)).toBeUndefined();
  });

  it('资格句里必须出现带单位的百分比', () => {
    const ratio = submitRatioPercent(5n * 10n ** 15n) ?? '—';
    const sentence = copy.gov.submit.eligibilityReason('10', '44.7213', ratio);
    expect(sentence).toContain('社区总治理权的 0.5%');
    expect(sentence).not.toContain('社区总治理权的 0.5）');
  });

  it('100% 的极端比例也带单位', () => {
    expect(submitRatioPercent(PRECISION)).toBe('100%');
  });
});

describe('buildSubmit · 已知执行器的结构化创建数据（ADR-0016）', () => {
  const LP_EXECUTOR = '0x9a9f2ccfde556a7e9ff0848998aa4a0cfd8863ae';
  const ADAPTERS = createProposalExecutorBindings({ lpExecutor: LP_EXECUTOR }).map(
    (binding) => binding.creationAdapter,
  );
  const PAIR = '0x1111111111111111111111111111111111111111';
  /** 手算的 `abi.encode(address,uint256,uint256)`：96 字节，不经过实现（5 倍 / 0.03%）。 */
  const CREATION_DATA = `0x${PAIR.slice(2).padStart(64, '0')}${(5n * 10n ** 18n)
    .toString(16)
    .padStart(64, '0')}${(3n * 10n ** 14n).toString(16).padStart(64, '0')}` as const;
  const VALUES = {
    joinTokenAddress: PAIR,
    govRatioMultiplier: '5',
    minGovRatio: '0.03',
  };

  function lpDraft(patch: Partial<SubmitDraft> = {}): SubmitDraft {
    return draft({
      executor: LP_EXECUTOR,
      executorMode: 1,
      creationValues: VALUES,
      ...patch,
    });
  }

  it('默认按字段填：三个字段编成同一份 creationData，手填文本不参与', () => {
    expect(buildSubmit(lpDraft({ creationData: '0xdeadbeef' }), LIMITS, ADAPTERS)).toEqual({
      kind: 'ok',
      request: {
        body: {
          title: '提案',
          details: '正文',
          executor: LP_EXECUTOR,
          executorMode: 1,
          creationData: CREATION_DATA,
        },
        submitData: '0x',
      },
    });
  });

  it('已知执行器：即使选了「原始数据」，提交的仍是字段编出来的结果（那一页只读）', () => {
    const built = buildSubmit(
      lpDraft({ creationMode: 'raw', creationData: '0x1234' }),
      LIMITS,
      ADAPTERS,
    );
    expect(built.kind === 'ok' && built.request.body.creationData).toBe(CREATION_DATA);
  });

  it('地址没命中适配器时即使选了结构化也回落到手填', () => {
    const other = draft({
      executor: '0x0000000000000000000000000000000000000002',
      executorMode: 1,
      creationMode: 'structured',
      creationValues: VALUES,
      creationData: '0xabcd',
    });
    expect(creationPayloadMode(other, undefined)).toBe('raw');
    expect(creationPayloadDraft(other, undefined)).toEqual({ kind: 'raw', text: '0xabcd' });
    const built = buildSubmit(other, LIMITS, ADAPTERS);
    expect(built.kind === 'ok' && built.request.body.creationData).toBe('0xabcd');
  });

  it('字段不合法 → creation-data-invalid，不静默传 0x', () => {
    expect(
      buildSubmit(
        lpDraft({ creationValues: { ...VALUES, joinTokenAddress: '0x1234' } }),
        LIMITS,
        ADAPTERS,
      ),
    ).toEqual({ kind: 'invalid', issue: 'creation-data-invalid' });
    expect(
      buildSubmit(lpDraft({ creationValues: { ...VALUES, minGovRatio: '' } }), LIMITS, ADAPTERS),
    ).toEqual({ kind: 'invalid', issue: 'creation-data-invalid' });
  });

  it('适配器 id 找不到时单独报 adapter-unknown 而不是当成手填', () => {
    const ghost = [
      {
        id: 'ghost',
        fields: [{ name: 'x', kind: 'uint256' as const }],
        matches: () => true,
        encode: () => null,
      },
    ];
    expect(buildSubmit(lpDraft({ creationMode: 'structured' }), LIMITS, ghost)).toEqual({
      kind: 'invalid',
      issue: 'creation-data-invalid',
    });
  });
});
