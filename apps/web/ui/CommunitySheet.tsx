import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ArrowRight, ChevronRight, Pin, PinOff, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { getAddress, type Address } from 'viem';
import {
  communityBySymbol,
  readChildren,
  readCommunityLinks,
  uniqueAddresses,
  type Community,
} from '../../../packages/chain/community';
import { addresses } from '../../../packages/chain/deployment';
import { copy, type Lang } from '../copy';
import { saved, save } from '../preferences';
import { AddressCopy, Load, Sheet } from './Shared';
import './community.css';

const labels = {
  zh: {
    title: '切换社区',
    current: '当前社区',
    pin: '固定',
    unpin: '取消固定',
    pinned: '已固定',
    recent: '最近访问',
    parent: '父币社区',
    children: '子币社区',
    more: '更多子币社区',
    search: '按符号查找',
    placeholder: '完整社区符号',
    go: '进入',
    missing: '未找到该社区',
    limit: '最多固定 3 个社区，请先取消一项固定。',
  },
  en: {
    title: 'Switch community',
    current: 'Current community',
    pin: 'Pin',
    unpin: 'Unpin',
    pinned: 'Pinned',
    recent: 'Recently visited',
    parent: 'Parent community',
    children: 'Child communities',
    more: 'More child communities',
    search: 'Find by symbol',
    placeholder: 'Full community symbol',
    go: 'Enter',
    missing: 'Community not found',
    limit: 'You can pin up to 3 communities. Unpin one first.',
  },
};

interface Props {
  current: Community;
  lang: Lang;
  blockNumber: bigint;
  select: (community: Community) => void;
  close: () => void;
}

function preference(key: string) {
  try {
    const items: unknown = JSON.parse(saved(key) ?? '[]');
    return Array.isArray(items) ? uniqueAddresses(items).slice(0, 3) : [];
  } catch {
    return [];
  }
}

export default function CommunitySheet({ current, lang, blockNumber, select, close }: Props) {
  const t = labels[lang];
  const address = getAddress(current.address);
  const [pinned, setPinned] = useState(() => preference('community:pinned'));
  const [recent] = useState(() => preference('community:recent'));
  // Freeze the pages for the life of the sheet so newly launched children
  // cannot shift page offsets. Explicit searches use the latest host block.
  const [snapshot] = useState(blockNumber);
  const [known] = useState(() => uniqueAddresses([...pinned, ...recent]));
  const [lookup, setLookup] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'missing' | 'failed'>();
  const [limit, setLimit] = useState(false);
  const sequence = useRef(0);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  const key = ['community', addresses.Launch, address, String(snapshot)];
  const links = useQuery({
    queryKey: [...key, 'links', known],
    queryFn: () => readCommunityLinks(address, known, snapshot),
    staleTime: Infinity,
  });
  const children = useInfiniteQuery({
    queryKey: [...key, 'children'],
    initialPageParam: 0n,
    queryFn: ({ pageParam }) => readChildren(address, snapshot, pageParam),
    getNextPageParam: (page) => page.next,
    staleTime: Infinity,
  });
  const entries = new Map<Address, Community>();
  for (const entry of links.data?.communities ?? []) entries.set(entry.address, entry);
  const childItems = children.data?.pages.flatMap((page) => page.items) ?? [];
  for (const entry of childItems) entries.set(entry.address, entry);
  const seen = new Set([address]);
  function section(title: string, items: Address[]) {
    const rows: Community[] = [];
    for (const item of items) {
      const entry = entries.get(item);
      if (entry && !seen.has(item)) {
        seen.add(item);
        rows.push(entry);
      }
    }
    if (!rows.length) return null;
    return (
      <section key={title}>
        <h3>{title}</h3>
        <div className="sheet-list">
          {rows.map((community) => (
            <div className="community-row" key={community.address}>
              <button
                type="button"
                data-testid={'community-select-' + community.address.toLowerCase()}
                onClick={() => choose(community)}
              >
                <strong>{community.symbol}</strong>
                <ChevronRight size={16} />
              </button>
              {pin(community)}
            </div>
          ))}
        </div>
      </section>
    );
  }
  function pin(community: Community) {
    const selected = pinned.includes(community.address);
    return (
      <button
        type="button"
        className="icon-button community-pin"
        aria-pressed={selected}
        data-testid={'community-pin-' + community.address.toLowerCase()}
        aria-label={(selected ? t.unpin : t.pin) + ' ' + community.symbol}
        onClick={() => {
          const existing = pinned.filter(
            (item) => !links.data || item === address || entries.has(item),
          );
          if (!selected && existing.length >= 3) {
            setLimit(true);
            return;
          }
          const updated = selected
            ? existing.filter((item) => item !== community.address)
            : [community.address, ...existing];
          setPinned(updated);
          save('community:pinned', JSON.stringify(updated));
          setLimit(false);
        }}
      >
        {selected ? <PinOff size={16} /> : <Pin size={16} />}
      </button>
    );
  }
  function dismiss() {
    sequence.current++;
    close();
  }
  function choose(community: Community) {
    if (community.address !== address) {
      const history = uniqueAddresses([address, ...recent]).filter(
        (item) =>
          item !== community.address && (!links.data || item === address || entries.has(item)),
      );
      save('community:recent', JSON.stringify(history.slice(0, 3)));
    }
    select(community);
    dismiss();
  }
  async function find() {
    if (busy || !input.trim()) return;
    const request = ++sequence.current;
    setBusy(true);
    setError(undefined);
    try {
      const entry = await communityBySymbol(input, blockNumber);
      if (request === sequence.current) choose(entry);
    } catch (reason) {
      if (request === sequence.current)
        setError(
          reason instanceof Error && reason.message === 'unregistered' ? 'missing' : 'failed',
        );
    } finally {
      if (request === sequence.current) setBusy(false);
    }
  }
  return (
    <Sheet title={t.title} close={dismiss} lang={lang}>
      <div className="community-sheet" data-testid="community-sheet">
        <div className="community-current card" data-testid="community-current">
          <div>
            <small>{t.current}</small>
            <strong>{current.symbol}</strong>
          </div>
          <AddressCopy value={address} lang={lang} />
          {(entries.size > 0 || pinned.includes(address)) && pin({ ...current, address })}
        </div>
        {limit && (
          <p className="error-msg" role="alert">
            {t.limit}
          </p>
        )}
        {links.isError && <Load lang={lang} retry={() => void links.refetch()} />}
        {section(t.pinned, pinned)}
        {section(t.recent, recent)}
        {links.data && section(t.parent, [links.data.parent])}
        {section(
          t.children,
          childItems.map((item) => item.address),
        )}
        {children.isError ? (
          <Load
            lang={lang}
            retry={() =>
              void (children.isFetchNextPageError ? children.fetchNextPage() : children.refetch())
            }
          />
        ) : (
          children.hasNextPage && (
            <button
              type="button"
              className="link"
              disabled={children.isFetchingNextPage}
              onClick={() => void children.fetchNextPage()}
            >
              {children.isFetchingNextPage ? copy[lang].lookup : t.more}
            </button>
          )
        )}
        {!lookup && (links.isPending || children.isPending) && (
          <p role="status" className="subtext">
            {copy[lang].lookup}
          </p>
        )}
        <button
          type="button"
          data-testid="community-search"
          className="community-search"
          aria-expanded={lookup}
          onClick={() => {
            setLookup(!lookup);
            setError(undefined);
            sequence.current++;
            setBusy(false);
          }}
        >
          <Search size={15} />
          {t.search}
        </button>
        {lookup && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void find();
            }}
          >
            <input
              autoFocus
              aria-label={t.placeholder}
              placeholder={t.placeholder}
              autoCapitalize="off"
              spellCheck={false}
              autoComplete="off"
              data-testid="community-symbol"
              value={input}
              onChange={(event) => {
                setInput(event.target.value);
                sequence.current++;
                setBusy(false);
                setError(undefined);
              }}
            />
            <button
              type="submit"
              data-testid="community-enter"
              className="cta"
              disabled={busy || !input.trim()}
            >
              {busy ? copy[lang].lookup : t.go}
              <ArrowRight size={16} />
            </button>
            {error && (
              <p className="error-msg" role="alert">
                {error === 'missing' ? t.missing : copy[lang].readError}
              </p>
            )}
          </form>
        )}
      </div>
    </Sheet>
  );
}
