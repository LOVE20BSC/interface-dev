import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configuredAddress } from '@/config/networks';
import { copy } from '@/shared/config/copy-pages';
import { SubmitNewPage } from './submit-new-page';

const rpc = vi.hoisted(() => {
  const hex = (value: number): string => `0x${value.toString(16).padStart(40, '0')}`;
  const current = hex(0x100);
  return {
    current,
    tokens: [
      { address: current, symbol: 'Alpha', decimals: 18 },
      ...Array.from({ length: 20 }, (_, index) => ({
        address: hex(0x200 + index),
        symbol: `Community${index + 1}`,
        decimals: 18,
      })),
    ],
    total: 21n,
    pageFailures: new Set<number>(),
    metadataFailures: new Set<string>(),
    lookupFailures: new Set<string>(),
    lookupCalls: [] as string[],
    pageRequests: [] as number[],
  };
});

const ZERO = '0x0000000000000000000000000000000000000000';

vi.mock('wagmi', async () => {
  const { useQuery } = await import('@tanstack/react-query');

  interface ReadContractOptions {
    readonly address?: string;
    readonly functionName?: string;
    readonly args?: readonly unknown[];
    readonly query?: { readonly enabled?: boolean };
  }

  interface ReadContractsOptions {
    readonly contracts?: readonly ReadContractOptions[];
    readonly query?: { readonly enabled?: boolean };
  }

  const serialize = (value: unknown): unknown => {
    if (typeof value === 'bigint') return `${value.toString()}n`;
    if (Array.isArray(value)) return value.map(serialize);
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([key]) => key !== 'abi')
          .map(([key, entry]) => [key, serialize(entry)]),
      );
    }
    return value;
  };
  const signature = (value: unknown): string => JSON.stringify(serialize(value));

  function useReadContract(options: ReadContractOptions) {
    const enabled = options.query?.enabled !== false;
    const key = signature([options.address, options.functionName, options.args ?? []]);
    const query = useQuery({
      queryKey: ['mock-read-contract', key],
      enabled,
      retry: false,
      staleTime: Infinity,
      gcTime: Infinity,
      queryFn: async () => {
        await Promise.resolve();
        if (options.functionName === 'tokenAddressBySymbol') {
          const symbol = String(options.args?.[0] ?? '');
          rpc.lookupCalls.push(symbol);
          if (rpc.lookupFailures.has(symbol)) throw new Error('lookup failed');
          return rpc.tokens.find((token) => token.symbol === symbol)?.address ?? ZERO;
        }
        return undefined;
      },
    });
    return {
      data: query.data,
      isLoading: query.isLoading,
      isError: query.isError,
      isSuccess: query.isSuccess,
      refetch: query.refetch,
    };
  }

  function useReadContracts(options: ReadContractsOptions) {
    const contracts = options.contracts ?? [];
    const enabled = (options.query?.enabled ?? true) && contracts.length > 0;
    const key = signature(
      contracts.map((contract) => ({
        address: contract.address,
        functionName: contract.functionName,
        args: contract.args ?? [],
      })),
    );
    const query = useQuery({
      queryKey: ['mock-read-contracts', key],
      enabled,
      retry: false,
      staleTime: Infinity,
      gcTime: Infinity,
      queryFn: async () => {
        await Promise.resolve();
        return Promise.all(
          contracts.map(async (contract) => {
            if (contract.functionName === 'tokens') {
              const offset = Number(contract.args?.[0] ?? 0n);
              const pageIndex = Math.floor(offset / 20);
              rpc.pageRequests.push(pageIndex);
              if (rpc.pageFailures.has(pageIndex)) return { status: 'failure' };
              const start = pageIndex * 20;
              const addresses = rpc.tokens.slice(start, start + 20).map((token) => token.address);
              return { status: 'success', result: [addresses, rpc.total] };
            }
            const address = String(contract.address ?? '').toLowerCase();
            if (rpc.metadataFailures.has(address)) return { status: 'failure' };
            const token = rpc.tokens.find((entry) => entry.address.toLowerCase() === address);
            if (contract.functionName === 'symbol') {
              return { status: 'success', result: token?.symbol ?? '' };
            }
            if (contract.functionName === 'decimals') {
              return { status: 'success', result: token?.decimals ?? 18 };
            }
            return { status: 'failure' };
          }),
        );
      },
    });
    return {
      data: query.data,
      isLoading: query.isLoading,
      isError: query.isError,
      isSuccess: query.isSuccess,
      refetch: query.refetch,
    };
  }

  return {
    useReadContract,
    useReadContracts,
    useBytecode: () => ({
      data: '0x60806040',
      isLoading: false,
      isError: false,
      isSuccess: true,
    }),
  };
});

vi.mock('@/features/switch-community/model/use-community-context', () => ({
  useCommunityContext: () => ({ symbol: 'Alpha', fromUrl: true, switchSymbol: () => {} }),
}));

vi.mock('@/entities/community-token/model/use-community-token', () => ({
  useCommunityToken: () => ({
    status: 'ready',
    address: rpc.current,
    name: 'Alpha',
    symbol: 'Alpha',
    decimals: 18,
    isMetadataLoading: false,
    metadataError: false,
    refetch: () => {},
  }),
}));

vi.mock('@/entities/gov-core/model/use-gov-access', () => ({
  useGovAccess: () => ({
    gate: 'ready',
    account: rpc.current,
    memberId: 1n,
    refetch: () => {},
  }),
}));

vi.mock('@/entities/gov-core/model/use-submit-context', () => ({
  useSubmitContext: () => ({
    status: 'ready',
    round: { number: 1n, blockNumber: 10n },
    canSubmit: true,
    submitMinRatio: 1n,
    totalGovPower: 100n,
    myGovPower: 100n,
    requiredGovPower: 1n,
    limits: {
      maxTitleLength: 1024n,
      maxDetailsLength: 1024n,
      maxCreationDataBytes: 16384n,
    },
    submittedProposalThisRound: 0n,
    refetch: () => {},
  }),
}));

vi.mock('@/features/connect-wallet/model/use-wallet-connection', () => ({
  useWalletConnection: () => ({ isWrongChain: false }),
}));

vi.mock('@/features/governance-submit/model/use-submit-write', () => ({
  useSubmitWrite: () => ({
    stage: 'idle',
    error: null,
    receipt: null,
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
    submit: () => {},
    closeReceipt: () => {},
  }),
}));

vi.mock('@/widgets/gov-access-gate/gov-access-gate', () => ({
  GovAccessGate: ({ children }: { readonly children: ReactNode }) => children,
}));

const GROUP_SERVICE = configuredAddress('groupServiceExecutor');
if (GROUP_SERVICE === undefined) {
  throw new Error('submit-new-page.test requires configured groupServiceExecutor');
}

const TRIGGER = 'gov-submit-payload-action-token-address';
const TOKEN_PICKER = copy.gov.executorPayload.tokenPicker;

beforeEach(() => {
  rpc.pageFailures.clear();
  rpc.metadataFailures.clear();
  rpc.lookupFailures.clear();
  rpc.lookupCalls.length = 0;
  rpc.pageRequests.length = 0;
});

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity, gcTime: Infinity },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/submit/new?symbol=Alpha&executor=${GROUP_SERVICE}`]}>
        <SubmitNewPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openPicker(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByTestId(TRIGGER));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByRole('heading', { name: TOKEN_PICKER.title })).toBeVisible();
  return dialog;
}

async function pickCommunity1(): Promise<void> {
  const dialog = await openPicker();
  fireEvent.click(await within(dialog).findByTestId(`${TRIGGER}-token-option-Community1`));
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  expect(screen.getByTestId(TRIGGER)).toHaveTextContent('Community1');
}

describe('SubmitNewPage action community token picker', () => {
  it('keeps the panel open when a non-default selection survives load-more', async () => {
    renderPage();
    await pickCommunity1();

    const dialog = await openPicker();
    expect(within(dialog).getByTestId(`${TRIGGER}-token-option-Community1`)).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    fireEvent.click(within(dialog).getByRole('button', { name: TOKEN_PICKER.loadMore }));
    await waitFor(() => expect(rpc.pageRequests).toContain(1));
    await waitFor(() => {
      expect(
        within(screen.getByRole('dialog')).getByTestId(`${TRIGGER}-token-option-Community20`),
      ).toBeVisible();
    });
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(screen.getByTestId(TRIGGER)).toHaveTextContent('Community1');
  });

  it('keeps the panel open while an exact-symbol lookup and its metadata reload', async () => {
    renderPage();
    await pickCommunity1();

    const dialog = await openPicker();
    fireEvent.change(within(dialog).getByPlaceholderText(TOKEN_PICKER.searchPlaceholder), {
      target: { value: 'Community20' },
    });
    await waitFor(() => {
      expect(
        within(screen.getByRole('dialog')).getByTestId(`${TRIGGER}-token-option-Community20`),
      ).toBeVisible();
    });
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(screen.getByTestId(TRIGGER)).toHaveTextContent('Community1');
    fireEvent.click(within(dialog).getByTestId(`${TRIGGER}-token-option-Community20`));
    expect(screen.getByTestId(TRIGGER)).toHaveTextContent('Community20');
    const reopened = await openPicker();
    expect(within(reopened).getByTestId(`${TRIGGER}-token-option-Community20`)).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('shows read-failed and retries an exact-symbol lookup error instead of saying not found', async () => {
    rpc.lookupFailures.add('Ghost');
    renderPage();
    const dialog = await openPicker();

    fireEvent.change(within(dialog).getByPlaceholderText(TOKEN_PICKER.searchPlaceholder), {
      target: { value: 'Ghost' },
    });
    expect(await within(dialog).findByText(copy.common.readFailed)).toBeVisible();
    expect(within(dialog).queryByText(TOKEN_PICKER.searchEmpty)).toBeNull();

    const callsAfterFailure = rpc.lookupCalls.filter((symbol) => symbol === 'Ghost').length;
    expect(callsAfterFailure).toBeGreaterThanOrEqual(1);
    rpc.lookupFailures.delete('Ghost');
    fireEvent.click(within(dialog).getByRole('button', { name: copy.common.retry }));

    expect(await within(dialog).findByText(TOKEN_PICKER.searchEmpty)).toBeVisible();
    expect(within(dialog).queryByText(copy.common.readFailed)).toBeNull();
    expect(rpc.lookupCalls.filter((symbol) => symbol === 'Ghost').length).toBeGreaterThan(
      callsAfterFailure,
    );
  });

  it('shows read-failed for a per-call directory failure and recovers on retry', async () => {
    rpc.pageFailures.add(0);
    renderPage();
    const dialog = await openPicker();

    expect(await within(dialog).findByText(copy.common.readFailed)).toBeVisible();
    expect(within(dialog).queryByText(copy.gov.executorPayload.tokenPickerEmpty)).toBeNull();
    expect(within(dialog).getByTestId(`${TRIGGER}-token-option-Alpha`)).toBeVisible();

    rpc.pageFailures.clear();
    fireEvent.click(within(dialog).getByRole('button', { name: copy.common.retry }));
    expect(await within(dialog).findByTestId(`${TRIGGER}-token-option-Community1`)).toBeVisible();
    await waitFor(() => {
      expect(within(dialog).queryByText(copy.common.readFailed)).toBeNull();
    });
  });
});
