import {
  encodeFunctionData,
  erc20Abi,
  isAddressEqual,
  maxUint256,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import type { WriteRequest } from './wallet';

interface Authorizer {
  client: PublicClient;
  account?: Address;
  memberId: bigint;
  longApproval: boolean;
  send: (request: WriteRequest) => Promise<Hex>;
}

export function approvalLimit(amount: bigint, unlimited: boolean) {
  return unlimited ? maxUint256 : amount;
}

export function approvalRequest(
  token: Address,
  spender: Address,
  amount: bigint,
  memberId: bigint,
  recheck?: () => Promise<void>,
): WriteRequest {
  if (
    isAddressEqual(token, zeroAddress) ||
    isAddressEqual(spender, zeroAddress) ||
    amount < 0n ||
    amount > maxUint256
  )
    throw Error('changed');
  const data = encodeFunctionData({
    abi: erc20Abi,
    functionName: 'approve',
    args: [spender, amount],
  });
  return {
    address: token,
    data,
    memberId,
    async check(call) {
      if (
        !isAddressEqual(call.address, token) ||
        call.data !== data ||
        call.memberId !== memberId ||
        call.value
      )
        throw Error('changed');
      await recheck?.();
    },
  };
}

export async function ensureAllowance(
  ctx: Authorizer,
  token: Address,
  spender: Address,
  amount: bigint,
  reviewedAllowance: bigint,
  recheck?: () => Promise<void>,
) {
  const { account, memberId, send } = ctx;
  if (!account || amount < 0n || amount > maxUint256) throw Error('changed');
  if (!amount) return;
  const allowance = () =>
    ctx.client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [account, spender],
    });
  const current = await allowance();
  if (current >= amount) return;
  // A previous allowance may have been spent since the user reviewed the transaction.
  if (current !== reviewedAllowance) throw Error('changed');
  // Some tokens require clearing a previous allowance before replacing it.
  if (current > 0n) {
    await send(approvalRequest(token, spender, 0n, memberId, recheck));
    if ((await allowance()) !== 0n) throw Error('failed');
  }
  await send(
    approvalRequest(token, spender, approvalLimit(amount, ctx.longApproval), memberId, recheck),
  );
  if ((await allowance()) < amount) throw Error('failed');
}
