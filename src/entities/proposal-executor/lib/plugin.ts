import type {
  ExecutorPayloadAdapter,
  ExecutorPayloadField,
  ExecutorPayloadFieldIssue,
} from '@/domain/executor-payload';

/**
 * 「一个执行器 = 一个插件」的类型（ADR-0016）。
 *
 * 插件只描述**这个执行器在前端需要哪些结构化能力**，不碰地址、不碰 React：
 * - `addressKey`：本构建从地址簿的哪个槽位取地址（`config/networks#configuredAddress`）；
 * - `creation`：创建数据（`/submit/new` 的「按字段填」）的字段与跨字段规则；
 * - `vote`：投票附件数据（`/vote/:id` 的投票数据）——`none` 表示这个执行器不接受附件，
 *   页面把填写框收起来；`fields` 表示可以按字段填（例如链群行动的验证人编号）。
 *
 * 文案不在这里：`src/architecture.test.ts` 只允许中文出现在 `copy-pages.ts`，所以插件用
 * `id` 当键，字段标签 / 说明去 `copy.gov.executorPayload` 里按 `id + 字段名` 取。
 */

/** 地址簿里与执行器对应的槽位（`config/networks#ADDRESS_BOOK_KEYS` 的子集）。 */
export type ProposalExecutorAddressKey =
  'lpExecutor' | 'groupActionExecutor' | 'groupServiceExecutor';

/** 按字段名归类的判定结果（键 = `field.name`）。 */
export type PayloadFieldIssues = Readonly<Record<string, ExecutorPayloadFieldIssue>>;

/** 一段结构化载荷的字段声明 + 跨字段规则；创建数据与投票数据共用这个形状。 */
export interface PayloadFieldSpec {
  readonly fields: readonly ExecutorPayloadField[];
  /**
   * 载荷最外层的 ABI 形状。缺省 `flat` 用于 LP 的静态结构体与投票附件（逐参数编码与
   * 单个 tuple 的静态布局相同）；链群行动与链群服务由 Solidity 用
   * `abi.decode(data, (Struct))` 读取，声明 `tuple`。
   */
  readonly abiEncoding?: 'flat' | 'tuple';
  /** 跨字段规则（例如两个清单条数必须一致）；返回按字段名归类的补充 issue。 */
  readonly crossFieldIssues?: (values: Readonly<Record<string, string>>) => PayloadFieldIssues;
}

export type VotePayloadSpec =
  /** 不接受附件数据：非空 `voteData` 会被合约回滚（`UnexpectedVoteData`）。 */
  | { readonly kind: 'none' }
  /** 可选的结构化附件；全部留空就是不带数据。 */
  | { readonly kind: 'fields'; readonly spec: PayloadFieldSpec };

/**
 * 推举回调（`onProposalSubmitted`）要不要数据。
 *
 * 现有的三个执行器都继承 `ExecutorBase.onProposalSubmitted`（空实现，`ExecutorBase.sol:59-67`），
 * 传什么都会被丢掉，所以声明 `ignored`：页面不渲染「推举数据」，固定传 `0x`。
 * 将来某个执行器真的读它，就在插件里改 `raw`，页面会重新给出通用十六进制输入。
 */
export type SubmitPayloadSpec = 'ignored' | 'raw';

export interface ProposalExecutorPlugin {
  /** 稳定 id：草稿里的 `adapterId`、copy 的键、单测 / e2e 的锚点。 */
  readonly id: string;
  readonly addressKey: ProposalExecutorAddressKey;
  readonly creation: PayloadFieldSpec;
  readonly submit: SubmitPayloadSpec;
  readonly vote: VotePayloadSpec;
}

/** 插件绑定到本构建地址后的四件东西：插件本体、部署地址、创建适配器、投票适配器（可能没有）。 */
export interface ProposalExecutorBinding {
  readonly plugin: ProposalExecutorPlugin;
  /** 本构建地址簿里这个执行器的地址；`/submit/new` 的选择器用它直接填地址。 */
  readonly address: string;
  readonly creationAdapter: ExecutorPayloadAdapter;
  readonly voteAdapter: ExecutorPayloadAdapter | null;
}

/**
 * 字段名 → testid 后缀（camelCase → kebab-case）。
 *
 * testid 规范（前端规范 §6.1）要求 kebab-case 层级链、不含驼峰，而字段名来自合约结构体，
 * 只能是 camelCase；所以在「渲染时」转一次，字段声明本身保持与合约逐字一致。
 */
export function fieldTestIdSuffix(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}
