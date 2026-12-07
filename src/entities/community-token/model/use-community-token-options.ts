import { useMemo } from 'react';
import { useReadContract, useReadContracts } from 'wagmi';
import { launchAbi, love20TokenAbi } from '@/config/abis';
import { configuredAddress, type HexAddress } from '@/config/networks';

/**
 * 「结算来源的社区代币」下拉的选项（`/submit/new` 的链群服务创建数据）。
 *
 * 合约只接受两种值（`GroupServiceExecutor.sol:614-619`）：**当前社区代币本身**，或
 * **它的直接子币**（`Launch.parentToken(子币) == 当前社区代币`）。所以这里列：
 * 当前社区代币（默认，排第一）+ `Launch.childTokens(当前社区, 0, 50)` 读到的直接子币。
 *
 * 读子币失败时只给当前社区代币，并且状态是 `error`（页面据此提示「子币暂时读不到」，
 * 不假装「没有子币」）；当前社区代币永远可用。
 */

const CHILD_LIMIT = 50n;

export interface CommunityTokenOption {
  readonly address: HexAddress;
  readonly symbol: string;
}

export interface CommunityTokenOptionsState {
  readonly status: 'ready' | 'loading' | 'error' | 'unconfigured';
  readonly options: readonly CommunityTokenOption[];
}

export function useCommunityTokenOptions(
  tokenAddress: HexAddress | undefined,
  tokenSymbol: string,
): CommunityTokenOptionsState {
  const launchAddress = configuredAddress('launch');
  const childrenEnabled = launchAddress !== undefined && tokenAddress !== undefined;

  const childrenRead = useReadContract({
    address: launchAddress,
    abi: launchAbi,
    functionName: 'childTokens',
    args: childrenEnabled ? [tokenAddress, 0n, CHILD_LIMIT, false] : undefined,
    query: { enabled: childrenEnabled },
  });

  const children = useMemo<readonly HexAddress[]>(() => {
    const [list] = childrenRead.data ?? [];
    return list ?? [];
  }, [childrenRead.data]);

  const symbolContracts = useMemo(
    () =>
      children.map((address) => ({
        address,
        abi: love20TokenAbi,
        functionName: 'symbol' as const,
      })),
    [children],
  );

  const symbolsRead = useReadContracts({
    contracts: symbolContracts,
    query: { enabled: symbolContracts.length > 0 },
  });

  return useMemo(() => {
    if (tokenAddress === undefined) {
      return { status: 'unconfigured' as const, options: [] };
    }
    const current: CommunityTokenOption = { address: tokenAddress, symbol: tokenSymbol };
    if (launchAddress === undefined) {
      // 没部署 Launch 就列不出子币：当前社区代币仍然合法。
      return { status: 'unconfigured' as const, options: [current] };
    }
    const childOptions = children.flatMap((address, index) => {
      const entry = symbolsRead.data?.[index];
      const symbol =
        entry?.status === 'success' && typeof entry.result === 'string' ? entry.result : '';
      return [{ address, symbol }];
    });
    const status = childrenRead.isLoading
      ? ('loading' as const)
      : childrenRead.isError
        ? ('error' as const)
        : ('ready' as const);
    return { status, options: [current, ...childOptions] };
  }, [
    children,
    childrenRead.isError,
    childrenRead.isLoading,
    launchAddress,
    symbolsRead.data,
    tokenAddress,
    tokenSymbol,
  ]);
}
