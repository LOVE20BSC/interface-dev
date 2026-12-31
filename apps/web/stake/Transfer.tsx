import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useBlockQuery, useHistorySnapshot } from '../useBlockQuery';
import { mergedPosition } from '../../../packages/protocol/stake';
import { MemberField } from '../chat/Members';
import { More } from '../chat/Alerts';
import { AddressCopy, Load } from '../ui/Shared';
import { copy } from './copy';
import { readPosition, records, scope } from './read';
import { Confirm, Fact, stakeNumbers, type FormProps, type Context } from './Shared';

export function Merge({ ctx, data, member, action }: FormProps) {
  const [id, setId] = useState<bigint>();
  const query = useBlockQuery(ctx, {
    queryKey: ['stake-target', String(ctx.phase), String(id)],
    queryFn: () => readPosition(ctx, id!),
    enabled: !!id,
  });
  const target = query.data;
  const after = target && mergedPosition(member, target);
  const t = copy[ctx.lang];
  const display = stakeNumbers(ctx.lang);
  const earliest = data.major + member.period + 1n;
  const reason =
    data.voted || data.submitted
      ? t.usedRights
      : data.phase < earliest
        ? t.tooEarly
        : target?.requested
          ? t.targetUnlocking
          : target?.shares && target.period < member.period
            ? t.shortPeriod
            : undefined;
  return (
    <>
      <section className="card stake-section">
        <h3>
          {t.sender} · {member.name} #{String(ctx.memberId)}
        </h3>
        <AddressCopy lang={ctx.lang} value={member.holder} />
        <Fact label={t.liquidityShares}>{display(member.shares)}</Fact>
        <Fact label={t.boostShares}>{display(member.boost, data.decimals)}</Fact>
        <Fact label={t.period}>
          {String(member.period)} {t.phases} · {t.unlocked}
        </Fact>
        <Fact label={t.major}>{String(data.major)}</Fact>
        <Fact label={t.mergeRound}>{String(earliest)}</Fact>
        <Fact label={t.voted}>{display(data.voted)}</Fact>
        <Fact label={t.submitted}>{data.submitted ? '#' + data.submitted : t.none}</Fact>
      </section>
      <section className="card stake-section">
        <div className="stake-row">
          <h3>{t.receiver}</h3>
          {id && (
            <button className="link" onClick={() => setId(undefined)}>
              {t.change}
            </button>
          )}
        </div>
        {!id ? (
          <MemberField
            ctx={ctx}
            selected={[member.id]}
            button={t.pickTarget}
            select={(value) => setId(value.id)}
          />
        ) : !target || !after ? (
          <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
        ) : (
          <>
            <strong>
              {target.name} #{String(target.id)}
            </strong>
            <Fact label={t.destination}>
              <AddressCopy value={target.holder} lang={ctx.lang} />
            </Fact>
            <Fact label={t.period}>
              {target.period ? String(target.period) + ' ' + t.phases : '—'} ·{' '}
              {target.requested ? t.waiting : t.unlocked}
            </Fact>
            {!target.requested && (!target.shares || target.period >= member.period) && (
              <>
                <h3>{t.after}</h3>
                <Fact label={t.period}>
                  {String(after.period)} {t.phases}
                </Fact>
                <Fact label={t.liquidityShares}>
                  {display(target.shares)} → {display(after.shares)}
                </Fact>
                <Fact label={t.boostShares}>
                  {display(target.boost, data.decimals)} → {display(after.boost, data.decimals)}
                </Fact>
                <Fact label={t.governance} id="target-power">
                  {display(after.power)}
                </Fact>
                <p>{t.mergeAll}</p>
              </>
            )}
          </>
        )}
        {reason && (
          <p className="stake-error" role="alert">
            {reason}
          </p>
        )}
        <Confirm
          action={action}
          label={t.merge}
          op={target && !reason ? { type: 'merge', target } : undefined}
        />
      </section>
    </>
  );
}

export function History({ ctx, data, community }: Context & { community: boolean }) {
  const t = copy[ctx.lang];
  const display = stakeNumbers(ctx.lang);
  const [boost, setBoost] = useState(true);
  const snapshot = useHistorySnapshot(ctx, 'stake-records:' + community + ':' + boost);
  const query = useInfiniteQuery({
    queryKey: [...scope(snapshot), 'history', community, boost],
    initialPageParam: 0n,
    queryFn: ({ pageParam }) => records(snapshot, community, boost, pageParam),
    getNextPageParam: (page) => page.next,
    staleTime: Infinity,
  });
  const rows = query.data?.pages.flatMap((page) => page.rows) ?? [];
  return (
    <>
      <small>
        {t.block} {String(snapshot.blockNumber)}
      </small>
      <div className="lang-switch">
        {[true, false].map((value) => (
          <button
            key={String(value)}
            aria-pressed={boost === value}
            onClick={() => setBoost(value)}
          >
            {value ? t.abandonBoost : t.abandonLiquidity}
          </button>
        ))}
      </div>
      {!query.data ? (
        <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
      ) : !rows.length ? (
        <div className="notice">{t.empty}</div>
      ) : (
        rows.map((row, i) => (
          <article className="card stake-section" data-testid="stake-record" key={i}>
            <div className="stake-row">
              <b>
                #{String(row.memberId)} · {t.round} {String(row.round)}
              </b>
              <small>
                {t.block} {String(row.blockNumber)}
              </small>
            </div>
            <Fact label={t.caller}>
              <AddressCopy lang={ctx.lang} value={row.caller} />
            </Fact>
            {row.boostSharesBurned !== undefined && (
              <Fact label={t.burned}>
                {display(row.boostSharesBurned, data.decimals, ctx.symbol)}
              </Fact>
            )}
            {row.liquidityShares !== undefined && (
              <Fact label={t.liquidityShares}>{display(row.liquidityShares)}</Fact>
            )}
            {row.lpToFeeLp !== undefined && (
              <Fact label={t.addedFee}>{display(row.lpToFeeLp, 18, 'LP')}</Fact>
            )}
          </article>
        ))
      )}
      {query.isFetchNextPageError ? (
        <Load lang={ctx.lang} retry={() => void query.fetchNextPage()} />
      ) : (
        query.hasNextPage && (
          <More
            label={t.more}
            load={() => {
              if (!query.isFetchingNextPage) void query.fetchNextPage();
            }}
          />
        )
      )}
    </>
  );
}
