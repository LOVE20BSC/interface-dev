import { useQuery } from '@tanstack/react-query';
import type { Address } from 'viem';
import { deployment, identities } from '../../../packages/chain/deployment';
import { readForConnection } from '../../../packages/chain/walletNetwork';

export function useWalletNfts(account?: Address, blockHash?: string) {
  return useQuery({
    queryKey: ['wallet-nfts', deployment.digest, account, blockHash],
    enabled: !!account,
    retry: false,
    queryFn: ({ signal }) =>
      readForConnection(
        'rpcIdentitiesUnavailable',
        () => identities(account!),
        () => signal.throwIfAborted(),
      ),
    placeholderData: (data, previous) =>
      account && previous?.queryKey[2] === account ? data : undefined,
  });
}
