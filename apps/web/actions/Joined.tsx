import { ChevronRight } from 'lucide-react';
import type { FeatureProps } from '../feature';
import { categories, reader, readList, readParticipation } from '../overview/read';
import { Load } from '../ui/Shared';
import { copy } from './copy';
import { pairInfo } from './read';
import { Amount, useSnapshot } from './shared';
import './actions.css';

// One index and one position per proposal at this block, shared by the
// personal list and pending tasks. Descriptions are read on the detail page.
export function useJoined(ctx: FeatureProps) {
  return useSnapshot(ctx, ['joined'], async () => {
    const { rows, joinRound } = await readList(ctx, 'joined');
    const positions = await Promise.all(
      rows.map(async (row) => ({
        row,
        position: await readParticipation(ctx, row, joinRound, false),
      })),
    );
    return { positions, joinRound };
  });
}

export function Joined(ctx: FeatureProps) {
  const t = copy[ctx.lang];
  const joined = useJoined(ctx);
  const query = useSnapshot(
    ctx,
    ['joined-sources'],
    async () => {
      const read = reader(ctx);
      return Promise.all(
        joined.data!.positions.map(async ({ row, position }) => {
          if (position.group) {
            const groupId = position.group.groupId;
            const name = await read<string>('MemberNFT', 'memberName', [groupId]);
            return { row, position, source: name + ' #' + groupId };
          }
          const { first, second } = await pairInfo(ctx, position.address);
          return {
            row,
            position: { ...position, symbol: 'LP' },
            source: first.symbol + '/' + second.symbol,
          };
        }),
      );
    },
    !!joined.data && !joined.isPlaceholderData,
  );
  if (joined.isError) return <Load lang={ctx.lang} retry={() => void joined.refetch()} />;
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  if (!query.data.length) return <p className="notice">{t.empty.joined}</p>;
  return (
    <div className="act-root act-stack">
      {categories.map((kind) => {
        const group = query.data.filter(({ row }) => row.kind === kind);
        if (!group.length) return null;
        return (
          <section key={kind}>
            <h3 className="act-heading act-row">{t.kind[kind]}</h3>
            <div className="act-list card">
              {group.map(({ row, position, source }) => (
                <article key={String(row.head.id)} className="act-list-item">
                  <a
                    href={'#/actions?id=' + row.head.id}
                    data-testid={'joined-action-' + row.head.id}
                    className="act-discover"
                  >
                    <span>
                      <strong>
                        {row.body.title} #{String(row.head.id)}
                      </strong>
                      <small>{source}</small>
                    </span>
                    <span className="act-rate">
                      <Amount value={position.total} asset={position} />
                    </span>
                    <ChevronRight size={16} />
                  </a>
                </article>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
