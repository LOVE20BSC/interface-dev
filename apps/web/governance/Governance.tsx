import { hashKey, useQuery } from '@tanstack/react-query';
import { ChevronRight, History, Layers3, Send } from 'lucide-react';
import { useState } from 'react';
import { compactNumber } from '../../../packages/protocol/numbers';
import {
  allocate,
  parseAmount,
  quickAmount,
  shareOf,
  type Ballot,
  type VoteInput,
} from '../../../packages/protocol/voting';
import type { FeatureProps } from '../feature';
import { categories, samePhase, type Row } from '../overview/read';
import { NumberValue, PercentValue, VoteValue } from '../ui/NumberValue';
import { Load } from '../ui/Shared';
import { Candidates } from './Candidates';
import { copy } from './copy';
import { Create, Endorse, HistoryPage } from './Proposals';
import { dashboard, scope } from './read';
import { Fact, ProposalRow, useTransaction, type Context } from './Shared';
import '../overview/overview.css';
import './governance.css';

function Summary({ ctx, data }: Context) {
  const t = copy[ctx.lang];
  const [community, setCommunity] = useState(!ctx.memberId);
  return (
    <section className="gov-card">
      <div className="gov-switch">
        <button aria-pressed={!community} onClick={() => setCommunity(false)}>
          {t.mine}
        </button>
        <button aria-pressed={community} onClick={() => setCommunity(true)}>
          {t.community}
        </button>
      </div>
      {community || !!ctx.memberId ? (
        <>
          <div className="gov-columns gov-power">
            <div>
              <span>{t.power}</span>
              <strong data-testid="gov-power">
                <NumberValue value={community ? data.govTotal : data.power} lang={ctx.lang} />
              </strong>
              {!community && <small>{shareOf(data.power, data.govTotal)}</small>}
            </div>
            <div>
              <span>{t.boost}</span>
              <strong data-testid="gov-boost">
                <NumberValue value={community ? data.boostTotal : data.boost} lang={ctx.lang} />
              </strong>
              {!community && <small>{shareOf(data.boost, data.boostTotal)}</small>}
            </div>
          </div>
          {community ? (
            <a className="gov-line" href="#/stake?view=community">
              <span>{t.lp}</span>
              <strong>
                {compactNumber(data.lp)} LP <ChevronRight size={14} />
              </strong>
            </a>
          ) : (
            <>
              <Fact label={t.cast} id="gov-cast">
                <NumberValue value={data.cast} lang={ctx.lang} />
              </Fact>
              <Fact label={t.available} id="gov-available">
                <NumberValue value={data.available} lang={ctx.lang} />
              </Fact>
            </>
          )}
        </>
      ) : (
        <button onClick={ctx.pick}>{t.choose}</button>
      )}
      <div className="gov-links">
        <a href="#/governance?view=mine">
          <History size={16} />
          {t.history}
        </a>
        <a href="#/stake">
          <Layers3 size={16} />
          {t.stake}
        </a>
      </div>
    </section>
  );
}

function Allocation({
  ctx,
  data,
  row,
  input,
  update,
  ballot,
  warn,
}: Context & {
  row: Row;
  input: VoteInput;
  update: (change: VoteInput) => void;
  ballot: Ballot;
  warn: boolean;
}) {
  const t = copy[ctx.lang];
  const id = row.head.id;
  const amount = parseAmount(input.amount ?? '') ?? 0n;
  return (
    <div className="gov-entry">
      <label>
        {t.quantity} · #{String(id)}
        <input
          value={input.amount ?? ''}
          data-testid={'gov-amount-' + id}
          placeholder="0"
          inputMode="decimal"
          autoComplete="off"
          onChange={(e) => update({ amount: e.target.value })}
        />
      </label>
      <div className="gov-percent">
        {[25, 50, 75, 100].map((p) => (
          <button
            type="button"
            key={p}
            onClick={() =>
              update({ amount: quickAmount(data.available, ballot.allocated, amount, p) })
            }
          >
            {p}%
          </button>
        ))}
      </div>
      {row.kind === 'group' && (
        <Candidates
          ctx={ctx}
          data={data}
          id={id}
          amount={amount}
          selected={input.verifier}
          choose={(verifier) => update({ verifier })}
          warn={warn}
        />
      )}
      {row.kind === 'other' && row.body.executorMode === 1 && (
        <details>
          <summary>{t.callback}</summary>
          <label>
            voteData
            <input
              data-testid={'gov-vote-data-' + id}
              spellCheck={false}
              value={input.data ?? '0x'}
              onChange={(e) => update({ data: e.target.value })}
            />
          </label>
        </details>
      )}
      {amount > 0n && (
        <Fact label={t.after}>
          <VoteValue value={row.votes + amount} lang={ctx.lang} /> /{' '}
          <NumberValue value={data.reference} lang={ctx.lang} />
        </Fact>
      )}
      {ballot.invalid === id && <p role="alert">{t.invalid}</p>}
    </div>
  );
}

function Voting({ ctx, data }: Context) {
  const t = copy[ctx.lang];
  const focus = ctx.params.get('id');
  const [mode, setMode] = useState<'batch' | bigint>();
  const [draft, setDraft] = useState<Record<string, VoteInput>>({});
  const [warn, setWarn] = useState(false);
  const tx = useTransaction(ctx);
  const batch = mode === 'batch';
  const activeRows = batch ? data.rows : data.rows.filter((r) => r.head.id === mode);
  const ballot = allocate(activeRows, draft);
  const over = ballot.allocated > data.available;
  const left = over ? ballot.allocated - data.available : data.available - ballot.allocated;
  function start(next?: typeof mode) {
    setMode(next);
    setWarn(false);
    tx.clear();
  }
  async function submit() {
    if (ballot.missing) {
      setWarn(true);
      document.getElementById('gov-choice-' + ballot.missing)?.scrollIntoView({ block: 'center' });
      return;
    }
    if (!ballot.items.length || over || ballot.invalid || tx.busy) return;
    if (await tx.send({ type: 'vote', items: ballot.items }, data.round)) {
      setMode(undefined);
      setDraft({});
      setWarn(false);
      window.scrollTo({ top: 0 });
    }
  }
  return (
    <>
      <Summary ctx={ctx} data={data} />
      <div className="gov-actions">
        <a className="gov-outline" data-testid="gov-endorse" href="#/governance?view=endorse">
          {t.endorse}
        </a>
        <button
          className="gov-action"
          data-testid="gov-batch"
          disabled={tx.busy}
          aria-pressed={batch}
          onClick={() => (ctx.memberId ? start(batch ? undefined : 'batch') : ctx.pick())}
        >
          {batch ? t.cancel : t.batch}
        </button>
      </div>
      <Fact label={t.reference} id="gov-reference">
        <VoteValue value={data.reference} lang={ctx.lang} /> ·{' '}
        <PercentValue ratio={data.ratio} lang={ctx.lang} />
      </Fact>
      {mode === undefined && tx.status}
      {batch && (
        <div className="gov-card">
          <Fact label={t.available}>
            <NumberValue value={data.available} lang={ctx.lang} />
          </Fact>
          <Fact label={t.allocated} id="gov-allocated">
            <NumberValue value={ballot.allocated} lang={ctx.lang} />
          </Fact>
        </div>
      )}
      {!data.rows.length && <p className="ov-notice">{t.empty.governance}</p>}
      <fieldset className="gov-list" disabled={tx.busy}>
        {categories.map((kind) => {
          const rows = data.rows.filter((row) => row.kind === kind);
          if (!rows.length) return null;
          return (
            <section key={kind} className="ov-category">
              <h3>
                {t.kind[kind]} <span>{rows.length}</span>
              </h3>
              <div className="ov-list">
                {rows.map((row) => {
                  const id = row.head.id;
                  const editing = batch || mode === id;
                  const update = (change: VoteInput) => {
                    tx.clear();
                    setDraft((previous) => ({
                      ...previous,
                      [String(id)]: { ...previous[String(id)], ...change },
                    }));
                  };
                  const footer = editing && (
                    <Allocation
                      ctx={ctx}
                      data={data}
                      row={row}
                      input={draft[String(id)] ?? {}}
                      update={update}
                      ballot={ballot}
                      warn={warn && ballot.missing === id}
                    />
                  );
                  return (
                    <ProposalRow
                      key={String(id) + '-' + (String(id) === focus ? ctx.params.get('view') : '')}
                      ctx={ctx}
                      row={row}
                      round={data.round}
                      total={data.totalVotes}
                      initialOpen={String(id) === focus}
                      footer={footer}
                    >
                      {!editing && (
                        <>
                          {row.kind === 'group' && (
                            <Candidates ctx={ctx} data={data} id={id} amount={0n} />
                          )}
                          <button
                            type="button"
                            className="gov-action"
                            data-testid={'gov-vote-' + id}
                            onClick={() => (ctx.memberId ? start(id) : ctx.pick())}
                          >
                            {ctx.memberId ? (row.myVotes ? t.more : t.vote) : t.choose}
                          </button>
                        </>
                      )}
                    </ProposalRow>
                  );
                })}
              </div>
            </section>
          );
        })}
      </fieldset>
      {mode !== undefined && (
        <div className="gov-submit">
          {tx.status}
          {ballot.invalid && (
            <p role="alert">
              #{String(ballot.invalid)} · {t.invalid}
            </p>
          )}
          <div className="gov-line">
            <span className={over ? 'gov-danger' : ''}>
              {over ? t.over : t.left}{' '}
              <strong data-testid="gov-left">
                <NumberValue value={left} lang={ctx.lang} />
              </strong>
            </span>
            <button type="button" disabled={tx.busy} onClick={() => start()}>
              {t.cancel}
            </button>
            <button
              className="gov-action"
              data-testid="gov-send"
              disabled={tx.busy || over || !!ballot.invalid || !ballot.allocated}
              onClick={() => void submit()}
            >
              <Send size={16} />
              {t.send}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function Screen(ctx: FeatureProps) {
  const t = copy[ctx.lang];
  const view = ctx.params.get('view');
  const query = useQuery({
    queryKey: scope(ctx),
    queryFn: async () => ({ ...(await dashboard(ctx)), blockHash: ctx.blockHash }),
    placeholderData: (previous) =>
      previous &&
      samePhase(previous, ctx) &&
      (previous.blockNumber !== ctx.blockNumber || previous.blockHash === ctx.blockHash)
        ? previous
        : undefined,
    staleTime: Infinity,
  });
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const data = query.data;
  const props = { data, ctx: { ...ctx, blockNumber: data.blockNumber, blockHash: data.blockHash } };
  const seconds = ctx.secondsPerBlock
    ? Math.round(Number(ctx.remaining) * ctx.secondsPerBlock)
    : undefined;
  return (
    <div className="ov-root gov">
      <div className="ov-round">
        <strong data-testid="overview-round">{t.voting(data.round)}</strong>
        <span>
          {t.remaining}{' '}
          <strong data-testid="overview-remaining">{ctx.remaining.toLocaleString(ctx.lang)}</strong>
        </span>
        {seconds !== undefined && (
          <span>
            ≈{' '}
            {[Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
              .map((n) => String(n).padStart(2, '0'))
              .join(':')}
          </span>
        )}
      </div>
      {view === 'endorse' ? (
        <Endorse {...props} />
      ) : view === 'create' ? (
        <Create {...props} />
      ) : view === 'mine' ? (
        <HistoryPage {...props} />
      ) : (
        <Voting {...props} />
      )}
    </div>
  );
}

export default function Governance(ctx: FeatureProps) {
  if (!ctx.phase) return <div className="ov-notice">{copy[ctx.lang].notStarted}</div>;
  const key = hashKey([
    ctx.client.uid,
    ctx.addresses,
    ctx.token,
    ctx.account,
    String(ctx.memberId),
    String(ctx.phase),
  ]);
  return <Screen key={key} {...ctx} />;
}
