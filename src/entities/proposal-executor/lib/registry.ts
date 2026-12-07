import { configuredAddress } from '@/config/networks';
import type { ExecutorPayloadAdapter } from '@/domain/executor-payload';
import { encodeExecutorPayload } from './encode';
import type { PayloadFieldSpec, ProposalExecutorBinding, ProposalExecutorPlugin } from './plugin';
import { GROUP_ACTION_EXECUTOR_PLUGIN } from './plugins/group-action-executor';
import { GROUP_SERVICE_EXECUTOR_PLUGIN } from './plugins/group-service-executor';
import { LP_EXECUTOR_PLUGIN } from './plugins/lp-executor';

/**
 * 执行器插件注册表（ADR-0016）。
 *
 * 加一个新执行器的步骤（也是这一层存在的理由）：
 * 1. `plugins/<name>.ts` 写一个 `ProposalExecutorPlugin`（字段、跨字段规则、投票能力）；
 * 2. 加进 `PROPOSAL_EXECUTOR_PLUGINS`；
 * 3. `copy-pages.ts` 的 `gov.executorPayload` 里补该 `id` 的字段文案；
 * 4. 地址簿加槽位（`pnpm sync:anvil`）；没有部署时注册表会自动跳过它。
 *
 * 页面不认识执行器就退回通用十六进制填写；认识就按插件的字段渲染，编码走同一个
 * `encodeExecutorPayload`。
 */

/** 本构建支持的插件。顺序 = 表单 / 文档里出现的顺序。 */
export const PROPOSAL_EXECUTOR_PLUGINS: readonly ProposalExecutorPlugin[] = [
  LP_EXECUTOR_PLUGIN,
  GROUP_ACTION_EXECUTOR_PLUGIN,
  GROUP_SERVICE_EXECUTOR_PLUGIN,
];

/** 地址 → 适配器；地址缺失（其它变体 / 本地链没部署）就不注册这个插件。 */
function adapterOf(
  id: string,
  address: string | undefined,
  spec: PayloadFieldSpec,
): ExecutorPayloadAdapter | null {
  if (address === undefined || address.trim() === '') return null;
  const target = address.trim().toLowerCase();
  return {
    id,
    fields: spec.fields,
    matches: (executor) => executor.trim().toLowerCase() === target,
    encode: (values, context) => encodeExecutorPayload(spec, values, context),
  };
}

/**
 * 插件 × 本构建地址簿 → 可用的绑定。`addresses` 传进来而不是在这里读配置，单测才能用
 * 假地址覆盖「没部署」「地址变了」两种情形。
 */
export function createProposalExecutorBindings(
  addresses: Readonly<Partial<Record<string, string | undefined>>>,
): readonly ProposalExecutorBinding[] {
  return PROPOSAL_EXECUTOR_PLUGINS.flatMap((plugin) => {
    const address = addresses[plugin.addressKey];
    if (address === undefined || address.trim() === '') return [];
    const creationAdapter = adapterOf(plugin.id, address, plugin.creation);
    if (creationAdapter === null) return [];
    const voteAdapter =
      plugin.vote.kind === 'fields'
        ? adapterOf(`${plugin.id}#vote`, address, plugin.vote.spec)
        : null;
    return [{ plugin, address: address.trim(), creationAdapter, voteAdapter }];
  });
}

/**
 * 本构建的注册表。地址来自 `src/config/network/<variant>/network.json`（`pnpm sync:anvil`
 * 从 anvil 导出的部署地址簿写入），不写死在这里。
 */
export const PROPOSAL_EXECUTOR_BINDINGS: readonly ProposalExecutorBinding[] =
  createProposalExecutorBindings({
    lpExecutor: configuredAddress('lpExecutor'),
    groupActionExecutor: configuredAddress('groupActionExecutor'),
    groupServiceExecutor: configuredAddress('groupServiceExecutor'),
  });

/** 创建数据的结构化适配器（`/submit/new` 用）；空表 = 全部走通用十六进制。 */
export const EXECUTOR_PAYLOAD_ADAPTERS: readonly ExecutorPayloadAdapter[] =
  PROPOSAL_EXECUTOR_BINDINGS.map((binding) => binding.creationAdapter);

/** 按提案执行地址找插件绑定；不认识就返回 undefined（页面回落通用填写）。 */
export function findProposalExecutor(
  executor: string | undefined,
  bindings: readonly ProposalExecutorBinding[] = PROPOSAL_EXECUTOR_BINDINGS,
): ProposalExecutorBinding | undefined {
  const target = executor?.trim().toLowerCase();
  if (target === undefined || target === '') return undefined;
  return bindings.find((binding) => binding.creationAdapter.matches(target));
}
