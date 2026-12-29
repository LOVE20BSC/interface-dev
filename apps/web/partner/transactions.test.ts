import { describe, expect, it, vi } from 'vitest';
import { decodeFunctionData, encodeFunctionData, type Address, type PublicClient } from 'viem';
import { parseShares } from '../../../packages/protocol/partners';
import { findMember, planTransaction, verifyResult, type Operation } from './transactions';
import { groupServiceAbi as abi, type ChainContext } from './read';

vi.mock('../../../packages/chain/deployment', () => ({
  addresses: { GroupServiceExecutor: '0x0000000000000000000000000000000000000013' },
}));

const owner = 1n;
const partner = 25n;
const token: Address = '0x0000000000000000000000000000000000000011';
const service: Address = '0x0000000000000000000000000000000000000012';
const executor: Address = '0x0000000000000000000000000000000000000013';
const current = 10n;
const mint: Operation = {
  kind: 'mint',
  request: {
    serviceTokenAddress: service,
    round: current - 1n,
    serviceActionId: 8n,
    sourceActionId: 3n,
    groupId: owner,
    partnerId: partner,
    amount: 902n,
  },
};
const edit: Operation = {
  kind: 'edit',
  config: {
    token,
    round: current,
    actionId: 3n,
    groupId: owner,
    partners: [{ memberId: partner, ratio: 10n ** 17n }],
  },
  shares: parseShares(
    [
      { id: String(partner), percent: '7.5' },
      { id: '26', percent: '2' },
    ],
    owner,
  ),
};

function context(memberId: bigint, overrides: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    currentVerifyRound: current,
    actionTokenAddress: token,
    partners: [[partner], [10n ** 17n]],
    partnerRewardBySourceActionIdByGroupId: [902n, false],
    memberName: 'Fellow',
    MAX_NAME_LENGTH: 32n,
    memberId: partner,
    MAX_PARTNER_ACTIONS_PER_TOKEN_GROUP: 16n,
    actionIdsWithPartners: [[6n], 16n],
    ...overrides,
  };
  const readContract = vi.fn(
    async ({ functionName }: { functionName: string; blockNumber: bigint }) => values[functionName],
  );
  const ctx: ChainContext = {
    addresses: { GroupServiceExecutor: executor },
    token,
    blockNumber: 91n,
    memberId,
    client: {
      readContract,
      getBlockNumber: async () => 99n,
      getTransactionReceipt: async () => ({ blockNumber: 105n, status: 'success' }),
    } as unknown as PublicClient,
  };
  return { ctx, readContract };
}

describe('partner write boundary', () => {
  it('binds both methods to the decoded acting member before reading mutable state', async () => {
    const { ctx, readContract } = context(91n);
    await expect(planTransaction(ctx, edit).check()).rejects.toThrow('changed');
    await expect(planTransaction(ctx, mint).check()).rejects.toThrow('changed');
    expect(readContract).not.toHaveBeenCalled();
  });

  it('rejects unpinned targets, changed calldata and copied requests for another member', async () => {
    const { ctx, readContract } = context(partner);
    const plan = planTransaction(ctx, mint);
    expect(Object.isFrozen(plan)).toBe(true);
    const other = { ...ctx, addresses: { GroupServiceExecutor: service } };
    await expect(planTransaction(other, mint).check()).rejects.toThrow('changed');
    await expect(plan.check({ ...plan, address: service })).rejects.toThrow('changed');
    await expect(plan.check({ ...plan, memberId: owner })).rejects.toThrow('changed');
    const data = encodeFunctionData({ abi, functionName: 'currentVerifyRound' });
    await expect(plan.check({ ...plan, data })).rejects.toThrow('changed');
    await expect(plan.check({ ...plan, data: `${plan.data}00` })).rejects.toThrow('changed');
    expect(readContract).not.toHaveBeenCalled();
  });

  it('checks the original inputs even when the editor is reused while signing', async () => {
    const { ctx } = context(owner);
    const input = structuredClone(edit);
    const plan = planTransaction(ctx, input);
    input.config.partners[0].ratio = 0n;
    input.shares.ids.length = 0;
    input.config.round += 1n;
    await plan.check();
    expect(decodeFunctionData({ abi, data: plan.data }).args).toEqual([
      token,
      3n,
      owner,
      edit.shares.ids,
      edit.shares.ratios,
    ]);
  });
});

describe('single-source partner mint', () => {
  it('checks the latest block and encodes the proposal community separately from its action community', async () => {
    const { ctx, readContract } = context(partner);
    const plan = planTransaction(ctx, mint);
    await plan.check();
    expect(plan.address).toBe(executor);
    expect(plan.memberId).toBe(partner);
    expect(decodeFunctionData({ abi, data: plan.data })).toEqual({
      functionName: 'mintPartnerRewardBySourceActionIdByGroupId',
      args: [service, 9n, 8n, 3n, owner, partner],
    });
    expect(readContract.mock.calls.every(([read]) => read.blockNumber === 99n)).toBe(true);
  });
  it.each([
    { currentVerifyRound: 9n },
    { actionTokenAddress: service },
    { partnerRewardBySourceActionIdByGroupId: [902n, true] },
    { partnerRewardBySourceActionIdByGroupId: [901n, false] },
  ])('rejects changed settlement data %o', async (values) => {
    await expect(planTransaction(context(partner, values).ctx, mint).check()).rejects.toThrow(
      'changed',
    );
  });
  it('verifies minted status and amount at the receipt block', async () => {
    const { ctx, readContract } = context(partner, {
      partnerRewardBySourceActionIdByGroupId: [902n, true],
    });
    expect(await verifyResult(ctx, mint, '0x01')).toBe(true);
    expect(readContract.mock.calls[0][0].blockNumber).toBe(105n);
    expect(await verifyResult(context(partner).ctx, mint, '0x01')).toBe(false);
  });
});

describe('partner list replacement', () => {
  it('encodes a complete replacement or an explicit empty list', async () => {
    const { ctx } = context(owner);
    const plan = planTransaction(ctx, edit);
    await plan.check();
    expect(decodeFunctionData({ abi, data: plan.data })).toEqual({
      functionName: 'setPartners',
      args: [token, 3n, 1n, [25n, 26n], [75000000000000000n, 20000000000000000n]],
    });
    const clear = planTransaction(ctx, { ...edit, shares: parseShares([], owner) });
    expect(decodeFunctionData({ abi, data: clear.data }).args).toEqual([token, 3n, 1n, [], []]);
  });
  it.each([{ currentVerifyRound: 11n }, { partners: [[partner], [2n]] }, { memberName: '' }])(
    'rejects an outdated edit %o',
    async (values) => {
      await expect(planTransaction(context(owner, values).ctx, edit).check()).rejects.toThrow(
        'changed',
      );
    },
  );
  it('checks the per-group action limit only for newly configured actions', async () => {
    const { ctx } = context(owner, { partners: [[], []] });
    const plan = planTransaction(ctx, { ...edit, config: { ...edit.config, partners: [] } });
    await expect(plan.check()).rejects.toThrow('tooManyActions');
  });
  it('reads back the full resulting order and checks for round changes during signing', async () => {
    const partners = [edit.shares.ids, edit.shares.ratios];
    expect(await verifyResult(context(owner, { partners }).ctx, edit, '0x02')).toBe(true);
    expect(
      await verifyResult(context(owner, { partners, currentVerifyRound: 11n }).ctx, edit, '0x02'),
    ).toBe(false);
    expect(await verifyResult(context(owner).ctx, edit, '0x02')).toBe(false);
  });
  it('resolves complete member names and rejects missing identities', async () => {
    const { ctx } = context(owner);
    expect(await findMember(ctx, 'name', 'fellow')).toEqual({ id: partner, name: 'Fellow' });
    expect(await findMember(ctx, 'id', '0')).toBeNull();
    expect(await findMember(ctx, 'id', '1'.repeat(79))).toBeNull();
    expect(await findMember(ctx, 'name', '读'.repeat(11))).toBeNull();
    expect(await findMember(context(owner, { memberName: '' }).ctx, 'id', '999')).toBeNull();
  });
});
