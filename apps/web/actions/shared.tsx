import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { formatUnits } from 'viem';
import { compactNumber } from '../../../packages/protocol/numbers';
import type { FeatureProps } from '../feature';
import { NumberValue } from '../ui/NumberValue';
import { copy } from './copy';

export function useSnapshot<T>(
  ctx: FeatureProps,
  keys: (string | bigint)[],
  load: () => Promise<T>,
  enabled = true,
) {
  const scope = [ctx.client.uid, ctx.token, ctx.memberId, ctx.account, ctx.phase, ...keys].join(
    ':',
  );
  return useQuery({
    queryKey: ['actions', scope, String(ctx.blockNumber), ctx.blockHash, ctx.addresses],
    queryFn: load,
    enabled,
    staleTime: Infinity,
    placeholderData: (previous, query) =>
      query?.queryKey[1] === scope && BigInt(String(query.queryKey[2])) < ctx.blockNumber
        ? previous
        : undefined,
  });
}

export function Fact({
  label,
  children,
  testId,
}: {
  label: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <div className="act-fact" data-testid={testId}>
      <span>{label}</span>
      <strong>{children}</strong>
    </div>
  );
}

export function Fields({ data }: { data: [string[], string[]] }) {
  return (
    <div className="act-fields">
      {data[0].map((name, i) => {
        const value = data[1][i];
        let link: URL | undefined;
        try {
          const url = new URL(value);
          if (['https:', 'http:'].includes(url.protocol)) link = url;
        } catch {
          /* Free-form values are also valid verification details. */
        }
        return (
          <div key={name}>
            <small>{name}</small>
            <p className="act-prose">
              {link ? (
                <a className="link" href={link.href} target="_blank" rel="noopener noreferrer">
                  {value}
                </a>
              ) : (
                value || '—'
              )}
            </p>
          </div>
        );
      })}
    </div>
  );
}

export function Amount({
  value,
  asset,
  exact,
  lang,
}: {
  value: bigint;
  asset: { decimals: number; symbol: string };
  exact?: boolean;
  lang?: FeatureProps['lang'];
}) {
  if (lang && !exact)
    return (
      <NumberValue value={value} decimals={asset.decimals} symbol={asset.symbol} lang={lang} />
    );
  return (
    <>
      {exact ? formatUnits(value, asset.decimals) : compactNumber(value, asset.decimals)}{' '}
      {asset.symbol}
    </>
  );
}

export function Round({ ctx }: { ctx: FeatureProps }) {
  const t = copy[ctx.lang];
  const seconds = ctx.secondsPerBlock
    ? Math.ceil(Number(ctx.remaining) * ctx.secondsPerBlock)
    : undefined;
  return (
    <div className="act-clock card">
      <strong data-testid="overview-round">{t.joining(ctx.phase - 1n)}</strong>
      <div>
        {t.remaining}{' '}
        <strong data-testid="overview-remaining">{ctx.remaining.toLocaleString(ctx.lang)}</strong>
      </div>
      {seconds !== undefined && (
        <small>
          {t.eta} {Math.floor(seconds / 3600)}:
          {String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:
          {String(seconds % 60).padStart(2, '0')}
        </small>
      )}
    </div>
  );
}
