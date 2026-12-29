import { useEffect, useRef, useState } from 'react';
import { AtSign, Check, Plus, Send, Settings, X } from 'lucide-react';
import { positiveId } from '../../../packages/protocol/action';
import { validPost, type Member, type Message } from '../../../packages/protocol/chat';
import type { FeatureProps } from '../feature';
import { Load, Sheet } from '../ui/Shared';
import { copy } from './copy';
import { markRead, RoomTitle, useFollowing } from './Alerts';
import { MemberField, Tags } from './Members';
import { roomState, scope, timeline, useChatQuery, type RoomState } from './read';
import { request, checkConfig, useTransaction } from './transactions';
import { Search } from './Search';
import { Manage, Moderate } from './Manage';
import { Activation } from './Activation';

type Draft = { content: string; members: Member[]; all: boolean; quote?: Message };
const blank: Draft = { content: '', members: [], all: false };
const drafts = new Map<string, Draft>();
function Avatar({ id, name }: { id: bigint; name: string }) {
  return (
    <span
      className="chat-avatar"
      aria-hidden="true"
      style={{ backgroundColor: 'hsl(' + String((id * 137n) % 360n) + ' 43% 36%)' }}
    >
      {[...name][0]}
    </span>
  );
}

function Messages({
  ctx,
  id,
  select,
  locate,
  focus,
}: {
  ctx: FeatureProps;
  id: bigint;
  select: (message: Message, name: string) => void;
  locate: (id?: bigint) => void;
  focus?: bigint;
}) {
  const t = copy[ctx.lang];
  const query = useChatQuery(ctx, ['timeline', String(id), String(focus)], () =>
    timeline(ctx, id, focus),
  );
  const list = useRef<HTMLDivElement>(null);
  const data = query.data;
  const last = data?.messages.at(-1)?.messageId;
  const first = data?.messages.at(0)?.messageId;
  const count = data?.count;
  const targeted = focus && data?.messages.some((message) => message.messageId === focus);
  useEffect(() => {
    if (!list.current || count === undefined) return;
    const el = list.current;
    if (focus) {
      if (!targeted) return;
      el.querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
      markRead(ctx, id, focus, count);
    } else {
      el.scrollTop = el.scrollHeight;
      markRead(ctx, id, count, count);
    }
  }, [focus, targeted, count, id, ctx.memberId]);
  if (!data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  return (
    <div className="chat-messages" ref={list}>
      {focus && !targeted ? (
        <p className="notice">{t.noMatch}</p>
      ) : (
        !data.count && <p className="notice">{t.noMessage}</p>
      )}
      {first !== undefined && first > 1n && (
        <button className="chat-more link" onClick={() => locate(first - 1n)}>
          {t.older}
        </button>
      )}
      {data.messages.map((message) => {
        const {
          senderId,
          messageId,
          content,
          mentionAll,
          mentionedSenderIds,
          quotedMessageId,
          timestamp,
        } = message;
        const sender = data.names.get(senderId) ?? '';
        const quote = data.quotes.get(quotedMessageId);
        const date = new Date(Number(timestamp) * 1000);
        const open = () => select(message, sender);
        return (
          <article
            className={'ov-message' + (senderId === ctx.memberId ? ' chat-own' : '')}
            key={String(messageId)}
            aria-current={messageId === focus ? 'true' : undefined}
            data-testid={'chat-message-' + messageId}
          >
            <button className="chat-portrait" onClick={open} aria-label={sender + ' #' + senderId}>
              <Avatar id={senderId} name={sender} />
            </button>
            <div className="chat-post">
              <div className="chat-byline">
                <strong>
                  {sender} #{String(senderId)}
                </strong>
                <time dateTime={date.toISOString()}>
                  #{String(messageId)} ·{' '}
                  {date.toLocaleTimeString(ctx.lang === 'zh' ? 'zh-CN' : 'en-US', {
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: false,
                  })}
                </time>
              </div>
              {quote && (
                <button className="chat-quote" onClick={() => locate(quotedMessageId)}>
                  {t.quote} #{String(quotedMessageId)} · {quote.content}
                </button>
              )}
              <button className="chat-text" onClick={open}>
                {mentionAll && <b>{t.everyone} </b>}
                {mentionedSenderIds.map((member) => (
                  <b key={String(member)}>
                    @{data.names.get(member)} #{String(member)}{' '}
                  </b>
                ))}
                <span>{content}</span>
              </button>
            </div>
          </article>
        );
      })}
      {last !== undefined && last < data.count && (
        <button className="chat-more link" onClick={() => locate(last + 1n)}>
          {t.later}
        </button>
      )}
      {focus && (
        <button className="chat-more link" onClick={() => locate()}>
          {t.latest}
        </button>
      )}
    </div>
  );
}

type Panel =
  | { kind: 'settings' | 'mention' }
  | { kind: 'search'; member?: Member }
  | { kind: 'member'; message: Message; member: Member };

function Conversation({ ctx, state }: { ctx: FeatureProps; state: RoomState }) {
  const { id, room, allowed, operator, maxBytes, maxMentions, info } = state;
  const t = copy[ctx.lang];
  const key = scope(ctx) + ':draft:' + id;
  const [draft, setDraft] = useState<Draft>(() => drafts.get(key) ?? blank);
  const [panel, setPanel] = useState<Panel>();
  const { ids, toggle } = useFollowing(ctx);
  const following = ids.includes(id);
  const tx = useTransaction(ctx);
  const input = useRef<HTMLTextAreaElement>(null);
  const direct = positiveId(ctx.params.get('message'));
  const [focus, setFocus] = useState(direct);
  useEffect(() => {
    setFocus(direct);
  }, [direct]);
  function close() {
    setPanel(undefined);
  }
  function locate(message?: bigint) {
    close();
    setFocus(message);
  }
  function update(fields: Partial<Draft>) {
    const next = { ...draft, ...fields };
    drafts.set(key, next);
    setDraft(next);
    if (!tx.busy) tx.reset();
  }
  const mentioned = draft.members.map((member) => member.id);
  function mention(member: Member) {
    if (!mentioned.includes(member.id) && mentioned.length < maxMentions)
      update({ members: [...draft.members, member] });
    close();
    requestAnimationFrame(() => input.current?.focus());
  }
  const bytes = new TextEncoder().encode(draft.content).length;
  const valid =
    validPost(draft.content, mentioned, maxBytes, maxMentions) && (!draft.all || operator);
  async function post() {
    if (!valid || !allowed || tx.busy) return;
    const hash = await tx.send(
      request(
        ctx,
        'GroupChat',
        'post',
        [id, ctx.memberId, draft.content, mentioned, draft.all, draft.quote?.messageId ?? 0n],
        checkConfig(info),
      ),
    );
    if (hash) {
      if (drafts.get(key) === draft) {
        drafts.delete(key);
        setDraft(blank);
      }
      locate();
    }
  }
  return (
    <div className="chat-room">
      <div className="chat-header">
        <div>
          <RoomTitle room={room} />
          {room.action && (
            <small>
              {t.proposal} #{String(room.action)}
            </small>
          )}
        </div>
        <button type="button" className="link" aria-pressed={following} onClick={() => toggle(id)}>
          {following ? <Check size={14} /> : <Plus size={14} />}
          {following ? t.unfollow : t.follow}
        </button>
        <button
          type="button"
          aria-label={t.settings}
          className="icon-button"
          data-testid="chat-settings"
          onClick={() => setPanel({ kind: 'settings' })}
        >
          <Settings size={19} />
        </button>
      </div>
      <Messages
        ctx={ctx}
        id={id}
        focus={focus}
        locate={locate}
        select={(message, name) =>
          setPanel({ kind: 'member', message, member: { id: message.senderId, name } })
        }
      />
      <div className="chat-composer">
        {tx.status}
        {!ctx.memberId ? (
          <button className="cta" onClick={ctx.pick}>
            {t.select}
          </button>
        ) : !allowed ? (
          <p className="notice" data-testid="chat-rejected">
            {t.rejected[state.reason]}
          </p>
        ) : (
          <>
            {draft.quote && (
              <button className="chat-quote" onClick={() => update({ quote: undefined })}>
                <X size={14} /> {t.quote} #{String(draft.quote.messageId)} · {draft.quote.content}
              </button>
            )}
            <div className="chat-tags">
              <Tags
                items={draft.members}
                remove={(id) => update({ members: draft.members.filter((item) => item.id !== id) })}
              />
              {draft.all && (
                <button className="chat-tag" onClick={() => update({ all: false })}>
                  {t.everyone} <X size={13} />
                </button>
              )}
            </div>
            <div className="chat-inline">
              <button
                className="icon-button"
                aria-label={t.mention}
                data-testid="chat-mention"
                onClick={() => setPanel({ kind: 'mention' })}
              >
                <AtSign size={21} />
              </button>
              <textarea
                rows={2}
                ref={input}
                data-testid="chat-content"
                aria-label={t.compose}
                placeholder={t.compose}
                value={draft.content}
                disabled={tx.busy}
                onChange={(e) => update({ content: e.target.value })}
              />
              <button
                className="chat-send"
                data-testid="chat-send"
                aria-label={t.send}
                onClick={post}
                disabled={!valid || tx.busy}
              >
                <Send size={18} />
              </button>
            </div>
            <div className="chat-byline">
              <small>{t.visible}</small>
              <small className={bytes > maxBytes ? 'chat-error' : ''}>
                {bytes}/{String(maxBytes)} {t.bytes}
              </small>
            </div>
          </>
        )}
      </div>
      {panel && (
        <Sheet
          close={close}
          lang={ctx.lang}
          title={
            panel.kind === 'member' ? panel.member.name + ' #' + panel.member.id : t[panel.kind]
          }
        >
          {panel.kind === 'mention' && (
            <div className="chat-section">
              <MemberField
                ctx={ctx}
                select={mention}
                selected={mentioned}
                limit={maxMentions}
                button={t.mention}
              />
              {operator && (
                <button
                  className="cta outline"
                  aria-pressed={draft.all}
                  onClick={() => {
                    update({ all: !draft.all });
                    close();
                  }}
                >
                  {t.everyone}
                </button>
              )}
            </div>
          )}
          {panel.kind === 'settings' && (
            <Manage ctx={ctx} state={state} search={() => setPanel({ kind: 'search' })} />
          )}
          {panel.kind === 'search' && (
            <Search ctx={ctx} id={id} member={panel.member} locate={locate} />
          )}
          {panel.kind === 'member' && (
            <div className="chat-section">
              <div className="sheet-list">
                <button
                  className="sheet-row"
                  onClick={() => setPanel({ kind: 'search', member: panel.member })}
                >
                  {t.bySender}
                </button>
                {allowed && (
                  <>
                    <button
                      className="sheet-row"
                      disabled={
                        mentioned.includes(panel.member.id) || mentioned.length >= maxMentions
                      }
                      onClick={() => mention(panel.member)}
                    >
                      @{panel.member.name}
                    </button>
                    <button
                      className="sheet-row"
                      onClick={() => {
                        update({ quote: panel.message });
                        close();
                        requestAnimationFrame(() => input.current?.focus());
                      }}
                    >
                      {t.reply}
                    </button>
                  </>
                )}
              </div>
              <Moderate ctx={ctx} state={state} target={panel.member} />
            </div>
          )}
        </Sheet>
      )}
    </div>
  );
}

export default function ChatRoom({ ctx, id }: { ctx: FeatureProps; id: bigint }) {
  const t = copy[ctx.lang];
  const query = useChatQuery(ctx, ['room', String(id)], () => roomState(ctx, id));
  const state = query.data;
  if (!state)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  if (state.room.foreign) return <p className="notice">{t.wrongCommunity}</p>;
  if (!state.info.activated)
    return state.owner ? (
      <Activation ctx={ctx} room={state.room} />
    ) : (
      <p className="notice">{t.unavailable}</p>
    );
  return <Conversation ctx={ctx} state={state} />;
}
