import { useQuery } from '@tanstack/react-query';
import { useRef, useState, type ReactNode } from 'react';
import { type Address } from 'viem';
import { copy as appCopy } from '../copy';
import type { FeatureProps } from '../feature';
import { AddressCopy, Load } from '../ui/Shared';
import { copy } from './copy';
import { walletAssets, type WalletAsset } from './read';
import '../actions/actions.css';
import './assets.css';

export function Wallet({
  ctx,
  children,
}: {
  ctx: FeatureProps;
  children: (assets: WalletAsset[]) => ReactNode;
}) {
  // Transfers and approvals can finish across a phase boundary. Keep the same form
  // while this wallet's balances refresh, including after an approval transaction.
  const key = [ctx.client.uid, ctx.addresses.Launch, ctx.token, ctx.account, ctx.memberId].join(
    ':',
  );
  const query = useQuery({
    queryKey: ['balances', 'walletAssets', key, String(ctx.blockNumber), ctx.blockHash],
    queryFn: () => walletAssets(ctx, true),
    enabled: !!ctx.account,
    placeholderData: (data, previous) =>
      previous?.queryKey[2] === key && BigInt(String(previous.queryKey[3])) < ctx.blockNumber
        ? data
        : undefined,
  });
  if (!ctx.account)
    return (
      <button className="cta" onClick={ctx.pick}>
        {appCopy[ctx.lang].connect}
      </button>
    );
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  return (
    <div className="act-root act-stack asset-page" key={key}>
      {children(query.data)}
    </div>
  );
}

export function AssetPicker({
  ctx,
  assets,
  value,
  change,
}: {
  ctx: FeatureProps;
  assets: WalletAsset[];
  value: WalletAsset;
  change: (token: Address) => void;
}) {
  const t = copy[ctx.lang];
  return (
    <div>
      <div className="act-row">
        <label htmlFor="asset-token">{t.token}</label>
        {!value.native && <AddressCopy value={value.address} lang={ctx.lang} />}
      </div>
      <select
        id="asset-token"
        data-testid="asset-token"
        value={value.address}
        onChange={(e) => change(e.target.value as Address)}
      >
        {assets.map((asset) => (
          <option key={asset.address} value={asset.address}>
            {asset.symbol}
          </option>
        ))}
      </select>
    </div>
  );
}

export function useTransaction(ctx: FeatureProps) {
  const t = copy[ctx.lang];
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const messages: Record<string, string> = {
    changed: t.changed,
    recipientChanged: t.recipientChanged,
    insufficient: t.insufficient,
    cancelled: t.cancelled,
    pending: t.pending,
    paused: t.paused,
    callFailed: t.callFailed,
  };
  async function run(task: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await task();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'failed');
    } finally {
      try {
        await ctx.refresh();
      } catch {
        setError((previous) => previous || 'refreshFailed');
      }
      lock.current = false;
      setBusy(false);
    }
  }
  const status = busy ? (
    <p role="status">{t.signing}</p>
  ) : error ? (
    <p role="alert">
      {error === 'refreshFailed' ? t.refreshFailed : (messages[error] ?? t.failedTx)}
    </p>
  ) : null;
  return { busy, run, status, clear: () => setError('') };
}
