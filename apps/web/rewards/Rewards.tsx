import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronRight,
  CircleDollarSign,
  Droplets,
  Landmark,
  Layers3,
  UsersRound,
  Wallet,
} from 'lucide-react';
import { lazy } from 'react';
import { isAddressEqual } from 'viem';
import { kinds, latestRound, totals, type Kind } from '../../../packages/protocol/reward';
import { positiveId } from '../../../packages/protocol/action';
import { copy, type Lang } from '../copy';
import type { FeatureProps } from '../feature';
import { compactNumber } from '../../../packages/protocol/numbers';
import { NumberValue } from '../ui/NumberValue';
import { Load } from '../ui/Shared';
import { rewardsCopy } from './copy';
import { roundQuery, type Reward } from './read';
import './rewards.css';

const Round = lazy(() => import('./Round'));
const icons = { gov: Landmark, service: Layers3, group: UsersRound, lp: Droplets, other: Wallet };

type Latest = {
  kind: Kind;
  round: bigint;
  rows: Reward[] | undefined;
  amounts: ReturnType<typeof totals>;
  available: boolean;
}[];

function useLatest(ctx: FeatureProps) {
  const client = useQueryClient();
  const scope = [
    ctx.client.uid,
    ctx.addresses.Launch,
    ctx.token,
    ctx.account,
    ctx.memberId,
    ctx.phase,
  ].join(':');
  const active = kinds.filter(
    (kind) => latestRound(ctx.phase, kind) > 0n && (kind === 'other' || !!ctx.memberId),
  );
  return useQuery<Latest>({
    queryKey: ['rewards', scope, String(ctx.blockNumber), ctx.blockHash, ctx.addresses],
    enabled: !!ctx.account,
    staleTime: Infinity,
    placeholderData: (previous, query) =>
      query?.queryKey[1] === scope && BigInt(String(query.queryKey[2])) < ctx.blockNumber
        ? previous
        : undefined,
    async queryFn() {
      return Promise.all(
        active.map(async (kind) => {
          const round = latestRound(ctx.phase, kind);
          try {
            const rows = await client.fetchQuery(roundQuery(ctx, kind, round));
            return {
              kind,
              round,
              rows,
              amounts: totals(rows),
              available: rows.some((r) => r.status === 1),
            };
          } catch {
            return { kind, round, rows: undefined, amounts: [], available: false };
          }
        }),
      );
    },
  });
}

function Values({ amounts }: { amounts: ReturnType<typeof totals> }) {
  return (
    <>
      {amounts.map((asset) => (
        <strong key={asset.address} title={asset.address}>
          {compactNumber(asset.pending, asset.decimals)} <small>{asset.symbol}</small>
        </strong>
      ))}
    </>
  );
}

export function RewardTasks(ctx: FeatureProps) {
  const { lang } = ctx;
  const t = rewardsCopy[lang];
  const query = useLatest(ctx);
  if (!ctx.account) return null;
  if (!query.data)
    return <Load lang={lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const failed = query.data.some((row) => !row.rows);
  const rows = query.data.flatMap((entry) => entry.rows ?? []);
  const amounts = totals(rows);
  const serviceRound = latestRound(ctx.phase, 'service');
  const shares = totals(
    rows.flatMap((row) =>
      row.kind === 'service' && isAddressEqual(row.source, ctx.token)
        ? [{ currency: row.currency, pending: row.roles.partner.pendingAmount }]
        : [],
    ),
  );
  if (failed)
    return (
      <div className="card rw-stack">
        <a className="link" href="#/rewards">
          {copy[lang].rewards} <ChevronRight size={16} />
        </a>
        <Load lang={lang} retry={() => void query.refetch()} />
      </div>
    );
  if (!amounts.length)
    return (
      <a className="card empty-task" href="#/rewards">
        {t.none}
        <ChevronRight size={16} />
      </a>
    );
  return (
    <div className="card rw-task">
      <div data-testid="pending-rewards" className="rw-task-link">
        <CircleDollarSign size={22} />
        <div>
          <span>{t.net}</span>
          {amounts.map((asset) => (
            <strong key={asset.address}>
              <NumberValue
                value={asset.pending}
                decimals={asset.decimals}
                symbol={asset.symbol}
                lang={lang}
              />
            </strong>
          ))}
        </div>
        <a href="#/rewards">{t.mintNow}</a>
      </div>
      {!!shares.length && (
        <a
          data-testid="pending-share"
          href={'#/partner?round=' + serviceRound}
          className="rw-share"
        >
          <span>
            {t.share} · {copy[lang].round(serviceRound)}
          </span>
          <div>
            <Values amounts={shares} />
          </div>
          <ChevronRight size={15} />
        </a>
      )}
    </div>
  );
}

function Types({ rows, lang, available }: { rows: Latest; lang: Lang; available: boolean }) {
  const t = rewardsCopy[lang];
  const selected = rows.filter((row) => row.rows && row.available === available);
  if (!selected.length) return null;
  return (
    <section>
      <h2 className="section-title">{available ? t.available : t.none}</h2>
      <div className="card rw-list">
        {selected.map(({ kind, round, amounts }) => {
          const Icon = icons[kind];
          return (
            <a
              key={kind}
              href={'#/rewards?type=' + kind + '&round=' + round}
              data-testid={'rewards-type-' + kind}
              className="rw-type"
            >
              <Icon size={19} />
              <div>
                <b>{t.kind[kind]}</b>
                <small>{copy[lang].round(round)}</small>
              </div>
              <div>
                {amounts.length ? <Values amounts={amounts} /> : available ? t.burnOnly : t.older}
              </div>
              <ChevronRight size={16} />
            </a>
          );
        })}
      </div>
    </section>
  );
}

function TypeList(ctx: FeatureProps) {
  const query = useLatest(ctx);
  const t = rewardsCopy[ctx.lang];
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  if (!query.data.length) return <p className="notice">{t.notStarted}</p>;
  const failed = query.data.filter((row) => !row.rows);
  return (
    <div className="rw-types">
      <Types rows={query.data} lang={ctx.lang} available />
      <Types rows={query.data} lang={ctx.lang} available={false} />
      {!!failed.length && (
        <section>
          <h2 className="section-title">{t.partial}</h2>
          {failed.map((row) => (
            <a key={row.kind} href={'#/rewards?type=' + row.kind} className="link">
              {t.kind[row.kind]} <ChevronRight size={16} />
            </a>
          ))}
          <Load lang={ctx.lang} retry={() => void query.refetch()} />
        </section>
      )}
    </div>
  );
}

export default function Rewards(ctx: FeatureProps) {
  const t = rewardsCopy[ctx.lang];
  const kind = kinds.find((k) => k === ctx.params.get('type'));
  if (!ctx.account || (!ctx.memberId && kind && kind !== 'other'))
    return (
      <button className="cta" onClick={ctx.pick}>
        {copy[ctx.lang].viewRoles}
      </button>
    );
  if (!kind) return <TypeList {...ctx} />;
  const max = latestRound(ctx.phase, kind);
  if (!max)
    return (
      <div className="rw-stack">
        <a className="link" href="#/rewards">
          {t.all}
        </a>
        <p className="notice">{t.notStarted}</p>
      </div>
    );
  const requested = positiveId(ctx.params.get('round'));
  const round = requested && requested <= max ? requested : max;
  return (
    <Round
      key={[kind, round, ctx.params.get('id')].join(':')}
      ctx={ctx}
      kind={kind}
      max={max}
      round={round}
    />
  );
}
