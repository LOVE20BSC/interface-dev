import { hashKey, keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Inbox,
  MessageCircle,
  RefreshCcw,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { formatUnits } from 'viem';
import { copy } from './copy';
import {
  categories,
  readChats,
  readElection,
  readList,
  readMessages,
  readParticipation,
  samePhase,
  type Row,
  type Section,
  type Snapshot,
} from './read';
import './overview.css';

type Language = keyof typeof copy;
type Props = Snapshot & { lang: Language; section: Section };
type ProposalProps = { ctx: Props; row: Row; round: bigint; joinRound: bigint };

function identityScope(ctx: Props) {
  return ['overview', ctx.client.uid, ctx.addresses, ctx.token, String(ctx.memberId), ctx.section];
}

function scope(ctx: Props) {
  return [...identityScope(ctx), String(ctx.blockNumber)];
}

function Notice({
  lang,
  retry,
  children,
}: {
  lang: Language;
  retry?: () => void;
  children?: ReactNode;
}) {
  const t = copy[lang];
  return (
    <div className="ov-notice" role={retry ? 'alert' : 'status'}>
      {retry ? (
        <>
          {t.failed}
          <button type="button" onClick={retry}>
            <RefreshCcw size={15} />
            {t.retry}
          </button>
        </>
      ) : children ? (
        <>
          <Inbox size={20} />
          {children}
        </>
      ) : (
        t.loading
      )}
    </div>
  );
}

function Info({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ov-info">
      <span>{label}</span>
      <strong>{children}</strong>
    </div>
  );
}

function Participation({ ctx, row, joinRound }: ProposalProps) {
  const t = copy[ctx.lang];
  const query = useQuery({
    queryKey: [...scope(ctx), 'join', String(row.head.id), String(joinRound)],
    queryFn: () => readParticipation(ctx, row, joinRound),
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
  if (query.isError) return <Notice lang={ctx.lang} retry={() => void query.refetch()} />;
  if (!query.data) return <Notice lang={ctx.lang} />;
  const { symbol, decimals, total, group, fields } = query.data;
  return (
    <div className="ov-facts">
      <Info label={t.participation}>
        {formatUnits(total, decimals)} {symbol}
      </Info>
      {group && (
        <>
          <Info label={t.group}>#{String(group.groupId)}</Info>
          <Info label={t.joinedAt}>{t.round(group.joinedRound)}</Info>
          {group.providerAmount > 0n && (
            <>
              <Info label={t.provider}>#{String(group.providerId)}</Info>
              <Info label={t.funded}>
                {formatUnits(group.providerAmount, decimals)} {symbol}
              </Info>
            </>
          )}
        </>
      )}
      {fields?.[0].map((label, i) => (
        <Info key={label} label={label}>
          {fields[1][i]}
        </Info>
      ))}
    </div>
  );
}

function Election({ ctx, row, round }: ProposalProps) {
  const t = copy[ctx.lang];
  const query = useQuery({
    queryKey: [...scope(ctx), 'election', String(row.head.id), String(round)],
    queryFn: () => readElection(ctx, row, round),
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
  if (query.isError) return <Notice lang={ctx.lang} retry={() => void query.refetch()} />;
  if (!query.data) return <Notice lang={ctx.lang} />;
  const { status, id, name, votes, choices } = query.data;
  return (
    <div className="ov-facts">
      <Info label={t.verifier}>{t.election[status]}</Info>
      {id > 0n && (
        <Info label={status === 1 ? t.leading : t.elected}>
          {name} #{String(id)}
          <small>{t.votes(formatUnits(votes, 18))}</small>
        </Info>
      )}
      {row.myVotes !== undefined && row.myVotes > 0n && (
        <Info label={t.choice}>
          {choices.length
            ? choices.map((choice) => (
                <span className="ov-choice" key={String(choice.id)}>
                  {choice.name} #{String(choice.id)} · {t.votes(formatUnits(choice.votes, 18))}
                </span>
              ))
            : t.noneSelected}
        </Info>
      )}
    </div>
  );
}

function ProposalRow(
  props: ProposalProps & { totalVotes: bigint; open: boolean; toggle: () => void },
) {
  const { ctx, row, totalVotes, open, toggle } = props;
  const t = copy[ctx.lang];
  const direct = row.kind === 'group' || row.kind === 'lp';
  const { title, details, executor } = row.body;
  const share = totalVotes ? (10000n * row.votes) / totalVotes : undefined;
  return (
    <article className="ov-item">
      <button type="button" className="ov-row" aria-expanded={open} onClick={toggle}>
        <span className="ov-primary">
          <strong>{title}</strong>
          <small>#{String(row.head.id)}</small>
        </span>
        <span className="ov-meta">
          <span>{t.votes(formatUnits(row.votes, 18))}</span>
          {ctx.section === 'governance' ? (
            row.myVotes !== undefined && (
              <span className={row.myVotes > 0n ? 'ov-positive' : ''}>
                {row.myVotes ? t.myVotes + ' ' + formatUnits(row.myVotes, 18) : t.unvoted}
              </span>
            )
          ) : row.kind === 'service' ? (
            <span>{t.service}</span>
          ) : (
            direct &&
            row.joined !== undefined && (
              <span className={row.joined ? 'ov-positive' : ''}>
                {row.joined ? t.joined : t.unjoined}
              </span>
            )
          )}
        </span>
        <ChevronDown aria-hidden="true" className="ov-chevron" size={17} />
      </button>
      {open && (
        <div className="ov-detail">
          <p className="ov-prose">{details || t.noDetails}</p>
          <div className="ov-facts">
            <Info label={t.author}>#{String(row.head.author)}</Info>
            {row.submitter !== undefined && (
              <Info label={t.submitter}>#{String(row.submitter)}</Info>
            )}
            <Info label={t.share}>
              {share === undefined
                ? t.noVotes
                : share === 0n && row.votes
                  ? '<0.01%'
                  : formatUnits(share, 2) + '%'}
            </Info>
            {ctx.section !== 'governance' && row.myVotes !== undefined && (
              <Info label={t.myVotes}>{t.votes(formatUnits(row.myVotes, 18))}</Info>
            )}
            {ctx.section === 'governance' && direct && row.joined !== undefined && (
              <Info label={t.joining(props.joinRound)}>{row.joined ? t.joined : t.unjoined}</Info>
            )}
            {row.kind === 'other' && <Info label={t.executor}>{executor}</Info>}
          </div>
          {row.kind === 'service' && ctx.section === 'governance' && <p>{t.service}</p>}
          {row.kind === 'group' && <Election {...props} />}
          {direct && row.joined && <Participation {...props} />}
        </div>
      )}
    </article>
  );
}

function Pager({
  ctx,
  older,
  offset,
  size,
  count,
  setOffset,
}: {
  ctx: Props;
  older?: boolean;
  offset: bigint;
  size: bigint;
  count: bigint;
  setOffset: (page: bigint) => void;
}) {
  if (count <= size) return null;
  const t = copy[ctx.lang];
  return (
    <div className="ov-pager">
      <button type="button" disabled={!offset} onClick={() => setOffset(offset - size)}>
        <ChevronLeft size={16} />
        {older ? t.newer : t.previous}
      </button>
      <button
        type="button"
        disabled={offset + size >= count}
        onClick={() => setOffset(offset + size)}
      >
        {older ? t.older : t.next}
        <ChevronRight size={16} />
      </button>
    </div>
  );
}

function Messages({ ctx, groupId }: { ctx: Props; groupId: bigint }) {
  const [offset, setOffset] = useState(0n);
  const t = copy[ctx.lang];
  const query = useQuery({
    queryKey: [...scope(ctx), 'messages', String(groupId), String(offset)],
    queryFn: () => readMessages(ctx, groupId, offset),
    staleTime: Infinity,
  });
  if (query.isError) return <Notice lang={ctx.lang} retry={() => void query.refetch()} />;
  if (!query.data) return <Notice lang={ctx.lang} />;
  const { items, count } = query.data;
  if (!count) return <Notice lang={ctx.lang}>{t.noMessages}</Notice>;
  return (
    <>
      {items.map((message) => (
        <div className="ov-message" key={String(message.messageId)}>
          <div className="ov-author">
            <strong>
              {message.sender} #{String(message.senderId)}{' '}
              {message.senderId === ctx.memberId && <span className="ov-positive">{t.me}</span>}
            </strong>
            <time>
              {new Date(Number(message.timestamp) * 1000).toLocaleString(ctx.lang, {
                dateStyle: 'short',
                timeStyle: 'short',
              })}
            </time>
          </div>
          <p className="ov-prose">{message.content}</p>
        </div>
      ))}
      <Pager ctx={ctx} offset={offset} setOffset={setOffset} size={20n} count={count} older />
    </>
  );
}

function Chats({ ctx }: { ctx: Props }) {
  const [offset, setOffset] = useState(0n);
  const [open, setOpen] = useState<bigint>();
  const t = copy[ctx.lang];
  const query = useQuery({
    queryKey: [...scope(ctx), 'chats', String(offset)],
    queryFn: () => readChats(ctx, offset),
    staleTime: Infinity,
  });
  if (query.isError) return <Notice lang={ctx.lang} retry={() => void query.refetch()} />;
  if (!query.data) return <Notice lang={ctx.lang} />;
  const { items, count } = query.data;
  if (!count) return <Notice lang={ctx.lang}>{t.empty.chats}</Notice>;
  return (
    <>
      <div className="ov-list">
        {items.map((chat) => (
          <article className="ov-item" key={String(chat.groupId)}>
            <button
              type="button"
              className="ov-row"
              aria-expanded={open === chat.groupId}
              onClick={() => setOpen(open === chat.groupId ? undefined : chat.groupId)}
            >
              <span className="ov-primary">
                <MessageCircle size={17} />
                <strong>{chat.name}</strong>
                <small>#{String(chat.groupId)}</small>
              </span>
              <span className="ov-meta">{chat.postingAllowed ? t.openChat : t.closedChat}</span>
              <ChevronDown aria-hidden="true" className="ov-chevron" size={17} />
            </button>
            {open === chat.groupId && (
              <div className="ov-detail">
                <Messages ctx={ctx} groupId={chat.groupId} />
              </div>
            )}
          </article>
        ))}
      </div>
      <Pager ctx={ctx} count={count} offset={offset} setOffset={setOffset} size={12n} />
    </>
  );
}

function Proposals({ ctx, section }: { ctx: Props; section: Exclude<Section, 'chats'> }) {
  const t = copy[ctx.lang];
  const query = useQuery({
    queryKey: scope(ctx),
    queryFn: () => readList(ctx, section),
    placeholderData: (previous) => (previous && samePhase(previous, ctx) ? previous : undefined),
    staleTime: Infinity,
  });
  if (query.isError) return <Notice lang={ctx.lang} retry={() => void query.refetch()} />;
  if (!query.data) return <Notice lang={ctx.lang} />;
  const { rows, round, joinRound, totalVotes, blockNumber, remaining } = query.data;
  if (!round) return <Notice lang={ctx.lang}>{t.notStarted}</Notice>;
  if (section === 'joined' && !ctx.memberId)
    return <Notice lang={ctx.lang}>{t.selectMember}</Notice>;
  return (
    <>
      {section !== 'joined' && (
        <div className="ov-round">
          <strong data-testid="overview-round">
            {section === 'actions' ? t.joining(round) : t.voting(round)}
          </strong>
          <span>
            {t.remaining}{' '}
            <strong data-testid="overview-remaining">
              {remaining?.toLocaleString(ctx.lang) ?? '—'}
            </strong>
          </span>
        </div>
      )}
      {!rows.length || totalVotes === undefined ? (
        <Notice lang={ctx.lang}>{t.empty[section]}</Notice>
      ) : (
        <ProposalList
          key={String(round)}
          ctx={{ ...ctx, blockNumber, remaining }}
          rows={rows}
          round={round}
          joinRound={joinRound}
          totalVotes={totalVotes}
        />
      )}
    </>
  );
}

function ProposalList({
  ctx,
  rows,
  round,
  joinRound,
  totalVotes,
}: Omit<ProposalProps, 'row'> & { rows: Row[]; totalVotes: bigint }) {
  const t = copy[ctx.lang];
  const [expanded, setExpanded] = useState<bigint>();
  return categories.map((kind) => {
    const items = rows.filter((row) => row.kind === kind);
    if (!items.length) return null;
    return (
      <section key={kind} className="ov-category">
        <h3>
          {t.kind[kind]} <span>{items.length}</span>
        </h3>
        <div className="ov-list">
          {items.map((row) => (
            <ProposalRow
              key={String(row.head.id)}
              ctx={ctx}
              row={row}
              open={expanded === row.head.id}
              toggle={() => setExpanded(expanded === row.head.id ? undefined : row.head.id)}
              round={round}
              joinRound={joinRound}
              totalVotes={totalVotes}
            />
          ))}
        </div>
      </section>
    );
  });
}

export default function Overview(ctx: Props) {
  return (
    <div className="ov-root" key={hashKey(identityScope(ctx))}>
      {ctx.section === 'chats' ? (
        <Chats ctx={ctx} />
      ) : (
        <Proposals ctx={ctx} section={ctx.section} />
      )}
    </div>
  );
}
