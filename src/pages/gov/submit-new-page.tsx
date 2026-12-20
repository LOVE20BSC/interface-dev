import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useReadContract } from 'wagmi';
import { submitAbi } from '@/config/abis';
import { configuredAddress, type HexAddress } from '@/config/networks';
import { copy } from '@/shared/config/copy-pages';
import { shortenAddress } from '@/shared/lib/format';
import type {
  ExecutorPayloadTokenOption,
  ExecutorPayloadTokenPicker,
} from '@/shared/ui/executor-payload-field';
import type { TokenPickerItem } from '@/shared/ui/token-picker';
import { useCommunityToken } from '@/entities/community-token/model/use-community-token';
import { useGovAccess } from '@/entities/gov-core/model/use-gov-access';
import { useSubmitContext } from '@/entities/gov-core/model/use-submit-context';
import { useWalletConnection } from '@/features/connect-wallet/model/use-wallet-connection';
import { useCommunityContext } from '@/features/switch-community/model/use-community-context';
import { useSubmitWrite } from '@/features/governance-submit/model/use-submit-write';
import { SubmitPanel } from '@/features/governance-submit/ui/submit-panel';
import { useSwapCatalog } from '@/features/swap-token/model/use-swap-catalog';
import { GovAccessGate } from '@/widgets/gov-access-gate/gov-access-gate';

/**
 * 治理·提案 → 推举新提案（owner 2026-11-22：`/submit` 默认是历史列表，创建表单独立成页）。
 *
 * 语义按合约走（`Submit.sol:76-99,263-341`）：
 * - 推举权 = 本轮治理权 ≥ `ceil(totalGovPower * SUBMIT_MIN_RATIO / PRECISION)`，
 *   且社区本轮有人质押；`useSubmitContext` 已经把这些算好；
 * - 一个身份每轮**只能推举 1 个**（`MemberAlreadySubmitted`），已推举时页面只显示
 *   链上记下的提案编号与标题，不再渲染表单。
 */
export function SubmitNewPage() {
  const { symbol } = useCommunityContext();
  /**
   * 深链：`?executor=0x…` 由画面外的执行器方（例如某个行动执行合约的文档）直接给链接，
   * 页面把它填进「提案执行地址」；命中已知执行器就渲染对应的结构化表单。地址不合法就忽略。
   */
  const [searchParams] = useSearchParams();
  const initialExecutor = searchParams.get('executor') ?? undefined;
  const token = useCommunityToken(symbol);
  /**
   * 「行动社区代币」的候选：当前社区排第一（默认项）+ Launch 已登记发行的
   * 分页目录。另按 symbol 精确查找，避免目录尚未加载完时找不到某个已登记社区。
   * 合约以 `Launch.isLOVE20Token` 判定，这里不再比较发行树的父子关系。
   */
  const tokenCatalog = useSwapCatalog(configuredAddress('launch'));
  const currentTokenAddress = token.address;
  // 分页、查找和清空搜索都会更换查询结果。保留选中项，切回结构化表单时也能按地址显示它。
  const [selectedToken, setSelectedToken] = useState<TokenPickerItem>();
  const tokenSelectOptions = useMemo<readonly ExecutorPayloadTokenOption[]>(() => {
    if (currentTokenAddress === undefined) return [];
    const seen = new Set<string>();
    const options: ExecutorPayloadTokenOption[] = [];
    const append = (address: string | undefined, tokenSymbol: string): void => {
      if (address === undefined) return;
      const key = address.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      options.push({
        value: address,
        label: copy.gov.executorPayload.tokenOption(tokenSymbol, shortenAddress(address)),
        symbol: tokenSymbol,
      });
    };
    append(currentTokenAddress, token.symbol);
    for (const option of tokenCatalog.communityTokens) append(option.address, option.symbol);
    for (const option of tokenCatalog.searchResults) append(option.address, option.symbol);
    if (selectedToken !== undefined) append(selectedToken.key, selectedToken.symbol);
    return options;
  }, [
    currentTokenAddress,
    token.symbol,
    tokenCatalog.communityTokens,
    tokenCatalog.searchResults,
    selectedToken,
  ]);
  const tokenPicker: ExecutorPayloadTokenPicker = {
    labels: copy.gov.executorPayload.tokenPicker,
    groupLabel: copy.gov.executorPayload.tokenPickerGroup,
    emptyLabel: copy.gov.executorPayload.tokenPickerEmpty,
    search: tokenCatalog.search,
    onSearchChange: tokenCatalog.setSearch,
    onSelect: setSelectedToken,
    searchStatus: tokenCatalog.searchStatus,
    hasMore: tokenCatalog.hasMore,
    onLoadMore: tokenCatalog.loadMore,
    isLoading: tokenCatalog.isLoading,
    isError: tokenCatalog.isError,
    onRetry: tokenCatalog.refetch,
  };
  const { isWrongChain } = useWalletConnection();
  const access = useGovAccess(token.address, ['submit', 'stake', 'phase']);
  const submitAddress = configuredAddress('submit');
  const context = useSubmitContext(token.address, access.memberId);

  /**
   * 本轮已推举提案的标题：链上没有「按 id 单读标题」的专用 view，只能拿
   * `proposalInfosByProposalIds` 读这一条。读不到就把 undefined 交给面板，
   * 面板用「—」兜底（绝不编一个标题）。
   */
  const submittedId = context.submittedProposalThisRound;
  const submittedReadArgs: readonly [HexAddress, readonly bigint[]] | undefined =
    token.address !== undefined && submittedId !== undefined && submittedId !== 0n
      ? [token.address, [submittedId]]
      : undefined;
  const submittedInfo = useReadContract({
    address: submitAddress,
    abi: submitAbi,
    functionName: 'proposalInfosByProposalIds',
    args: submittedReadArgs,
    query: { enabled: submittedReadArgs !== undefined },
  });
  const submittedTitle = submittedInfo.data?.[0]?.body.title;

  // 成功后重读资格 / 限制 / 轮次，表单随即换成「本轮已经推举」。
  const refetchAll = (): void => {
    context.refetch();
    token.refetch();
    access.refetch();
  };

  const write = useSubmitWrite(
    {
      waitingWallet: copy.gov.submit.waitingWallet,
      revert: copy.gov.submit.revert,
    },
    refetchAll,
  );

  const backToList = `/submit?symbol=${encodeURIComponent(symbol)}`;

  return (
    <div className="space-y-4">
      <Link
        to={backToList}
        data-testid="gov-submit-new-back"
        className="inline-flex items-center gap-1 text-sm font-medium text-brand-strong"
      >
        ← {copy.gov.submit.backToList}
      </Link>
      <h1 className="text-lg font-bold text-foreground" data-testid="gov-submit-page-title">
        {copy.gov.submit.newTitle}
      </h1>
      <GovAccessGate access={access} isWrongChain={isWrongChain} symbol={symbol}>
        {submitAddress === undefined ||
        token.address === undefined ||
        access.memberId === undefined ? (
          <p className="text-sm text-muted" data-testid="gov-submit-unavailable">
            {copy.gov.gates.unconfiguredBody}
          </p>
        ) : (
          <SubmitPanel
            submitAddress={submitAddress}
            symbol={symbol}
            tokenAddress={token.address}
            memberId={access.memberId}
            context={context}
            submittedTitle={submittedTitle}
            write={write}
            onRefetch={refetchAll}
            initialExecutor={initialExecutor}
            tokenDecimals={token.decimals}
            tokenOptions={tokenSelectOptions}
            tokenPicker={tokenPicker}
          />
        )}
      </GovAccessGate>
    </div>
  );
}
