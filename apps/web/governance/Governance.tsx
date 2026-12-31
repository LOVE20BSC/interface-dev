import { hashKey, useQuery } from '@tanstack/react-query';
import { ChevronRight, History, Layers3, Send } from 'lucide-react';
import { useState, type ReactNode } from 'react';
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
import { RoundClock } from '../ui/RoundClock';
import { Load } from '../ui/Shared';
import { Candidates } from './Candidates';
import { copy } from './copy';
import { Create, Endorse, HistoryPage } from './Proposals';
import { Registration } from './Registration';
import { dashboard, scope } from './read';
import {
  Election,
  Execution,
  Fact,
  ProposalSource,
  ProposalRow,
  useTransaction,
  type Context,
} from './Shared';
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
        {ctx.params.get('view') === 'vote' ? (
          <span className="gov-field-title">{t.voteAmount}</span>
        ) : (
          t.quantity + ' · #' + id
        )}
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

function Reference({ ctx, data }: Context) {
  const t = copy[ctx.lang];
  return (
    <Fact label={t.reference} id="gov-reference">
      <VoteValue value={data.reference} lang={ctx.lang} /> ·{' '}
      <PercentValue ratio={data.ratio} lang={ctx.lang} />
    </Fact>
  );
}

function SingleProposal({ ctx, data, row, children }: Context & { row: Row; children: ReactNode }) {
  const t = copy[ctx.lang];
  return (
    <article className="gov-single" data-testid={'gov-row-' + row.head.id}>
      <h3>{row.body.title}</h3>
      {children}
      <section className="gov-content">
        <h3>{t.details}</h3>
        <p className="ov-prose">{row.body.details || t.noDetails}</p>
        {row.kind === 'other' && row.body.executorMode === 1 && (
          <p className="gov-dim">{t.unadapted}</p>
        )}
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
        {row.kind === 'group' && (
          <section className="gov-election-summary">
            <h3>{t.electionSection}</h3>
            <Election ctx={ctx} row={row} round={data.round} />
          </section>
        )}
        <details>
          <summary>
            {t.proposalSource}
            <ChevronRight size={16} />
          </summary>
          <ProposalSource ctx={ctx} row={row} />
        </details>
        <details>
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

function Voting({ ctx, data }: Context) {
  const t = copy[ctx.lang];
  const focus = ctx.params.get('id');
  const single = ctx.params.get('view') === 'vote';
  const [batch, setBatch] = useState(false);
  const [draft, setDraft] = useState<Record<string, VoteInput>>({});
  const [warn, setWarn] = useState(false);
  const tx = useTransaction(ctx);
  const register = ctx.params.get('register');
  if (register !== null) {
    const row = data.rows.find(
      (item) => item.kind === 'group' && String(item.head.id) === register,
    );
    if (!row) return <p className="ov-notice">{t.missingProposal}</p>;
    return (
      <>
        <h2>
          {row.body.title} · #{register}
        </h2>
        <Registration key={register} ctx={ctx} id={row.head.id} />
      </>
    );
  }
  const proposals = single ? data.rows.filter((row) => String(row.head.id) === focus) : data.rows;
  const editing = batch || (single && !!ctx.memberId && proposals.length > 0);
  const ballot = allocate(editing ? proposals : [], draft);
  const over = ballot.allocated > data.available;
  const left = over ? ballot.allocated - data.available : data.available - ballot.allocated;
  function toggleBatch() {
    setBatch(!batch);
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
      setBatch(false);
      setDraft({});
      setWarn(false);
      window.scrollTo({ top: 0 });
    }
  }
  return (
    <>
      {single ? (
        <h2>{proposals[0]?.myVotes ? t.more : t.vote}</h2>
      ) : (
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
              onClick={() => (ctx.memberId ? toggleBatch() : ctx.pick())}
            >
              {batch ? t.cancel : t.batch}
            </button>
          </div>
        </>
      )}
      {!single && <Reference ctx={ctx} data={data} />}
      {!editing && tx.status}
      {single && !!ctx.memberId && (
        <Fact label={t.available} id="gov-available">
          <NumberValue value={data.available} lang={ctx.lang} />
        </Fact>
      )}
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
      {!proposals.length && (
        <p className="ov-notice">{single ? t.missingProposal : t.empty.governance}</p>
      )}
      <fieldset className="gov-list" disabled={tx.busy}>
        {categories.map((kind) => {
          const rows = proposals.filter((row) => row.kind === kind);
          if (!rows.length) return null;
          return (
            <section key={kind} className="ov-category">
              <h3>
                {t.kind[kind]} <span>{single ? '#' + focus : rows.length}</span>
              </h3>
              <div className="ov-list">
                {rows.map((row) => {
                  const id = row.head.id;
                  if (!single && !batch) {
                    const candidates =
                      ctx.params.get('view') === 'candidates' && String(id) === focus;
                    return (
                      <ProposalRow
                        key={String(id) + (candidates ? '-candidates' : '')}
                        ctx={ctx}
                        row={row}
                        round={data.round}
                        href={'#/governance?view=vote&id=' + id}
                        footer={
                          candidates &&
                          row.kind === 'group' && (
                            <Candidates ctx={ctx} data={data} id={id} amount={0n} />
                          )
                        }
                      />
                    );
                  }
                  const update = (change: VoteInput) => {
                    tx.clear();
                    setDraft((previous) => ({
                      ...previous,
                      [String(id)]: { ...previous[String(id)], ...change },
                    }));
                  };
                  const form =
                    single && !ctx.memberId ? (
                      <button className="gov-action" onClick={ctx.pick}>
                        {t.choose}
                      </button>
                    ) : (
                      editing && (
                        <Allocation
                          ctx={ctx}
                          data={data}
                          row={row}
                          input={draft[String(id)] ?? {}}
                          update={update}
                          ballot={ballot}
                          warn={warn && ballot.missing === id}
                        />
                      )
                    );
                  if (single)
                    return (
                      <SingleProposal key={String(id)} ctx={ctx} data={data} row={row}>
                        {form}
                      </SingleProposal>
                    );
                  return (
                    <ProposalRow
                      key={'edit-' + id}
                      ctx={ctx}
                      row={row}
                      round={data.round}
                      total={data.totalVotes}
                      footer={form}
                    />
                  );
                })}
              </div>
            </section>
          );
        })}
      </fieldset>
      {editing && (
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
            <button
              type="button"
              disabled={tx.busy}
              onClick={() => {
                if (single) location.hash = '/governance';
                else toggleBatch();
              }}
            >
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
  return (
    <div className="ov-root gov">
      <div className="ov-round">
        <strong data-testid="overview-round">{t.voting(data.round)}</strong>
        <RoundClock ctx={ctx} />
      </div>
      {view === 'endorse' ? (
        <Endorse {...props} />
      ) : view === 'create' ? (
        <Create {...props} />
      ) : view === 'mine' ? (
        <HistoryPage {...props} />
      ) : (
        <Voting key={view === 'vote' ? 'vote-' + ctx.params.get('id') : 'list'} {...props} />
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
