import { hashKey, useQuery, type QueryFunctionContext } from '@tanstack/react-query';
import type { FeatureProps } from './feature';

// Pin only the read block. The live clock, wallet callbacks and route stay current.
export function useHistorySnapshot(ctx: FeatureProps, selection?: string) {
  const { data } = useQuery({
    queryKey: [
      'history-block',
      ctx.client.uid,
      ctx.addresses.Launch,
      ctx.token,
      ctx.account,
      String(ctx.memberId),
      String(ctx.phase),
      selection,
      ctx.rewind,
    ],
    enabled: selection !== undefined,
    queryFn: ctx.latestClock,
    staleTime: 0,
  });
  if (selection === undefined || !data || data.phase !== ctx.phase) return ctx;
  return { ...ctx, blockNumber: data.blockNumber, blockHash: data.hash };
}

export function useBlockQuery<T>(
  ctx: FeatureProps,
  options: {
    queryKey: readonly unknown[];
    queryFn: (context: QueryFunctionContext) => Promise<T>;
    enabled?: boolean;
    retry?: boolean;
    staleTime?: number;
    gcTime?: number;
  },
) {
  const scope = hashKey([
    ctx.client.uid,
    ctx.addresses.Launch,
    ctx.token,
    ctx.account,
    String(ctx.memberId),
    ...options.queryKey,
  ]);
  return useQuery<T>({
    ...options,
    queryKey: ['block', scope, String(ctx.blockNumber), ctx.blockHash],
    // Keep the last result only while the same inputs advance to a newer block.
    placeholderData: (data, previous) =>
      options.enabled !== false &&
      previous?.queryKey[1] === scope &&
      BigInt(String(previous.queryKey[2])) < ctx.blockNumber
        ? data
        : undefined,
  });
}
