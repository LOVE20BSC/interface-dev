import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { custom, type EIP1193RequestFn } from 'viem';
import { WagmiProvider, createConfig } from 'wagmi';
import { describe, expect, it } from 'vitest';
import { useExecutorCode } from './use-executor-code';

/**
 * 回调地址检查：用**真实的** wagmi + viem 跑，不 mock `useBytecode`。
 *
 * 为什么必须这样测：viem 的 `getCode`（`useBytecode` 的底层）在地址没有代码时**返回
 * `undefined`**（`getCode.js`: `if (hex === '0x') return undefined`），而不是 `'0x'`。
 * 只 mock 钩子的测试会把这个映射假装成 `'0x'`，于是「EOA」与「还在读」分不开——
 * 2026-12-06 就是这样漏过了「EOA 显示成有代码」的缺陷。这里用一个只回答 `eth_getCode`
 * 的 transport，把四条分支都钉死。
 */

const EXECUTOR = '0x0000000000000000000000000000000000000001';

interface Harness {
  readonly wrapper: ({ children }: { children: ReactNode }) => ReactNode;
  readonly getCodeCalls: () => number;
}

function harnessFor(respond: () => Promise<string> | string): Harness {
  let calls = 0;
  const request = async ({ method }: { readonly method: string }): Promise<unknown> => {
    if (method === 'eth_getCode') {
      calls += 1;
      return respond();
    }
    if (method === 'eth_chainId') return '0x7a69';
    throw new Error(`unexpected method ${method}`);
  };
  const config = createConfig({
    chains: [
      {
        id: 31337,
        name: 'Anvil Local',
        nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
        rpcUrls: { default: { http: [] } },
      },
    ],
    connectors: [],
    transports: { 31337: custom({ request: request as unknown as EIP1193RequestFn }) },
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    wrapper: function Wrapper({ children }: { children: ReactNode }) {
      return (
        <WagmiProvider config={config}>
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        </WagmiProvider>
      );
    },
    getCodeCalls: () => calls,
  };
}

describe('useExecutorCode（真实 wagmi / viem）', () => {
  it('eth_getCode 返回 0x（EOA）→ no-code（viem 会把它变成 undefined）', async () => {
    const { wrapper } = harnessFor(() => '0x');
    const { result } = renderHook(() => useExecutorCode(EXECUTOR, true), { wrapper });

    await waitFor(() => expect(result.current.status).toBe('no-code'), { timeout: 5_000 });
  });

  it('eth_getCode 返回字节码 → contract', async () => {
    const { wrapper } = harnessFor(() => '0x60806040');
    const { result } = renderHook(() => useExecutorCode(EXECUTOR, true), { wrapper });

    await waitFor(() => expect(result.current.status).toBe('contract'), { timeout: 5_000 });
  });

  it('读失败 → error（页面只提示未知，不拦提交）', async () => {
    const { wrapper } = harnessFor(() => {
      throw new Error('rpc down');
    });
    const { result } = renderHook(() => useExecutorCode(EXECUTOR, true), { wrapper });

    await waitFor(() => expect(result.current.status).toBe('error'), { timeout: 5_000 });
  });

  it('不回调或地址不完整时根本不发请求', async () => {
    const { wrapper, getCodeCalls } = harnessFor(() => '0x60806040');

    const noCallback = renderHook(() => useExecutorCode(EXECUTOR, false), { wrapper });
    expect(noCallback.result.current.status).toBe('idle');

    const partial = renderHook(() => useExecutorCode('0x1234', true), { wrapper });
    expect(partial.result.current.status).toBe('idle');

    const blank = renderHook(() => useExecutorCode('', true), { wrapper });
    expect(blank.result.current.status).toBe('idle');

    // 给查询一点时间证明它确实没被唤醒。
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(getCodeCalls()).toBe(0);
  });
});
