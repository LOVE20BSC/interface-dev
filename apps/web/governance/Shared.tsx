import { useSnapshot } from '../actions/shared';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import type { Hex } from 'viem';
import { compactNumber } from '../../../packages/protocol/numbers';
import { shareOf } from '../../../packages/protocol/voting';
import type { FeatureProps } from '../feature';
import { readElection, type Row } from '../overview/read';
import { NumberValue, PercentValue, VoteValue } from '../ui/NumberValue';
import { AddressCopy, Load } from '../ui/Shared';
import { copy } from './copy';
import { Help } from './ProposalHelp';
import type { Dashboard } from './read';
import { confirmLogs, request, revertReason, type Operation } from './transactions';
import { Parameters } from './Parameters';

export interface Context {
  ctx: FeatureProps;
  data: Dashboard;
}
export function Fact({
  label,
  children,
  id,
}: {
  label: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  return (
    <div className="ov-info">
      <span>{label}</span>
      <strong data-testid={id}>{children}</strong>
    </div>
  );
}

export function useTransaction(ctx: FeatureProps) {
  const [state, setState] = useState<{
    busy?: boolean;
    error?: string;
    hash?: Hex;
    confirmed?: Operation['type'];
    id?: bigint;
  }>({});
  const lock = useRef(false);
  const t = copy[ctx.lang];
  async function send(op: Operation, round: bigint) {
    if (lock.current) return;
    if (!ctx.memberId) {
      ctx.pick();
      return;
    }
    lock.current = true;
    setState({ busy: true });
    let hash: Hex | undefined;
    try {
      hash = await ctx.send(request(ctx, round, op));
      const receipt = await ctx.client.getTransactionReceipt({ hash });
      const id = confirmLogs(ctx, round, op, receipt.logs);
      setState({ hash, confirmed: op.type, id });
      return true;
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      const label = t[code as keyof typeof t];
      const message =
        typeof label === 'string'
          ? label
          : [t.failedTx, revertReason(error)].filter(Boolean).join(' ');
      setState({ hash, error: hash ? t.unverified : message });
    } finally {
      if (hash) await ctx.refresh().catch(() => setState((s) => ({ ...s, error: t.readFailed })));
      lock.current = false;
    }
  }
  const status = state.busy ? (
    <p className="gov-notice" role="status">
      {t.pendingTx}
    </p>
  ) : (
    (state.error || state.hash) && (
      <div className="gov-notice" role={state.error ? 'alert' : 'status'}>
        {state.confirmed && (
          <strong data-testid="gov-success">
            {state.confirmed === 'vote'
              ? t.voteSuccess
              : state.confirmed === 'create'
                ? t.created
                : t.submitSuccess}
            {state.id ? ' #' + state.id : ''}
          </strong>
        )}
        {state.error && <span>{state.error}</span>}
        {state.hash && (
          <>
            <AddressCopy value={state.hash} lang={ctx.lang} />
            {state.id && (
              <a href={'#/governance?view=vote&id=' + state.id}>
                {t.vote} #{String(state.id)}
              </a>
            )}
            <a href={'#/governance?view=mine&round=' + ctx.phase}>{t.history}</a>
          </>
        )}
      </div>
    )
  );
  return { send, status, busy: !!state.busy, clear: () => setState({}) };
}

export function Election({ ctx, row, round }: { ctx: FeatureProps; row: Row; round: bigint }) {
  const t = copy[ctx.lang];
  const query = useSnapshot(ctx, ['gov-election', row.head.id, round], async () => ({
    ...(await readElection(ctx, row, round)),
    myVotes: row.myVotes ?? 0n,
  }));
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const { id, name, votes: amount, status, choices } = query.data;
  const unassigned = query.data.myVotes - choices.reduce((n, c) => n + c.votes, 0n);
  return (
    <div className="ov-facts">
      <Fact label={t.verifier}>{t.election[status]}</Fact>
      {id > 0n && (
        <Fact label={status === 1 ? t.leading : t.elected}>
          {name} #{String(id)}
          <small>
            <VoteValue value={amount} lang={ctx.lang} />
          </small>
        </Fact>
      )}
      {!!query.data.myVotes && (
        <Fact label={t.choice}>
          {choices.map((c) => (
            <span className="ov-choice" key={String(c.id)}>
              {c.name} #{String(c.id)} · <VoteValue value={c.votes} lang={ctx.lang} />
            </span>
          ))}
          {unassigned > 0n && (
            <span className="ov-choice">
              {t.proposalOnly} · <VoteValue value={unassigned} lang={ctx.lang} />
            </span>
          )}
        </Fact>
      )}
    </div>
  );
}

export function ProposalSource({ ctx, row }: { ctx: FeatureProps; row: Row }) {
  const t = copy[ctx.lang];
  const { head, submitter } = row;
  return (
    <>
      <Fact
        label={
          <>
            {t.author}
            <Help lang={ctx.lang} topic="author" />
          </>
        }
      >
        #{String(head.author)}
      </Fact>
      {head.createAtBlock !== undefined && (
        <Fact
          label={
            <>
              {t.createdAt}
              <Help lang={ctx.lang} topic="createdAt" />
            </>
          }
        >
          {String(head.createAtBlock)}
        </Fact>
      )}
      {!!submitter && (
        <Fact
          label={
            <>
              {t.submitter}
              <Help lang={ctx.lang} topic="submitter" />
            </>
          }
        >
          #{String(submitter)}
        </Fact>
      )}
    </>
  );
}

export function Execution({ ctx, row }: { ctx: FeatureProps; row: Row }) {
  const t = copy[ctx.lang];
  const { body } = row;
  return (
    <>
      <Fact
        label={
          <>
            {body.executorMode === 1 ? t.executor : t.address}
            <Help lang={ctx.lang} topic={body.executorMode === 1 ? 'executor' : 'address'} />
          </>
        }
      >
        <span className="gov-address-value">{body.executor}</span>
      </Fact>
      <Parameters ctx={ctx} row={row} />
    </>
  );
}

export function Reference({ ctx, data }: Context) {
  const t = copy[ctx.lang];
  return (
    <Fact label={t.reference} id="gov-reference">
      <VoteValue value={data.reference} lang={ctx.lang} /> ·{' '}
      <PercentValue ratio={data.ratio} lang={ctx.lang} />
    </Fact>
  );
}

export function SingleProposal({
  ctx,
  data,
  row,
  children,
  mode,
}: Context & { row: Row; children: ReactNode; mode: 'endorse' | 'vote' }) {
  const t = copy[ctx.lang];
  const expandInfo = mode === 'endorse';
  return (
    <article className="gov-single" data-testid={'gov-row-' + row.head.id}>
      <h3>
        {row.body.title}
        {expandInfo && <Help lang={ctx.lang} topic="title" />}
      </h3>
      {children}
      <section className="gov-content">
        <h3>
          {t.details}
          {expandInfo && <Help lang={ctx.lang} topic="details" />}
        </h3>
        <p className="ov-prose">{row.body.details || t.noDetails}</p>
        {row.kind === 'other' && row.body.executorMode === 1 && (
          <p className="gov-dim">{t.unadapted}</p>
        )}
        {!!row.submitter && (
          <div className="ov-facts">
            <h3>{t.voteStats}</h3>
            <Fact label={t.share}>
              <VoteValue value={row.votes} lang={ctx.lang} />
              {data.totalVotes !== undefined && ' · ' + shareOf(row.votes, data.totalVotes)}
            </Fact>
            {row.myVotes !== undefined && (
              <Fact label={t.myVotes}>
                {' '}
                <NumberValue value={row.myVotes} lang={ctx.lang} />
              </Fact>
            )}
            <Reference ctx={ctx} data={data} />
          </div>
        )}
        {mode === 'vote' && row.kind === 'group' && (
          <section className="gov-election-summary">
            <h3>{t.electionSection}</h3>
            <Election ctx={ctx} row={row} round={data.round} />
          </section>
        )}
        <details open={expandInfo}>
          <summary>
            {t.proposalSource}
            <ChevronRight size={16} />
          </summary>
          <ProposalSource ctx={ctx} row={row} />
        </details>
        <details open={expandInfo}>
          <summary>
            {t.execution}
            <ChevronRight size={16} />
          </summary>
          <Execution ctx={ctx} row={row} />
        </details>
      </section>
    </article>
  );
}

export function ProposalRow({
  ctx,
  row,
  round,
  total,
  children,
  footer,
  showKind,
  showChoice,
  href,
}: {
  ctx: FeatureProps;
  row: Row;
  round: bigint;
  total?: bigint;
  children?: ReactNode;
  footer?: ReactNode;
  showKind?: boolean;
  showChoice?: boolean;
  href?: string;
}) {
  const t = copy[ctx.lang];
  const [open, setOpen] = useState(false);
  const { head, body, submitter, myVotes } = row;
  const heading = (
    <>
      <span className="ov-primary">
        <strong>{body.title}</strong>
        <small>#{String(head.id)}</small>
      </span>
      <span className="ov-meta">
        {row.kind === 'other' && body.executorMode === 1 && <span>{t.external}</span>}
        {showKind && <span>{t.kind[row.kind]}</span>}
        {!!submitter && <span>{t.votes(compactNumber(row.votes))}</span>}
        {!!submitter && myVotes !== undefined && (
          <span className={myVotes ? 'ov-positive' : ''}>
            {myVotes
              ? t.myVotes + ' ' + compactNumber(myVotes)
              : showChoice
                ? t.myVotes + ' 0'
                : t.unvoted}
          </span>
        )}
        {!!submitter && submitter === ctx.memberId && (
          <span className="ov-positive">{t.yours}</span>
        )}
        {showKind && !!submitter && (
          <span>
            {t.submitter} #{String(submitter)}
          </span>
        )}
      </span>
    </>
  );
  return (
    <article className="ov-item" data-testid={'gov-row-' + head.id}>
      {href ? (
        <a className="ov-row" href={href}>
          {heading}
          <ChevronRight aria-hidden="true" size={16} className="ov-chevron" />
        </a>
      ) : (
        <button
          type="button"
          className="ov-row"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {heading}
          <ChevronDown aria-hidden="true" size={16} className="ov-chevron" />
        </button>
      )}
      {!href && open && (
        <div className="ov-detail">
          <p className="ov-prose">{body.details || t.noDetails}</p>
          {row.kind === 'other' && body.executorMode === 1 && (
            <p className="gov-dim">{t.unadapted}</p>
          )}
          <div className="ov-facts">
            <ProposalSource ctx={ctx} row={row} />
            {total !== undefined && <Fact label={t.share}>{shareOf(row.votes, total)}</Fact>}
            <Execution ctx={ctx} row={row} />
          </div>
          {row.kind === 'group' && !showChoice && <Election ctx={ctx} row={row} round={round} />}
          {children}
        </div>
      )}
      {row.kind === 'group' && showChoice && (
        <div className="ov-detail">
          <Election ctx={ctx} row={row} round={round} />
        </div>
      )}
      {footer}
    </article>
  );
}

export function SubmissionRule({ ctx, data }: { ctx: FeatureProps; data: Dashboard }) {
  const t = copy[ctx.lang];
  const reason = data.submitted
    ? t.used + ' · #' + data.submitted
    : data.full
      ? t.full
      : !data.canSubmit
        ? t.noPower
        : '';
  return (
    <section className="gov-card gov-eligibility">
      <Fact
        label={
          <>
            {t.minimum}
            <Help lang={ctx.lang} topic="minimum" />
          </>
        }
        id="gov-submit-line"
      >
        <VoteValue value={data.submitPower} lang={ctx.lang} /> ·{' '}
        <PercentValue ratio={data.submitRatio} lang={ctx.lang} />
      </Fact>
      {!ctx.memberId ? (
        <button onClick={ctx.pick}>{t.choose}</button>
      ) : (
        <>
          <Fact
            label={
              <>
                {t.power}
                <Help lang={ctx.lang} topic="power" />
              </>
            }
          >
            <NumberValue value={data.power} lang={ctx.lang} />
          </Fact>
          {reason && <p className="gov-dim">{reason}</p>}
        </>
      )}
    </section>
  );
}
