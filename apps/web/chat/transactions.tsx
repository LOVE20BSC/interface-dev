import { useState } from 'react';
import {
  encodeFunctionData,
  isAddressEqual,
  parseEventLogs,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
} from 'viem';
import type { WriteRequest } from '../../../packages/chain/wallet';
import type { FeatureProps } from '../feature';
import { AddressCopy } from '../ui/Shared';
import { copy } from './copy';
import { abis, reader, checkChatBindings, type ChatInfo, type Contract } from './read';

type Check = (latest: FeatureProps) => Promise<void>;
export function request(
  ctx: FeatureProps,
  contract: Contract,
  functionName: string,
  args: unknown[],
  extra?: Check,
): WriteRequest {
  const address = ctx.addresses[contract];
  const memberId = ctx.memberId;
  const walletOnly =
    functionName === 'activate' ||
    (contract === 'GovVotedBanSource' && functionName === 'refreshVotesByTargetSenderId');
  const data = encodeFunctionData({ abi: abis[contract] as Abi, functionName, args });
  const call = { address, data, memberId };
  return Object.freeze({
    ...call,
    async check(candidate: Parameters<WriteRequest['check']>[0] = call) {
      if (
        candidate.data !== data ||
        !isAddressEqual(candidate.address, address) ||
        candidate.memberId !== memberId ||
        candidate.value ||
        (!memberId && !walletOnly)
      )
        throw Error('changed');
      const latest = { ...ctx, blockNumber: await ctx.client.getBlockNumber({ cacheTime: 0 }) };
      const read = reader(latest);
      const [phase] = await Promise.all([
        read<bigint>('Phase', 'currentPhase'),
        checkChatBindings(latest),
      ]);
      if (phase !== ctx.phase) throw Error('changed');
      if (functionName === 'post') {
        const [allowed] = await read<[boolean, number]>('GroupChat', 'canPost', [
          args[0],
          memberId,
        ]);
        if (!allowed || args[1] !== memberId) throw Error('changed');
      }
      if (functionName === 'setBeforePostPlugin' || functionName === 'setAfterPostPlugin') {
        const plugin = args[2] as Address;
        if (
          !isAddressEqual(plugin, zeroAddress) &&
          !(await ctx.client.getCode({ address: plugin, blockNumber: latest.blockNumber }))
        )
          throw Error('invalidContract');
      }
      await extra?.(latest);
    },
  });
}

export function checkConfig(previous: ChatInfo): Check {
  return async (latest) => {
    const current = await reader(latest)<ChatInfo>('GroupChat', 'chatInfo', [previous.groupId]);
    if (
      current.owner !== previous.owner ||
      current.activated !== previous.activated ||
      current.postingAllowed !== previous.postingAllowed ||
      current.banSource !== previous.banSource ||
      current.scopeSource !== previous.scopeSource ||
      current.beforePostPlugin !== previous.beforePostPlugin ||
      current.afterPostPlugin !== previous.afterPostPlugin
    )
      throw Error('changed');
  };
}

type Failure = keyof typeof copy.zh.errors;
export function useTransaction(ctx: FeatureProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure>();
  const [hash, setHash] = useState<Hex>();
  const t = copy[ctx.lang];
  function reset() {
    setError(undefined);
    setHash(undefined);
  }
  async function send(
    operation: WriteRequest | (() => Promise<Hex>),
    confirmed?: (ctx: FeatureProps, hash: Hex) => Promise<void>,
  ) {
    if (!ctx.account) {
      ctx.pick();
      return;
    }
    if (busy) return;
    reset();
    setBusy(true);
    let receiptHash: Hex | undefined;
    try {
      receiptHash = typeof operation === 'function' ? await operation() : await ctx.send(operation);
      setHash(receiptHash);
      const [receipt] = await Promise.all([
        ctx.client.getTransactionReceipt({ hash: receiptHash }),
        ctx.refresh(),
      ]);
      const failed = parseEventLogs({
        abi: abis.GroupChat as Abi,
        logs: receipt.logs.filter((log) => isAddressEqual(log.address, ctx.addresses.GroupChat)),
        eventName: 'AfterPostPluginFailed',
      });
      await confirmed?.({ ...ctx, blockNumber: receipt.blockNumber }, receiptHash);
      if (failed.length) setError('plugin');
      return receiptHash;
    } catch (err) {
      if (receiptHash) {
        setError('unverified');
        // send() resolved only after the successful receipt. A refresh failure must not invite a duplicate post.
        return receiptHash;
      } else
        setError(
          err instanceof Error && Object.hasOwn(t.errors, err.message)
            ? (err.message as Failure)
            : 'failed',
        );
    } finally {
      setBusy(false);
    }
  }
  const status =
    busy || hash || error ? (
      <div className="chat-tx" role={error ? 'alert' : 'status'} data-testid="chat-tx">
        {busy ? t.sending : error ? t.errors[error] : t.success}
        {hash && <AddressCopy value={hash} lang={ctx.lang} />}
      </div>
    ) : null;
  return { send, busy, status, reset };
}
export type Transaction = ReturnType<typeof useTransaction>;
