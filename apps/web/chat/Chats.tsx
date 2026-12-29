import { useState } from 'react';
import { Search } from 'lucide-react';
import { positiveId } from '../../../packages/protocol/action';
import type { FeatureProps } from '../feature';
import { Load, Sheet } from '../ui/Shared';
import { Followed, More, RoomLink, useAlerts, useFollowing } from './Alerts';
import { Activation } from './Activation';
import { copy } from './copy';
import { memberRooms, reader, recommendations, scope, useChatQuery, type Room } from './read';
import ChatRoom from './Room';
import './chat.css';

function List({
  ctx,
  kind,
  action,
}: {
  ctx: FeatureProps;
  kind: 'mine' | 'recommend';
  action?: bigint;
}) {
  const query = useChatQuery(ctx, [kind, String(action)], () =>
    kind === 'mine' ? memberRooms(ctx) : recommendations(ctx, action),
  );
  const { ids } = useFollowing(ctx);
  const { rooms } = useAlerts(ctx);
  const t = copy[ctx.lang];
  const [activate, setActivate] = useState<Room>();
  const [size, setSize] = useState(6);
  const items = query.data?.filter((room) => action || !ids.includes(room.id));
  if (!items)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  if (!items.length) return action ? <p className="notice">{t.empty}</p> : null;
  return (
    <section className="chat-group">
      <h2 className="section-title">{action ? t.proposal + ' #' + action : t[kind]}</h2>
      <div className="sheet-list">
        {items.slice(0, size).map((room) => (
          <RoomLink
            key={[room.id, room.manager, room.action].join('-')}
            ctx={ctx}
            room={rooms.find((item) => item.id === room.id) ?? room}
            onClick={
              !room.activated
                ? () => {
                    if (!ctx.account) ctx.pick();
                    else setActivate(room);
                  }
                : undefined
            }
          />
        ))}
      </div>
      {size < items.length && <More label={t.more} load={() => setSize(size + 6)} />}
      {activate && (
        <Sheet title={t.activateChat} lang={ctx.lang} close={() => setActivate(undefined)}>
          <Activation ctx={ctx} room={activate} />
        </Sheet>
      )}
    </section>
  );
}

export function ActionChats({ ctx, action }: { ctx: FeatureProps; action: bigint }) {
  return <List ctx={ctx} key={scope(ctx) + ':' + action} kind="recommend" action={action} />;
}

function FindChat({ ctx }: { ctx: FeatureProps }) {
  const t = copy[ctx.lang];
  const [input, setInput] = useState('');
  const id = positiveId(input.trim());
  const query = useChatQuery(
    ctx,
    ['find', String(id)],
    () => reader(ctx)<string>('MemberNFT', 'memberName', [id]),
    !!id,
  );
  return (
    <form
      className="chat-find"
      onSubmit={(e) => {
        e.preventDefault();
        if (query.data && id) location.hash = '/chats?id=' + id;
      }}
    >
      <div className="chat-inline">
        <input
          type="search"
          inputMode="numeric"
          placeholder={t.searchGroup}
          aria-label={t.groupId}
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <button className="icon-button" aria-label={t.find} disabled={!id || !query.data}>
          <Search size={18} />
        </button>
      </div>
      {input && (!id || query.data === '') && <p role="status">{t.noGroup}</p>}
      {query.isError && <Load lang={ctx.lang} retry={() => void query.refetch()} />}
    </form>
  );
}

export default function Chats(ctx: FeatureProps) {
  const id = positiveId(ctx.params.get('id'));
  const action = positiveId(ctx.params.get('action'));
  const view = ctx.params.get('view');
  const key = scope(ctx);
  if (id) return <ChatRoom ctx={ctx} key={key + ':' + id} id={id} />;
  if (action) return <ActionChats ctx={ctx} action={action} />;
  if (view === 'mentions' || view === 'following')
    return <Followed key={key + ':' + view} ctx={ctx} view={view} full />;
  return (
    <div key={key} className="chat-list">
      <FindChat ctx={ctx} />
      <Followed ctx={ctx} view="following" />
      <List ctx={ctx} kind="mine" />
      <List ctx={ctx} kind="recommend" />
    </div>
  );
}
