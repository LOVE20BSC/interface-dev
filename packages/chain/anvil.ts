import type { PublicClient } from 'viem';

export async function miningMode(client: PublicClient) {
  const [interval, auto] = await Promise.all([
    client.request<{ Parameters: []; ReturnType: number | null }>(
      { method: 'anvil_getIntervalMining', params: [] },
      { retryCount: 0 },
    ),
    client.request<{ Parameters: []; ReturnType: boolean }>(
      { method: 'anvil_getAutomine', params: [] },
      { retryCount: 0 },
    ),
  ]);
  return {
    interval,
    mode: interval ? ('speed' as const) : auto ? ('auto' as const) : ('pause' as const),
  };
}

type Metadata = {
  chainId: number;
  clientVersion: string;
  instanceId: string;
  forkedNetwork?: unknown;
};

export async function anvilInstance(client: PublicClient) {
  const node = await client.request<{ Parameters: []; ReturnType: Metadata }>(
    { method: 'anvil_metadata', params: [] },
    { retryCount: 0 },
  );
  if (
    node?.chainId !== 31337 ||
    typeof node.clientVersion !== 'string' ||
    !/^anvil\//i.test(node.clientVersion) ||
    typeof node.instanceId !== 'string' ||
    !node.instanceId.trim() ||
    node.forkedNetwork
  )
    throw Error('network');
  return node.instanceId;
}
