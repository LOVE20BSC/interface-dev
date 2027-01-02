import { lazy, useState } from 'react';
import { ChevronRight, MessageCircle } from 'lucide-react';
import { useAlerts } from '../chat/Alerts';
import { positiveId } from '../../../packages/protocol/action';
import { sharePercent } from '../../../packages/protocol/numbers';
import type { FeatureProps } from '../feature';
import { NumberValue, PercentValue, VoteValue } from '../ui/NumberValue';
import { AddressCopy, Load } from '../ui/Shared';
import { reader } from '../overview/read';
import {
  groupParticipation,
  readAction,
  readProposal,
  serviceInfo,
  type Action,
  type ProposalData,
} from './read';
import { copy } from './copy';
import { Amount, Fact, Round, useSnapshot } from './shared';
import Participation from './Participation';
import { Discover, readChatIds } from './Discover';
import './actions.css';

const History = lazy(() => import('./History'));
const GroupMembers = lazy(() =>
  import('./History').then((module) => ({ default: module.GroupMembers })),
);
const ActionChats = lazy(() =>
  import('../chat/Chats').then((module) => ({ default: module.ActionChats })),
);

type DetailProps = { ctx: FeatureProps; data: ProposalData; action?: Action };

function Rules({ ctx, data, action }: DetailProps) {
  const t = copy[ctx.lang];
  const { row, stats, budget } = data;
  const service = useSnapshot(
    ctx,
    ['service', row.head.id],
    () => serviceInfo(ctx, row.head.id),
    row.kind === 'service',
  );
  return (
    <section className="card act-stack">
      <p className="act-prose">{row.body.details || t.noDetails}</p>
      {row.kind === 'service' &&
        (service.data ? (
          <div className="act-inset">
            <Fact label={t.target}>
              {service.data.symbol}
              <AddressCopy lang={ctx.lang} value={service.data.token} />
            </Fact>
            <Fact label={t.verifierRatio}>
              <PercentValue ratio={service.data.verifier} lang={ctx.lang} />
            </Fact>
            <Fact label={t.multiplier}>
              <NumberValue value={service.data.multiplier} lang={ctx.lang} />×
            </Fact>
            {service.data.layers.map((n, i) => (
              <Fact key={i} label={t.layer(i + 1)}>
                <PercentValue ratio={n} lang={ctx.lang} />
              </Fact>
            ))}
            <a className="act-nav" href={'#/rewards?type=service&id=' + row.head.id}>
              {t.rewards}
              <ChevronRight size={17} />
            </a>
          </div>
        ) : (
          <Load
            lang={ctx.lang}
            retry={service.isError ? () => void service.refetch() : undefined}
          />
        ))}
      {action && (
        <div>
          <Fact label={t.token}>
            {action.symbol} <AddressCopy lang={ctx.lang} value={action.address} />
          </Fact>
          {action.lp ? (
            <a className="act-nav" href={'#/pools?pair=' + action.address}>
              {t.pool}
              <ChevronRight size={17} />
            </a>
          ) : (
            <>
              <Fact label={t.minimum}>
                <Amount value={action.minimum} asset={action} lang={ctx.lang} />
              </Fact>
              <Fact label={t.maximum}>
                <Amount value={action.maximum} asset={action} lang={ctx.lang} />
              </Fact>
              {!!action.schema[0].length && (
                <details>
                  <summary>{t.public}</summary>
                  {action.schema[0].map((key, i) => (
                    <div key={key}>
                      <strong>{key}</strong>
                      <p>{action.schema[1][i]}</p>
                    </div>
                  ))}
                </details>
              )}
            </>
          )}
        </div>
      )}
      <div>
        <Fact label={t.author}>#{String(row.head.author)}</Fact>
        <Fact label={t.totalVotes}>
          <NumberValue value={stats.totalVotes} decimals={18} lang={ctx.lang} />
        </Fact>
        <Fact label={t.share}>{sharePercent(row.votes, stats.totalVotes)}</Fact>
        <Fact label={t.budget}>
          <NumberValue value={budget} decimals={18} lang={ctx.lang} symbol={ctx.symbol} />
        </Fact>
        {row.myVotes !== undefined && (
          <Fact label={t.myVotes}>
            <VoteValue value={row.myVotes} lang={ctx.lang} />
          </Fact>
        )}
        <Fact label={t.executor}>
          <AddressCopy lang={ctx.lang} value={row.body.executor} />
        </Fact>
      </div>
    </section>
  );
}

function Chats({ ctx, action }: { ctx: FeatureProps; action: Action }) {
  const t = copy[ctx.lang];
  const group = action.group;
  const query = useSnapshot(
    ctx,
    ['group-chat', action.id, action.position.groupId],
    () => reader(ctx)<{ activated: boolean }>('GroupChat', 'chatInfo', [action.position.groupId]),
    !!group,
  );
  return (
    <>
      <ActionChats ctx={ctx} action={action.id} />
      {group && query.data?.activated && (
        <a className="card act-nav" href={'#/chats?id=' + group.groupId}>
          <MessageCircle size={18} />
          <span>
            {t.groupChat}
            <small>
              {group.name} #{String(group.groupId)}
            </small>
          </span>
          <ChevronRight size={17} />
        </a>
      )}
    </>
  );
}

function Groups({ action, ctx }: { action: Action; ctx: FeatureProps }) {
  const t = copy[ctx.lang];
  const group = action.position.groupId;
  const query = '?id=' + action.id;
  return (
    <section className="card">
      <a className="act-nav" href={'#/groups' + query}>
        {action.ownActive ? t.manage : t.activate}
        <ChevronRight size={17} />
      </a>
      <a className="act-nav" href={'#/provider' + query + (group ? '&group=' + group : '')}>
        {t.grants}
        <ChevronRight size={17} />
      </a>
      {!action.sharedJoin && (
        <>
          <a className="act-nav" href={'#/rewards?type=service&id=' + action.id}>
            {t.rewards}
            <ChevronRight size={17} />
          </a>
          <a className="act-nav" href={'#/verify' + query}>
            {t.verify}
            <ChevronRight size={17} />
          </a>
        </>
      )}
    </section>
  );
}

function Detail({ ctx, id }: { ctx: FeatureProps; id: bigint }) {
  const t = copy[ctx.lang];
  const round = ctx.phase - 1n;
  const [tab, setTab] = useState(ctx.params.get('tab'));
  const alerts = useAlerts(ctx);
  const chats = useSnapshot(ctx, ['chat-ids', id], () => readChatIds(ctx, id));
  const unread = alerts.rooms.reduce(
    (sum, room) => sum + (chats.data?.includes(room.id) ? room.unread.count : 0n),
    0n,
  );
  const query = useSnapshot(ctx, ['detail', id], async () => {
    const data = await readProposal(ctx, id, round);
    const { kind, body } = data.row;
    if (kind === 'other' && body.executorMode === 1) {
      // An extension failing its own view must not hide proposal/vote history.
      try {
        if (await groupParticipation(ctx, id, body.executor)) {
          const action = await readAction(ctx, id, false, round, body.executor);
          return { data, action };
        }
      } catch {
        return { data, action: undefined, unavailable: true };
      }
    }
    const action =
      kind === 'group' || kind === 'lp'
        ? await readAction(ctx, id, kind === 'lp', round, body.executor)
        : undefined;
    return { data, action };
  });
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const { data, action } = query.data;
  const { row, stats } = data;
  const tabs = [
    ['rules', row.kind === 'service' ? t.serviceRules : t.rules],
    ['history', t.history],
  ];
  if (action) tabs.push(['chats', t.chats + (unread ? ' · ' + unread : '')]);
  if (action && !action.lp) tabs.push(['groups', t.groups]);
  const current = tabs.some(([name]) => name === tab)
    ? tab
    : !action && row.kind === 'other'
      ? 'history'
      : 'rules';
  return (
    <article className="act-stack">
      <Round ctx={ctx} />
      <section className="card act-stack">
        <h2>
          {row.body.title} <span className="act-id">#{String(id)}</span>
        </h2>
        <div className="act-votes">
          <span>
            <VoteValue value={row.votes} lang={ctx.lang} />
          </span>
          <span>
            {t.eligibility} <NumberValue value={stats.threshold} lang={ctx.lang} />
          </span>
          {(!row.votes || row.votes < stats.threshold) && (
            <span className="act-warning">{t.noReward}</span>
          )}
        </div>
        {row.kind === 'service' && <p>{t.serviceIntro}</p>}
        {query.data.unavailable && <Load lang={ctx.lang} retry={() => void query.refetch()} />}
        {action?.sharedJoin && <p className="act-id">{t.sharedJoin}</p>}
        {action &&
          (data.created > round ? <p>{t.started}</p> : <Participation ctx={ctx} action={action} />)}
      </section>
      <nav className="act-tabs">
        {tabs.map(([name, label]) => (
          <button
            key={name}
            aria-pressed={current === name}
            data-testid={'action-tab-' + name}
            onClick={() => setTab(name)}
          >
            {label}
          </button>
        ))}
      </nav>
      {current === 'rules' && <Rules ctx={ctx} data={data} action={action} />}
      {current === 'history' && <History ctx={ctx} data={data} action={action} />}
      {current === 'chats' && action && <Chats ctx={ctx} action={action} />}
      {current === 'groups' && action && <Groups ctx={ctx} action={action} />}
    </article>
  );
}

export default function Actions(ctx: FeatureProps) {
  const t = copy[ctx.lang];
  const id = positiveId(ctx.params.get('id'));
  const members = ctx.params.get('tab') === 'members';
  const group = members && positiveId(ctx.params.get('group'));
  const scope = [
    ctx.client.uid,
    ctx.token,
    ctx.memberId,
    ctx.account,
    ctx.params.toString(),
    ctx.phase,
  ].join(':');
  if (ctx.phase < 2n) return <p className="notice">{t.notStarted}</p>;
  if (members && (!id || !group)) return <p className="notice">{t.invalidScope}</p>;
  if (!id && ctx.params.has('id')) return <p className="notice">{t.invalidId}</p>;
  return (
    <div className="act-root act-stack" key={scope}>
      {!id ? (
        <Discover ctx={ctx} />
      ) : group ? (
        <GroupMembers ctx={ctx} id={id} group={group} />
      ) : (
        <Detail ctx={ctx} id={id} />
      )}
    </div>
  );
}
