import {
  decodeFunctionData,
  encodeFunctionData,
  isAddressEqual,
  type Address,
  type Hex,
} from 'viem';
import { addresses } from '../../../packages/chain/deployment';
import type { WriteRequest } from '../../../packages/chain/wallet';
import { sameShares, type parseShares } from '../../../packages/protocol/partners';
import {
  groupServiceAbi,
  reader,
  type ChainContext,
  type PartnerConfiguration,
  type PartnerMint,
} from './read';

export type Shares = ReturnType<typeof parseShares>;

export type Operation =
  | { kind: 'edit'; config: PartnerConfiguration; shares: Shares }
  | { kind: 'mint'; request: PartnerMint };

export const maxPartners = 8;

export async function findMember(ctx: ChainContext, mode: 'id' | 'name', value: string) {
  const read = reader(ctx);
  if (mode === 'id' && (!/^[1-9][0-9]{0,77}$/.test(value) || BigInt(value) >= 2n ** 256n))
    return null;
  if (mode === 'name') {
    const maxBytes = await read<bigint>('MemberNFT', 'MAX_NAME_LENGTH');
    if (new TextEncoder().encode(value).length > maxBytes) return null;
  }
  const id = mode === 'id' ? BigInt(value) : await read<bigint>('MemberNFT', 'memberId', [value]);
  if (id === 0n) return null;
  const name = await read<string>('MemberNFT', 'memberName', [id]);
  return name ? { id, name } : null;
}

function mintArgs(request: PartnerMint) {
  const { serviceTokenAddress, round, serviceActionId, sourceActionId, groupId, partnerId } =
    request;
  return [serviceTokenAddress, round, serviceActionId, sourceActionId, groupId, partnerId];
}

function currentShares(ctx: ChainContext, config: PartnerConfiguration) {
  return reader(ctx)<[bigint[], bigint[]]>('GroupServiceExecutor', 'partners', [
    config.token,
    config.round,
    config.actionId,
    config.groupId,
  ]);
}

function partnerReward(ctx: ChainContext, request: PartnerMint) {
  return reader(ctx)<[bigint, boolean]>(
    'GroupServiceExecutor',
    'partnerRewardBySourceActionIdByGroupId',
    mintArgs(request),
  );
}

async function checkEdit(ctx: ChainContext, config: PartnerConfiguration, shares: Shares) {
  if (!isAddressEqual(config.token, ctx.token)) throw Error('changed');
  const read = reader(ctx);
  const [verifyRound, [ids, ratios], names] = await Promise.all([
    read<bigint>('GroupServiceExecutor', 'currentVerifyRound'),
    currentShares(ctx, config),
    Promise.all(shares.ids.map((id) => read<string>('MemberNFT', 'memberName', [id]))),
  ]);
  if (
    verifyRound !== config.round ||
    !sameShares(config.partners, ids, ratios) ||
    names.some((name) => !name)
  )
    throw Error('changed');
  if (ids.length === 0 && shares.ids.length > 0) {
    const [[, count], limit] = await Promise.all([
      read<[bigint[], bigint]>('GroupServiceExecutor', 'actionIdsWithPartners', [
        config.token,
        config.groupId,
        config.round,
        0n,
        1n,
        false,
      ]),
      read<bigint>('GroupServiceExecutor', 'MAX_PARTNER_ACTIONS_PER_TOKEN_GROUP'),
    ]);
    if (count >= limit) throw Error('tooManyActions');
  }
}

async function checkMint(ctx: ChainContext, request: PartnerMint) {
  if (request.amount <= 0n) throw Error('changed');
  const read = reader(ctx);
  const [verifyRound, source, [amount, minted]] = await Promise.all([
    read<bigint>('GroupServiceExecutor', 'currentVerifyRound'),
    read<Address>('GroupServiceExecutor', 'actionTokenAddress', [
      request.serviceTokenAddress,
      request.serviceActionId,
    ]),
    partnerReward(ctx, request),
  ]);
  if (
    verifyRound <= request.round ||
    !isAddressEqual(source, ctx.token) ||
    minted ||
    amount !== request.amount
  )
    throw Error('changed');
}

export function planTransaction(ctx: ChainContext, input: Operation) {
  // Pin editable lists and prior on-chain values before any asynchronous wallet checks.
  const operation = structuredClone(input);
  const { client, token, memberId } = ctx;
  const targets = { ...ctx.addresses };
  const address = targets.GroupServiceExecutor;
  const functionName =
    operation.kind === 'edit' ? 'setPartners' : 'mintPartnerRewardBySourceActionIdByGroupId';
  const args =
    operation.kind === 'edit'
      ? [
          operation.config.token,
          operation.config.actionId,
          operation.config.groupId,
          operation.shares.ids,
          operation.shares.ratios,
        ]
      : mintArgs(operation.request);
  const data = encodeFunctionData({ abi: groupServiceAbi, functionName, args });
  const call = { address, data, memberId };
  return Object.freeze({
    ...call,
    async check(candidate = call) {
      if (
        !isAddressEqual(candidate.address, addresses.GroupServiceExecutor) ||
        !isAddressEqual(candidate.address, address) ||
        candidate.data !== data ||
        candidate.memberId !== memberId
      )
        throw Error('changed');
      const decoded = decodeFunctionData({ abi: groupServiceAbi, data: candidate.data });
      const actor = decoded.args?.[operation.kind === 'edit' ? 2 : 5];
      if (decoded.functionName !== functionName || actor !== memberId) throw Error('changed');
      const latest = {
        client,
        token,
        memberId,
        addresses: targets,
        blockNumber: await client.getBlockNumber({ cacheTime: 0 }),
      };
      if (operation.kind === 'edit') await checkEdit(latest, operation.config, operation.shares);
      else await checkMint(latest, operation.request);
    },
  } satisfies WriteRequest);
}

export async function verifyResult(ctx: ChainContext, operation: Operation, hash: Hex) {
  const receipt = await ctx.client.getTransactionReceipt({ hash });
  if (receipt.status !== 'success') return false;
  const confirmed = { ...ctx, blockNumber: receipt.blockNumber };
  if (operation.kind === 'mint') {
    const [amount, minted] = await partnerReward(confirmed, operation.request);
    return minted && amount === operation.request.amount;
  }
  // setPartners targets the verification round at execution, which can advance
  // between wallet confirmation and inclusion. Check that exact block.
  const [verifyRound, [ids, ratios]] = await Promise.all([
    reader(confirmed)<bigint>('GroupServiceExecutor', 'currentVerifyRound'),
    currentShares(confirmed, operation.config),
  ]);
  const partners = ids.map((memberId, i) => ({ memberId, ratio: ratios[i] }));
  return (
    verifyRound === operation.config.round &&
    sameShares(partners, operation.shares.ids, operation.shares.ratios)
  );
}
