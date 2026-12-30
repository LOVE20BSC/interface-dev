import { lazy } from 'react';
import { useSnapshot } from '../actions/shared';
import { ChevronRight, CircleAlert, Vote } from 'lucide-react';
import type { FeatureProps } from '../feature';
import { copy } from '../copy';
import { Joined, useJoined } from '../actions/Joined';
import { actionReader } from '../actions/read';
import { allowance } from '../governance/read';
import { ChatMentions } from '../chat/Alerts';
import { Catalog } from './Catalog';
import { compactNumber } from '../../../packages/protocol/numbers';
import { Load } from './Shared';

const VerificationTasks = lazy(() =>
  import('../verify/Verify').then((m) => ({ default: m.VerificationTasks })),
);
const RewardTasks = lazy(() =>
  import('../rewards/Rewards').then((m) => ({ default: m.RewardTasks })),
);

function Reminders(ctx: FeatureProps) {
  const { lang, token, phase } = ctx;
  const zh = lang === 'zh';
  const joined = useJoined(ctx);
  const votes = useSnapshot(ctx, ['unused-votes'], () => allowance(ctx, phase));
  const alerts = useSnapshot(
    ctx,
    ['participation-tasks'],
    async () => {
      const read = actionReader(ctx);
      const { joinRound, positions } = joined.data!;
      const actions = await Promise.all(
        positions.map(async ({ row, position }) => {
          const id = row.head.id;
          const [eligible, active] = await Promise.all([
            read<boolean>('Mint', 'isProposalIdWithReward', [token, joinRound, id]),
            position.group
              ? read<boolean>('GroupManager', 'isGroupActive', [token, id, position.group.groupId])
              : true,
          ]);
          return { id, title: row.body.title, eligible, inactive: !active };
        }),
      );
      return { round: joinRound, actions: actions.filter((a) => a.inactive || !a.eligible) };
    },
    !!joined.data && !joined.isPlaceholderData,
  );
  const vote = votes.data;
  return (
    <>
      {alerts.isError && <Load lang={lang} retry={() => void alerts.refetch()} />}
      {alerts.data?.actions.map((item) => (
        <a
          key={item.id}
          className="card pending-share task-warning"
          href={'#/actions?id=' + item.id}
        >
          <CircleAlert size={22} />
          <div>
            <strong>
              {item.title} #{String(item.id)}
            </strong>
            <span>
              {zh ? '参与第 ' + alerts.data.round + ' 轮' : 'Joined · Round ' + alerts.data.round} ·{' '}
              <em>
                {item.inactive
                  ? zh
                    ? '链群已停用'
                    : 'Group inactive'
                  : zh
                    ? '无激励'
                    : 'No rewards'}
              </em>
            </span>
          </div>
          <ChevronRight size={17} />
        </a>
      ))}
      {votes.isError && <Load lang={lang} retry={() => void votes.refetch()} />}
      {!!vote?.available && (
        <a className="card pending-share" href="#/governance" data-testid="pending-votes">
          <Vote size={22} />
          <div>
            <span>{copy[lang].round(phase)}</span>
            <strong>
              {zh ? '剩余票数' : 'Votes left'} · {compactNumber(vote.available)}
            </strong>
          </div>
          <ChevronRight size={17} />
        </a>
      )}
    </>
  );
}
export function Mine(ctx: FeatureProps & { testing: boolean }) {
  const { lang, account, memberId } = ctx;
  const t = copy[lang];
  return (
    <>
      <Catalog compact lang={lang} member={memberId} testing={ctx.testing} />
      {!account ? (
        <button className="cta" onClick={ctx.pick}>
          {t.connect}
        </button>
      ) : (
        <>
          <section className="my-tasks">
            <h2 className="section-title">{t.pending}</h2>
            {!memberId && (
              <div className="card">
                <p>{t.selectIdentityHint}</p>
                <div className="current-wallet">
                  <button className="link" data-testid="mine-select-nft" onClick={ctx.pick}>
                    {t.select}
                  </button>
                  <a className="link" data-testid="mine-mint-nft" href="#/nft?view=mint">
                    {t.mintIdentity}
                  </a>
                </div>
              </div>
            )}
            <RewardTasks {...ctx} />
            {!!memberId && (
              <>
                <VerificationTasks {...ctx} />
                <Reminders {...ctx} />
              </>
            )}
          </section>
          <ChatMentions {...ctx} />
          {!!memberId && (
            <section>
              <h2 className="section-title">{t.joined}</h2>
              <Joined {...ctx} />
            </section>
          )}
        </>
      )}
    </>
  );
}
