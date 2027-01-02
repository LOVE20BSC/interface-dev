import { useRef, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import type { Hex } from 'viem';
import { positiveId } from '../../../packages/protocol/action';
import { canSubmit, election, parseScores, validScore } from '../../../packages/protocol/verify';
import { groupMember } from '../actions/historyRead';
import { Amount, Fields, useSnapshot } from '../actions/shared';
import { More } from '../chat/Alerts';
import type { FeatureProps } from '../feature';
import { NumberValue } from '../ui/NumberValue';
import { AddressCopy, Load } from '../ui/Shared';
import { copy } from './copy';
import { draftKey, loadDraft, saveDraft, type Draft } from './draft';
import { readRoster, type Group, type Verification } from './read';
import { confirmScores, scoreFailure, sendScores, type Submission } from './transactions';

interface Props {
  ctx: FeatureProps;
  data: Verification;
  group: Group;
}
interface Editor {
  value: string;
  change: (value: string) => void;
  busy: boolean;
}

function MemberRow({
  ctx,
  data,
  group,
  member,
  index,
  focus,
  editor,
  preview,
}: Props & { member: bigint; index: number; focus?: bigint; editor?: Editor; preview?: bigint }) {
  const t = copy[ctx.lang];
  const query = useSnapshot(ctx, ['group-member', data.round, data.id, member], () =>
    groupMember(ctx, data.id, data.round, member),
  );
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const {
    name,
    fields,
    origin: [score, verified],
    position,
    final: [weighted],
  } = query.data;
  const amount = position.ownAmount + position.providerAmount;
  const invalid = !!editor?.value && !validScore(editor.value);
  return (
    <article
      className="verify-member verify-stack"
      data-testid={'verify-member-' + member}
      data-located={focus === member}
    >
      <div className="verify-row">
        <strong>
          {name} #{String(member)}
        </strong>
        <small className="verify-muted">{t.position(BigInt(index + 1))}</small>
      </div>
      <Fields data={fields} />
      <small className="verify-muted">
        {t.amount} · <Amount value={amount} asset={data.asset} lang={ctx.lang} />
      </small>
      {verified ? (
        <div className="verify-result">
          <span>
            {t.score} <b>{String(score)}</b>
          </span>
          <span>
            {t.weighted}{' '}
            <b>
              <NumberValue value={weighted} decimals={data.asset.decimals} lang={ctx.lang} />
            </b>
          </span>
        </div>
      ) : editor ? (
        <>
          <div className="verify-score">
            <label>
              {t.score}
              <input
                inputMode="numeric"
                placeholder="0–100"
                data-testid={'verify-score-' + member}
                value={editor.value}
                disabled={editor.busy}
                aria-invalid={invalid}
                onChange={(e) => editor.change(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="link"
              data-testid={'verify-full-' + member}
              disabled={editor.busy}
              onClick={() => editor.change('100')}
            >
              {t.full} 100
            </button>
          </div>
          {invalid && <small className="verify-warn">{t.invalidScore}</small>}
        </>
      ) : (
        <span className="verify-muted">
          {preview === undefined ? t.unscored : t.score + ' · ' + preview}
        </span>
      )}
      {position.groupId !== group.id && <p className="verify-warn">{t.changed}</p>}
    </article>
  );
}

interface FormProps extends Props {
  roster: bigint[];
  busy: boolean;
  send: (submission: Submission) => void;
}

function Form({ ctx, data, group, roster, busy, send }: FormProps) {
  const t = copy[ctx.lang];
  const { id, round, canScore } = data;
  const key = draftKey(ctx, id, round, group);
  const editable = canScore && !group.done;
  const [draft, setDraft] = useState<Draft>(
    () => loadDraft(key) ?? { mode: 'perMember', scores: {}, paste: '' },
  );
  const pasted = draft.mode === 'paste';
  const [all, setAll] = useState(!editable);
  const [size, setSize] = useState(6);
  const start = Number(group.verified);
  const pending = roster.slice(start);
  const { scores, issue } = parseScores(pending, pasted ? draft.paste : draft.scores);
  const focus = positiveId(ctx.params.get('member'));
  const found = focus ? roster.indexOf(focus) : -1;
  const offset = all ? 0 : start;
  const visible = roster.slice(offset, offset + size);
  const ready = canSubmit(group, scores) && !issue;
  function change(update: Partial<Draft>) {
    const next = { ...draft, ...update };
    setDraft(next);
    saveDraft(key, next);
  }
  function submit() {
    if (ready && editable && !busy)
      send({ id, round, group, scores, members: pending.slice(0, scores.length) });
  }
  if (!group.count)
    return (
      <section className="card verify-stack">
        <p>{group.done ? t.emptyDone : t.emptyHelp}</p>
        {editable && (
          <button
            className="cta"
            data-testid="verify-confirm-empty"
            disabled={busy}
            onClick={submit}
          >
            {t.emptyConfirm}
          </button>
        )}
      </section>
    );
  const showPrior = editable && start > 0;
  return (
    <>
      {editable && (
        <>
          <div className="verify-tabs">
            {(['perMember', 'paste'] as const).map((mode) => (
              <button
                key={mode}
                disabled={busy}
                data-testid={'verify-' + mode}
                aria-pressed={draft.mode === mode}
                onClick={() => change({ mode })}
              >
                {t[mode]}
              </button>
            ))}
          </div>
          {pasted && (
            <label className="verify-stack">
              {t.example}
              <textarea
                data-testid="verify-input"
                value={draft.paste}
                rows={4}
                disabled={busy}
                placeholder={String(pending[0]) + ' 100'}
                onChange={(e) => change({ paste: e.target.value })}
              />
            </label>
          )}
          <div className="verify-row verify-muted">
            <span>
              {t.nextMember} #{String(pending[0])}
            </span>
            {showPrior && (
              <button
                className="link"
                onClick={() => {
                  setSize(6);
                  setAll(!all);
                }}
              >
                {all ? t.resume : t.showAll}
              </button>
            )}
            {!!(draft.paste || Object.values(draft.scores).some(Boolean)) && (
              <small>{t.saved}</small>
            )}
          </div>
        </>
      )}
      {found >= 0 && focus && !visible.includes(focus) && (
        <section className="card">
          <MemberRow
            ctx={ctx}
            data={data}
            group={group}
            member={focus}
            index={found}
            focus={focus}
          />
        </section>
      )}
      <section className="card verify-roster">
        {visible.map((member, i) => {
          const index = offset + i;
          const editor =
            editable && !pasted && index >= start
              ? {
                  value: draft.scores[String(member)] ?? '',
                  busy,
                  change: (value: string) =>
                    change({ scores: { ...draft.scores, [String(member)]: value } }),
                }
              : undefined;
          return (
            <MemberRow
              key={String(member)}
              ctx={ctx}
              data={data}
              group={group}
              member={member}
              index={index}
              focus={focus}
              editor={editor}
              preview={pasted ? scores[index - start] : undefined}
            />
          );
        })}
        {offset + size < roster.length && (
          <More label={t.moreRows} load={() => setSize(size + 6)} />
        )}
      </section>
      {editable && (
        <div className="verify-submit">
          {issue && (
            <p role="alert" className="verify-warn">
              {pasted && t.line(issue.line) + ' · '}
              {t[issue.reason]}
              {issue.expected && ' #' + issue.expected}
            </p>
          )}
          <button
            className="cta"
            data-testid="verify-submit"
            disabled={busy || !ready}
            onClick={submit}
          >
            {busy ? t.pendingTx : t.sendBatch(scores.length)}
          </button>
        </div>
      )}
    </>
  );
}

export function ScoreGroup({ ctx, data, group }: Props) {
  const t = copy[ctx.lang];
  const { id, round } = data;
  const [state, setState] = useState<{
    busy?: boolean;
    hash?: Hex;
    error?: string;
    success?: boolean;
  }>({});
  const lock = useRef(false);
  const query = useSnapshot(ctx, ['verify-roster', id, round, group.id], () =>
    readRoster(ctx, id, round, group),
  );
  async function send(batch: Submission) {
    if (lock.current || !data.canScore) return;
    lock.current = true;
    setState({ busy: true });
    let hash: Hex | undefined;
    try {
      hash = await sendScores(ctx, batch);
      await confirmScores(ctx, batch, hash);
      saveDraft(draftKey(ctx, id, round, group));
      setState({ hash, success: true, busy: true });
      window.scrollTo(0, 0);
    } catch (error) {
      const { code, reason } = scoreFailure(error);
      const message = t[code as keyof typeof t];
      setState({
        hash,
        error: hash
          ? t.unverified
          : typeof message === 'string'
            ? message
            : [t.failedTx, reason].filter(Boolean).join(' '),
      });
    } finally {
      await ctx.refresh().catch(() => setState((prev) => ({ ...prev, error: t.readFailed })));
      lock.current = false;
      setState((prev) => ({ ...prev, busy: false }));
    }
  }
  // A phase change reloads this view, including when an already-sent transaction reverts.
  const expiredDuty =
    data.election?.status === election.failed && data.election.id === ctx.memberId && !group.done;
  const error = expiredDuty ? t.roundChanged : state.error;
  return (
    <>
      <a className="link verify-back" href={'#/verify?id=' + id + '&round=' + round}>
        <ChevronLeft size={16} />
        {t.back}
      </a>
      <header className="verify-stack">
        <small className="verify-muted">
          {data.proposal.body.title} #{String(id)}
        </small>
        <div className="verify-row">
          <h2>
            {group.name} #{String(group.id)}
          </h2>
          <strong className={group.done ? 'verify-good' : ''} data-testid="verify-group-progress">
            {String(group.verified)} / {String(group.count)}
          </strong>
        </div>
        {!data.active && (
          <span className="verify-muted">{data.complete ? t.complete : t.expired}</span>
        )}
        {data.schema[0].length > 0 && (
          <details className="verify-muted">
            <summary>{t.details}</summary>
            <p>{data.proposal.body.details}</p>
            {data.schema[0].map((label, i) => (
              <p key={i}>
                {label} · {data.schema[1][i]}
              </p>
            ))}
          </details>
        )}
      </header>
      {(state.hash || error || state.busy) && (
        <div className="verify-row" role={error ? 'alert' : 'status'}>
          {state.success ? (
            <strong className="verify-good" data-testid="verify-success">
              {group.count ? t.recordedScores : t.emptyDone}
            </strong>
          ) : (
            state.busy && t.pendingTx
          )}
          {error && <span className="verify-warn">{error}</span>}
          {state.hash && <AddressCopy value={state.hash} lang={ctx.lang} />}
        </div>
      )}
      {query.data ? (
        <Form
          key={String(group.verified) + '-' + group.done}
          ctx={ctx}
          data={data}
          group={group}
          roster={query.data}
          busy={!!state.busy}
          send={(batch) => void send(batch)}
        />
      ) : (
        <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
      )}
    </>
  );
}
