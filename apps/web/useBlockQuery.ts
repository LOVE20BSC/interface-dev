import { hashKey, useQuery, type QueryFunctionContext } from '@tanstack/react-query';
import type { FeatureProps } from './feature';

export function useBlockQuery<T>(
  ctx: FeatureProps,
  options: {
    queryKey: readonly unknown[];
    queryFn: (context: QueryFunctionContext) => Promise<T>;
    enabled?: boolean;
    retry?: boolean;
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
