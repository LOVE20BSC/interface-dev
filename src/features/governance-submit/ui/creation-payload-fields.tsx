import { executorPayloadIssues } from '@/entities/proposal-executor/lib/encode';
import { executorPayloadIssueCopy } from '@/entities/proposal-executor/lib/issue-copy';
import {
  fieldTestIdSuffix,
  type ProposalExecutorPlugin,
} from '@/entities/proposal-executor/lib/plugin';
import {
  executorPayloadFieldValue,
  type ExecutorPayloadEncodeContext,
} from '@/domain/executor-payload';
import { copy } from '@/shared/config/copy-pages';
import {
  ExecutorPayloadField,
  type ExecutorPayloadTokenOption,
  type ExecutorPayloadTokenPicker,
} from '@/shared/ui/executor-payload-field';
import { ExecutorPayloadPairs } from '@/shared/ui/executor-payload-pairs';

/**
 * 创建数据的结构化字段组（`/submit/new`，ADR-0016）。
 *
 * 按插件声明的 `creation.fields` 渲染，判定走 `executorPayloadIssues`（字段级 + 跨字段），
 * 文案按「插件 id + 字段名」从 `copy.gov.executorPayload.fields` 取。组件本身不认识任何
 * 具体执行器：接新执行器只加插件 + 文案，这里不用动。
 *
 * 两种特殊形态：
 * - **成对字段**（`pairedWith`）：两列合成一行一项的编辑器，可以点加号继续加；
 * - **带单位字段**（`percent` / `multiplier` / `token-amount` / `percent[]`）：右侧显示
 *   `%` / `倍` / 代币符号，用户按人话单位填，换算在编码层。
 *
 * 空值不立刻标红：刚打开表单时字段都是空的，满屏红字只会让人以为填错了；
 * 但按钮会因为「没填完」而不可点，原因写在按钮下方。
 */
export interface CreationPayloadFieldsProps {
  readonly plugin: ProposalExecutorPlugin;
  readonly values: Readonly<Record<string, string>>;
  readonly disabled: boolean;
  readonly onChange: (name: string, value: string) => void;
  /** 代币数量字段右侧的单位（社区代币符号）。 */
  readonly tokenSymbol?: string | undefined;
  /** `token` 字段的候选选项（当前社区代币 + Launch 已登记代币）。 */
  readonly tokenOptions?: readonly ExecutorPayloadTokenOption[];
  /** 可搜索、可加载更多的代币选择器状态；提供后 token 字段以选择器呈现。 */
  readonly tokenPicker?: ExecutorPayloadTokenPicker | undefined;
  /** 编码上下文（`token-amount` 需要精度）。 */
  readonly encodeContext?: ExecutorPayloadEncodeContext;
}

export function CreationPayloadFields({
  plugin,
  values,
  disabled,
  onChange,
  tokenSymbol,
  tokenOptions = [],
  tokenPicker,
  encodeContext = { tokenDecimals: undefined },
}: CreationPayloadFieldsProps) {
  const fieldCopy = copy.gov.executorPayload.fields[plugin.id];
  const issues = executorPayloadIssues(plugin.creation, values, encodeContext);
  /** 被 `pairedWith` 指到的字段由发起方一起渲染，这里跳过，避免出现两次。 */
  const pairedPartners = new Set(
    plugin.creation.fields.flatMap((field) =>
      field.pairedWith === undefined ? [] : [field.pairedWith],
    ),
  );

  return (
    <div className="space-y-3" data-testid="gov-submit-payload-fields">
      {plugin.creation.fields.map((field) => {
        if (pairedPartners.has(field.name)) return null;
        const effectiveValue = executorPayloadFieldValue(field, values, encodeContext);
        const issue = effectiveValue.trim() === '' ? undefined : issues[field.name];
        const fieldCopyEntry = fieldCopy?.[field.name];

        if (field.pairedWith !== undefined) {
          const partner = field.pairedWith;
          const partnerCopy = fieldCopy?.[partner];
          // 跨字段错误落在「说明」那一列上，这里一起显示在成对编辑器下面。
          const pairIssue = issues[field.name] ?? issues[partner];
          const pairErrorVisible =
            (values[field.name] ?? '').trim() !== '' || (values[partner] ?? '').trim() !== '';
          return (
            <ExecutorPayloadPairs
              key={field.name}
              testIdPrefix={`gov-submit-payload-${fieldTestIdSuffix(field.name)}`}
              nameLabel={fieldCopyEntry?.label ?? field.name}
              namePlaceholder={fieldCopyEntry?.placeholder ?? ''}
              descriptionLabel={partnerCopy?.label ?? partner}
              descriptionPlaceholder={partnerCopy?.placeholder ?? ''}
              hint={fieldCopyEntry?.hint ?? ''}
              names={values[field.name] ?? ''}
              descriptions={values[partner] ?? ''}
              disabled={disabled}
              error={
                pairIssue === undefined || !pairErrorVisible
                  ? null
                  : executorPayloadIssueCopy(pairIssue)
              }
              onChange={(names, descriptions) => {
                onChange(field.name, names);
                onChange(partner, descriptions);
              }}
            />
          );
        }

        return (
          <ExecutorPayloadField
            key={field.name}
            field={field}
            testId={`gov-submit-payload-${fieldTestIdSuffix(field.name)}`}
            value={effectiveValue}
            label={fieldCopyEntry?.label ?? field.name}
            hint={fieldCopyEntry?.hint ?? ''}
            placeholder={fieldCopyEntry?.placeholder ?? ''}
            itemLabels={fieldCopyEntry?.itemLabels}
            unit={unitOf(field, tokenSymbol)}
            tokenOptions={tokenOptions}
            tokenPicker={tokenPicker}
            error={issue === undefined ? null : executorPayloadIssueCopy(issue)}
            disabled={disabled}
            onChange={(next) => onChange(field.name, next)}
          />
        );
      })}
    </div>
  );
}

/** 右侧单位：百分比 / 倍数 / 代币符号；其它类型没有单位。 */
function unitOf(
  field: ProposalExecutorPlugin['creation']['fields'][number],
  tokenSymbol: string | undefined,
): string | null {
  switch (field.kind) {
    case 'percent':
    case 'percent[]':
      return copy.gov.executorPayload.unitPercent;
    case 'multiplier':
      return copy.gov.executorPayload.unitMultiplier;
    case 'token-amount':
      return tokenSymbol ?? null;
    default:
      return null;
  }
}
