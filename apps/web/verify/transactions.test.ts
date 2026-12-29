import { expect, it, vi } from 'vitest';
import { decodeFunctionData, encodeErrorResult, type Abi } from 'viem';
import GroupActionExecutor from '../../../networks/abis/GroupActionExecutor.json';
import type { WriteRequest } from '../../../packages/chain/wallet';
import type { FeatureProps } from '../feature';
import { scoreFailure, sendScores } from './transactions';

const abi = GroupActionExecutor as Abi;

it('binds an empty group confirmation to the roster round before simulating it', async () => {
  const token = '0x0000000000000000000000000000000000000001';
  const send = vi.fn(async (call: WriteRequest) => {
    expect(decodeFunctionData({ abi, data: call.data })).toEqual({
      functionName: 'submitOriginScores',
      args: [token, 2n, 6n, 7n, 0n, [], 10n],
    });
    await call.check(call);
    return '0x01' as const;
  });
  const values: Record<string, unknown> = {
    currentVerifyRound: 11n,
    phaseInfo: [1500n, 100n],
    verifierElectionByRound: [6n, 20n, 2],
    memberIdsByGroupId: [[], 0n],
    verifiedMemberCount: 0n,
    isGroupVerified: false,
  };
  const ctx = {
    token,
    memberId: 6n,
    addresses: { GroupActionExecutor: '0x0000000000000000000000000000000000000002' },
    client: {
      getBlockNumber: async () => 1400n,
      readContract: async ({ functionName }: { functionName: string }) => values[functionName],
    },
    send,
  } as unknown as FeatureProps;
  const batch = {
    round: 10n,
    id: 2n,
    group: { id: 7n, name: 'Group', count: 0n, verified: 0n, done: false },
    scores: [],
    members: [],
  };
  await expect(sendScores(ctx, batch)).rejects.toThrow('roundChanged');
  values.currentVerifyRound = 10n;
  await expect(sendScores(ctx, batch)).resolves.toBe('0x01');
});

it('maps a wrapped RoundNotCurrent revert and preserves unrelated verification failures', () => {
  const mismatch = encodeErrorResult({ abi, errorName: 'RoundNotCurrent', args: [10n, 11n] });
  expect(scoreFailure({ cause: { data: mismatch } })).toEqual({ code: 'roundChanged' });
  const position = encodeErrorResult({ abi, errorName: 'StartIndexMismatch', args: [3n, 0n] });
  expect(scoreFailure({ data: position }).reason).toBe('StartIndexMismatch(3, 0)');
  expect(scoreFailure(Error('cancelled')).code).toBe('cancelled');
});
