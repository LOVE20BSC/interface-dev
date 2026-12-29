import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { type ReactNode } from 'react';
import { formatUnits, isAddressEqual, type Address } from 'viem';
import type { WalletAsset } from '../assets/read';
import type { FeatureProps } from '../feature';
import { NumberValue } from '../ui/NumberValue';
import { Load } from '../ui/Shared';
import { dex } from './copy';
import { market, type Market, type Selection } from './read';
import './dex.css';

export function snapshot(ctx: FeatureProps) {
  return [
    ctx.client.uid,
    ctx.addresses.Launch,
    ctx.token,
    String(ctx.memberId),
    ctx.account,
    String(ctx.blockNumber),
    ctx.blockHash,
  ];
}

export function Exchange({
  ctx,
  selection,
  children,
}: {
  ctx: FeatureProps;
  selection: Selection;
  children: (data: Market) => ReactNode;
}) {
  const key = [
    ctx.client.uid,
    ctx.addresses.Launch,
    ctx.token,
    ctx.memberId,
    ctx.account,
    ctx.params,
    selection.pools,
    selection.left,
    selection.right,
  ].join(':');
  const query = useQuery({
    queryKey: ['balances', 'dex', key, String(ctx.blockNumber), ctx.blockHash],
    queryFn: () => market(ctx, selection),
    placeholderData: (previous, old) =>
      old?.queryKey[2] === key && previous && previous.blockNumber < ctx.blockNumber
        ? previous
        : undefined,
  });
  const t = dex[ctx.lang];
  if (query.error?.message === 'selection')
    return (
      <div className="card offline" role="alert">
        {t.unsupported}
        <a href={selection.pools ? '#/pools' : '#/swap'}>{t.reset}</a>
      </div>
    );
  if (query.isError || !query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  return (
    <div key={key} className="dex">
      {children(query.data)}
    </div>
  );
}

export function amountText(value: bigint, asset: WalletAsset) {
  return formatUnits(value, asset.decimals) + ' ' + asset.symbol;
}

export function Fact({ label, children, id }: { label: string; children: ReactNode; id?: string }) {
  return (
    <div className="dex-fact" data-testid={id && 'dex-' + id}>
      <span>{label}</span>
      <strong>{children}</strong>
    </div>
  );
}

export function Choice({
  id,
  label,
  items,
  value,
  select,
}: {
  id: string;
  label: string;
  items: WalletAsset[];
  value: WalletAsset;
  select: (address: Address) => void;
}) {
  return (
    <label className="dex-choice">
      <span>{value.symbol}</span>
      <ChevronDown size={15} />
      <select
        data-testid={'dex-' + id}
        aria-label={label}
        value={value.address}
        onChange={(e) => select(e.target.value as Address)}
      >
        {items.map((item) => (
          <option key={item.address} value={item.address}>
            {item.symbol}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Field({
  ctx,
  id,
  label,
  asset,
  items,
  select,
  value,
  edit,
  percent,
}: {
  ctx: FeatureProps;
  id: string;
  label: string;
  asset: WalletAsset;
  items?: WalletAsset[];
  select?: (address: Address) => void;
  value: string;
  edit: (value: string) => void;
  percent?: boolean;
}) {
  const { lang, account } = ctx;
  const t = dex[lang];
  return (
    <div className="dex-field">
      <div className="dex-row">
        <label htmlFor={'dex-' + id}>{label}</label>
        {account && (
          <span data-testid={'dex-balance-' + id}>
            {t.balance} <NumberValue value={asset.balance} decimals={asset.decimals} lang={lang} />
          </span>
        )}
      </div>
      <div className="dex-input">
        <input
          id={'dex-' + id}
          data-testid={'dex-' + id}
          inputMode="decimal"
          placeholder="0"
          autoComplete="off"
          value={value}
          onChange={(e) => edit(e.target.value)}
        />
        {items && select ? (
          <Choice
            id={id + '-token'}
            label={label + ' · ' + t.asset}
            value={asset}
            items={items}
            select={select}
          />
        ) : (
          <strong>{asset.symbol}</strong>
        )}
      </div>
      {account && percent && asset.balance > 0n && (
        <div className="dex-percent">
          {[25, 50, 75, 100].map((p) => (
            <button
              key={p}
              data-testid={'dex-' + id + '-' + p}
              onClick={() => edit(formatUnits((asset.balance * BigInt(p)) / 100n, asset.decimals))}
            >
              {p}%
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function underlying(data: Market) {
  return data.assets.find((asset) => isAddressEqual(asset.address, data.path[1]))!;
}
