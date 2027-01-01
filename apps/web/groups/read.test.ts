import { expect, it } from 'vitest';
import type { FeatureProps } from '../feature';
import { contributions } from './read';

it('shows owner attribution beyond the recorded path even when tracing is off', async () => {
  const results: Record<string, unknown> = {
    groupIdsWithProviderRewardByProviderId: [[], 0n],
    actionIdsByGroupId: [[7n], 1n],
    memberName: 'Owner',
    symbol: 'LOVE20',
    decimals: 18,
    proposalInfosByProposalIds: [{ head: { id: 7n }, body: { title: 'Action' } }],
    providerGeneratedActionRewardsByGroupId: [0n, []],
    totalProviderGeneratedActionRewardsByGroupId: [],
    generatedActionRewardByGroupId: 24n,
    totalGeneratedActionRewardByGroupId: 24n,
  };
  const ctx = {
    memberId: 1n,
    token: '0x0000000000000000000000000000000000000001',
    addresses: {},
    client: {
      readContract: async ({ functionName }: { functionName: string }) => results[functionName],
    },
  } as unknown as FeatureProps;
  const { groups } = await contributions(ctx, 9n);
  expect(groups).toMatchObject([
    { owner: true, totals: [24n], actions: [{ id: 7n, depth: 0n, layers: [24n] }] },
  ]);
});
