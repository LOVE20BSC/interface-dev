import {
  decodeErrorResult,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  isAddressEqual,
  parseEventLogs,
  type Abi,
  type Address,
  type Hex,
  type Log,
} from 'viem';
import BatchTransfer from '../../../networks/abis/BatchTransfer.json';
import { ensureAllowance } from '../../../packages/chain/allowance';
import {
  expectedChanges,
  paymentTotal,
  recipientAddress,
  reconcile,
  type Payment,
  type Recipient,
} from '../../../packages/protocol/asset';
import type { FeatureProps } from '../feature';
import { reader } from '../overview/read';
import { findMember } from '../partner/transactions';
import type { WalletAsset } from './read';

const abi = BatchTransfer as Abi;
export type Mode = 'address' | 'id' | 'name';

async function resolve(ctx: FeatureProps, mode: Mode, input: string): Promise<Recipient | null> {
  if (mode === 'address') {
    const address = recipientAddress(input);
    return address ? { address } : null;
  }
  const member = await findMember(ctx, mode, input);
  if (!member) return null;
  const address = await reader(ctx)<Address>('MemberNFT', 'ownerOf', [member.id]);
  return { member, address };
}

async function balances(ctx: FeatureProps, asset: WalletAsset, accounts: Address[]) {
  const read = reader(ctx, { BatchTransfer });
  const values = asset.native
    ? await read<bigint[]>('BatchTransfer', 'nativeBalances', [accounts])
    : await read<bigint[]>('BatchTransfer', 'erc20Balances', [asset.address, accounts]);
  if (values.length !== accounts.length) throw Error('changed');
  return values;
}

function allowance(ctx: FeatureProps, asset: WalletAsset, batch: boolean) {
  if (!batch || asset.native) return;
  return reader(ctx)<bigint>(
    'LOVE20Token',
    'allowance',
    [ctx.account, ctx.addresses.BatchTransfer],
    asset.address,
  );
}

export async function preview(
  ctx: FeatureProps,
  asset: WalletAsset,
  batch: boolean,
  mode: Mode,
  inputs: string[],
) {
  const unique = [...new Set(inputs)];
  const owners = await Promise.all(unique.map((input) => resolve(ctx, mode, input)));
  const lookup = new Map(unique.map((input, i) => [input, owners[i]]));
  const recipients = inputs.map((input) => lookup.get(input));
  const addresses = [
    ...new Set([
      getAddress(ctx.account!),
      ...owners.filter((owner) => !!owner).map((owner) => owner.address),
    ]),
  ];
  const [values, approved] = await Promise.all([
    balances(ctx, asset, addresses),
    allowance(ctx, asset, batch),
  ]);
  return {
    recipients,
    byAddress: new Map(addresses.map((address, i) => [address, values[i]])),
    balance: values[0],
    approved,
  };
}

export interface Order {
  asset: WalletAsset;
  payments: Payment[];
  total: bigint;
  gas?: bigint;
  approved?: bigint;
}

function transferCall(ctx: FeatureProps, order: Order) {
  const { asset, payments, total, gas } = order;
  const { native, address } = asset;
  if (!payments.length || total !== paymentTotal(payments)) throw Error('changed');
  if (gas !== undefined) {
    const args = [payments.map((p) => p.address), payments.map((p) => p.amount), gas];
    const data = encodeFunctionData({
      abi,
      functionName: native ? 'batchTransferNative' : 'batchTransferERC20',
      args: native ? args : [address, ...args],
    });
    return { address: ctx.addresses.BatchTransfer, data, value: native ? total : undefined };
  }
  if (payments.length !== 1) throw Error('changed');
  const to = payments[0].address;
  if (native) return { address: to, data: '0x' as Hex, value: total };
  const data = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to, total] });
  return { address, data, value: undefined };
}

async function verifyOwner(ctx: FeatureProps, payment: Payment) {
  if (!payment.member) return;
  const holder = await reader(ctx)<Address>('MemberNFT', 'ownerOf', [payment.member.id]);
  if (!isAddressEqual(holder, payment.address)) throw Error('recipientChanged');
}

function transferError(error: unknown) {
  for (let e = error; e && typeof e === 'object'; e = 'cause' in e ? e.cause : null) {
    if ('data' in e && typeof e.data === 'string' && e.data.startsWith('0x')) {
      try {
        const failure = decodeErrorResult({ abi, data: e.data as Hex });
        if (failure.errorName === 'ERC20InsufficientBalance') return Error('insufficient');
        return Error('callFailed');
      } catch {
        /* Non-contract errors retain the wallet message. */
      }
    }
  }
  return error;
}

export async function sendTransfer(
  ctx: FeatureProps,
  order: Order,
  onApproval: (hash: Hex) => void,
) {
  const { client, memberId, account } = ctx;
  if (!account) throw Error('changed');
  const { asset, payments, total, gas } = order;
  const call = transferCall(ctx, order);
  const changes = expectedChanges(account, payments);
  const accounts = changes.map((change) => change.address);
  let before: bigint[] = [];
  async function recheck() {
    const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
    const current = { ...ctx, blockNumber };
    const [values] = await Promise.all([
      balances(current, asset, accounts),
      ...payments.map((payment) => verifyOwner(current, payment)),
    ]);
    if (values[0] < total) throw Error('insufficient');
    before = values;
  }
  if (gas && !asset.native) {
    await ensureAllowance(
      {
        ...ctx,
        async send(request) {
          // A spender may use an existing allowance while this review is open.
          if (order.approved === undefined || order.approved >= total) throw Error('changed');
          const hash = await ctx.send(request);
          onApproval(hash);
          await ctx.refresh();
          return hash;
        },
      },
      asset.address,
      call.address,
      total,
      recheck,
    );
  }
  const hash = await ctx
    .send({
      ...call,
      memberId,
      async check(request) {
        if (
          !isAddressEqual(request.address, call.address) ||
          request.data !== call.data ||
          request.value !== call.value ||
          request.memberId !== memberId
        )
          throw Error('changed');
        await recheck();
      },
    })
    .catch((error) => {
      throw transferError(error);
    });
  return { hash, before, changes, order };
}
export type Sent = Awaited<ReturnType<typeof sendTransfer>>;

function verifyEvents(ctx: FeatureProps, order: Order, logs: Log[]) {
  const { asset, payments, gas, total } = order;
  if (!asset.native) {
    const transfers = parseEventLogs({
      abi: erc20Abi,
      eventName: 'Transfer',
      logs: logs.filter((log) => isAddressEqual(log.address, asset.address)),
    });
    if (
      transfers.length !== payments.length ||
      !transfers.every(
        ({ args }, i) =>
          isAddressEqual(args.from, ctx.account!) &&
          isAddressEqual(args.to, payments[i].address) &&
          args.value === payments[i].amount,
      )
    )
      return false;
  }
  if (!gas) return true;
  const events = parseEventLogs({
    abi,
    logs: logs.filter((log) => isAddressEqual(log.address, ctx.addresses.BatchTransfer)),
    eventName: asset.native ? 'NativeBatchTransferred' : 'ERC20BatchTransferred',
  });
  return events.some((event) => {
    const args = event.args as unknown as {
      sender: Address;
      recipientCount: bigint;
      totalAmount: bigint;
      tokenAddress?: Address;
    };
    return (
      isAddressEqual(args.sender, ctx.account!) &&
      args.recipientCount === BigInt(payments.length) &&
      args.totalAmount === total &&
      (asset.native || (!!args.tokenAddress && isAddressEqual(args.tokenAddress, asset.address)))
    );
  });
}

export async function checkTransfer(ctx: FeatureProps, sent: Sent) {
  const { hash, order, changes, before } = sent;
  const [receipt, transaction] = await Promise.all([
    ctx.client.getTransactionReceipt({ hash }),
    ctx.client.getTransaction({ hash }),
  ]);
  const after = await balances(
    { ...ctx, blockNumber: receipt.blockNumber },
    order.asset,
    changes.map((change) => change.address),
  );
  const fee = receipt.gasUsed * receipt.effectiveGasPrice;
  const values = reconcile(changes, before, after, order.asset.native ? fee : 0n);
  const call = transferCall(ctx, order);
  const verified =
    !!transaction.to &&
    isAddressEqual(transaction.to, call.address) &&
    transaction.input === call.data &&
    transaction.value === (call.value ?? 0n) &&
    verifyEvents(ctx, order, receipt.logs);
  return { fee, values, verified };
}
