import { useState } from 'react';
import { positiveId } from '../../../packages/protocol/action';
import type { Member, Message } from '../../../packages/protocol/chat';
import type { FeatureProps } from '../feature';
import { Load } from '../ui/Shared';
import { MemberField } from './Members';
import { More } from './Alerts';
import { copy } from './copy';
import { reader, useChatQuery, type Page } from './read';

type Filter = 'number' | 'sender' | 'phase' | 'personal' | 'everyone';
export function Search({
  ctx,
  id,
  member,
  locate,
}: {
  ctx: FeatureProps;
  id: bigint;
  member?: Member;
  locate: (id: bigint) => void;
}) {
  const [filter, setFilter] = useState<Filter>(member ? 'sender' : 'number');
  const [input, setInput] = useState('');
  const [sender, setSender] = useState(member);
  const [size, setSize] = useState(6);
  const t = copy[ctx.lang];
  const key =
    filter === 'sender'
      ? sender?.id
      : filter === 'personal'
        ? ctx.memberId
        : filter === 'everyone'
          ? id
          : positiveId(input);
  const query = useChatQuery(
    ctx,
    ['search', String(id), filter, String(key), size],
    async () => {
      const read = reader(ctx);
      if (filter === 'number') {
        const [messages] = await read<Page<Message>>('GroupChat', 'messages', [
          id,
          key! - 1n,
          1n,
          false,
        ]);
        return [messages, BigInt(messages.length)] as const;
      }
      const names = {
        sender: 'messagesBySenderId',
        phase: 'messagesByPhase',
        personal: 'messagesByMentionedSenderId',
        everyone: 'mentionAllMessages',
      };
      return read<Page<Message>>('GroupChat', names[filter], [
        id,
        ...(filter === 'everyone' ? [] : [key]),
        0n,
        BigInt(size),
        true,
      ]);
    },
    !!key,
  );
  const [messages, total] = query.data ?? [[], 0n];
  return (
    <div className="chat-section">
      <select
        value={filter}
        aria-label={t.search}
        onChange={(e) => {
          setFilter(e.target.value as Filter);
          setInput('');
          setSender(undefined);
          setSize(6);
        }}
      >
        {(['number', 'phase', 'sender', 'personal', 'everyone'] as const).map((mode) => (
          <option key={mode} value={mode} disabled={mode === 'personal' && !ctx.memberId}>
            {t[mode]}
          </option>
        ))}
      </select>
      {filter === 'sender' ? (
        sender ? (
          <button className="link" onClick={() => setSender(undefined)}>
            {sender.name} #{String(sender.id)} · {t.clear}
          </button>
        ) : (
          <MemberField
            ctx={ctx}
            select={(item) => {
              setSender(item);
              setSize(6);
            }}
            button={t.find}
          />
        )
      ) : (
        (filter === 'phase' || filter === 'number') && (
          <input
            type="search"
            aria-label={t[filter]}
            inputMode="numeric"
            placeholder={t[filter]}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setSize(6);
            }}
          />
        )
      )}
      {key ? (
        query.data ? (
          messages.length ? (
            <div className="sheet-list">
              {messages.map((message) => (
                <button
                  className="sheet-row chat-result"
                  key={String(message.messageId)}
                  onClick={() => locate(message.messageId)}
                >
                  <small>
                    #{String(message.messageId)} · {t.phase} {String(message.phase)} · {t.sender} #
                    {String(message.senderId)}
                  </small>
                  {message.content}
                </button>
              ))}
              {messages.length < total && <More label={t.more} load={() => setSize(size + 6)} />}
            </div>
          ) : (
            <p className="notice">{t.noMatch}</p>
          )
        ) : (
          <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
        )
      ) : (
        input && <p role="status">{t.noMatch}</p>
      )}
    </div>
  );
}
