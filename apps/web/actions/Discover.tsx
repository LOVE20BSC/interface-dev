import { useState } from 'react';
import { ChevronRight, CircleHelp, MessageCircle } from 'lucide-react';
import type { Address } from 'viem';
import { annualRate, proposalBudget } from '../../../packages/protocol/action';
import { exactNumber } from '../../../packages/protocol/numbers';
import type { FeatureProps } from '../feature';
import { categories, pages, readList, type Row } from '../overview/read';
import { Load } from '../ui/Shared';
import { useAlerts } from '../chat/Alerts';
import { actionReader, pairInfo, roundStats } from './read';
import { copy } from './copy';
import { Fact, Round, useSnapshot } from './shared';

export async function readChatIds(ctx: FeatureProps, id: bigint) {
  const read = actionReader(ctx);
  const key = [ctx.token, id];
  return Promise.all(
    (['GroupActionMainManager', 'GroupActionGovManager'] as const).map((manager) =>
      ctx.addresses[manager] ? read<bigint>(manager, 'groupIdByActionId', key) : 0n,
    ),
  );
}

async function effectiveValue(ctx: FeatureProps, row: Row, round: bigint) {
  const read = actionReader(ctx);
  const id = row.head.id;
  const key = [ctx.token, round, id];
  const lp = row.kind === 'lp';
  if (!lp) {
    const address = await read<string>('GroupJoin', 'joinTokenAddress', [ctx.token, id]);
    if (address.toLowerCase() !== ctx.token.toLowerCase()) return;
    const groups = await pages<bigint>((offset) =>
      read('GroupActionExecutor', 'verificationGroupIdsByActionId', [...key, offset, 64n, false]),
    );
    const amounts = await Promise.all(
      groups.map((group) => read<bigint>('GroupJoin', 'joinedAmountByGroupId', [...key, group])),
    );
    return amounts.reduce((sum, n) => sum + n, 0n);
  }
  const [pair, total, deduction] = await Promise.all([
    read<Address>('LpExecutor', 'joinTokenAddress', [ctx.token, id]),
    read<bigint>('LpExecutor', 'joinedAmountByActionId', key),
    read<bigint>('LpExecutor', 'deductionByRound', key),
  ]);
  if (!total) return 0n;
  const { supply, reserve } = await pairInfo(ctx, pair);
  return reserve && supply ? (2n * reserve * (total - deduction)) / supply : undefined;
}

async function discover(ctx: FeatureProps) {
  const [list, stats, blocks, targetSeconds] = await Promise.all([
    readList(ctx, 'actions'),
    roundStats(ctx, ctx.phase - 1n),
    actionReader(ctx)<bigint>('Phase', 'currentPhaseBlocks'),
    actionReader(ctx)<bigint>('Phase', 'TARGET_SECONDS'),
  ]);
  const items = await Promise.all(
    list.rows.map(async (row) => {
      const direct = row.kind === 'lp' || row.kind === 'group';
      const [chats, value] = await Promise.all([
        direct ? readChatIds(ctx, row.head.id) : ([] as bigint[]),
        direct ? effectiveValue(ctx, row, list.round).catch(() => undefined) : undefined,
      ]);
      const budget = proposalBudget(stats.pool, row.votes, stats.totalVotes, stats.threshold);
      return { row, chats, budget, value };
    }),
  );
  return { items, stats, blocks, targetSeconds };
}

export function Discover({ ctx }: { ctx: FeatureProps }) {
  const t = copy[ctx.lang];
  const [opened, setOpened] = useState<string>();
  const alerts = useAlerts(ctx);
  const query = useSnapshot(ctx, ['discover'], () => discover(ctx));
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const { items, stats, blocks, targetSeconds } = query.data;
  const seconds = ctx.secondsPerBlock
    ? ctx.secondsPerBlock * Number(blocks)
    : Number(targetSeconds);
  const units = (amount: bigint) => exactNumber(amount) + ' ' + ctx.symbol;
  return (
    <>
      <Round ctx={ctx} />
      {!items.length && <p className="notice">{t.empty.actions}</p>}
      {categories.map((kind) => {
        const group = items
          .filter((item) => item.row.kind === kind)
          .sort((a, b) => Number(!!b.row.joined) - Number(!!a.row.joined));
        if (!group.length) return null;
        const showRate = kind === 'group' || kind === 'lp';
        return (
          <section key={kind}>
            <div className="act-row act-heading">
              <h2>{t.kind[kind]}</h2>
              {showRate && (
                <button
                  aria-expanded={opened === kind}
                  onClick={() => setOpened(opened === kind ? undefined : kind)}
                >
                  {t.reference} <CircleHelp size={16} />
                </button>
              )}
            </div>
            {opened === kind && (
              <div className="card act-stack">
                <p>{kind === 'lp' ? t.lpRate : t.groupRate}</p>
                <small>{t.formula}</small>
                <div>
                  <Fact label={t.totalVotes}>{exactNumber(stats.totalVotes)}</Fact>
                  <Fact label={t.eligibility}>{exactNumber(stats.threshold)}</Fact>
                  <Fact label={t.totalPool}>{units(stats.pool)}</Fact>
                  <Fact label={ctx.secondsPerBlock ? t.duration : t.targetDuration}>
                    {seconds ? Number(seconds.toFixed(2)) + ' ' + t.seconds : '—'}
                  </Fact>
                </div>
                {group.map(({ row, value, budget }) => (
                  <div key={String(row.head.id)} className="act-inset">
                    <strong>
                      {row.body.title} #{String(row.head.id)}
                    </strong>
                    <Fact label={t.votesReceived}>{exactNumber(row.votes)}</Fact>
                    <Fact label={t.budget}>{units(budget)}</Fact>
                    <Fact label={t.participating}>{value === undefined ? '—' : units(value)}</Fact>
                  </div>
                ))}
              </div>
            )}
            <div className="act-list card">
              {group.map(({ row, budget, value, chats }) => {
                const unread = alerts.rooms.reduce(
                  (sum, room) => sum + (chats.includes(room.id) ? room.unread.count : 0n),
                  0n,
                );
                const href = '#/actions?id=' + row.head.id;
                const caption = showRate
                  ? annualRate(budget, value, seconds)
                  : kind === 'service'
                    ? t.service
                    : row.body.executorMode
                      ? t.external
                      : t.direct;
                return (
                  <article className="act-list-item" key={String(row.head.id)}>
                    <button
                      className="act-discover"
                      data-testid={'action-row-' + row.head.id}
                      onClick={() => (location.hash = href)}
                    >
                      <span>
                        <strong>{row.body.title}</strong>
                        <small>
                          #{String(row.head.id)}
                          {row.joined && <span className="act-good"> · {t.joined}</span>}
                        </small>
                      </span>
                      <span className="act-rate">{caption}</span>
                      <ChevronRight size={16} />
                    </button>
                    {chats.some(Boolean) && (
                      <a
                        className="act-chat-icon"
                        aria-label={t.chats + ' · ' + row.body.title}
                        href={href + '&tab=chats'}
                      >
                        <MessageCircle size={18} />
                        {!!unread && <strong>{unread > 99n ? '99+' : String(unread)}</strong>}
                      </a>
                    )}
                  </article>
                );
              })}
            </div>
          </section>
        );
      })}
    </>
  );
}
