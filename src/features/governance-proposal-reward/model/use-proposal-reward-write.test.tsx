import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hashFn, readContractQueryKey, readContractsQueryKey } from 'wagmi/query';
import { mintAbi, voteAbi } from '@/config/abis';
import type { HexAddress } from '@/config/networks';
import type {
  ProposalRewardCancelInput,
  ProposalRewardCancelScope,
} from './use-proposal-reward-write';
import { useProposalRewardWrite } from './use-proposal-reward-write';

const TOKEN_A: HexAddress = '0x000000000000000000000000000000000000000a';
const TOKEN_B: HexAddress = '0x000000000000000000000000000000000000000b';
const MINT: HexAddress = '0x00000000000000000000000000000000000000ff';
const VOTE: HexAddress = '0x00000000000000000000000000000000000000ee';
const ROUND = 9n;
const PROPOSAL = 21n;

interface MockReceipt {
  readonly mintAddress: HexAddress;
  readonly tokenAddress: HexAddress;
  readonly round: bigint;
  readonly proposalId: bigint;
  readonly symbol: string;
  readonly decimals: number | undefined;
  readonly amount: bigint | null;
}

const write = vi.hoisted(() => ({
  stage: 'idle' as 'idle' | 'error',
  error: null as null | { readonly message: string },
  watch: {
    status: 'idle',
    hash: null,
    receipt: null,
    remainingMs: 0,
    remainingSeconds: 0,
    isStuck: false,
    isSettled: false,
    refresh: () => {},
  },
  receipt: null as MockReceipt | null,
  clearReceipt: () => {},
  run: vi.fn(async (_input: ProposalRewardCancelInput) => true),
}));

vi.mock('@/config/networks', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    configuredAddress: (key: string) => (key === 'vote' ? VOTE : undefined),
  };
});

vi.mock('@/shared/model/use-write-attempt', () => ({
  useWriteAttempt: () => write,
}));

vi.mock('./proposal-reward-write-adapter', () => ({
  useProposalRewardWriteAdapter: () => ({
    persist: 'none',
    reverted: '',
    send: async () => `0x${'1'.repeat(64)}`,
    parseReceipt: () => null,
  }),
}));

function settlementData(): readonly [
  { readonly status: 'success'; readonly result: readonly [bigint, number] },
  { readonly status: 'success'; readonly result: bigint },
] {
  return [
    { status: 'success', result: [0n, 0] },
    { status: 'success', result: 10n },
  ];
}

function sourceReadKeys(tokenAddress: HexAddress) {
  return {
    pool: readContractQueryKey({
      address: MINT,
      abi: mintAbi,
      functionName: 'proposalReward',
      args: [tokenAddress, ROUND],
    }),
    votes: readContractQueryKey({
      address: VOTE,
      abi: voteAbi,
      functionName: 'totalVoteAmount',
      args: [tokenAddress, ROUND],
    }),
    proposals: readContractsQueryKey({
      contracts: [
        {
          address: MINT,
          abi: mintAbi,
          functionName: 'proposalRewardSettlement',
          args: [tokenAddress, ROUND, PROPOSAL],
        },
        {
          address: VOTE,
          abi: voteAbi,
          functionName: 'voteAmountByProposalId',
          args: [tokenAddress, ROUND, PROPOSAL],
        },
      ],
    }),
  };
}

function cancelInput(
  tokenAddress: HexAddress = TOKEN_A,
  proposalId: bigint = PROPOSAL,
): ProposalRewardCancelInput {
  return {
    mintAddress: MINT,
    tokenAddress,
    round: ROUND,
    proposalId,
    symbol: tokenAddress === TOKEN_A ? 'Alpha' : 'Beta',
    decimals: 18,
  };
}

function cancelScope(
  tokenAddress: HexAddress = TOKEN_A,
  proposalId: bigint = PROPOSAL,
): ProposalRewardCancelScope {
  return { mintAddress: MINT, tokenAddress, round: ROUND, proposalId };
}

function receipt(
  tokenAddress: HexAddress,
  amount: bigint | null,
  proposalId: bigint = PROPOSAL,
): MockReceipt {
  return { ...cancelInput(tokenAddress, proposalId), amount };
}

function appQueryClient(): QueryClient {
  // Mirrors the application client: no test-global key hash fn. Wagmi supplies `hashFn` with
  // each individual query, just as its React `useQuery` wrapper does.
  return new QueryClient();
}

function renderWrite(queryClient: QueryClient) {
  return renderHook(() => useProposalRewardWrite(), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

function wagmiQueryOptions(key: readonly unknown[], data: unknown) {
  return {
    queryKey: key,
    queryKeyHashFn: hashFn,
    queryFn: async () => data,
    staleTime: Infinity,
  };
}

async function seedWagmiQuery(
  queryClient: QueryClient,
  key: readonly unknown[],
  data: unknown,
): Promise<void> {
  await queryClient.fetchQuery(wagmiQueryOptions(key, data));
}

function findWagmiQuery(queryClient: QueryClient, key: readonly unknown[]) {
  const expectedHash = hashFn(key);
  return queryClient
    .getQueryCache()
    .findAll()
    .find((query) => hashFn(query.queryKey) === expectedHash);
}

beforeEach(() => {
  write.stage = 'idle';
  write.error = null;
  write.receipt = null;
  write.run.mockClear();
  write.run.mockResolvedValue(true);
});

describe('useProposalRewardWrite session lock and source invalidation', () => {
  it('invalidates only exact A reads with app-style Wagmi keys and leaves cached data untouched', async () => {
    const queryClient = appQueryClient();
    const aKeys = sourceReadKeys(TOKEN_A);
    const bKeys = sourceReadKeys(TOKEN_B);
    const aData = settlementData();
    const bData = settlementData();
    await Promise.all(Object.values(aKeys).map((key) => seedWagmiQuery(queryClient, key, aData)));
    await Promise.all(Object.values(bKeys).map((key) => seedWagmiQuery(queryClient, key, bData)));

    write.receipt = receipt(TOKEN_A, 7n);
    renderWrite(queryClient);

    await waitFor(() => {
      for (const key of Object.values(aKeys)) {
        expect(findWagmiQuery(queryClient, key)?.state.isInvalidated).toBe(true);
      }
    });
    for (const key of Object.values(bKeys)) {
      expect(findWagmiQuery(queryClient, key)?.state.isInvalidated).toBe(false);
      expect(findWagmiQuery(queryClient, key)?.state.data).toEqual(bData);
    }
    for (const key of Object.values(aKeys)) {
      expect(findWagmiQuery(queryClient, key)?.state.data).toEqual(aData);
    }
  });

  it('cancels an exact in-flight A read before invalidation so its late result is discarded', async () => {
    const queryClient = appQueryClient();
    const aKeys = sourceReadKeys(TOKEN_A);
    let resolveLate: ((data: readonly [bigint, number]) => void) | undefined;
    const pending = queryClient.fetchQuery({
      queryKey: aKeys.pool,
      queryKeyHashFn: hashFn,
      queryFn: () =>
        new Promise<readonly [bigint, number]>((resolve) => {
          resolveLate = resolve;
        }),
      retry: false,
    });
    void pending.catch(() => undefined);
    await waitFor(() => {
      expect(findWagmiQuery(queryClient, aKeys.pool)?.state.fetchStatus).toBe('fetching');
    });

    write.receipt = receipt(TOKEN_A, 7n);
    renderWrite(queryClient);

    await waitFor(() => {
      const state = findWagmiQuery(queryClient, aKeys.pool)?.state;
      expect(state?.isInvalidated).toBe(true);
      expect(state?.fetchStatus).not.toBe('fetching');
    });
    await act(async () => {
      resolveLate?.([99n, 0]);
      await Promise.resolve();
    });
    expect(findWagmiQuery(queryClient, aKeys.pool)?.state.data).toBeUndefined();
  });

  it.each([
    ['exact event amount', 7n],
    ['zero-valued exact event', 0n],
    ['no event', null],
  ])(
    'keeps the %s lock after the receipt closes and rejects another submit',
    async (_label, amount) => {
      const queryClient = appQueryClient();
      const aKeys = sourceReadKeys(TOKEN_A);
      await Promise.all(
        Object.values(aKeys).map((key) => seedWagmiQuery(queryClient, key, settlementData())),
      );
      write.receipt = receipt(TOKEN_A, amount);
      const view = renderWrite(queryClient);

      expect(view.result.current.getConfirmedCancel(cancelScope())).toEqual({ amount });
      write.receipt = null;
      view.rerender();

      expect(view.result.current.getConfirmedCancel(cancelScope())).toEqual({ amount });
      view.result.current.submit(cancelInput());
      expect(write.run).not.toHaveBeenCalled();

      await seedWagmiQuery(queryClient, aKeys.pool, [0n, 0]);
      view.rerender();
      expect(view.result.current.getConfirmedCancel(cancelScope())).toEqual({ amount });
    },
  );

  it('keeps source A locked across A -> B -> A without affecting B or another proposal', () => {
    const queryClient = appQueryClient();
    write.receipt = receipt(TOKEN_A, 7n);
    const view = renderWrite(queryClient);

    write.receipt = receipt(TOKEN_B, 3n);
    view.rerender();
    expect(view.result.current.getConfirmedCancel(cancelScope(TOKEN_A))).toEqual({ amount: 7n });
    expect(view.result.current.getConfirmedCancel(cancelScope(TOKEN_B))).toEqual({ amount: 3n });
    expect(view.result.current.getConfirmedCancel(cancelScope(TOKEN_A, 22n))).toBeUndefined();

    write.receipt = null;
    view.rerender();
    view.result.current.submit(cancelInput(TOKEN_A));
    view.result.current.submit(cancelInput(TOKEN_B));
    expect(write.run).not.toHaveBeenCalled();

    view.result.current.submit(cancelInput(TOKEN_A, 22n));
    expect(write.run).toHaveBeenCalledOnce();
    expect(write.run).toHaveBeenCalledWith(cancelInput(TOKEN_A, 22n));
  });

  it('allows a retry after a wallet rejection or receipt error without creating a lock', () => {
    const queryClient = appQueryClient();
    write.stage = 'error';
    write.error = { message: 'wallet rejected' };
    write.run.mockResolvedValue(false);
    const view = renderWrite(queryClient);

    expect(view.result.current.getConfirmedCancel(cancelScope())).toBeUndefined();
    view.result.current.submit(cancelInput());
    view.result.current.submit(cancelInput());

    expect(view.result.current.getConfirmedCancel(cancelScope())).toBeUndefined();
    expect(write.run).toHaveBeenCalledTimes(2);
  });
});
