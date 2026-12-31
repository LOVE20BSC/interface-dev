import type { Address, Hex, PublicClient } from 'viem';
import type { WriteRequest } from '../../packages/chain/wallet';
import type { Lang } from './copy';

export interface FeatureProps {
  client: PublicClient;
  addresses: Readonly<Record<string, Address>>;
  token: Address;
  memberId: bigint;
  blockNumber: bigint;
  blockHash?: string;
  latestClock: () => Promise<{ blockNumber: bigint; hash: string; phase: bigint }>;
  rewind?: string;
  symbol: string;
  phase: bigint;
  remaining: bigint;
  secondsPerBlock?: number;
  recentBlockTime?: number;
  lang: Lang;
  account?: Address;
  send: (request: WriteRequest) => Promise<Hex>;
  refresh: () => Promise<void>;
  pick: () => void;
  params: URLSearchParams;
  longApproval: boolean;
}
