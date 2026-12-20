import {
  parsePercentLayers,
  serializePercentLayers,
  type ExecutorPayloadField,
} from '@/domain/executor-payload';
import { cn } from '@/shared/lib/cn';
import {
  TokenPicker,
  type TokenPickerLabels,
  type TokenPickerSearchStatus,
  type TokenPickerItem,
} from '@/shared/ui/token-picker';

/**
 * 结构化载荷里的一个字段（创建数据与投票数据共用）。
 *
 * 只负责「按字段类型给控件 + 显示标签 / 说明 / 错误」，判定与编码在 `domain` 与
 * `entities/proposal-executor`；所有中文都由调用方从 copy 取（本组件不含文案）。
 *
 * 控件按类型选：
 * - `string[]` 用多行（一行一条）；
 * - `token` 用 Launch 登记代币选择器（选项、搜索状态和分页由调用方给）；
 * - 其余用单行。带单位的（`percent` / `multiplier` / `token-amount` / `percent[]`）在右侧
 *   显示 `%` / `倍` / 代币符号，用户永远填人话单位，换算在编码时做。
 */

const INPUT_CLASS =
  'mt-1 h-11 w-full rounded-2xl border bg-surface px-3 text-sm text-foreground outline-none placeholder:text-muted focus:border-brand-strong/40 focus:ring-2 focus:ring-brand-strong/20 disabled:opacity-60';

const TEXTAREA_CLASS =
  'mt-1 min-h-20 w-full resize-y rounded-2xl border bg-surface px-3 py-2 text-sm leading-6 text-foreground outline-none placeholder:text-muted focus:border-brand-strong/40 focus:ring-2 focus:ring-brand-strong/20 disabled:opacity-60';

const SELECT_CLASS =
  'mt-1 h-11 w-full rounded-2xl border bg-surface px-3 text-sm text-foreground outline-none focus:border-brand-strong/40 focus:ring-2 focus:ring-brand-strong/20 disabled:opacity-60';

/** 单行输入 + 右侧单位。单位只是显示，不参与取值。 */
function WithUnit({
  unit,
  children,
}: {
  readonly unit: string | null;
  readonly children: React.ReactNode;
}) {
  if (unit === null) return <>{children}</>;
  return (
    <div className="relative">
      {children}
      <span className="pointer-events-none absolute inset-y-0 right-3 mt-1 flex items-center text-xs text-muted">
        {unit}
      </span>
    </div>
  );
}

export interface ExecutorPayloadTokenOption {
  readonly value: string;
  readonly label: string;
  /** `TokenPicker` 显示的社区代币符号；未提供时退回 `label`。 */
  readonly symbol?: string;
}

/** 可搜索、可加载更多的 Launch 代币目录状态（由调用方的数据 hook 提供）。 */
export interface ExecutorPayloadTokenPicker {
  readonly labels: TokenPickerLabels;
  readonly groupLabel: string;
  readonly emptyLabel: string;
  readonly search: string;
  readonly onSearchChange: (value: string) => void;
  readonly onSelect?: (item: TokenPickerItem) => void;
  readonly searchStatus: TokenPickerSearchStatus;
  readonly hasMore: boolean;
  readonly onLoadMore: () => void;
  readonly isLoading: boolean;
  readonly isError?: boolean | undefined;
  readonly onRetry?: (() => void) | undefined;
}

export interface ExecutorPayloadFieldProps {
  readonly field: ExecutorPayloadField;
  /** 输入框与错误元素的 testid 前缀（错误用 `${testId}-error`）。 */
  readonly testId: string;
  readonly value: string;
  readonly label: string;
  readonly hint: string;
  readonly placeholder: string;
  /** 固定分层字段每一格的短标签。 */
  readonly itemLabels?: readonly string[] | undefined;
  /** 右侧单位：`%` / `倍` / 代币符号；没有单位传 `null`。 */
  readonly unit?: string | null;
  /** `token` 字段的下拉选项；其它类型忽略。 */
  readonly tokenOptions?: readonly ExecutorPayloadTokenOption[];
  /** 提供后 `token` 字段改用可搜索、可加载更多的代币选择器。 */
  readonly tokenPicker?: ExecutorPayloadTokenPicker | undefined;
  /** 已经翻译好的错误；`null` 表示这一格没有错误。 */
  readonly error: string | null;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}

export function ExecutorPayloadField({
  field,
  testId,
  value,
  label,
  hint,
  placeholder,
  itemLabels = [],
  unit = null,
  tokenOptions = [],
  tokenPicker,
  error,
  disabled,
  onChange,
}: ExecutorPayloadFieldProps) {
  const multiline = field.kind === 'string[]';
  const decimals =
    field.kind === 'percent' ||
    field.kind === 'multiplier' ||
    field.kind === 'token-amount' ||
    field.kind === 'percent[]';
  const describedBy =
    [hint === '' ? null : `${testId}-hint`, error === null ? null : `${testId}-error`]
      .filter((entry) => entry !== null)
      .join(' ') || undefined;
  const className = cn(
    multiline ? TEXTAREA_CLASS : INPUT_CLASS,
    error === null ? 'border-line' : 'border-danger',
  );
  const tokenPickerItems = tokenOptions.map((option) => ({
    key: option.value.toLowerCase(),
    symbol: option.symbol ?? option.label,
  }));
  const selectedKey = value.toLowerCase();
  const tokenPickerSelected = tokenPickerItems.find((item) => item.key === selectedKey);

  if (field.percentLayers !== undefined) {
    const count = field.percentLayers.count;
    const layerValues = parsePercentLayers(value, count) ?? Array.from({ length: count }, () => '');
    const describedBy =
      [hint === '' ? null : `${testId}-hint`, error === null ? null : `${testId}-error`]
        .filter((entry) => entry !== null)
        .join(' ') || undefined;
    return (
      <fieldset data-testid={testId}>
        <legend className="text-xs font-medium text-muted">{label}</legend>
        <div className="mt-1 grid grid-cols-2 gap-2">
          {Array.from({ length: count }, (_, index) => {
            const layerTestId = `${testId}-layer-${index + 1}`;
            return (
              <label key={layerTestId} htmlFor={layerTestId} className="block">
                <span className="text-[11px] text-muted">
                  {itemLabels[index] ?? `${index + 1}`}
                </span>
                <WithUnit unit={unit}>
                  <input
                    id={layerTestId}
                    data-testid={layerTestId}
                    type="text"
                    className={className}
                    value={layerValues[index] ?? ''}
                    disabled={disabled}
                    placeholder={placeholder}
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    inputMode="decimal"
                    aria-invalid={error !== null}
                    aria-describedby={describedBy}
                    onChange={(event) => {
                      const next = Array.from(
                        { length: count },
                        (_, layerIndex) => layerValues[layerIndex] ?? '',
                      );
                      next[index] = event.target.value;
                      onChange(serializePercentLayers(next));
                    }}
                  />
                </WithUnit>
              </label>
            );
          })}
        </div>
        {hint === '' ? null : (
          <span id={`${testId}-hint`} className="mt-1 block text-[11px] leading-4 text-muted">
            {hint}
          </span>
        )}
        {error === null ? null : (
          <span
            id={`${testId}-error`}
            role="alert"
            data-testid={`${testId}-error`}
            className="mt-1 block text-xs leading-4 text-danger-strong"
          >
            {error}
          </span>
        )}
      </fieldset>
    );
  }

  return (
    <div>
      <label htmlFor={testId} className="block">
        <span className="text-xs font-medium text-muted">{label}</span>
        {field.kind === 'token' && tokenPicker !== undefined ? (
          <TokenPicker
            optionTestIdPrefix={testId}
            triggerTestId={testId}
            triggerId={testId}
            triggerAriaLabel={label}
            triggerLabel={tokenPickerSelected?.symbol}
            triggerClassName="mt-1 w-full justify-between font-mono"
            labels={tokenPicker.labels}
            groups={[
              {
                key: 'community',
                label: tokenPicker.groupLabel,
                items: tokenPickerItems,
                emptyLabel: tokenPicker.emptyLabel,
              },
            ]}
            searchStatus={tokenPicker.searchStatus}
            search={tokenPicker.search}
            onSearchChange={tokenPicker.onSearchChange}
            selected={tokenPickerSelected}
            onSelect={(item) => {
              tokenPicker.onSelect?.(item);
              onChange(item.key);
            }}
            hasMore={tokenPicker.hasMore}
            onLoadMore={tokenPicker.onLoadMore}
            isLoading={tokenPicker.isLoading}
            isError={tokenPicker.isError}
            onRetry={tokenPicker.onRetry}
            disabled={disabled}
          />
        ) : field.kind === 'token' ? (
          <select
            id={testId}
            data-testid={testId}
            className={cn(SELECT_CLASS, error === null ? 'border-line' : 'border-danger')}
            value={value}
            disabled={disabled}
            aria-invalid={error !== null}
            aria-describedby={describedBy}
            onChange={(event) => onChange(event.target.value)}
          >
            {tokenOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        ) : (
          <WithUnit unit={unit}>
            {multiline ? (
              <textarea
                id={testId}
                data-testid={testId}
                className={className}
                rows={3}
                value={value}
                disabled={disabled}
                placeholder={placeholder}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={error !== null}
                aria-describedby={describedBy}
                onChange={(event) => onChange(event.target.value)}
              />
            ) : (
              <input
                id={testId}
                data-testid={testId}
                type="text"
                className={className}
                value={value}
                disabled={disabled}
                placeholder={placeholder}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                aria-invalid={error !== null}
                aria-describedby={describedBy}
                inputMode={decimals ? 'decimal' : field.kind === 'uint256' ? 'numeric' : undefined}
                onChange={(event) => onChange(event.target.value)}
              />
            )}
          </WithUnit>
        )}
      </label>
      {hint === '' ? null : (
        <span id={`${testId}-hint`} className="mt-1 block text-[11px] leading-4 text-muted">
          {hint}
        </span>
      )}
      {error === null ? null : (
        <span
          id={`${testId}-error`}
          role="alert"
          data-testid={`${testId}-error`}
          className="mt-1 block text-xs leading-4 text-danger-strong"
        >
          {error}
        </span>
      )}
    </div>
  );
}
