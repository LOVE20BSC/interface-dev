import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configuredAddress, type HexAddress } from '@/config/networks';
import { fieldTestIdSuffix } from '@/entities/proposal-executor/lib/plugin';
import { encodeAbiParameters } from 'viem';
import { useBytecode } from 'wagmi';
import type { SubmitContext } from '@/entities/gov-core/model/use-submit-context';
import { copy } from '@/shared/config/copy-pages';
import { shortenAddress } from '@/shared/lib/format';
import type { TxWatch } from '@/shared/model/use-tx-watch';
import type { ExecutorPayloadTokenPicker } from '@/shared/ui/executor-payload-field';
import type { SubmitWrite } from '../model/use-submit-write';
import { SubmitPanel } from './submit-panel';

vi.mock('wagmi', () => ({ useBytecode: vi.fn() }));

const bytecode = vi.mocked(useBytecode);

beforeEach(() => {
  mockBytecode('0x60806040');
});

/**
 * 默认当作「有代码的合约」；需要「没有代码 / 读失败」的用例自己覆盖。
 * 注意 `useExecutorCode` 用 `isSuccess` + 空数据判 EOA（viem 对 `0x` 返回 undefined → wagmi 存成
 * null），所以 mock 也必须给出 `isSuccess`，否则会被当成「还在读」。
 */
function mockBytecode(data: '0x' | string | null, isError = false): void {
  bytecode.mockReturnValue({ data, isSuccess: !isError, isError, isLoading: false } as never);
}

const TOKEN: HexAddress = '0x0000000000000000000000000000000000000001';
const SUBMIT: HexAddress = '0x0000000000000000000000000000000000000002';
const EXECUTOR = '0x0000000000000000000000000000000000000003';

const IDLE_WATCH: TxWatch = {
  status: 'idle',
  hash: null,
  receipt: null,
  remainingMs: 0,
  remainingSeconds: 0,
  isStuck: false,
  isSettled: false,
  refresh: () => {},
};

const CONTEXT: SubmitContext = {
  status: 'ready',
  round: { number: 1n, blockNumber: 10n },
  canSubmit: true,
  submitMinRatio: 5n * 10n ** 15n,
  totalGovPower: 100n,
  myGovPower: 100n,
  requiredGovPower: 1n,
  limits: {
    maxTitleLength: 1024n,
    maxDetailsLength: 1024n,
    maxCreationDataBytes: 16384n,
  },
  submittedProposalThisRound: 0n,
  refetch: () => {},
};

function write(): SubmitWrite {
  return {
    stage: 'idle',
    error: null,
    watch: IDLE_WATCH,
    receipt: null,
    submit: vi.fn(),
    closeReceipt: vi.fn(),
  };
}

function renderPanel(
  w: SubmitWrite = write(),
  options: {
    readonly initialExecutor?: string | undefined;
    readonly tokenDecimals?: number | undefined;
    readonly tokenOptions?: readonly {
      readonly value: string;
      readonly label: string;
      readonly symbol?: string;
    }[];
    readonly tokenPicker?: ExecutorPayloadTokenPicker;
    readonly context?: SubmitContext;
  } = {},
): { readonly write: SubmitWrite } {
  render(
    <MemoryRouter>
      <SubmitPanel
        submitAddress={SUBMIT}
        symbol="LOVE20"
        tokenAddress={TOKEN}
        memberId={1n}
        context={options.context ?? CONTEXT}
        submittedTitle={undefined}
        write={w}
        onRefetch={() => {}}
        initialExecutor={options.initialExecutor}
        tokenDecimals={options.tokenDecimals}
        tokenOptions={options.tokenOptions}
        tokenPicker={options.tokenPicker}
      />
    </MemoryRouter>,
  );
  return { write: w };
}

/** 填满三个必填项（标题 / 详情 / 执行地址），让本地校验只卡后面要断言的那一条。 */
function fillRequired(): void {
  fireEvent.change(screen.getByTestId('gov-submit-title'), { target: { value: '提案' } });
  fireEvent.change(screen.getByTestId('gov-submit-details'), { target: { value: '正文' } });
  fireEvent.change(screen.getByTestId('gov-submit-executor'), { target: { value: EXECUTOR } });
}

describe('SubmitPanel proposal executor copy', () => {
  it('回执失败后即使新一轮已经推举过，仍能看到刷新提示', () => {
    renderPanel(
      { ...write(), error: copy.gov.submit.revert },
      {
        context: { ...CONTEXT, submittedProposalThisRound: 42n },
      },
    );
    expect(screen.queryByTestId('gov-submit-form')).toBeNull();
    expect(screen.getByTestId('gov-submit-error')).toHaveTextContent('刷新后重试');
  });

  it('显示授权铸造地址，并说明接收方在铸造时另行指定', () => {
    renderPanel();

    expect(screen.getByText(copy.gov.submit.executorHint)).toBeVisible();
    expect(copy.gov.submit.executorHint).toContain('授权铸造地址');
    expect(copy.gov.submit.executorHint).toContain('接收方在铸造时另行指定');
    expect(copy.gov.submit.executorHint).not.toContain('提案奖励');
  });
});

describe('SubmitPanel 回调载荷', () => {
  it('默认不回调：不渲染两段载荷，提交时 executorMode 0 + 0x', () => {
    const { write: w } = renderPanel();
    fillRequired();

    expect(screen.queryByTestId('gov-submit-creation-data')).toBeNull();
    expect(screen.queryByTestId('gov-submit-submit-data')).toBeNull();

    fireEvent.click(screen.getByTestId('gov-submit-submit'));

    expect(w.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRound: 1n,
        body: expect.objectContaining({ executorMode: 0, creationData: '0x' }),
        submitData: '0x',
      }),
    );
  });

  it('切到回调后才展开创建数据 / 推举数据，并按填写内容提交', () => {
    const { write: w } = renderPanel();
    fillRequired();

    fireEvent.click(screen.getByTestId('gov-submit-mode-callback'));
    expect(screen.getByTestId('gov-submit-creation-data')).toBeVisible();
    expect(screen.getByTestId('gov-submit-submit-data')).toBeVisible();
    expect(screen.getByTestId('gov-submit-callback-note')).toHaveTextContent(
      copy.gov.submit.callbackNote,
    );

    fireEvent.change(screen.getByTestId('gov-submit-creation-data'), {
      target: { value: '0x1234' },
    });
    fireEvent.change(screen.getByTestId('gov-submit-submit-data'), { target: { value: '0xAB' } });
    fireEvent.click(screen.getByTestId('gov-submit-submit'));

    expect(w.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRound: 1n,
        body: expect.objectContaining({ executorMode: 1, creationData: '0x1234' }),
        submitData: '0xAB',
      }),
    );
  });

  it('创建数据先按字节数实时计数', () => {
    renderPanel();

    fireEvent.click(screen.getByTestId('gov-submit-mode-callback'));
    fireEvent.change(screen.getByTestId('gov-submit-creation-data'), {
      target: { value: '0xabcd' },
    });

    expect(screen.getByTestId('gov-submit-creation-data-counter')).toHaveTextContent('2 / 16,384');
  });

  it('载荷格式不对时按钮直接禁用，原因指向标红字段（不再「能点但没反应」）', () => {
    const { write: w } = renderPanel();

    fireEvent.click(screen.getByTestId('gov-submit-mode-callback'));
    fireEvent.change(screen.getByTestId('gov-submit-title'), { target: { value: '提案' } });
    fireEvent.change(screen.getByTestId('gov-submit-details'), { target: { value: '正文' } });
    fireEvent.change(screen.getByTestId('gov-submit-creation-data'), {
      target: { value: '0xabc' },
    });

    expect(screen.getByTestId('gov-submit-submit')).toBeDisabled();
    expect(screen.getByTestId('gov-submit-disabled-reason')).toHaveTextContent(
      copy.gov.submit.payloadFixFields,
    );
    fireEvent.click(screen.getByTestId('gov-submit-submit'));
    expect(w.submit).not.toHaveBeenCalled();
    // 具体原因只写在字段下方，不在按钮上方再写一遍。
    expect(screen.getByTestId('gov-submit-creation-data-error')).toHaveTextContent(
      copy.gov.submit.issueCreationDataInvalid,
    );
    expect(screen.queryByTestId('gov-submit-local-error')).toBeNull();
  });

  it('回调载荷格式不对时本地拦住，错误标在字段下方', () => {
    const { write: w } = renderPanel();
    fillRequired();

    fireEvent.click(screen.getByTestId('gov-submit-mode-callback'));
    fireEvent.change(screen.getByTestId('gov-submit-creation-data'), {
      target: { value: '0xabc' },
    });
    fireEvent.click(screen.getByTestId('gov-submit-submit'));

    expect(w.submit).not.toHaveBeenCalled();
    expect(screen.getByTestId('gov-submit-creation-data-error')).toHaveTextContent(
      copy.gov.submit.issueCreationDataInvalid,
    );
    // 同一条原因不在按钮上方重复一次。
    expect(screen.queryByTestId('gov-submit-local-error')).toBeNull();
  });
});

describe('SubmitPanel 已知执行器的结构化创建数据（ADR-0016）', () => {
  const LP_EXECUTOR =
    configuredAddress('lpExecutor') ?? '0x0000000000000000000000000000000000000000';
  const PAIR = '0x1111111111111111111111111111111111111111';
  const ENCODED = `0x${PAIR.slice(2).padStart(64, '0')}${(5n * 10n ** 18n)
    .toString(16)
    .padStart(64, '0')}`;

  function openCallback(executor: string): void {
    fireEvent.change(screen.getByTestId('gov-submit-title'), { target: { value: '提案' } });
    fireEvent.change(screen.getByTestId('gov-submit-details'), { target: { value: '正文' } });
    fireEvent.change(screen.getByTestId('gov-submit-executor'), { target: { value: executor } });
    // 地址若命中已知执行器，类型开关已经隐藏（强制回调），只在它还在时才点。
    const tab = screen.queryByTestId('gov-submit-mode-callback');
    if (tab !== null) fireEvent.click(tab);
  }

  function fillFields(values: { pair?: string; multiplier?: string } = {}): void {
    fireEvent.change(screen.getByTestId('gov-submit-payload-join-token-address'), {
      target: { value: values.pair ?? PAIR },
    });
    fireEvent.change(screen.getByTestId('gov-submit-payload-gov-ratio-multiplier'), {
      target: { value: values.multiplier ?? '5' },
    });
  }

  it('命中适配器：创建数据换成两个字段，不再要求手填十六进制', () => {
    renderPanel();
    openCallback(LP_EXECUTOR);

    expect(screen.getByTestId('gov-submit-payload-known')).toHaveTextContent(
      copy.gov.submit.payloadKnown,
    );
    expect(screen.getByTestId('gov-submit-payload-fields')).toBeVisible();
    expect(screen.getByTestId('gov-submit-payload-join-token-address')).toBeVisible();
    expect(screen.getByTestId('gov-submit-payload-gov-ratio-multiplier')).toBeVisible();
    expect(screen.queryByTestId('gov-submit-creation-data')).toBeNull();
    // 这个执行器的推举回调不读数据（`ExecutorBase.onProposalSubmitted` 是空实现）：
    // 输入框整个不渲染，提交固定传 0x。
    expect(screen.queryByTestId('gov-submit-submit-data')).toBeNull();
    expect(screen.queryByTestId('gov-submit-callback-note')).toBeNull();
  });

  it('已知执行器提交时推举数据固定为 0x（即使之前在手填里打过内容）', () => {
    const { write: w } = renderPanel();
    // 先在手动模式下打一段推举数据，再切到已知执行器。
    fireEvent.change(screen.getByTestId('gov-submit-title'), { target: { value: '提案' } });
    fireEvent.change(screen.getByTestId('gov-submit-details'), { target: { value: '正文' } });
    fireEvent.change(screen.getByTestId('gov-submit-executor'), { target: { value: EXECUTOR } });
    fireEvent.click(screen.getByTestId('gov-submit-mode-callback'));
    fireEvent.change(screen.getByTestId('gov-submit-submit-data'), { target: { value: '0xAB' } });
    fireEvent.change(screen.getByTestId('gov-submit-executor'), { target: { value: LP_EXECUTOR } });

    expect(screen.queryByTestId('gov-submit-submit-data')).toBeNull();
    fireEvent.change(screen.getByTestId('gov-submit-payload-join-token-address'), {
      target: { value: '0x1111111111111111111111111111111111111111' },
    });
    fireEvent.change(screen.getByTestId('gov-submit-payload-gov-ratio-multiplier'), {
      target: { value: '1' },
    });
    fireEvent.click(screen.getByTestId('gov-submit-submit'));
    expect(w.submit).toHaveBeenCalledWith(
      expect.objectContaining({ expectedRound: 1n, submitData: '0x' }),
    );
  });

  it('字段不合法：字段级报错 + 按钮禁用（原因写明没填完 / 没填对）', () => {
    renderPanel();
    openCallback(LP_EXECUTOR);

    // 三格全空：不标红，但按钮不可点，原因给「没填完」。
    expect(screen.queryByTestId('gov-submit-payload-join-token-address-error')).toBeNull();
    expect(screen.getByTestId('gov-submit-submit')).toBeDisabled();
    expect(screen.getByTestId('gov-submit-disabled-reason')).toHaveTextContent(
      copy.gov.submit.payloadIncomplete,
    );

    // 填了但不对：字段下方报错，按钮仍然禁用，原因改成「没填对」。
    fillFields({ pair: '0x1234' });
    expect(screen.getByTestId('gov-submit-payload-join-token-address-error')).toHaveTextContent(
      copy.gov.executorPayload.issues.addressInvalid,
    );
    expect(screen.getByTestId('gov-submit-submit')).toBeDisabled();
    expect(screen.getByTestId('gov-submit-disabled-reason')).toHaveTextContent(
      copy.gov.submit.payloadInvalid,
    );
  });

  it('字段填全：实时显示编码结果与字节数，提交带上编码后的 creationData', () => {
    const { write: w } = renderPanel();
    openCallback(LP_EXECUTOR);
    fillFields();

    expect(screen.getByTestId('gov-submit-creation-encoded')).toHaveTextContent(ENCODED);
    expect(screen.getByTestId('gov-submit-creation-encoded-counter')).toHaveTextContent(
      '64 / 16,384 字节',
    );
    expect(screen.getByTestId('gov-submit-submit')).toBeEnabled();

    fireEvent.click(screen.getByTestId('gov-submit-submit'));
    expect(w.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRound: 1n,
        body: expect.objectContaining({ executorMode: 1, creationData: ENCODED }),
      }),
    );
  });

  it('原始数据页只读：显示字段编出来的结果，不能手改', () => {
    renderPanel();
    openCallback(LP_EXECUTOR);
    fillFields();

    fireEvent.click(screen.getByTestId('gov-submit-payload-mode-raw'));
    const raw = screen.getByTestId('gov-submit-creation-data') as HTMLTextAreaElement;
    expect(raw.tagName).toBe('TEXTAREA');
    expect(raw.value).toBe(ENCODED);
    // 只读：禁用态，改不动；旁边写着为什么。
    expect(raw).toBeDisabled();
    expect(screen.getByTestId('gov-submit-creation-data-counter')).toHaveTextContent(
      '64 / 16,384 字节',
    );
    expect(screen.getByText(copy.gov.submit.creationDataRawHint)).toBeVisible();

    // 切回按字段填，字段值还在。
    fireEvent.click(screen.getByTestId('gov-submit-payload-mode-structured'));
    expect(screen.getByTestId('gov-submit-creation-encoded')).toHaveTextContent(ENCODED);
  });

  it('地址没命中适配器：保持通用十六进制，不出现结构化入口', () => {
    renderPanel();
    openCallback(EXECUTOR);

    expect(screen.queryByTestId('gov-submit-payload-known')).toBeNull();
    expect(screen.queryByTestId('gov-submit-payload-fields')).toBeNull();
    expect(screen.queryByTestId('gov-submit-payload-mode-structured')).toBeNull();
    expect(screen.getByTestId('gov-submit-creation-data')).toBeVisible();
  });
});

describe('SubmitPanel 其他已知执行器（插件化，ADR-0016）', () => {
  const GROUP_ACTION = configuredAddress('groupActionExecutor') ?? EXECUTOR;
  const GROUP_SERVICE = configuredAddress('groupServiceExecutor') ?? EXECUTOR;
  const JOINT = '0x1111111111111111111111111111111111111111';
  /** 行动社区代币（选择器的默认项）。 */
  const COMMUNITY = '0x3333333333333333333333333333333333333333';
  const TOKEN_OPTIONS = [
    { value: COMMUNITY, label: 'TestLOVE20（0x3333…3333）', symbol: 'TestLOVE20' },
    {
      value: '0x4444444444444444444444444444444444444444',
      label: 'TestChild（0x4444…4444）',
      symbol: 'TestChild',
    },
  ];
  const TOKEN_PICKER: ExecutorPayloadTokenPicker = {
    labels: copy.gov.executorPayload.tokenPicker,
    groupLabel: copy.gov.executorPayload.tokenPickerGroup,
    emptyLabel: copy.gov.executorPayload.tokenPickerEmpty,
    search: '',
    onSearchChange: () => {},
    searchStatus: 'idle',
    hasMore: false,
    onLoadMore: () => {},
    isLoading: false,
  };

  function openCallback(executor: string): void {
    fireEvent.change(screen.getByTestId('gov-submit-title'), { target: { value: '提案' } });
    fireEvent.change(screen.getByTestId('gov-submit-details'), { target: { value: '正文' } });
    fireEvent.change(screen.getByTestId('gov-submit-executor'), { target: { value: executor } });
    // 地址命中已知执行器时类型开关已隐藏（强制回调），只在它还在时才点。
    const tab = screen.queryByTestId('gov-submit-mode-callback');
    if (tab !== null) fireEvent.click(tab);
  }

  /**
   * 代币数量按「枚」填，看板要拿社区代币精度换算（本地 18 位）。
   * 金额写成千分位（`100,000`）：示例按全站千分位显示，用户照着填也必须能解析。
   */
  const GROUP_ACTION_VALUES = {
    joinTokenAddress: JOINT,
    activationStakeAmount: '100,000',
    minJoinAmount: '1',
    maxJoinAmountRatio: '100',
    verifierStakeAmount: '600,000',
    verifierPunishmentRatio: '10',
    providerTraceDepth: '2',
  };
  const GROUP_ACTION_PROPS = { tokenDecimals: 18 };

  function fillGroupAction(patch: { names?: string[]; descriptions?: string[] } = {}): void {
    for (const [name, value] of Object.entries(GROUP_ACTION_VALUES)) {
      fireEvent.change(screen.getByTestId(`gov-submit-payload-${fieldTestIdSuffix(name)}`), {
        target: { value },
      });
    }
    // 验证项是成对编辑器：按行填名称 / 说明，需要更多项点加号。
    const names = patch.names ?? ['完成情况'];
    const descriptions = patch.descriptions ?? ['提交的截图'];
    const rowCount = Math.max(names.length, descriptions.length, 1);
    for (let index = 1; index < rowCount; index += 1) {
      fireEvent.click(screen.getByTestId('gov-submit-payload-verification-keys-add'));
    }
    for (let index = 0; index < rowCount; index += 1) {
      fireEvent.change(screen.getByTestId(`gov-submit-payload-verification-keys-name-${index}`), {
        target: { value: names[index] ?? '' },
      });
      fireEvent.change(
        screen.getByTestId(`gov-submit-payload-verification-keys-description-${index}`),
        {
          target: { value: descriptions[index] ?? '' },
        },
      );
    }
  }

  it('链群行动：按合约结构体渲染 9 个字段，编码结果与 viem 同参数输出相等', () => {
    const { write: w } = renderPanel(undefined, GROUP_ACTION_PROPS);
    openCallback(GROUP_ACTION);

    expect(screen.getByTestId('gov-submit-payload-known')).toBeVisible();
    for (const name of Object.keys(GROUP_ACTION_VALUES)) {
      expect(screen.getByTestId(`gov-submit-payload-${fieldTestIdSuffix(name)}`)).toBeVisible();
    }
    // 示例数字按全站千分位规则显示（规范 §4.5.2），用户照着示例填也能解析。
    expect(screen.getByTestId('gov-submit-payload-activation-stake-amount')).toHaveAttribute(
      'placeholder',
      '例如 100,000',
    );
    expect(screen.getByTestId('gov-submit-payload-max-join-amount-ratio')).toHaveAttribute(
      'placeholder',
      '例如 1',
    );

    // 验证项是成对编辑器（名称 / 说明一行一项 + 加号），不再是一行一条的文本框。
    expect(screen.getByTestId('gov-submit-payload-verification-keys-pairs')).toBeVisible();
    expect(screen.getByTestId('gov-submit-payload-verification-keys-add')).toBeVisible();
    expect(screen.queryByTestId('gov-submit-payload-verification-descriptions')).toBeNull();
    expect(screen.queryByTestId('gov-submit-creation-data')).toBeNull();

    fillGroupAction({
      names: ['完成情况', '活跃度'],
      descriptions: ['提交的截图', '最近 7 天的记录'],
    });
    const expected = encodeAbiParameters(
      [
        {
          type: 'tuple',
          components: [
            { type: 'address' },
            { type: 'uint256' },
            { type: 'uint256' },
            { type: 'uint256' },
            { type: 'uint256' },
            { type: 'uint256' },
            { type: 'uint256' },
            { type: 'string[]' },
            { type: 'string[]' },
          ],
        },
      ],
      [
        [
          JOINT as `0x${string}`,
          100000n * 10n ** 18n,
          1n * 10n ** 18n,
          10n ** 18n,
          600000n * 10n ** 18n,
          10n ** 17n,
          2n,
          ['完成情况', '活跃度'],
          ['提交的截图', '最近 7 天的记录'],
        ],
      ],
    );
    expect(screen.getByTestId('gov-submit-creation-encoded')).toHaveTextContent(expected);
    expect(screen.getByTestId('gov-submit-submit')).toBeEnabled();

    fireEvent.click(screen.getByTestId('gov-submit-submit'));
    expect(w.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRound: 1n,
        body: expect.objectContaining({ executorMode: 1, creationData: expected }),
      }),
    );
  });

  it('链群行动：名称与说明条数不一致 → 成对编辑器下面报错、按钮禁用', () => {
    const { write: w } = renderPanel(undefined, GROUP_ACTION_PROPS);
    openCallback(GROUP_ACTION);
    fillGroupAction({ names: ['完成情况', '活跃度'], descriptions: ['只有一条'] });

    expect(screen.getByTestId('gov-submit-payload-verification-keys-error')).toHaveTextContent(
      copy.gov.executorPayload.issues.listLengthMismatch,
    );
    expect(screen.getByTestId('gov-submit-submit')).toBeDisabled();
    expect(screen.queryByTestId('gov-submit-creation-encoded')).toBeNull();
    fireEvent.click(screen.getByTestId('gov-submit-submit'));
    expect(w.submit).not.toHaveBeenCalled();
  });

  it('链群行动：读不到代币精度时金额字段报 decimals-unknown，按钮禁用', () => {
    renderPanel();
    openCallback(GROUP_ACTION);
    fillGroupAction();

    expect(
      screen.getByTestId('gov-submit-payload-activation-stake-amount-error'),
    ).toHaveTextContent(copy.gov.executorPayload.issues.decimalsUnknown);
    expect(screen.getByTestId('gov-submit-submit')).toBeDisabled();
  });

  it('链群服务：两层比例默认 0，精确拦住缺第一层并编码为单个动态 tuple', () => {
    const { write: w } = renderPanel(undefined, { tokenOptions: TOKEN_OPTIONS });
    openCallback(GROUP_SERVICE);

    // 默认就是当前社区代币（第一个选项），用户不用手填地址。
    const tokenSelect = screen.getByTestId('gov-submit-payload-action-token-address');
    expect(tokenSelect.tagName).toBe('SELECT');
    expect(tokenSelect).toHaveValue(COMMUNITY);

    const firstLayer = screen.getByTestId('gov-submit-payload-provider-incentive-ratios-layer-1');
    const secondLayer = screen.getByTestId('gov-submit-payload-provider-incentive-ratios-layer-2');
    expect(firstLayer).toHaveValue('0');
    expect(secondLayer).toHaveValue('0');
    expect(screen.getByText('第一层')).toBeVisible();
    expect(screen.getByText('第二层')).toBeVisible();

    // 小于 100 的逗号数不能被千分位规则静默变成 25，且格式错误优先于缺第一层。
    fireEvent.change(firstLayer, { target: { value: '2,5' } });
    expect(firstLayer).toHaveValue('2,5');
    expect(secondLayer).toHaveValue('0');
    expect(screen.queryByTestId('gov-submit-payload-provider-incentive-ratios-layer-3')).toBeNull();
    expect(
      screen.getByTestId('gov-submit-payload-provider-incentive-ratios-error'),
    ).toHaveTextContent(copy.gov.executorPayload.issues.percentLayerInvalid);
    expect(screen.getByTestId('gov-submit-submit')).toBeDisabled();
    fireEvent.change(firstLayer, { target: { value: '0' } });
    fireEvent.change(secondLayer, { target: { value: '10' } });
    expect(
      screen.getByTestId('gov-submit-payload-provider-incentive-ratios-error'),
    ).toHaveTextContent(copy.gov.executorPayload.issues.percentLayerOrderInvalid);
    fireEvent.change(secondLayer, { target: { value: '2，5' } });
    expect(
      screen.getByTestId('gov-submit-payload-provider-incentive-ratios-error'),
    ).toHaveTextContent(copy.gov.executorPayload.issues.percentLayerInvalid);
    fireEvent.change(secondLayer, { target: { value: '0' } });

    // 清空任一固定层会保留该输入框的空值并被定位到比例字段，不静默回填 0。
    fireEvent.change(secondLayer, { target: { value: '' } });
    expect(secondLayer).toHaveValue('');
    expect(
      screen.getByTestId('gov-submit-payload-provider-incentive-ratios-error'),
    ).toHaveTextContent(copy.gov.executorPayload.issues.percentLayerInvalid);
    expect(screen.getByTestId('gov-submit-submit')).toBeDisabled();
    fireEvent.change(secondLayer, { target: { value: '0' } });

    fireEvent.change(screen.getByTestId('gov-submit-payload-gov-ratio-multiplier'), {
      target: { value: '5' },
    });
    fireEvent.change(screen.getByTestId('gov-submit-payload-public-verifier-ratio'), {
      target: { value: '10' },
    });

    // 1 wei 的最小非零比例也不能绕过「第二层有激励时第一层必须大于 0」。
    fireEvent.change(secondLayer, { target: { value: '0.0000000000000001' } });
    expect(
      screen.getByTestId('gov-submit-payload-provider-incentive-ratios-error'),
    ).toHaveTextContent(copy.gov.executorPayload.issues.percentLayerOrderInvalid);
    expect(screen.getByTestId('gov-submit-submit')).toBeDisabled();

    fireEvent.change(secondLayer, { target: { value: '0' } });
    const components = [
      { type: 'address' },
      { type: 'uint256' },
      { type: 'uint256' },
      { type: 'uint256[]' },
    ] as const;
    const tupleParams = [{ type: 'tuple', components }] as const;
    const emptyExpected = encodeAbiParameters(tupleParams, [
      [COMMUNITY, 5n * 10n ** 18n, 10n ** 17n, []],
    ]);
    expect(screen.getByTestId('gov-submit-creation-encoded')).toHaveTextContent(emptyExpected);
    expect(screen.getByTestId('gov-submit-submit')).toBeEnabled();
    fireEvent.click(screen.getByTestId('gov-submit-submit'));
    expect(w.submit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        expectedRound: 1n,
        body: expect.objectContaining({ creationData: emptyExpected }),
      }),
    );

    fireEvent.change(firstLayer, { target: { value: '20.5' } });
    fireEvent.change(secondLayer, { target: { value: '10' } });
    const expected = encodeAbiParameters(tupleParams, [
      [COMMUNITY, 5n * 10n ** 18n, 10n ** 17n, [205n * 10n ** 15n, 10n ** 17n]],
    ]);
    expect(screen.getByTestId('gov-submit-creation-encoded')).toHaveTextContent(expected);
    fireEvent.click(screen.getByTestId('gov-submit-submit'));
    expect(w.submit).toHaveBeenLastCalledWith(
      expect.objectContaining({ body: expect.objectContaining({ creationData: expected }) }),
    );
  });

  it('链群服务：行动社区选择器列出已登记目录并编码选中的社区代币', () => {
    renderPanel(undefined, { tokenOptions: TOKEN_OPTIONS, tokenPicker: TOKEN_PICKER });
    openCallback(GROUP_SERVICE);

    const trigger = screen.getByTestId('gov-submit-payload-action-token-address');
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger).toHaveTextContent('TestLOVE20');

    fireEvent.click(trigger);
    expect(
      screen.getByTestId('gov-submit-payload-action-token-address-token-option-TestChild'),
    ).toBeVisible();
    fireEvent.click(
      screen.getByTestId('gov-submit-payload-action-token-address-token-option-TestChild'),
    );
    expect(screen.getByTestId('gov-submit-payload-action-token-address')).toHaveTextContent(
      'TestChild',
    );

    fireEvent.change(screen.getByTestId('gov-submit-payload-gov-ratio-multiplier'), {
      target: { value: '5' },
    });
    fireEvent.change(screen.getByTestId('gov-submit-payload-public-verifier-ratio'), {
      target: { value: '10' },
    });
    const expected = encodeAbiParameters(
      [
        {
          type: 'tuple',
          components: [
            { type: 'address' },
            { type: 'uint256' },
            { type: 'uint256' },
            { type: 'uint256[]' },
          ],
        },
      ],
      [['0x4444444444444444444444444444444444444444', 5n * 10n ** 18n, 10n ** 17n, []]],
    );
    expect(screen.getByTestId('gov-submit-creation-encoded')).toHaveTextContent(expected);
  });
});

describe('SubmitPanel 回调地址能不能接收回调（ADR-0016）', () => {
  beforeEach(() => {
    mockBytecode('0x60806040');
  });

  function openCallback(executor: string): void {
    fireEvent.change(screen.getByTestId('gov-submit-title'), { target: { value: '提案' } });
    fireEvent.change(screen.getByTestId('gov-submit-details'), { target: { value: '正文' } });
    fireEvent.change(screen.getByTestId('gov-submit-executor'), { target: { value: executor } });
    fireEvent.click(screen.getByTestId('gov-submit-mode-callback'));
  }

  it('地址有代码：提示回调会交给它处理，按钮照常可用', () => {
    const { write: w } = renderPanel();
    openCallback(EXECUTOR);

    expect(screen.getByTestId('gov-submit-executor-code')).toHaveTextContent(
      copy.gov.submit.executorCodeContract,
    );
    fireEvent.change(screen.getByTestId('gov-submit-creation-data'), {
      target: { value: '0x1234' },
    });
    expect(screen.getByTestId('gov-submit-submit')).toBeEnabled();
    fireEvent.click(screen.getByTestId('gov-submit-submit'));
    expect(w.submit).toHaveBeenCalled();
  });

  it('地址没有代码：字段下方标红 + 按钮禁用，指明回调模式要求合约', () => {
    mockBytecode('0x');
    const { write: w } = renderPanel();
    openCallback(EXECUTOR);

    expect(screen.getByTestId('gov-submit-executor-code')).toHaveTextContent(
      copy.gov.submit.executorCodeMissing,
    );
    expect(screen.getByTestId('gov-submit-submit')).toBeDisabled();
    expect(screen.getByTestId('gov-submit-disabled-reason')).toHaveTextContent(
      copy.gov.submit.executorFixFields,
    );
    fireEvent.click(screen.getByTestId('gov-submit-submit'));
    expect(w.submit).not.toHaveBeenCalled();
  });

  it('读不到代码：只提示结论未知，不拦提交（由合约最终判定）', () => {
    mockBytecode('0x', true);
    renderPanel();
    openCallback(EXECUTOR);

    expect(screen.getByTestId('gov-submit-executor-code')).toHaveTextContent(
      copy.gov.submit.executorCodeUnknown,
    );
    fireEvent.change(screen.getByTestId('gov-submit-creation-data'), {
      target: { value: '0x1234' },
    });
    expect(screen.getByTestId('gov-submit-submit')).toBeEnabled();
  });

  it('不回调时不查代码、也不显示这行提示', () => {
    renderPanel();

    expect(screen.queryByTestId('gov-submit-executor-code')).toBeNull();
    expect(bytecode).toHaveBeenCalled();
  });
});

describe('SubmitPanel ?executor= 深链（提案执行地址从链接传入）', () => {
  const LP_EXECUTOR = configuredAddress('lpExecutor') ?? EXECUTOR;

  it('链接里是已知执行器：选中选择器那条、只读地址、不显示类型开关、直接给结构化表单', () => {
    renderPanel(undefined, { initialExecutor: LP_EXECUTOR });

    expect(screen.getByTestId('gov-submit-executor-picker')).toHaveValue('lp-executor');
    expect(screen.getByTestId('gov-submit-executor').tagName).toBe('BUTTON');
    expect(screen.queryByTestId('gov-submit-mode-callback')).toBeNull();
    expect(screen.getByTestId('gov-submit-payload-fields')).toBeVisible();
  });

  it('链接里是普通地址：留在手动填写并预填，类型开关照常给', () => {
    const other = '0x0000000000000000000000000000000000000009';
    renderPanel(undefined, { initialExecutor: other });

    expect(screen.getByTestId('gov-submit-executor-picker')).toHaveValue('manual');
    expect(screen.getByTestId('gov-submit-executor')).toHaveValue(other);
    expect(screen.getByTestId('gov-submit-mode-no-callback')).toBeVisible();
  });

  it('链接里的地址不合法：忽略，不把脏值塞进表单', () => {
    renderPanel(undefined, { initialExecutor: '0x1234' });

    expect(screen.getByTestId('gov-submit-executor')).toHaveValue('');
    expect(screen.getByTestId('gov-submit-executor-picker')).toHaveValue('manual');
  });
});

describe('SubmitPanel 提案执行地址选择器（已知执行器不用手填）', () => {
  const LP_EXECUTOR = configuredAddress('lpExecutor') ?? EXECUTOR;

  it('默认「手动填写地址」：保持输入框，选项里列出三个已知执行器', () => {
    renderPanel();

    const picker = screen.getByTestId('gov-submit-executor-picker');
    expect(picker).toHaveValue('manual');
    expect(screen.getByTestId('gov-submit-executor').tagName).toBe('INPUT');

    const optionTexts = [...(picker as HTMLSelectElement).options].map(
      (option) => option.textContent,
    );
    expect(optionTexts).toHaveLength(4);
    expect(optionTexts[0]).toBe(copy.gov.submit.executorPickerManual);
    expect(optionTexts.slice(1).join(' ')).toContain('LP 行动');
    expect(optionTexts.slice(1).join(' ')).toContain('链群行动');
    expect(optionTexts.slice(1).join(' ')).toContain('链群服务');
  });

  it('选中已知执行器：带上地址、自动切「回调」、创建数据出现结构化字段', () => {
    renderPanel();

    fireEvent.change(screen.getByTestId('gov-submit-executor-picker'), {
      target: { value: 'lp-executor' },
    });

    // 已知执行器只能按回调处理：提案类型整块不渲染（让用户选「不回调」只会选错）。
    expect(screen.queryByTestId('gov-submit-mode-callback')).toBeNull();
    expect(screen.queryByTestId('gov-submit-mode-no-callback')).toBeNull();
    expect(screen.getByTestId('gov-submit-executor-callback-only')).toHaveTextContent(
      copy.gov.submit.executorCallbackOnly,
    );
    // 地址不再需要手填：换成只读可复制的地址按钮。
    const shown = screen.getByTestId('gov-submit-executor');
    expect(shown.tagName).toBe('BUTTON');
    expect(shown).toHaveTextContent(shortenAddress(LP_EXECUTOR));
    // 结构化字段与编码预览都在（地址命中插件）。
    expect(screen.getByTestId('gov-submit-payload-fields')).toBeVisible();
    expect(screen.getByTestId('gov-submit-payload-join-token-address')).toBeVisible();
    // 代码检查同时也跑：这个地址是合约。
    expect(screen.getByTestId('gov-submit-executor-code')).toHaveTextContent(
      copy.gov.submit.executorCodeContract,
    );
  });

  it('切回「手动填写地址」：输入框回来并保留刚才的地址，可继续改', () => {
    renderPanel();

    fireEvent.change(screen.getByTestId('gov-submit-executor-picker'), {
      target: { value: 'lp-executor' },
    });
    fireEvent.change(screen.getByTestId('gov-submit-executor-picker'), {
      target: { value: 'manual' },
    });

    const input = screen.getByTestId('gov-submit-executor');
    expect(input.tagName).toBe('INPUT');
    expect(input).toHaveValue(LP_EXECUTOR);
    // 地址本身仍是已知执行器，所以它还是按回调处理（类型开关继续不显示）。
    expect(screen.queryByTestId('gov-submit-mode-callback')).toBeNull();
  });

  it('手动输入已知执行器地址：同样隐藏类型开关，提交时按回调提案发', () => {
    const { write: w } = renderPanel();
    fireEvent.change(screen.getByTestId('gov-submit-title'), { target: { value: '提案' } });
    fireEvent.change(screen.getByTestId('gov-submit-details'), { target: { value: '正文' } });
    fireEvent.change(screen.getByTestId('gov-submit-executor'), { target: { value: LP_EXECUTOR } });

    expect(screen.queryByTestId('gov-submit-mode-callback')).toBeNull();
    expect(screen.getByTestId('gov-submit-payload-fields')).toBeVisible();

    fireEvent.change(screen.getByTestId('gov-submit-payload-join-token-address'), {
      target: { value: '0x1111111111111111111111111111111111111111' },
    });
    fireEvent.change(screen.getByTestId('gov-submit-payload-gov-ratio-multiplier'), {
      target: { value: '1' },
    });
    fireEvent.click(screen.getByTestId('gov-submit-submit'));
    expect(w.submit).toHaveBeenCalledWith(
      expect.objectContaining({ body: expect.objectContaining({ executorMode: 1 }) }),
    );
  });

  it('手填一个已知执行器地址也照样命中结构化表单（选择器不是唯一入口）', () => {
    renderPanel();
    fireEvent.change(screen.getByTestId('gov-submit-executor'), {
      target: { value: LP_EXECUTOR },
    });
    // 地址命中已知执行器 → 类型开关隐藏、强制回调，结构化表单直接出现。
    expect(screen.queryByTestId('gov-submit-mode-callback')).toBeNull();
    expect(screen.getByTestId('gov-submit-payload-fields')).toBeVisible();
    expect(screen.getByTestId('gov-submit-executor-picker')).toHaveValue('manual');
  });
});
