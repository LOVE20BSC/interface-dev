import {
  Coins,
  Wrench,
  Rocket,
  CircleDollarSign,
  PackageOpen,
  Landmark,
  ArrowLeftRight,
  Droplets,
  Wallet,
  Send,
  ShieldCheck,
  Blocks,
  ChevronRight,
  HandCoins,
  House,
  LayoutGrid,
  MessageCircleMore,
  Palette,
  PersonStanding,
  Timer,
  Vote,
  Badge,
  Hand,
  History,
  FilePlus2,
  Plus,
  Minus,
  Check,
  ClipboardList,
  FileCheck2,
  Users,
  Gift,
  type LucideIcon,
} from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { copy, type Lang } from '../copy';
import type { FeatureProps } from '../feature';
import { saved, save } from '../preferences';
import { ChatBadge } from '../chat/Alerts';
import '../chat/chat.css';
import './catalog.css';

const navigation = {
  chats: MessageCircleMore,
  apps: LayoutGrid,
  actions: PersonStanding,
  governance: Vote,
  mine: House,
};
const features = {
  create: FilePlus2,
  assets: Wallet,
  transfer: Send,
  approval: ShieldCheck,
  swap: ArrowLeftRight,
  pools: Droplets,
  stake: Landmark,
  airdrop: PackageOpen,
  launch: Rocket,
  rewards: CircleDollarSign,
  token: Coins,
  maintain: Wrench,
  groups: Users,
  provider: Gift,
  nft: Badge,
  partner: HandCoins,
  network: Blocks,
  appearance: Palette,
  phase: Timer,
  history: History,
  verify: FileCheck2,
};
const shortcuts = {
  nominate: { icon: Hand, route: 'governance?view=endorse', zh: '推举提案', en: 'Nominate' },
  ballots: { icon: ClipboardList, route: 'governance?view=mine', zh: '我的治理', en: 'My votes' },
};
export type Destination = keyof typeof navigation | keyof typeof features;
type AppId = Exclude<Destination, 'apps' | 'mine'> | keyof typeof shortcuts;
function appInfo(id: AppId, lang: Lang): { label: string; href: string; Icon: LucideIcon } {
  if (id in shortcuts) {
    const detail = shortcuts[id as keyof typeof shortcuts];
    return { label: detail[lang], href: '#/' + detail.route, Icon: detail.icon };
  }
  const key = id as Exclude<AppId, keyof typeof shortcuts>;
  return { label: copy[lang][key], href: '#/' + key, Icon: { ...navigation, ...features }[key] };
}
const groups: { zh: string; en: string; items: AppId[] }[] = [
  {
    zh: '社区活动',
    en: 'Community',
    items: ['airdrop', 'launch', 'rewards', 'token', 'actions', 'chats', 'nft'],
  },
  { zh: '链群事务', en: 'Groups', items: ['groups', 'provider', 'partner', 'verify'] },
  { zh: '代币与资产', en: 'Assets', items: ['assets', 'transfer', 'approval', 'swap', 'pools'] },
  {
    zh: '提案与治理',
    en: 'Governance',
    items: ['stake', 'governance', 'ballots', 'nominate', 'create'],
  },
  {
    zh: '偏好与数据',
    en: 'Preferences & data',
    items: ['maintain', 'history', 'network', 'appearance'],
  },
];
if (__LOCAL__) groups.push({ zh: '开发测试', en: 'Development', items: ['phase'] });
const available = new Set(groups.flatMap((group) => group.items));
const ui = {
  zh: {
    manage: '管理',
    done: '完成',
    add: '添加',
    recommend: '推荐应用',
    edit: '编辑',
    remove: '移除',
    tip: '拖动图标调整顺序，点减号移除。',
  },
  en: {
    manage: 'Manage',
    done: 'Done',
    add: 'Add',
    recommend: 'Recommended',
    edit: 'Edit',
    remove: 'Remove',
    tip: 'Drag to reorder. Tap minus to remove.',
  },
};
function storedApps(key: string, testing: boolean, fallback: AppId[] = []): AppId[] {
  try {
    const data = JSON.parse(saved(key) ?? 'null');
    if (Array.isArray(data))
      return [
        ...new Set<AppId>(data.filter((id) => available.has(id) && (testing || id !== 'phase'))),
      ];
  } catch {
    return fallback;
  }
  return fallback;
}
export function currentPage(testing: boolean): Destination {
  const raw = location.hash.slice(2).split('?')[0];
  if (
    raw === 'governance' &&
    new URLSearchParams(location.hash.split('?')[1]).get('view') === 'create'
  )
    return 'create';
  if (raw === 'phase' && !testing) return 'apps';
  if (Object.hasOwn(navigation, raw) || Object.hasOwn(features, raw)) return raw as Destination;
  return 'mine';
}
export const isDetail = (page: Destination) => Object.hasOwn(features, page);
export function Navigation({
  lang,
  page,
  context,
}: {
  lang: Lang;
  page: Destination;
  context?: FeatureProps;
}) {
  return (
    <nav className="navbar">
      {Object.entries(navigation).map(([id, Icon]) => (
        <a
          key={id}
          href={'#/' + id}
          data-testid={'nav-' + id}
          aria-current={page === id ? 'page' : undefined}
        >
          <Icon size={21} strokeWidth={1.9} />
          {id === 'chats' && context && <ChatBadge {...context} />}
          <span>{copy[lang][id as keyof typeof navigation]}</span>
        </a>
      ))}
    </nav>
  );
}

function Shortcuts({
  items,
  lang,
  update,
}: {
  items: AppId[];
  lang: Lang;
  update: (next: AppId[]) => void;
}) {
  const [over, setOver] = useState<AppId>();
  const drag = useRef<AppId | undefined>(undefined);
  function move(id: AppId, to: number) {
    if (to < 0 || to >= items.length || items[to] === id) return;
    const sorted = items.filter((item) => item !== id);
    sorted.splice(to, 0, id);
    update(sorted);
  }
  return (
    <div className="app-grid app-editing">
      {items.map((id, i) => {
        const { label, Icon } = appInfo(id, lang);
        return (
          <div key={id} data-slot={id} className={over === id ? 'app-edit hover' : 'app-edit'}>
            <button
              className="app-tile"
              data-testid={'sort-' + id}
              aria-label={label}
              onKeyDown={(e) => {
                const offset = (
                  { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -4, ArrowDown: 4 } as Record<
                    string,
                    number
                  >
                )[e.key];
                if (offset) {
                  e.preventDefault();
                  move(id, i + offset);
                }
              }}
              onPointerDown={(e) => {
                drag.current = id;
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (drag.current === id)
                  setOver(
                    document
                      .elementFromPoint(e.clientX, e.clientY)
                      ?.closest<HTMLElement>('[data-slot]')?.dataset.slot as AppId | undefined,
                  );
              }}
              onPointerUp={(e) => {
                const target = document
                  .elementFromPoint(e.clientX, e.clientY)
                  ?.closest<HTMLElement>('[data-slot]')?.dataset.slot;
                if (drag.current === id && target) move(id, items.indexOf(target as AppId));
                drag.current = undefined;
                setOver(undefined);
              }}
              onPointerCancel={() => {
                drag.current = undefined;
                setOver(undefined);
              }}
            >
              <span>
                <Icon size={22} />
              </span>
              {label}
            </button>
            <button
              className="app-remove"
              onClick={() => update(items.filter((a) => a !== id))}
              aria-label={ui[lang].remove + ' ' + label}
            >
              <Minus size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
export function Catalog({
  lang,
  testing,
  compact = false,
  member = 0n,
}: {
  lang: Lang;
  compact?: boolean;
  testing: boolean;
  member?: bigint;
}) {
  const t = copy[lang];
  const wording = ui[lang];
  const [editing, setEditing] = useState(!compact && location.hash === '#/apps?edit=1');
  const [pinned, setPinned] = useState(() =>
    storedApps('apps', testing, ['actions', 'nft', 'assets', testing ? 'phase' : 'rewards']),
  );
  const key = 'recent:' + member;
  const recent = storedApps(key, testing);
  function update(next: AppId[]) {
    setPinned(next);
    save('apps', JSON.stringify(next));
  }
  function edit() {
    if (compact) location.hash = '/apps?edit=1';
    else if (editing && location.hash === '#/apps?edit=1') location.hash = '/mine';
    else setEditing(!editing);
  }
  function grid(ids: AppId[], area: string): ReactNode {
    return (
      <div className="app-grid">
        {ids.map((id) => {
          const { label, href, Icon } = appInfo(id, lang);
          const content = (
            <>
              <span>
                <Icon size={23} strokeWidth={1.75} />
              </span>
              {label}
            </>
          );
          if (editing) {
            const chosen = pinned.includes(id);
            return (
              <button
                className="app-tile app-option"
                disabled={chosen}
                key={id}
                data-testid={'add-' + id}
                onClick={() => update([...pinned, id])}
              >
                {content}
                <i>{chosen ? <Check size={12} /> : <Plus size={12} />}</i>
              </button>
            );
          }
          return (
            <a
              className="app-tile"
              href={href}
              key={id}
              data-testid={area + '-' + id}
              onClick={() =>
                save(
                  key,
                  JSON.stringify([id, ...recent.filter((item) => item !== id)].slice(0, 12)),
                )
              }
            >
              {content}
            </a>
          );
        })}
      </div>
    );
  }
  const groupTools: AppId[] = recent.includes('groups') ? ['provider', 'partner', 'chats'] : [];
  const recommended = [
    ...new Set<AppId>([
      ...recent,
      ...groupTools,
      'rewards',
      'chats',
      'assets',
      'provider',
      'transfer',
      'governance',
      'partner',
      'ballots',
      'nft',
    ]),
  ]
    .filter((id) => !pinned.includes(id))
    .slice(0, 6);
  return (
    <div className={compact ? 'catalog compact' : 'catalog'}>
      <section>
        <h2 className="section-title">
          {t.favourites}
          <button className="small-link" onClick={edit} data-testid="edit-apps">
            {editing
              ? wording.done
              : !pinned.length
                ? wording.add
                : compact
                  ? wording.manage
                  : wording.edit}
            <ChevronRight size={14} />
          </button>
        </h2>
        {editing ? (
          <>
            {pinned.length > 1 && <p className="app-caption">{wording.tip}</p>}
            <Shortcuts lang={lang} items={pinned} update={update} />
          </>
        ) : (
          grid(pinned, 'pin')
        )}
      </section>
      {!compact && (
        <>
          {!editing && recommended.length > 0 && (
            <section>
              <h2 className="section-title">{wording.recommend}</h2>
              {grid(recommended, 'suggest')}
            </section>
          )}
          <section>
            <h2 className="section-title">{t.all}</h2>
            {groups
              .filter((group) => testing || !group.items.includes('phase'))
              .map((group) => (
                <div key={group.zh} className="app-category">
                  <h3>{group[lang]}</h3>
                  {grid(group.items, 'open')}
                </div>
              ))}
          </section>
        </>
      )}
    </div>
  );
}
