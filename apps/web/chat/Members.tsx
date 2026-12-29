import { useState } from 'react';
import { X } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import type { Member } from '../../../packages/protocol/chat';
import type { FeatureProps } from '../feature';
import { findMember } from '../partner/transactions';
import { Load } from '../ui/Shared';
import { copy } from './copy';
import { scope } from './read';

export function MemberField({
  ctx,
  select,
  selected = [],
  button,
  limit,
}: {
  ctx: FeatureProps;
  select: (value: Member) => void;
  selected?: bigint[];
  button?: string;
  limit?: bigint;
}) {
  const t = copy[ctx.lang];
  const [mode, setMode] = useState<'id' | 'name'>('id');
  const [input, setInput] = useState('');
  const value = mode === 'id' ? input.trim().replace(/^#/, '').trimStart() : input.trim();
  const query = useQuery({
    queryKey: [scope(ctx), 'member', mode, value, String(ctx.blockNumber), ctx.blockHash],
    enabled: !!value,
    queryFn: async ({ signal }) => {
      await new Promise((resolve) => setTimeout(resolve, 180));
      signal.throwIfAborted();
      return findMember(ctx, mode, value);
    },
  });
  const member = query.data;
  const reason =
    member && selected.includes(member.id)
      ? t.duplicate
      : limit !== undefined && selected.length >= limit
        ? t.limit
        : '';
  return (
    <div className="chat-field">
      <div className="chat-inline">
        <select
          aria-label={t.lookup}
          value={mode}
          onChange={(e) => {
            setMode(e.target.value === 'id' ? 'id' : 'name');
            setInput('');
          }}
        >
          <option value="id">{t.id}</option>
          <option value="name">{t.name}</option>
        </select>
        <input
          type="search"
          placeholder={mode === 'id' ? t.byId : t.byName}
          aria-label={mode === 'id' ? t.byId : t.byName}
          inputMode={mode === 'id' ? 'numeric' : 'text'}
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
      </div>
      {value &&
        (member ? (
          <div className="chat-inline">
            <span>
              {member.name} #{String(member.id)}
            </span>
            <button
              type="button"
              className="link"
              data-testid="chat-add"
              disabled={!!reason}
              onClick={() => {
                select(member);
                setInput('');
              }}
            >
              {reason || button || t.add}
            </button>
          </div>
        ) : query.data === null ? (
          <p role="status">{t.noMember}</p>
        ) : (
          <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
        ))}
    </div>
  );
}

export function Tags({ items, remove }: { items: Member[]; remove: (id: bigint) => void }) {
  return (
    <>
      {items.map(({ id, name }) => (
        <button className="chat-tag" type="button" key={String(id)} onClick={() => remove(id)}>
          {name} #{String(id)} <X size={13} />
        </button>
      ))}
    </>
  );
}
