import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useReadContract, useReadContracts } from 'wagmi';
import type { HexAddress } from '@/config/networks';
import { useSwapCatalog } from './use-swap-catalog';

vi.mock('wagmi', () => ({
  useReadContract: vi.fn(),
  useReadContracts: vi.fn(),
}));

const LAUNCH = '0x00000000000000000000000000000000000000bb' as HexAddress;
const TOKEN_A = '0x0000000000000000000000000000000000000001' as HexAddress;
const TOKEN_B = '0x0000000000000000000000000000000000000002' as HexAddress;
const ZERO = '0x0000000000000000000000000000000000000000';

const readContract = vi.mocked(useReadContract);
const readContracts = vi.mocked(useReadContracts);

interface ReadContractsState {
  readonly data: readonly { readonly status: 'success' | 'failure'; readonly result?: unknown }[];
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly refetch: () => void;
}

interface ReadContractState {
  readonly data?: unknown;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly isSuccess: boolean;
  readonly refetch: () => void;
}

let pagesState: ReadContractsState;
let metadataState: ReadContractsState;
let lookupState: ReadContractState;

const pageRefetch = vi.fn();
const metadataRefetch = vi.fn();
const lookupRefetch = vi.fn();

function success<T>(result: T): { status: 'success'; result: T } {
  return { status: 'success', result };
}

function metadataData(addresses: readonly string[]): readonly {
  status: 'success';
  result: string | number;
}[] {
  return addresses.flatMap((address) => {
    if (address.toLowerCase() === TOKEN_A.toLowerCase()) {
      return [success('Alpha'), success(18)];
    }
    if (address.toLowerCase() === TOKEN_B.toLowerCase()) {
      return [success('Beta'), success(18)];
    }
    return [success('Unknown'), success(18)];
  });
}

beforeEach(() => {
  pageRefetch.mockReset();
  metadataRefetch.mockReset();
  lookupRefetch.mockReset();
  pagesState = {
    data: [success([[TOKEN_A], 1n])],
    isLoading: false,
    isError: false,
    refetch: pageRefetch,
  };
  metadataState = {
    data: metadataData([TOKEN_A]),
    isLoading: false,
    isError: false,
    refetch: metadataRefetch,
  };
  lookupState = {
    data: undefined,
    isLoading: false,
    isError: false,
    isSuccess: false,
    refetch: lookupRefetch,
  };
  readContracts.mockImplementation((options: unknown) => {
    const contracts = (
      options as { readonly contracts?: readonly { readonly functionName?: string }[] }
    ).contracts;
    const isPages =
      contracts !== undefined &&
      contracts.length > 0 &&
      contracts.every((contract) => contract.functionName === 'tokens');
    return (isPages ? pagesState : metadataState) as unknown as ReturnType<typeof useReadContracts>;
  });
  readContract.mockImplementation(
    () => lookupState as unknown as ReturnType<typeof useReadContract>,
  );
});

describe('useSwapCatalog search/read status', () => {
  it('keeps a confirmed lookup miss empty and does not report an error', () => {
    lookupState = {
      data: ZERO,
      isLoading: false,
      isError: false,
      isSuccess: true,
      refetch: lookupRefetch,
    };

    const { result } = renderHook(() => useSwapCatalog(LAUNCH));
    act(() => result.current.setSearch('NoSuchToken'));

    expect(result.current.searchStatus).toBe('empty');
    expect(result.current.searchResults).toEqual([]);
    expect(result.current.isError).toBe(false);
  });

  it('treats an enabled exact-symbol lookup failure as error, never empty', () => {
    lookupState = {
      data: undefined,
      isLoading: false,
      isError: true,
      isSuccess: false,
      refetch: lookupRefetch,
    };

    const { result } = renderHook(() => useSwapCatalog(LAUNCH));
    // While no search is active the lookup query is disabled: its stale error is
    // not a read result and retry must not touch it.
    expect(result.current.searchStatus).toBe('idle');
    expect(result.current.isError).toBe(false);
    act(() => result.current.refetch());
    expect(pageRefetch).toHaveBeenCalledOnce();
    expect(metadataRefetch).toHaveBeenCalledOnce();
    expect(lookupRefetch).not.toHaveBeenCalled();

    act(() => result.current.setSearch('Alpha'));
    expect(result.current.searchStatus).toBe('error');
    expect(result.current.isError).toBe(true);

    act(() => result.current.refetch());
    expect(lookupRefetch).toHaveBeenCalledOnce();
  });

  it('reports a metadata failure for a found address as error, not empty', () => {
    lookupState = {
      data: TOKEN_B,
      isLoading: false,
      isError: false,
      isSuccess: true,
      refetch: lookupRefetch,
    };
    metadataState = {
      data: [success('Alpha'), success(18), { status: 'failure' }, success(18)],
      isLoading: false,
      isError: false,
      refetch: metadataRefetch,
    };

    const { result } = renderHook(() => useSwapCatalog(LAUNCH));
    act(() => result.current.setSearch('Beta'));

    expect(result.current.searchStatus).toBe('error');
    expect(result.current.searchResults).toEqual([]);
    expect(result.current.isError).toBe(true);
  });

  it('finds an exact token once lookup and metadata both succeed', () => {
    lookupState = {
      data: TOKEN_B,
      isLoading: false,
      isError: false,
      isSuccess: true,
      refetch: lookupRefetch,
    };
    metadataState = {
      data: metadataData([TOKEN_A, TOKEN_B]),
      isLoading: false,
      isError: false,
      refetch: metadataRefetch,
    };

    const { result } = renderHook(() => useSwapCatalog(LAUNCH));
    act(() => result.current.setSearch('Beta'));

    expect(result.current.searchStatus).toBe('found');
    expect(result.current.searchResults).toEqual([
      { kind: 'community', address: TOKEN_B, symbol: 'Beta', decimals: 18 },
    ]);
    expect(result.current.isError).toBe(false);
  });

  it('reports a metadata query failure as error rather than a missing token', () => {
    lookupState = {
      data: TOKEN_B,
      isLoading: false,
      isError: false,
      isSuccess: true,
      refetch: lookupRefetch,
    };
    metadataState = {
      data: [],
      isLoading: false,
      isError: true,
      refetch: metadataRefetch,
    };

    const { result } = renderHook(() => useSwapCatalog(LAUNCH));
    act(() => result.current.setSearch('Beta'));

    expect(result.current.searchStatus).toBe('error');
    expect(result.current.isError).toBe(true);
  });

  it('reports per-call failure entries in pages data as isError and refetches only enabled queries', () => {
    pagesState = {
      data: [{ status: 'failure' }],
      isLoading: false,
      isError: false,
      refetch: pageRefetch,
    };

    const { result } = renderHook(() => useSwapCatalog(LAUNCH));
    expect(result.current.isError).toBe(true);
    expect(result.current.communityTokens).toEqual([]);

    act(() => result.current.refetch());
    expect(pageRefetch).toHaveBeenCalledOnce();
    // No addresses were found, so the metadata query is still disabled.
    expect(metadataRefetch).not.toHaveBeenCalled();
    expect(lookupRefetch).not.toHaveBeenCalled();
  });

  it('reports lookup loading as loading before any conclusion', () => {
    lookupState = {
      data: undefined,
      isLoading: true,
      isError: false,
      isSuccess: false,
      refetch: lookupRefetch,
    };

    const { result } = renderHook(() => useSwapCatalog(LAUNCH));
    act(() => result.current.setSearch('Beta'));

    expect(result.current.searchStatus).toBe('loading');
    expect(result.current.isError).toBe(false);
  });
});
