import { useState } from 'react';
import {
  BaseError,
  decodeErrorResult,
  encodeFunctionData,
  isAddressEqual,
  parseEventLogs,
  type Abi,
  type Address,
  type Hex,
} from 'viem';
import Mint from '../../../networks/abis/Mint.json';
import AirdropDistributor from '../../../networks/abis/AirdropDistributor.json';
import Launch from '../../../networks/abis/Launch.json';
import Stake from '../../../networks/abis/Stake.json';
import { reader, type Snapshot } from '../overview/read';
import { copy, type Lang } from '../copy';
import type { FeatureProps } from '../feature';
import { AddressCopy } from '../ui/Shared';
import './community.css';

export const registries = { Mint, Launch, Stake, AirdropDistributor };
export const readAt = (ctx: Snapshot) => reader(ctx, registries);
export function lines(lang: Lang) {
  return lang === 'zh'
    ? {
        cancel: '已取消签名',
        pending: '已发送，请到交易记录核对回执',
        changed: '链上状态已更新，请核对后重试',
        error: '交易未完成，请核对输入和账户余额',
        processing: '等待确认…',
        confirmed: '交易已确认',
        stopped: '出块已暂停，请先恢复出块。',
      }
    : {
        cancel: 'Signature declined',
        pending: 'Submitted. Check your transaction history.',
        changed: 'Chain state changed. Check the new values.',
        error: 'Check your entries and balance before trying again.',
        processing: 'Waiting for confirmation…',
        confirmed: 'Confirmed',
        stopped: 'Mining paused. Resume first.',
      };
}
export interface Command {
  address: Address;
  abi: Abi;
  method: string;
  args: unknown[];
  before?: () => Promise<void>;
}
function failure(error: unknown, abi: Abi, lang: Lang) {
  const t = lines(lang);
  if (error instanceof Error) {
    if (error.message === 'changed') return t.changed;
    if (error.message === 'pending') return t.pending;
    if (error.message === 'cancelled') return t.cancel;
    if (error.message === 'paused') return t.stopped;
  }
  if (error instanceof BaseError) {
    const cause = error.walk(
      (e) => !!e && typeof e === 'object' && 'data' in e && typeof e.data === 'string',
    );
    if (cause && typeof cause === 'object' && 'data' in cause) {
      try {
        const result = decodeErrorResult({ abi, data: cause.data as Hex });
        return result.errorName + ' (' + (result.args ?? []).map(String).join(', ') + ')';
      } catch {
        return t.error;
      }
    }
  }
  return t.error;
}
export function useCommand(ctx: FeatureProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [hash, setHash] = useState<Hex>();
  async function submit({ address, abi, method, args, before }: Command) {
    if (pending) return;
    if (!ctx.account) {
      ctx.pick();
      return;
    }
    setPending(true);
    setError('');
    setHash(undefined);
    let sent = false;
    try {
      const data = encodeFunctionData({ abi, functionName: method, args });
      const tx = await ctx.send({
        memberId: ctx.memberId,
        address,
        data,
        async check(call) {
          if (
            call.memberId !== ctx.memberId ||
            !isAddressEqual(address, call.address) ||
            data !== call.data ||
            call.value
          )
            throw Error('changed');
          await before?.();
        },
      });
      sent = true;
      const receipt = await ctx.client.getTransactionReceipt({ hash: tx });
      setHash(tx);
      return {
        hash: tx,
        block: receipt.blockNumber,
        events: parseEventLogs({
          abi,
          logs: receipt.logs.filter((log) => isAddressEqual(log.address, address)),
        }),
      };
    } catch (e) {
      setError(sent ? lines(ctx.lang).pending : failure(e, abi, ctx.lang));
    } finally {
      await ctx.refresh().catch(() => undefined);
      setPending(false);
    }
  }
  const feedback = (
    <>
      {error && (
        <p role="alert" className="error-msg">
          {error}
        </p>
      )}
      {hash && (
        <div className="community-confirm" role="status">
          <a href="#/history">{lines(ctx.lang).confirmed}</a>
          <AddressCopy lang={ctx.lang} value={hash} />
        </div>
      )}
    </>
  );
  return {
    pending,
    submit,
    hash,
    feedback,
    reset: () => {
      setError('');
      setHash(undefined);
    },
    label: (action: string) =>
      pending ? lines(ctx.lang).processing : !ctx.account ? copy[ctx.lang].connect : action,
  };
}
