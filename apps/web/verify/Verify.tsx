import { useState } from 'react';
import { ChevronRight, ClipboardCheck, ShieldCheck } from 'lucide-react';
import { positiveId } from '../../../packages/protocol/action';
import { compactNumber } from '../../../packages/protocol/numbers';
import { election } from '../../../packages/protocol/verify';
import type { FeatureProps } from '../feature';
import { copy as shared } from '../copy';
import { NumberValue, VoteValue } from '../ui/NumberValue';
import { Load, Sheet } from '../ui/Shared';
import { useSnapshot } from '../actions/shared';
import { Registration } from '../governance/Registration';
import { copy } from './copy';
import { Countdown } from './Countdown';
import { RoundView } from './RoundView';
import { readBallots, readDuties, readPersonal } from './read';
import '../overview/overview.css';
import '../governance/governance.css';
import './verify.css';

function useDuties(ctx: FeatureProps, enabled = true) {
  return useSnapshot(ctx, ['verify-duties'], () => readDuties(ctx), enabled && ctx.phase > 2n);
}

export function VerificationTasks(ctx: FeatureProps) {
  const t = copy[ctx.lang];
  const query = useDuties(ctx, !!ctx.memberId);
  if (!ctx.memberId || ctx.phase < 3n) return null;
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const { round, rows } = query.data;
  return (
    <>
      {rows
        .filter((row) => row.pending)
        .map(({ id, title }) => (
          <a
            className="card pending-share verify-task"
            key={String(id)}
            href={'#/verify?id=' + id + '&round=' + round}
            data-testid={'verify-task-' + id}
          >
            <ClipboardCheck size={22} />
            <div>
              <span>
                {t.todo} · {t.round(round)} · {t.remaining} {ctx.remaining.toLocaleString(ctx.lang)}
              </span>
              <strong>
                {title} #{String(id)}
              </strong>
            </div>
            <ChevronRight size={18} />
          </a>
        ))}
    </>
  );
}

function Personal({ ctx }: { ctx: FeatureProps }) {
  const t = copy[ctx.lang];
  const query = useSnapshot(ctx, ['verify-personal'], () => readPersonal(ctx));
  const [opened, setOpened] = useState<bigint>();
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  // Keep the opened registration mounted until its receipt is dismissed.
  const entries = query.data.filter(({ id, me }) => me || id === opened);
  return (
    <div className="ov-root gov">
      {!entries.length && <p className="notice">{t.noRoles}</p>}
      {entries.map(({ id, title, me }) => (
        <div key={String(id)} className="gov-card">
          <h3>
            {title} #{String(id)}
          </h3>
          {me && (
            <p className={me.failedRounds.length ? 'error-msg' : 'gov-dim'}>
              {me.failedRounds.length
                ? t.round(me.failedRounds[0]) + ' · ' + t.suspended
                : me.listed
                  ? t.accepting
                  : me.stakeStartRound
                    ? t.settling
                    : t.exited}
            </p>
          )}
          <p>
            {t.held} ·{' '}
            <NumberValue
              value={me?.stake ?? 0n}
              decimals={18}
              lang={ctx.lang}
              symbol={ctx.symbol}
            />
          </p>
          <p>
            {t.mineVotes} · <VoteValue value={me?.votes ?? 0n} lang={ctx.lang} />
          </p>
          <button
            aria-expanded={opened === id}
            onClick={() => setOpened(opened === id ? undefined : id)}
          >
            {t.manage}
            <ChevronRight size={15} />
          </button>
          {opened === id && <Registration ctx={ctx} id={id} />}
        </div>
      ))}
    </div>
  );
}

function Board({ ctx }: { ctx: FeatureProps }) {
  const t = copy[ctx.lang];
  const ballots = useSnapshot(ctx, ['verify-ballots'], () => readBallots(ctx));
  const duties = useDuties(ctx);
  const [personal, setPersonal] = useState(false);
  return (
    <>
      <section className="verify-clock card">
        <strong data-testid="overview-round">{shared[ctx.lang].phaseLabel(ctx.phase)}</strong>
        <Countdown ctx={ctx} />
      </section>
      <div className="verify-columns">
        <section data-testid="verify-ballots">
          <h2>
            {t.votingNow}
            <small>{t.round(ctx.phase)}</small>
          </h2>
          {!ballots.data ? (
            <Load
              lang={ctx.lang}
              retry={ballots.isError ? () => void ballots.refetch() : undefined}
            />
          ) : ballots.data.rows.length ? (
            ballots.data.rows.map(({ title, id, me, leader, votes: top }) => (
              <a
                className="card"
                data-testid={'verify-voting-' + id}
                key={String(id)}
                href={'#/governance?view=candidates&id=' + id}
              >
                <strong>
                  {title} <small>#{String(id)}</small>
                </strong>
                {me && (
                  <b className={me.failedRounds.length ? 'verify-warn' : 'verify-good'}>
                    {me.failedRounds.length
                      ? t.suspended
                      : me.listed
                        ? t.receiving
                        : me.stakeStartRound
                          ? t.settling
                          : t.exited}{' '}
                    · {t.votes(compactNumber(me.votes))}
                  </b>
                )}
                <small>
                  {leader
                    ? t.leading + ' #' + leader + ' · ' + t.votes(compactNumber(top))
                    : t.noVotes}
                </small>
                <span className="link">
                  {t.candidateLink}
                  <ChevronRight size={14} />
                </span>
              </a>
            ))
          ) : (
            <p className="notice">{t.nothing}</p>
          )}
        </section>
        <section data-testid="verify-duties">
          <h2>
            {t.verifying}
            <small>{duties.data && t.round(duties.data.round)}</small>
          </h2>
          {ctx.phase < 3n ? (
            <p className="notice">{t.notStarted}</p>
          ) : !duties.data ? (
            <Load
              lang={ctx.lang}
              retry={duties.isError ? () => void duties.refetch() : undefined}
            />
          ) : duties.data.rows.length ? (
            duties.data.rows.map(({ id, title, mine, election: result, pending }) => (
              <a
                className="card"
                data-testid={'verify-action-' + id}
                key={String(id)}
                href={'#/verify?id=' + id + '&round=' + duties.data.round}
              >
                <strong>
                  {title} <small>#{String(id)}</small>
                </strong>
                {!!result.id && (
                  <b className={mine ? 'verify-good' : ''}>
                    {mine ? t.mineElected : t.elected} #{String(result.id)}
                  </b>
                )}
                <small>
                  {result.status === election.completed ? t.complete : t.election[result.status]}
                </small>
                <span className="link">
                  {pending ? t.start : t.progress}
                  <ChevronRight size={14} />
                </span>
              </a>
            ))
          ) : (
            <p className="notice">{t.nothing}</p>
          )}
        </section>
      </div>
      <button
        className="card verify-stake"
        data-testid="verify-stake"
        onClick={() => (ctx.memberId ? setPersonal(true) : ctx.pick())}
      >
        <ShieldCheck size={21} />
        <span>
          {t.myStake}
          <strong>
            {ctx.memberId
              ? ballots.data?.stake === undefined
                ? '—'
                : compactNumber(ballots.data.stake) + ' ' + ctx.symbol
              : t.choose}
          </strong>
        </span>
        <span className="link">
          {t.myRoles}
          <ChevronRight size={16} />
        </span>
      </button>
      {personal && (
        <Sheet title={t.myRoles} lang={ctx.lang} close={() => setPersonal(false)}>
          <Personal ctx={ctx} />
        </Sheet>
      )}
    </>
  );
}

export default function Verify(ctx: FeatureProps) {
  const t = copy[ctx.lang];
  const id = positiveId(ctx.params.get('id'));
  const round = positiveId(ctx.params.get('round'));
  if (!ctx.phase) return <p className="notice">{shared[ctx.lang].before}</p>;
  if ((!id && ctx.params.has('id')) || (!round && ctx.params.has('round')))
    return <p className="notice">{t.invalid}</p>;
  return (
    <div className="verify-root" key={[ctx.token, ctx.account, ctx.memberId, id].join(':')}>
      {id ? <RoundView ctx={ctx} id={id} round={round} /> : <Board ctx={ctx} />}
    </div>
  );
}
