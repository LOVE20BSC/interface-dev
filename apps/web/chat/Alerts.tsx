import { useQueries } from '@tanstack/react-query';
import { AtSign, ChevronRight, MessageCircle } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { positiveId } from '../../../packages/protocol/action';
import { unreadMessages, type Message } from '../../../packages/protocol/chat';
import type { FeatureProps } from '../feature';
import { save, saved } from '../preferences';
import { Load } from '../ui/Shared';
import {
  chatOptions,
  reader,
  roomFor,
  scope,
  useChatQuery,
  type Room,
  type ChatInfo,
  type Page,
} from './read';
import { copy } from './copy';
import './chat.css';

const keyChanged = 'love20-chat-changed';
function subscribe(listener: () => void) {
  window.addEventListener(keyChanged, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(keyChanged, listener);
    window.removeEventListener('storage', listener);
  };
}
function store(key: string, value: string) {
  save(key, value);
  window.dispatchEvent(new Event(keyChanged));
}
export function useFollowing(ctx: FeatureProps) {
  const key = scope(ctx) + ':following';
  const value = useSyncExternalStore(subscribe, () => saved(key));
  const ids = [
    ...new Set(
      (value ?? '')
        .split(',')
        .map(positiveId)
        .filter((id): id is bigint => !!id),
    ),
  ];
  return {
    ids,
    toggle: (id: bigint) => {
      if (!ctx.account) return ctx.pick();
      store(key, (ids.includes(id) ? ids.filter((room) => room !== id) : [id, ...ids]).join(','));
    },
  };
}

function positionKey(ctx: FeatureProps, id: bigint) {
  return scope(ctx) + ':last:' + id;
}
function readPosition(ctx: FeatureProps, id: bigint) {
  return positiveId(saved(positionKey(ctx, id))) ?? 0n;
}
export function markRead(ctx: FeatureProps, id: bigint, message: bigint, count: bigint) {
  if (!ctx.account) return;
  const previous = readPosition(ctx, id);
  if (message > previous || previous > count) store(positionKey(ctx, id), String(message));
}

async function readPreview(ctx: FeatureProps, id: bigint) {
  const read = reader(ctx);
  const [info, [last, count], personal, [everyone]] = await Promise.all([
    read<ChatInfo>('GroupChat', 'chatInfo', [id]),
    read<Page<Message>>('GroupChat', 'messages', [id, 0n, 1n, true]),
    ctx.memberId
      ? read<Page<Message>>('GroupChat', 'messagesByMentionedSenderId', [
          id,
          ctx.memberId,
          0n,
          1n,
          true,
        ])
      : undefined,
    read<Page<Message>>('GroupChat', 'mentionAllMessages', [id, 0n, 1n, true]),
  ]);
  return {
    room: await roomFor(ctx, id, info),
    last: last[0],
    count,
    personal: personal?.[0][0],
    everyone: everyone[0],
  };
}

export function useAlerts(ctx: FeatureProps) {
  const { ids } = useFollowing(ctx);
  useSyncExternalStore(subscribe, () => ids.map((id) => readPosition(ctx, id)).join(','));
  const queries = useQueries({
    queries: ids.map((id) => chatOptions(ctx, ['alerts', String(id)], () => readPreview(ctx, id))),
  });
  const rooms = queries.flatMap(({ data }) => {
    if (!data?.room.activated || data.room.foreign) return [];
    const { room, last, count, personal, everyone } = data;
    return [
      {
        ...room,
        last,
        unread: unreadMessages(readPosition(ctx, room.id), count, personal, everyone),
      },
    ];
  });
  return {
    rooms,
    queries,
    pending: queries.some((q) => q.isPending),
    error: queries.some((q) => q.isError),
  };
}
type Preview = ReturnType<typeof useAlerts>['rooms'][number];

export function ChatBadge(ctx: FeatureProps) {
  const { rooms } = useAlerts(ctx);
  const t = copy[ctx.lang];
  const personal = rooms.some((room) => room.unread.personal);
  const all = rooms.some((room) => room.unread.all);
  const count = rooms.reduce((sum, room) => sum + room.unread.count, 0n);
  if (!count) return null;
  return (
    <span
      data-testid="chat-badge"
      className="chat-badge"
      aria-label={[personal && t.personal, all && t.everyone, t.unread + ' ' + count]
        .filter(Boolean)
        .join(' · ')}
    >
      {personal ? t.personal : all ? t.everyone : count > 99n ? '99+' : String(count)}
    </span>
  );
}

export function More({ label, load }: { label: string; load: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) load();
      },
      { rootMargin: '120px' },
    );
    if (ref.current) observer.observe(ref.current);
    return () => observer.disconnect();
  }, [load]);
  return (
    <button className="link chat-more" ref={ref} onClick={load}>
      {label}
    </button>
  );
}

export function RoomTitle({ room }: { room: Room }) {
  return (
    <strong>
      {room.title}
      {room.id > 0n && ' #' + room.id}
    </strong>
  );
}
export function RoomLink({
  ctx,
  room,
  mention = false,
  onClick,
}: {
  ctx: FeatureProps;
  room: Room & Partial<Preview>;
  mention?: boolean;
  onClick?: () => void;
}) {
  const t = copy[ctx.lang];
  const unread = room.unread;
  const preview = useChatQuery(
    ctx,
    ['preview', String(room.id)],
    () => reader(ctx)<Page<Message>>('GroupChat', 'messages', [room.id, 0n, 1n, true]),
    room.activated && !unread,
  );
  const message = mention ? unread?.latest : (room.last ?? preview.data?.[0][0]);
  const title =
    message?.content ??
    (!room.activated
      ? room.manager
        ? t.pendingId
        : t.unavailable
      : preview.isError
        ? t.unreadable
        : unread || preview.data
          ? t.noMessage
          : '…');
  const Icon = mention ? AtSign : MessageCircle;
  return (
    <button
      type="button"
      data-testid={'chat-room-' + (room.id || room.manager + '-' + (room.action ?? 0n))}
      className="chat-row"
      onClick={
        onClick ??
        (() => {
          location.hash =
            '/chats?id=' + room.id + (mention && message ? '&message=' + message.messageId : '');
        })
      }
    >
      <span className="chat-icon">
        <Icon size={19} />
      </span>
      <span className="chat-summary">
        <RoomTitle room={room} />
        <small>
          {room.action && t.proposal + ' #' + room.action + ' · '}
          {unread?.personal && <b>{t.personal} </b>}
          {unread?.all && <b>{t.everyone} </b>}
          {mention && message ? '#' + message.messageId + ' · ' : ''}
          {title}
        </small>
      </span>
      {!room.activated ? (
        <span className="link">{t.activate}</span>
      ) : unread?.count ? (
        <span className="chat-unread">{String(unread.count)}</span>
      ) : (
        <ChevronRight size={16} />
      )}
    </button>
  );
}

const positions = new Map<string, { size: number; scroll: number }>();
export function Followed({
  ctx,
  view,
  full = false,
}: {
  ctx: FeatureProps;
  view: 'following' | 'mentions';
  full?: boolean;
}) {
  const t = copy[ctx.lang];
  const { rooms, queries, pending, error } = useAlerts(ctx);
  const mentions = view === 'mentions';
  const rows = mentions
    ? rooms
        .filter((room) => room.unread.latest)
        .sort((a, b) => Number(b.unread.latest!.blockNumber - a.unread.latest!.blockNumber))
    : rooms;
  const key = scope(ctx) + ':' + view;
  const [size, setSize] = useState(() => (full ? (positions.get(key)?.size ?? 6) : 3));
  const restored = useRef(false);
  useEffect(() => {
    if (!full || pending || restored.current) return;
    restored.current = true;
    const previous = positions.get(key);
    if (previous) window.scrollTo(0, previous.scroll);
    positions.delete(key);
  }, [pending, full, key]);
  if (!ctx.account) return null;
  return (
    <section className="chat-group">
      <h2 className="section-title">
        {t[view]}
        {!full && rows.length > size && (
          <a className="small-link" href={'#/chats?view=' + view}>
            {t.viewAll}
            <ChevronRight size={14} />
          </a>
        )}
      </h2>
      {rows.length > 0 && (
        <div className="sheet-list">
          {rows.slice(0, size).map((room) => (
            <RoomLink
              key={String(room.id)}
              ctx={ctx}
              room={room}
              mention={mentions}
              onClick={() => {
                if (full) positions.set(key, { size, scroll: window.scrollY });
                location.hash =
                  '/chats?id=' +
                  room.id +
                  (mentions ? '&message=' + room.unread.latest!.messageId : '');
              }}
            />
          ))}
        </div>
      )}
      {full && rows.length > size && <More label={t.more} load={() => setSize(size + 6)} />}
      {pending || error ? (
        <Load
          lang={ctx.lang}
          retry={
            error
              ? () => queries.filter((q) => q.isError).forEach((q) => void q.refetch())
              : undefined
          }
        />
      ) : (
        !rows.length && <p className="notice">{mentions ? t.emptyMentions : t.emptyFollowing}</p>
      )}
    </section>
  );
}
export function ChatMentions(ctx: FeatureProps) {
  return <Followed key={scope(ctx)} ctx={ctx} view="mentions" />;
}
