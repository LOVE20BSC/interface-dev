import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useReadContract, useReadContracts } from 'wagmi';
import { DEFAULT_SYMBOL } from '@/config/networks';
import { useCommunityToken } from './use-community-token';

vi.mock('@/config/networks', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    configuredAddress: (key: string) =>
      key === 'tokenAddress'
        ? '0x000000000000000000000000000000000000000a'
        : key === 'launch'
          ? '0x00000000000000000000000000000000000000bb'
          : undefined,
  };
});

vi.mock('wagmi', () => ({
  useReadContract: vi.fn(),
  useReadContracts: vi.fn(),
}));

const lookupRefetch = vi.fn();
const metadataRefetch = vi.fn();
const readContract = vi.mocked(useReadContract);
const readContracts = vi.mocked(useReadContracts);

beforeEach(() => {
  lookupRefetch.mockReset();
  metadataRefetch.mockReset();
  readContract.mockReturnValue({
    data: undefined,
    isLoading: false,
    isError: false,
    isSuccess: false,
    refetch: lookupRefetch,
  } as unknown as ReturnType<typeof useReadContract>);
  readContracts.mockReturnValue({
    data: [
      { status: 'success', result: 'TestLOVE20' },
      { status: 'success', result: DEFAULT_SYMBOL },
      { status: 'success', result: 18 },
    ],
    isLoading: false,
    isError: false,
    refetch: metadataRefetch,
  } as unknown as ReturnType<typeof useReadContracts>);
});

describe('useCommunityToken retry gating', () => {
  it('does not refetch a disabled launch lookup for the configured default community', () => {
    const { result } = renderHook(() => useCommunityToken(DEFAULT_SYMBOL));

    act(() => result.current.refetch());
    expect(lookupRefetch).not.toHaveBeenCalled();
    expect(metadataRefetch).toHaveBeenCalledOnce();
  });

  it('does not refetch metadata before a token address exists', () => {
    readContracts.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: false,
      refetch: metadataRefetch,
    } as unknown as ReturnType<typeof useReadContracts>);
    readContract.mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
      isSuccess: false,
      refetch: lookupRefetch,
    } as unknown as ReturnType<typeof useReadContract>);
    const { result } = renderHook(() => useCommunityToken('Unknown'));

    act(() => result.current.refetch());
    expect(lookupRefetch).toHaveBeenCalledOnce();
    expect(metadataRefetch).not.toHaveBeenCalled();
  });
});
