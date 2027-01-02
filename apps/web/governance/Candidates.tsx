import { useBlockQuery, useHistorySnapshot } from '../useBlockQuery';
import { BadgeCheck, ChevronRight, ShieldAlert, ShieldCheck, UserRoundCheck } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { election, totals } from '../../../packages/protocol/verify';
import { previewLeader, shareOf, votes } from '../../../packages/protocol/voting';
import { useSnapshot } from '../actions/shared';
import type { Lang } from '../copy';
import { NumberValue, VoteValue } from '../ui/NumberValue';
import { Load, Sheet } from '../ui/Shared';
import { copy } from './copy';
import {
  joinedRound,
  readCandidates,
  recentDuties,
  voteSources,
  workload,
  type Candidate,
} from './read';
import { Fact, type Context } from './Shared';

interface Props extends Context {
  id: bigint;
  amount: bigint;
  selected?: bigint;
  choose?: (id: bigint) => void;
  warn?: boolean;
}
type Roster = Awaited<ReturnType<typeof readCandidates>>;
type Duties = Awaited<ReturnType<typeof recentDuties>>;

function record(duties: Duties, member: bigint) {
  const actions = duties.filter((r) => r.id === member);
  const due = actions.filter(
    (r) => r.status === election.completed || r.status === election.failed,
  );
  const done = due.filter((r) => r.status === election.completed).length;
  const members = actions.reduce((sum, entry) => sum + totals(entry.progress).scored, 0n);
  return { actions, due: due.length, done, members };
}

function condition(lang: Lang, person: Candidate, roster: Roster) {
  const t = copy[lang];
  if (!roster.leader.id) return t.noVotes;
  if (person.id === roster.leader.id) return roster.status === 1 ? t.leading : t.elected;
  const gap = roster.leader.votes - person.votes;
  return gap ? (
    <>
      {t.toLead} <NumberValue value={gap} lang={lang} />
    </>
  ) : (
    t.tie
  );
}

function Details({
  ctx,
  data,
  id,
  person,
  round,
  duties,
}: Props & { person: Candidate; round: bigint; duties?: Duties }) {
  const t = copy[ctx.lang];
  const [showPower, setShowPower] = useState(false);
  const sources = useSnapshot(ctx, ['gov-sources', round, id, person.id], () =>
    voteSources(ctx, round, id, person.id),
  );
  const joined = useBlockQuery(ctx, {
    queryKey: ['gov-joined', String(id), String(round), String(person.id)],
    queryFn: ({ signal }) => joinedRound(ctx, id, person.id, round, signal),
    staleTime: Infinity,
  });
  const current = round === data.round;
  const history = duties && record(duties, person.id);
  return (
    <div className="gov-profile">
      <p className="ov-prose">{person.description || '—'}</p>
      <Fact label={t.joinedRound}>
        {joined.data ? t.round(joined.data) : joined.isError ? t.readFailed : t.loading}
      </Fact>
      {current && (
        <>
          <Fact label={t.power}>
            <NumberValue value={person.power} lang={ctx.lang} /> ·{' '}
            {data.govTotal > 0n ? (
              <>
                <button
                  type="button"
                  className="number-value"
                  aria-expanded={showPower}
                  onClick={() => setShowPower(!showPower)}
                >
                  {shareOf(person.power, data.govTotal)}
                </button>
                {showPower && (
                  <small>
                    {votes(person.power)} / {votes(data.govTotal)}
                  </small>
                )}
              </>
            ) : (
              '—'
            )}
          </Fact>
          <Fact label={t.minimum}>
            <NumberValue value={data.submitPower} lang={ctx.lang} />
          </Fact>
          <Fact label={t.reference}>
            <NumberValue value={data.reference} lang={ctx.lang} />
          </Fact>
          <Fact label={t.deposit}>
            <NumberValue value={person.stake} lang={ctx.lang} symbol={ctx.symbol} />
          </Fact>
          {!!person.stakeStartRound && (
            <Fact label={t.participationStart}>{t.round(person.stakeStartRound)}</Fact>
          )}
        </>
      )}
      <h3>{t.source}</h3>
      {sources.data ? (
        sources.data.length ? (
          sources.data.map((source) => (
            <Fact key={String(source.id)} label={'#' + source.id}>
              <VoteValue value={source.amount} lang={ctx.lang} />
            </Fact>
          ))
        ) : (
          t.noVotes
        )
      ) : (
        <Load lang={ctx.lang} retry={sources.isError ? () => void sources.refetch() : undefined} />
      )}
      {history && (
        <>
          <h3>{t.duties}</h3>
          {!history.due && <p className="gov-dim">{t.noDuties}</p>}
          {history.actions.map((r) => (
            <div key={String(r.round)}>
              <Fact label={t.round(r.round)}>{t.election[r.status]}</Fact>
              {r.progress.map((group) => (
                <Fact key={String(group.group)} label={'#' + group.group + ' ' + t.verified}>
                  {String(group.verified)} / {String(group.count)} {group.done ? '✓' : ''}
                </Fact>
              ))}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function Comparison({
  ctx,
  data,
  people,
  roster,
  duties,
}: Context & { people: Candidate[]; roster: Roster; duties: Duties }) {
  const t = copy[ctx.lang];
  const ids = people.map((person) => person.id);
  const query = useSnapshot(ctx, ['gov-workload', data.round, ...ids], () =>
    workload(ctx, data.round, ids),
  );
  const load = query.data;
  const history = ids.map((id) => record(duties, id));
  function metric(label: string, value: (person: Candidate, index: number) => ReactNode) {
    return (
      <tr>
        <th scope="row">{label}</th>
        {people.map((person, index) => (
          <td key={String(person.id)}>{value(person, index)}</td>
        ))}
      </tr>
    );
  }
  return (
    <section data-testid="gov-comparison">
      <h3>{t.compareTwo}</h3>
      {!load && (
        <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
      )}
      <table className="gov-compare">
        <thead>
          <tr>
            <th></th>
            {people.map((person) => (
              <th key={String(person.id)} scope="col">
                {person.name} #{String(person.id)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {metric(t.comparison, (person) => (
            <NumberValue value={person.votes} lang={ctx.lang} />
          ))}
          {metric(t.condition, (person) => condition(ctx.lang, person, roster))}
          {metric(t.duties, (_, i) =>
            history[i].due ? history[i].done + ' / ' + history[i].due : t.noDuties,
          )}
          {metric(t.membersScored, (_, i) => String(history[i].members))}
          {load && metric(t.toVerify, (_, i) => String(load[i].remaining))}
          {load && metric(t.nextWins, (_, i) => String(load[i].wins))}
          {metric(t.deposit + ' · ' + ctx.symbol, (person) => (
            <NumberValue value={person.stake} lang={ctx.lang} />
          ))}
          {metric(t.statement, (person) => person.description || '—')}
        </tbody>
      </table>
    </section>
  );
}

function RosterView(
  props: Props & { round: bigint; roster: Roster; select: (id: bigint) => void },
) {
  const { ctx, data, id, round, choose, selected, roster, select } = props;
  const t = copy[ctx.lang];
  const current = round === data.round;
  const [compare, setCompare] = useState<bigint[]>([]);
  const [profile, setProfile] = useState<bigint>();
  const compared = roster.candidates.filter((c) => compare.includes(c.id));
  const duties = useSnapshot(
    ctx,
    ['gov-duties', round, id],
    () => recentDuties(ctx, round, id),
    current && !!roster.candidates.length,
  );
  return (
    <>
      {!current && (
        <Fact label={t.election[roster.status]}>
          {roster.leader.id ? (
            <>
              #{String(roster.leader.id)} ·{' '}
              <VoteValue value={roster.leader.votes} lang={ctx.lang} />
            </>
          ) : (
            '—'
          )}
        </Fact>
      )}
      {!roster.candidates.length && <p>{t.noCandidates}</p>}
      {duties.isError && <Load lang={ctx.lang} retry={() => void duties.refetch()} />}
      {roster.candidates.map((c) => {
        const active = compare.includes(c.id);
        const tier = !c.power
          ? 0
          : c.power >= data.reference
            ? 3
            : c.power >= data.submitPower
              ? 2
              : 1;
        const history = duties.data && record(duties.data, c.id);
        const failed = history && history.done < history.due;
        const expanded = profile === c.id;
        const toggle = () => setProfile(expanded ? undefined : c.id);
        return (
          <section className="gov-candidate" key={String(c.id)} data-testid={'gov-person-' + c.id}>
            <div className="gov-person-row">
              <div className="gov-identity">
                <div className="gov-person-heading">
                  <button
                    type="button"
                    className="gov-name"
                    aria-expanded={expanded}
                    onClick={toggle}
                  >
                    {c.name} #{String(c.id)} <ChevronRight size={14} />
                  </button>
                  {current && (
                    <div className="gov-badges">
                      <button
                        type="button"
                        aria-label={t.powerTier[tier]}
                        title={t.powerTier[tier]}
                        aria-expanded={expanded}
                        onClick={toggle}
                      >
                        <BadgeCheck size={15} />
                      </button>
                      <button
                        type="button"
                        aria-label={t.duties}
                        title={t.duties}
                        aria-expanded={expanded}
                        onClick={toggle}
                        className={
                          failed ? 'gov-danger' : history?.due ? 'gov-complete' : 'gov-dim'
                        }
                      >
                        {failed ? <ShieldAlert size={15} /> : <ShieldCheck size={15} />}
                      </button>
                    </div>
                  )}
                </div>
                <div className="gov-dim">
                  <VoteValue value={c.votes} lang={ctx.lang} /> ·{' '}
                  {!c.listed
                    ? t.exited
                    : !current
                      ? t.pastListed
                      : c.accepts
                        ? t.accepting
                        : t.round(c.failedRounds[0]) + ' ' + t.suspended}
                  {c.id === roster.leader.id && <> · {condition(ctx.lang, c, roster)}</>}
                </div>
              </div>
              <div className="gov-person-actions">
                {current && choose && (
                  <button
                    type="button"
                    disabled={!c.accepts}
                    aria-pressed={selected === c.id}
                    data-testid={'gov-assign-' + id + '-' + c.id}
                    className="gov-action"
                    onClick={() => select(c.id)}
                  >
                    {selected === c.id ? t.selected : t.assign}
                  </button>
                )}
                {current && roster.candidates.length > 1 && (
                  <button
                    type="button"
                    aria-pressed={active}
                    disabled={!active && compared.length === 2}
                    onClick={() =>
                      setCompare(
                        active
                          ? compare.filter((person) => person !== c.id)
                          : [...compared.map((person) => person.id), c.id],
                      )
                    }
                  >
                    {active ? '✓ ' : ''}
                    {t.compare}
                  </button>
                )}
              </div>
            </div>
            {expanded && (
              <>
                {current && (
                  <p>
                    {t.powerTier[tier]}
                    {history && !!history.due && (
                      <>
                        {' '}
                        · {t.duties} {history.done} / {history.due}
                      </>
                    )}
                  </p>
                )}
                {current && c.id !== roster.leader.id && condition(ctx.lang, c, roster)}
                <Details {...props} person={c} duties={duties.data} />
              </>
            )}
          </section>
        );
      })}
      {current && compared.length === 2 && duties.data && (
        <Comparison ctx={ctx} data={data} roster={roster} people={compared} duties={duties.data} />
      )}
    </>
  );
}

export function Candidates(props: Props) {
  const { ctx: live, data, id, amount, selected, choose, warn } = props;
  const [round, setRound] = useState(data.round);
  const ctx = useHistorySnapshot(
    live,
    round < data.round && round + 2n !== data.round ? 'candidates:' + id + ':' + round : undefined,
  );
  const t = copy[ctx.lang];
  const voting = choose && ctx.params.get('view') === 'vote';
  const [open, setOpen] = useState(
    !choose && ctx.params.get('view') === 'candidates' && ctx.params.get('id') === String(id),
  );
  const current = round === data.round;
  const query = useSnapshot(
    ctx,
    ['gov-candidates', round, id],
    async () => ({
      roster: await readCandidates(ctx, round, id),
      data,
      blockNumber: ctx.blockNumber,
      blockHash: ctx.blockHash,
    }),
    open || !!choose,
  );
  const snapshot = query.data;
  const roster = snapshot?.roster;
  const person = roster?.candidates.find((c) => c.id === selected);
  const projection =
    roster && person && amount > 0n ? previewLeader(roster.leader, person, amount) : undefined;
  function close() {
    setRound(data.round);
    setOpen(false);
  }
  function select(member: bigint) {
    choose?.(member);
    close();
  }
  const rounds = new Set([data.round]);
  const end = round + 12n < data.round ? round + 12n : data.round;
  for (let i = end; i > 0n && i > end - 48n; i--) rounds.add(i);
  return (
    <div className="gov-election" id={'gov-choice-' + id}>
      {voting && (
        <label htmlFor={'gov-picker-' + id} id={'gov-support-' + id} className="gov-field-title">
          {t.supportVerifier}
        </label>
      )}
      <button
        type="button"
        id={'gov-picker-' + id}
        aria-labelledby={voting ? 'gov-support-' + id + ' gov-selection-' + id : undefined}
        data-testid={'gov-candidates-' + id}
        className="gov-pick"
        onClick={() => setOpen(true)}
      >
        {voting ? <ShieldCheck size={19} /> : <span>{choose ? t.verifier : t.candidate}</span>}
        <strong id={'gov-selection-' + id}>
          {person
            ? person.name + ' #' + person.id
            : selected === 0n
              ? t.proposalOnly
              : choose
                ? voting
                  ? t.noneSelected
                  : t.select
                : '›'}
        </strong>
        {voting && <ChevronRight size={18} />}
      </button>
      {roster && !roster.candidates.length && <p className="gov-dim">{t.noCandidates}</p>}
      {warn && <p role="alert">{t.missing}</p>}
      {roster && !!selected && !person?.accepts && <p role="alert">{t.unavailable}</p>}
      {projection && (
        <Fact label={t.votesAfter} id={'gov-projected-' + id}>
          <NumberValue value={projection.after} lang={ctx.lang} />
          <small>
            {projection.leads ? (
              t.leading
            ) : projection.difference ? (
              <>
                {t.behind} <NumberValue value={projection.difference} lang={ctx.lang} />
              </>
            ) : (
              t.tie
            )}
          </small>
        </Fact>
      )}
      {open && (
        <Sheet
          title={(choose ? t.supportVerifier : t.candidate) + ' · #' + id}
          close={close}
          lang={ctx.lang}
        >
          <label>
            {t.roundNumber}
            <select
              data-testid="gov-candidate-round"
              value={String(round)}
              onChange={(event) => setRound(BigInt(event.target.value))}
            >
              {[...rounds].map((n) => (
                <option key={String(n)} value={String(n)}>
                  {t.round(n)}
                </option>
              ))}
            </select>
          </label>
          {current && choose && !!roster?.candidates.length && (
            <p className="gov-dim">{t.supportHint}</p>
          )}
          {snapshot ? (
            <RosterView
              key={String(round)}
              {...props}
              ctx={{
                ...ctx,
                blockNumber: snapshot.blockNumber,
                blockHash: snapshot.blockHash,
              }}
              data={snapshot.data}
              round={round}
              roster={snapshot.roster}
              select={select}
            />
          ) : (
            <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
          )}
          {current && choose && (
            <button
              type="button"
              className="gov-proposal-only"
              aria-pressed={selected === 0n}
              data-testid={'gov-only-' + id}
              onClick={() => select(0n)}
            >
              {t.proposalOnly}
            </button>
          )}
          {current && (
            <a
              className="gov-register-link"
              href={
                '#/governance?' + new URLSearchParams([...ctx.params, ['register', String(id)]])
              }
            >
              <UserRoundCheck size={15} /> {t.register}
            </a>
          )}
        </Sheet>
      )}
    </div>
  );
}
