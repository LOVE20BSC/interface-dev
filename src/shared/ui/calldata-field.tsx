import { cn } from '@/shared/lib/cn';

export interface CalldataFieldProps {
  readonly id: string;
  readonly testId: string;
  /** 字段名（文案由调用方从 copy 取，本组件不写中文）。 */
  readonly label: string;
  /** 字段说明：这段数据交给谁、格式由谁定义。 */
  readonly hint: string;
  readonly placeholder: string;
  readonly value: string;
  readonly rows?: number;
  readonly disabled?: boolean;
  /** 已填字节数一类的计数文案（例如 `3 / 16384 字节`）；不传就不渲染。 */
  readonly counter?: string;
  readonly error?: string | null;
  readonly onChange: (value: string) => void;
}

/**
 * 回调载荷（calldata）输入：一个等宽字体的多行文本框 + 计数 + 说明 + 行内错误。
 *
 * 只负责「显示与收集文本」，解析与校验在 `domain/calldata`（`parseCalldata`），
 * 所以同一份输入在提案创建、历史推举、投票三处口径一致。粘贴长串时允许换行，
 * 解析前会去掉所有空白。
 *
 * 将来某个执行器有了结构化表单，就换成按 `ExecutorPayloadAdapter.fields` 渲染的
 * 字段组，编码结果仍是同一份 calldata——本组件仍可作为「高级 / 原始数据」兜底。
 */
export function CalldataField({
  id,
  testId,
  label,
  hint,
  placeholder,
  value,
  rows = 3,
  disabled = false,
  counter,
  error,
  onChange,
}: CalldataFieldProps) {
  return (
    <div>
      <label htmlFor={id} className="block">
        <span className="text-xs font-medium text-muted">{label}</span>
        <textarea
          id={id}
          data-testid={testId}
          className={cn(
            'mt-1 block w-full resize-y rounded-2xl border bg-surface px-3 py-2 font-mono text-xs leading-5 text-foreground outline-none',
            'placeholder:text-muted focus:border-brand-strong/40 focus:ring-2 focus:ring-brand-strong/20 disabled:opacity-60',
            'break-all',
            error === undefined || error === null ? 'border-line' : 'border-danger',
          )}
          rows={rows}
          value={value}
          disabled={disabled}
          placeholder={placeholder}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
      {counter === undefined ? null : (
        <span
          className="mt-1 block text-[11px] leading-4 text-muted"
          data-testid={`${testId}-counter`}
        >
          {counter}
        </span>
      )}
      <span className="mt-1 block text-[11px] leading-4 text-muted">{hint}</span>
      {error === undefined || error === null ? null : (
        <span
          role="alert"
          className="mt-1 block text-xs leading-4 text-danger-strong"
          data-testid={`${testId}-error`}
        >
          {error}
        </span>
      )}
    </div>
  );
}
