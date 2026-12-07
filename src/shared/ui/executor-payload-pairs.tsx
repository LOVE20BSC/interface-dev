import { copy } from '@/shared/config/copy-pages';
import { cn } from '@/shared/lib/cn';
import { Plus, X } from '@/shared/ui/icons';

/**
 * 成对字段编辑器（例如链群行动的「验证项名称 / 验证项说明」）。
 *
 * 两列在链上是两个 `string[]`，但用户心里是「一项名称 + 一项说明」，所以界面按行编辑、
 * 可以一项一项加；写回时仍然各自存进自己的键（`\n` 一行一条），编码与跨字段校验完全不变
 * （条数不一致由 `crossFieldIssues` 报在说明那一列）。
 *
 * 空行不算一项：`parseStringList` 会丢掉空行，所以「只填了一半」的行就是条数不一致。
 */

const ROW_INPUT_CLASS =
  'h-10 w-full rounded-xl border border-line bg-surface px-3 text-sm text-foreground outline-none placeholder:text-muted focus:border-brand-strong/40 focus:ring-2 focus:ring-brand-strong/20 disabled:opacity-60';

function toLines(raw: string): string[] {
  return raw.split('\n');
}

function joinLines(lines: readonly string[]): string {
  return lines.join('\n');
}

export interface ExecutorPayloadPairsProps {
  /** 行内输入框的 testid 前缀：`${prefix}-name-${index}` / `${prefix}-description-${index}`。 */
  readonly testIdPrefix: string;
  readonly nameLabel: string;
  readonly namePlaceholder: string;
  readonly descriptionLabel: string;
  readonly descriptionPlaceholder: string;
  readonly hint: string;
  readonly names: string;
  readonly descriptions: string;
  readonly disabled: boolean;
  /** 跨字段错误（条数不一致 / 某一项没填全），显示在两列下方。 */
  readonly error: string | null;
  readonly onChange: (names: string, descriptions: string) => void;
}

export function ExecutorPayloadPairs({
  testIdPrefix,
  nameLabel,
  namePlaceholder,
  descriptionLabel,
  descriptionPlaceholder,
  hint,
  names,
  descriptions,
  disabled,
  error,
  onChange,
}: ExecutorPayloadPairsProps) {
  const nameLines = toLines(names);
  const descriptionLines = toLines(descriptions);
  const rowCount = Math.max(1, nameLines.length, descriptionLines.length);
  const rows = Array.from({ length: rowCount }, (_, index) => ({
    name: nameLines[index] ?? '',
    description: descriptionLines[index] ?? '',
  }));

  const commit = (next: readonly { name: string; description: string }[]): void => {
    onChange(joinLines(next.map((row) => row.name)), joinLines(next.map((row) => row.description)));
  };

  return (
    <div data-testid={`${testIdPrefix}-pairs`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted">{nameLabel}</span>
        <button
          type="button"
          data-testid={`${testIdPrefix}-add`}
          disabled={disabled}
          onClick={() => commit([...rows, { name: '', description: '' }])}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-brand-strong hover:bg-elevated disabled:opacity-60"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          {copy.gov.executorPayload.pairsAdd}
        </button>
      </div>
      <div className="mt-2 space-y-2">
        {rows.map((row, index) => (
          <div key={index} className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <input
                type="text"
                aria-label={nameLabel}
                data-testid={`${testIdPrefix}-name-${index}`}
                className={ROW_INPUT_CLASS}
                value={row.name}
                placeholder={namePlaceholder}
                disabled={disabled}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) =>
                  commit(
                    rows.map((entry, i) =>
                      i === index ? { ...entry, name: event.target.value } : entry,
                    ),
                  )
                }
              />
            </div>
            <div className="min-w-0 flex-1">
              <input
                type="text"
                aria-label={descriptionLabel}
                data-testid={`${testIdPrefix}-description-${index}`}
                className={cn(ROW_INPUT_CLASS, error !== null ? 'border-danger' : 'border-line')}
                value={row.description}
                placeholder={descriptionPlaceholder}
                disabled={disabled}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) =>
                  commit(
                    rows.map((entry, i) =>
                      i === index ? { ...entry, description: event.target.value } : entry,
                    ),
                  )
                }
              />
            </div>
            <button
              type="button"
              aria-label={copy.gov.executorPayload.pairsRemove}
              data-testid={`${testIdPrefix}-remove-${index}`}
              disabled={
                disabled || (rows.length === 1 && row.name === '' && row.description === '')
              }
              onClick={() => {
                const next = rows.filter((_, i) => i !== index);
                commit(next.length === 0 ? [{ name: '', description: '' }] : next);
              }}
              className="mt-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-foreground disabled:opacity-40"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
      {hint === '' ? null : (
        <span className="mt-1 block text-[11px] leading-4 text-muted">{hint}</span>
      )}
      {error === null ? null : (
        <span
          role="alert"
          data-testid={`${testIdPrefix}-error`}
          className="mt-1 block text-xs leading-4 text-danger-strong"
        >
          {error}
        </span>
      )}
    </div>
  );
}
