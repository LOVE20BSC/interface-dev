import type { PublicClient } from 'viem';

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
