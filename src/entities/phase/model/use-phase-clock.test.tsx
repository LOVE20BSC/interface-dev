import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { usePhaseClock } from './use-phase-clock';

const PHASE = '0x00000000000000000000000000000000000000ff';

const wagmi = vi.hoisted(() => ({
  useReadContract: vi.fn(),
}));

vi.mock('wagmi', () => ({
  useReadContract: wagmi.useReadContract,
}));

vi.mock('@/config/networks', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    configuredAddress: (key: string) => (key === 'phase' ? PHASE : undefined),
  };
});

interface ReadState {
  readonly data: unknown;
  readonly fetchStatus: 'fetching' | 'paused' | 'idle';
  readonly isError: boolean;
  readonly refetch: ReturnType<typeof vi.fn>;
}

function readState(
  data: unknown,
  fetchStatus: ReadState['fetchStatus'] = 'idle',
  isError = false,
): ReadState {
  return { data, fetchStatus, isError, refetch: vi.fn() };
}

function mockReads(current: ReadState): void {
  wagmi.useReadContract.mockImplementation((options: { readonly functionName: string }) => {
    switch (options.functionName) {
      case 'currentPhase':
        return current;
      case 'observations':
        return readState([[], []]);
      case 'currentPhaseBlocks':
        return readState(undefined);
      case 'TARGET_SECONDS':
        return readState(undefined);
      default:
        throw new Error(`unexpected phase read ${options.functionName}`);
    }
  });
}

beforeEach(() => {
  wagmi.useReadContract.mockReset();
});

describe('usePhaseClock paused reads', () => {
  it('turns a cold paused currentPhase read into a retryable error', () => {
    mockReads(readState(undefined, 'paused'));

    const view = renderHook(() => usePhaseClock({ refetchIntervalMs: 15_000 }));

    expect(view.result.current.status).toBe('error');
    expect(view.result.current.currentPhase).toBeUndefined();
    view.result.current.refetch();
    for (const call of wagmi.useReadContract.mock.results) {
      expect(call.value.refetch).toHaveBeenCalledOnce();
    }
  });

  it('keeps cached currentPhase readable while the refetch is paused', () => {
    mockReads(readState(3n, 'paused'));

    const view = renderHook(() => usePhaseClock({ refetchIntervalMs: 15_000 }));

    expect(view.result.current.status).toBe('ready');
    expect(view.result.current.currentPhase).toBe(3n);
  });
});
