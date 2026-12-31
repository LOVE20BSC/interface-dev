import { useHistorySnapshot } from '../useBlockQuery';
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ChevronRight } from 'lucide-react';
import { positiveId } from '../../../packages/protocol/action';
import type { Member } from '../../../packages/protocol/chat';
import { election } from '../../../packages/protocol/verify';
import type { FeatureProps } from '../feature';
import { useSnapshot } from '../actions/shared';
import { More } from '../chat/Alerts';
import { MemberField } from '../chat/Members';
import { readCandidates, reader } from '../governance/read';
import { NumberValue, VoteValue } from '../ui/NumberValue';
import { Load } from '../ui/Shared';
import { copy } from './copy';
import { Countdown } from './Countdown';
import { draftKey, loadDraft } from './draft';
import { readVerification, type Group, type Verification } from './read';
import { ScoreGroup } from './ScoreGroup';

interface ViewProps {
  ctx: FeatureProps;
  data: Verification;
}

function chooseRound(id: bigint, round: bigint) {
  location.hash = '/verify?id=' + id + '&round=' + round;
}

function Rounds({ ctx, data }: ViewProps) {
  const t = copy[ctx.lang];
  const { id, round, current, created } = data;
  const [input, setInput] = useState(String(round));
  const typed = positiveId(input);
  const options: bigint[] = [];
  if (current - created < 200n) {
    for (let r = current; r >= created; r--) options.push(r);
  }
  return (
    <header className="verify-clock card">
      {options.includes(round) ? (
        <select
          data-testid="verify-round"
          aria-label={t.roundLabel}
          value={String(round)}
          onChange={(e) => chooseRound(id, BigInt(e.target.value))}
        >
          {options.map((value) => (
            <option key={String(value)} value={String(value)}>
              {t.round(value)}
            </option>
          ))}
        </select>
      ) : (
        <form
          className="verify-row"
          onSubmit={(event) => {
            event.preventDefault();
            if (typed && typed <= current && typed >= created) chooseRound(id, typed);
          }}
        >
          <label>
            {t.roundLabel}{' '}
            <input
              inputMode="numeric"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              data-testid="verify-round"
            />
          </label>
          <button
            className="icon-button"
            aria-label={t.find}
            disabled={!typed || typed > current || typed < created}
          >
            <ArrowRight size={16} />
          </button>
        </form>
      )}
      {data.active ? (
        <Countdown ctx={ctx} />
      ) : (
        current >= created && (
          <button className="link" onClick={() => chooseRound(id, current)}>
            {t.currentRound} · {String(current)}
          </button>
        )
      )}
    </header>
  );
}

function RoundCandidates({ ctx, data }: ViewProps) {
  const t = copy[ctx.lang];
  const [open, setOpen] = useState(false);
  const { id, round } = data;
  const query = useSnapshot(
    ctx,
    ['verify-candidates', round, id],
    () => readCandidates(ctx, round, id),
    open,
  );
  return (
    <div>
      <div className="verify-row verify-links">
        <button className="link" onClick={() => setOpen(!open)} aria-expanded={open}>
          {t.candidateLink}
          <ChevronRight size={14} />
        </button>
        {data.submittedNow && (
          <a className="link" href={'#/governance?view=candidates&id=' + id}>
            {t.currentCandidates}
            <ChevronRight size={14} />
          </a>
        )}
        <a className="link" href={'#/actions?id=' + id + '&tab=history&round=' + round}>
          {t.historyLink}
          <ChevronRight size={14} />
        </a>
      </div>
      {open &&
        (!query.data ? (
          <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
        ) : query.data.candidates.length ? (
          query.data.candidates.map((person) => (
            <div className="verify-candidate" key={String(person.id)}>
              <div className="verify-row">
                <strong>
                  {person.name} #{String(person.id)}
                </strong>
                <span>
                  <VoteValue value={person.votes} lang={ctx.lang} />
                </span>
              </div>
              <small>
                {person.id === data.election?.id && t.elected + ' · '}
                {person.description}
              </small>
            </div>
          ))
        ) : (
          <p className="verify-muted">{t.noCandidates}</p>
        ))}
    </div>
  );
}

function Summary({ ctx, data }: ViewProps) {
  const t = copy[ctx.lang];
  const {
    id,
    proposal,
    round,
    groups,
    completed,
    members,
    scored,
    score,
    complete,
    election: result,
  } = data;
  const overdue = result?.status === election.failed;
  return (
    <section className="card verify-stack">
      <h2>
        {proposal.body.title} <span className="verify-muted">#{String(id)}</span>
      </h2>
      {!result ? (
        <p className="verify-muted">{!round || round > data.current ? t.future : t.notCreated}</p>
      ) : (
        <>
          <div className="verify-row">
            <strong
              className={complete ? 'verify-good' : overdue ? 'verify-warn' : ''}
              data-testid="verify-status"
            >
              {complete ? t.complete : overdue ? t.expired : t.election[result.status]}
            </strong>
            {!!result.id && (
              <span className="verify-muted">
                {result.name} #{String(result.id)} ·{' '}
                <VoteValue value={result.votes} lang={ctx.lang} />
              </span>
            )}
          </div>
          {!!groups.length && (
            <>
              <div className="verify-stats">
                <span>
                  {t.groupLabel}
                  <strong data-testid="verify-groups">
                    {completed} / {groups.length}
                  </strong>
                </span>
                <span>
                  {t.members}
                  <strong data-testid="verify-members">
                    {String(scored)} / {String(members)}
                  </strong>
                </span>
                <span>
                  {t.totalScore}
                  <strong data-testid="verify-total">
                    <NumberValue value={score} decimals={data.asset.decimals} lang={ctx.lang} />
                  </strong>
                </span>
              </div>
              <progress value={completed} max={groups.length} aria-label={t.progress} />
            </>
          )}
          {data.active && result.status === election.pending && !data.canScore && (
            <p className="verify-muted">{t.notDuty}</p>
          )}
          <RoundCandidates ctx={ctx} data={data} />
        </>
      )}
    </section>
  );
}

type Enter = (group: Group, focus?: bigint) => void;
function Locate({ ctx, data, enter }: { enter: Enter } & ViewProps) {
  const t = copy[ctx.lang];
  const [member, setMember] = useState<Member>();
  const { id, round, groups } = data;
  const query = useSnapshot(
    ctx,
    ['verify-position', round, id, member?.id ?? 0n],
    () =>
      reader(ctx)<[bigint, bigint]>('GroupJoin', 'memberPosition', [
        ctx.token,
        round,
        id,
        member?.id,
      ]),
    !!member,
  );
  const [groupId, position] = query.data ?? [0n, 0n];
  const direct = groups.find((group) => group.id === member?.id);
  const match = groups.find((group) => group.id === groupId);
  return (
    <div className="verify-search verify-stack">
      <h3>{t.locateMember}</h3>
      {member ? (
        <>
          <div className="verify-row">
            <span>
              {member.name} #{String(member.id)}
            </span>
            <button className="link" onClick={() => setMember(undefined)}>
              {t.reset}
            </button>
          </div>
          {direct && (
            <button className="link verify-row" onClick={() => enter(direct)}>
              {t.groupLabel} #{String(direct.id)}
              <ChevronRight size={16} />
            </button>
          )}
          {!query.data ? (
            <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
          ) : match ? (
            <button
              className="link verify-row"
              data-testid="verify-locate"
              onClick={() => enter(match, member.id)}
            >
              {match.name} #{String(match.id)} · {t.position(position)}
              <ChevronRight size={16} />
            </button>
          ) : groupId ? (
            <a className="link" href={'#/actions?id=' + id + '&tab=history&round=' + round}>
              {t.outside} · {t.historyLink}
            </a>
          ) : (
            !direct && <p className="verify-muted">{t.missing}</p>
          )}
        </>
      ) : (
        <MemberField ctx={ctx} button={t.locate} select={setMember} />
      )}
    </div>
  );
}

function Queue({ ctx, data }: ViewProps) {
  const t = copy[ctx.lang];
  const { id, round, groups, canScore } = data;
  const [filter, setFilter] = useState<'unfinished' | 'all' | 'done'>(
    canScore ? 'unfinished' : 'all',
  );
  const [size, setSize] = useState(6);
  const scroll = useRef(0);
  const selected = positiveId(ctx.params.get('group'));
  const group = groups.find((item) => item.id === selected);
  useEffect(() => {
    if (!selected && scroll.current) window.scrollTo(0, scroll.current);
  }, [selected]);
  const enter: Enter = (item, focus) => {
    scroll.current = window.scrollY;
    location.hash =
      '/verify?id=' +
      id +
      '&round=' +
      round +
      '&group=' +
      item.id +
      (focus ? '&member=' + focus : '');
  };
  const rows = groups
    .filter((item) => filter === 'all' || item.done === (filter === 'done'))
    .map((item) => ({
      item,
      draft: canScore && !item.done && !!loadDraft(draftKey(ctx, id, round, item)),
      left: item.count - item.verified,
    }));
  rows.sort(
    (a, b) =>
      Number(a.item.done) - Number(b.item.done) ||
      Number(b.draft) - Number(a.draft) ||
      Number(a.left - b.left),
  );
  return (
    <>
      {group && <ScoreGroup ctx={ctx} data={data} group={group} key={String(group.id)} />}
      <div hidden={!!group}>
        <div className="verify-stack">
          <Summary ctx={ctx} data={data} />
          {selected && !group && <p className="verify-muted">{t.missing}</p>}
          {!!groups.length && (
            <>
              <Locate ctx={ctx} data={data} enter={enter} />
              <div className="verify-tabs">
                {(['unfinished', 'all', 'done'] as const).map((value) => (
                  <button
                    key={value}
                    aria-pressed={value === filter}
                    onClick={() => {
                      setSize(6);
                      setFilter(value);
                    }}
                  >
                    {t[value]}
                  </button>
                ))}
              </div>
              {!rows.length && <p className="notice">{t.noGroups}</p>}
              {rows.slice(0, size).map(({ item, draft, left }) => (
                <button
                  className="card verify-group"
                  key={String(item.id)}
                  onClick={() => enter(item)}
                  data-testid={'verify-group-' + item.id}
                >
                  <span>
                    <strong>
                      {item.name} #{String(item.id)}
                    </strong>
                    <small className={item.done ? 'verify-good' : 'verify-muted'}>
                      {draft && <b className="link">{t.draft} · </b>}
                      {item.count
                        ? String(item.verified) +
                          ' / ' +
                          item.count +
                          ' · ' +
                          (item.done ? t.done : t.leftMembers(left))
                        : item.done
                          ? t.emptyDone
                          : t.empty}
                    </small>
                  </span>
                  <span className="link">
                    {item.done || !canScore
                      ? t.review
                      : !item.count
                        ? t.emptyConfirm
                        : draft || item.verified
                          ? t.resume
                          : t.start}
                    <ChevronRight size={16} />
                  </span>
                </button>
              ))}
              {!group && rows.length > size && (
                <More label={t.moreRows} load={() => setSize(size + 6)} />
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}

export function RoundView({ ctx, id, round }: { ctx: FeatureProps; id: bigint; round?: bigint }) {
  const t = copy[ctx.lang];
  const source = useHistorySnapshot(
    ctx,
    round && round + 2n < ctx.phase ? 'verify:' + id + ':' + round : undefined,
  );
  const query = useSnapshot(source, ['verify', id, round ?? 'latest'], () =>
    readVerification(source, id, round),
  );
  if (query.data === undefined)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  if (!query.data) return <p className="notice">{t.invalid}</p>;
  const data = query.data;
  const snapshot = { ...ctx, blockNumber: data.blockNumber, blockHash: data.blockHash };
  return (
    <>
      <Rounds key={String(data.round)} ctx={ctx} data={data} />
      <Queue ctx={snapshot} data={data} key={String(data.round)} />
      <a className="verify-home link" href="#/verify">
        {t.allVerifications}
        <ChevronRight size={15} />
      </a>
    </>
  );
}
