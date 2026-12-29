import {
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
} from 'lucide-react';
import { local } from '../../../packages/chain/wallet';
import { copy, type Lang } from '../copy';

const navigation = {
  chats: MessageCircleMore,
  apps: LayoutGrid,
  actions: PersonStanding,
  governance: Vote,
  mine: House,
};
const features = { partner: HandCoins, network: Blocks, appearance: Palette, phase: Timer };
export type Destination = keyof typeof navigation | keyof typeof features;
export function currentPage(): Destination {
  const raw = location.hash.slice(2).split('?')[0];
  if (raw === 'phase' && !local) return 'apps';
  if (Object.hasOwn(navigation, raw) || Object.hasOwn(features, raw)) return raw as Destination;
  return 'mine';
}
export const isDetail = (page: Destination) => Object.hasOwn(features, page);
export function Navigation({ lang, page }: { lang: Lang; page: Destination }) {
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
          <span>{copy[lang][id as keyof typeof navigation]}</span>
        </a>
      ))}
    </nav>
  );
}
export function Catalog({ lang, compact = false }: { lang: Lang; compact?: boolean }) {
  const t = copy[lang];
  const sections: Array<[string, Array<keyof typeof features>]> = compact
    ? [
        [
          t.favourites,
          local
            ? ['partner', 'phase', 'appearance', 'network']
            : ['partner', 'appearance', 'network'],
        ],
      ]
    : [
        [t.participation, ['partner']],
        [t.profile, ['appearance', 'network']],
      ];
  if (!compact && local) sections.push([t.testing, ['phase']]);
  return (
    <div className={compact ? 'catalog compact' : 'catalog'}>
      {sections.map(([heading, ids]) => (
        <section key={heading}>
          <h2 className="section-title">
            {heading}
            {compact && (
              <a className="small-link" href="#/apps">
                {t.all}
                <ChevronRight size={14} />
              </a>
            )}
          </h2>
          <div className="app-grid">
            {ids.map((id) => {
              const Icon = features[id];
              return (
                <a href={'#/' + id} key={id} data-testid={'open-' + id}>
                  <span>
                    <Icon size={23} strokeWidth={1.75} />
                  </span>
                  {t[id]}
                </a>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
