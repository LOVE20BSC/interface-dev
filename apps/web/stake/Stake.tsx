import { useHistorySnapshot } from '../useBlockQuery';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft } from 'lucide-react';
import { isAddressEqual } from 'viem';
import type { FeatureProps } from '../feature';
import { Load } from '../ui/Shared';
import { copy } from './copy';
import { dashboard, scope } from './read';
import { Overview } from './Overview';
import { Liquidity } from './Liquidity';
import { Adjust } from './Adjust';
import { Merge, History } from './Transfer';
import { useStakeSend, type Context } from './Shared';
import './stake.css';

const views = [
  'liquidity',
  'boost',
  'extend',
  'unlock',
  'withdraw',
  'merge',
  'abandon',
  'history',
] as const;
type View = (typeof views)[number];

function Detail({ ctx, data, view }: { view: View } & Context) {
  const action = useStakeSend(ctx, data);
  const t = copy[ctx.lang];
  const { member } = data;
  const community = view === 'history' && ctx.params.get('scope') === 'community';
  function content() {
    if (community || (view === 'history' && member))
      return <History ctx={ctx} data={data} community={community} />;
    if (!member || !ctx.account)
      return (
        <button className="cta" onClick={ctx.pick}>
          {t.choose}
        </button>
      );
    if (!isAddressEqual(member.holder, ctx.account)) return <p role="alert">{t.changed}</p>;
    if (!data.phase) return <p>{t.notStarted}</p>;
    if (view !== 'liquidity' && !member.shares)
      return (
        <a className="link" href="#/stake?view=liquidity">
          {t.first}
        </a>
      );
    if (member.requested && view !== 'withdraw') return <p>{t.already}</p>;
    if (view === 'withdraw' && !data.canWithdraw) return <p>{t.moved}</p>;
    if (view === 'extend' && member.period >= data.max) return <p>{t.reached}</p>;
    const props = { ctx, data, member, action };
    if (view === 'liquidity') return <Liquidity {...props} />;
    if (view === 'merge') return <Merge {...props} />;
    if (view !== 'history') return <Adjust {...props} view={view} />;
  }
  return (
    <>
      <div className="stake-row">
        <a className="link" href={community ? '#/stake?view=community' : '#/stake'}>
          <ChevronLeft size={16} />
          {community ? t.community : t.overview}
        </a>
        <small>
          {t.phase} {String(data.phase)}
        </small>
      </div>
      <h2>{t[view]}</h2>
      {action.done ? (
        <>
          {action.feedback}
          {action.busy ? null : (
            <>
              {view === 'abandon' && !!member?.shares && !member.boost && (
                <button className="cta" onClick={action.next}>
                  {t.abandonLiquidity}
                </button>
              )}
              <Overview ctx={ctx} data={data} />
            </>
          )}
        </>
      ) : (
        <>
          <fieldset disabled={action.busy} className="stake-form">
            {content()}
          </fieldset>
          {action.feedback}
        </>
      )}
    </>
  );
}

function Page(live: FeatureProps) {
  // The history header only needs a dashboard snapshot on entry.
  const ctx = useHistorySnapshot(
    live,
    live.params.get('view') === 'history' ? live.params.toString() : undefined,
  );
  const t = copy[ctx.lang];
  const selected = ctx.params.get('view');
  const view = views.find((value) => value === selected);
  const community = selected === 'community';
  const query = useQuery({
    queryKey: scope(ctx),
    queryFn: () => dashboard(ctx),
    staleTime: Infinity,
    gcTime: 30000,
    placeholderData: (previous) =>
      previous && previous.blockNumber < ctx.blockNumber ? previous : undefined,
  });
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const data = query.data;
  const snapshot = {
    ...ctx,
    blockNumber: data.blockNumber,
    blockHash: data.blockHash,
    phase: data.phase,
  };
  return (
    <div className="stake-page">
      {view ? (
        <Detail
          key={ctx.params.toString()}
          ctx={view === 'history' ? live : snapshot}
          data={data}
          view={view}
        />
      ) : (
        <>
          <div className="lang-switch">
            <button aria-pressed={!community} onClick={() => (location.hash = '/stake')}>
              {t.mine}
            </button>
            <button
              aria-pressed={community}
              onClick={() => (location.hash = '/stake?view=community')}
            >
              {t.community}
            </button>
          </div>
          {!data.phase && <p>{t.notStarted}</p>}
          <Overview ctx={snapshot} data={data} community={community} />
        </>
      )}
      {view !== 'history' && (
        <small>
          {t.block} {String(data.blockNumber)}
        </small>
      )}
    </div>
  );
}
export default function Stake(ctx: FeatureProps) {
  return (
    <Page
      key={[ctx.client.uid, ctx.addresses.Stake, ctx.token, ctx.account, ctx.memberId].join(':')}
      {...ctx}
    />
  );
}
