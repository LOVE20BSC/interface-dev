import { ChevronRight, Plus } from 'lucide-react';
import { useState } from 'react';
import { isAddressEqual, maxUint256 } from 'viem';
import {
  byteLength,
  checkConfig,
  maxCreationBytes,
  validAddress,
  type ActionConfig,
} from '../../../packages/protocol/voteProposal';
import { callbackData, shareOf, threshold } from '../../../packages/protocol/voting';
import { useHistorySnapshot } from '../useBlockQuery';
import { useSnapshot } from '../actions/shared';
import type { Category, Row } from '../overview/read';
import { NumberValue } from '../ui/NumberValue';
import { Load } from '../ui/Shared';
import { copy } from './copy';
import { FieldLabel, Help } from './ProposalHelp';
import { ActionFields, ProposalInput, useAsset } from './Parameters';
import { browse, pageSize, reader, readHistory, type Filter } from './read';
import {
  Fact,
  ProposalRow,
  SingleProposal,
  SubmissionRule,
  useTransaction,
  type Context,
} from './Shared';

function validProposalId(value: string) {
  return /^[1-9][0-9]{0,77}$/.test(value) && BigInt(value) <= maxUint256;
}

export function Endorse({ ctx, data }: Context) {
  const t = copy[ctx.lang];
  const [filter, setFilter] = useState<Filter>(
    ctx.params.get('filter') === 'authored' ? 'authored' : 'waiting',
  );
  const [search, setSearch] = useState('');
  const focus = ctx.params.get('id');
  const [id, setId] = useState<bigint | undefined>(() =>
    focus && validProposalId(focus) ? BigInt(focus) : undefined,
  );
  const [offset, setOffset] = useState(0n);
  const [invalid, setInvalid] = useState(false);
  const [submitData, setSubmitData] = useState('0x');
  const tx = useTransaction(ctx);
  const query = useSnapshot(
    ctx,
    ['gov-browse', filter, String(id), offset],
    async () => ({
      ...(await browse(ctx, data, filter, offset, id)),
      blockNumber: ctx.blockNumber,
      blockHash: ctx.blockHash,
    }),
    focus === null || !!id,
  );
  const result = query.data;
  function reset(next: Filter) {
    setFilter(next);
    setSearch('');
    setId(undefined);
    setOffset(0n);
    setInvalid(false);
  }
  function controls(row: Row) {
    const key = String(row.head.id);
    const callback = row.kind === 'other' && row.body.executorMode === 1;
    const bytes = callbackData(callback ? submitData : undefined);
    if (row.submitter)
      return (
        <a className="gov-outline" href={'#/governance?view=vote&id=' + key}>
          {t.submitted} · {t.vote}
        </a>
      );
    return (
      <>
        {callback && (
          <details>
            <summary>{t.callback}</summary>
            <div>
              <FieldLabel id={'gov-submit-data-' + key} lang={ctx.lang} topic="submitData" />
              <input
                id={'gov-submit-data-' + key}
                data-testid={'gov-submit-data-' + key}
                spellCheck={false}
                value={submitData}
                onChange={(e) => setSubmitData(e.target.value)}
              />
            </div>
          </details>
        )}
        {!bytes && <p role="alert">{t.hex}</p>}
        <button
          className="gov-action"
          data-testid={'gov-submit-' + key}
          disabled={!bytes || !data.canSubmit || !!data.submitted || data.full || tx.busy}
          onClick={async () => {
            if (
              bytes &&
              (await tx.send({ type: 'submit', id: row.head.id, data: bytes }, data.round))
            )
              window.scrollTo({ top: 0 });
          }}
        >
          {t.submit} #{key}
        </button>
      </>
    );
  }
  if (focus !== null) {
    const row = result?.rows[0];
    return (
      <>
        {tx.status}
        {!id ? (
          <p role="alert">{t.invalidId}</p>
        ) : !result ? (
          <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
        ) : !row ? (
          <p className="ov-notice">{t.noneFound}</p>
        ) : (
          <>
            {!row.submitter && <SubmissionRule ctx={ctx} data={data} />}
            <section className="ov-category gov-review">
              <h3>
                {t.kind[row.kind]}
                <Help topic="type" lang={ctx.lang} />
                <span>#{focus}</span>
              </h3>
              <div className="ov-list">
                <SingleProposal
                  mode="endorse"
                  key={focus}
                  ctx={{ ...ctx, blockNumber: result.blockNumber, blockHash: result.blockHash }}
                  data={data}
                  row={row}
                >
                  {(!!ctx.memberId || !!row.submitter) && (
                    <div className="gov-entry">{controls(row)}</div>
                  )}
                </SingleProposal>
              </div>
            </section>
          </>
        )}
      </>
    );
  }
  return (
    <>
      <a className="gov-new" href="#/create" data-testid="gov-create">
        <Plus size={16} />
        {t.create}
      </a>
      <SubmissionRule ctx={ctx} data={data} />
      <div className="gov-switch">
        {(['waiting', 'submitted', 'authored'] as const).map((key) => {
          const tab = key === 'submitted' ? 'endorsed' : key;
          return (
            <button key={key} aria-pressed={filter === tab} onClick={() => reset(tab)}>
              {t[key]}
            </button>
          );
        })}
      </div>
      <form
        className="gov-line gov-search"
        onSubmit={(e) => {
          e.preventDefault();
          const value = search.trim().replace(/^#/, '');
          const valid = validProposalId(value);
          setInvalid(!valid);
          setId(valid ? BigInt(value) : undefined);
          setOffset(0n);
        }}
      >
        <input
          aria-label={t.search}
          placeholder={t.search + ' #'}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button>{t.find}</button>
        {(!!id || invalid) && (
          <button type="button" onClick={() => reset(filter)}>
            {t.reset}
          </button>
        )}
      </form>
      {invalid ? (
        <p role="alert">{t.invalidId}</p>
      ) : filter === 'authored' && !ctx.memberId && !id ? (
        <button onClick={ctx.pick}>{t.choose}</button>
      ) : !result ? (
        <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
      ) : (
        <>
          {!result.rows.length && (
            <p className="ov-notice">
              {!id && result.count > pageSize ? t.emptyPage : t.noneFound}
            </p>
          )}
          <div className="ov-list">
            {result.rows.map((row) => (
              <ProposalRow
                key={String(row.head.id)}
                ctx={{ ...ctx, blockNumber: result.blockNumber, blockHash: result.blockHash }}
                row={row}
                round={data.round}
                showKind
                href={
                  '#/governance?view=' + (row.submitter ? 'vote' : 'endorse') + '&id=' + row.head.id
                }
              />
            ))}
          </div>
          {!id && filter !== 'endorsed' && result.count > pageSize && (
            <div className="gov-line">
              <button disabled={offset === 0n} onClick={() => setOffset(offset - pageSize)}>
                {t.previous}
              </button>
              <button
                disabled={offset + pageSize >= result.count}
                onClick={() => setOffset(offset + pageSize)}
              >
                {t.next}
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}

const proposalTypes = ['group', 'service', 'lp', 'other'] as const;

export function Create({ ctx, data }: Context) {
  const t = copy[ctx.lang];
  const tx = useTransaction(ctx);
  const [kind, setKind] = useState<Category>(proposalTypes[0]);
  const [advanced, setAdvanced] = useState(false);
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [executor, setExecutor] = useState('');
  const [external, setExternal] = useState({ executor: '', creationData: '0x', submitData: '0x' });
  const [values, setValues] = useState<ActionConfig>({
    asset: ctx.token,
    multiplier: '0',
    verifierRatio: '',
    providers: [],
    minAmount: '',
    maxRatio: '',
    activation: '',
    deposit: '',
    punishment: '',
    layers: '0',
    fields: [],
  });
  const metadata = useAsset(ctx, values.asset, kind);
  const callback = kind === 'other' && advanced ? external : undefined;
  const targets = {
    other: callback?.executor ?? executor,
    group: ctx.addresses.GroupActionExecutor,
    service: ctx.addresses.GroupServiceExecutor,
    lp: ctx.addresses.LpExecutor,
  };
  const hasTemplate = kind !== 'other';
  const address = targets[kind];
  const titleError = !title.trim()
    ? t.required
    : byteLength(title) > 256
      ? t.titleTooLong
      : undefined;
  const detailsError = byteLength(details) > 1024 ? t.textTooLong : undefined;
  const addressError = !validAddress(address)
    ? t.invalidAddress
    : callback &&
        [targets.lp, targets.group, targets.service].some((known) => isAddressEqual(known, address))
      ? t.useTemplate
      : undefined;
  const config = hasTemplate ? checkConfig(kind, values, metadata.data?.decimals) : undefined;
  const creationData = config ? config.creationData : callbackData(callback?.creationData);
  const submitData = callbackData(callback?.submitData);
  const creationError =
    callback && !creationData
      ? t.hex
      : creationData && creationData.length > 2 + maxCreationBytes * 2
        ? t.creationTooLong
        : undefined;
  const disabled =
    !data.canSubmit ||
    !!data.submitted ||
    data.full ||
    tx.busy ||
    !!titleError ||
    !!detailsError ||
    !!addressError ||
    !!creationError ||
    !creationData ||
    !submitData ||
    (hasTemplate && !metadata.data);

  function create() {
    if (disabled || !validAddress(address) || !creationData || !submitData) return;
    return tx.send(
      {
        type: 'create',
        body: {
          title,
          details,
          executor: address,
          executorMode: hasTemplate || callback ? 1 : 0,
          creationData,
        },
        data: submitData,
        assetDecimals: metadata.data?.decimals,
      },
      data.round,
    );
  }
  return (
    <>
      <SubmissionRule ctx={ctx} data={data} />
      <fieldset disabled={tx.busy} className="gov-form" onChange={tx.clear}>
        <section className="gov-card">
          <div>
            <FieldLabel id="gov-type" lang={ctx.lang} topic="type" />
            <select
              id="gov-type"
              data-testid="gov-type"
              value={kind}
              onChange={(e) => {
                const type = e.target.value as Category;
                setKind(type);
                setAdvanced(false);
                setValues({ ...values, asset: type === 'lp' ? '' : ctx.token });
              }}
            >
              {proposalTypes.map((key) => (
                <option key={key} value={key}>
                  {key === 'other' ? t.ordinary : t.kind[key]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <div className="gov-counted">
              <FieldLabel id="gov-title" lang={ctx.lang} topic="title" />
              <small>
                {byteLength(title)} / 256 {t.bytes}
              </small>
            </div>
            <ProposalInput
              error={titleError}
              id="gov-title"
              data-testid="gov-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <div>
            <div className="gov-counted">
              <FieldLabel id="gov-details" lang={ctx.lang} topic="details" />
              <small>
                {byteLength(details)} / 1,024 {t.bytes}
              </small>
            </div>
            <ProposalInput
              error={detailsError}
              id="gov-details"
              data-testid="gov-details"
              rows={4}
              value={details}
              onChange={(e) => setDetails(e.target.value)}
            />
          </div>
        </section>
        <section className="gov-card">
          <h3>{t.execution}</h3>
          {!hasTemplate && (
            <button
              type="button"
              className="gov-line gov-advanced"
              aria-expanded={advanced}
              onClick={() => {
                setAdvanced(!advanced);
                tx.clear();
              }}
            >
              {t.advancedExecutor}
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          )}
          {config && hasTemplate ? (
            <ActionFields
              ctx={ctx}
              kind={kind}
              values={values}
              change={(patch) => {
                tx.clear();
                setValues((previous) => ({ ...previous, ...patch }));
              }}
              check={config}
              metadata={metadata}
            />
          ) : callback ? (
            <>
              <p className="gov-dim">{t.externalHelp}</p>
              <div>
                <FieldLabel id="gov-executor" lang={ctx.lang} topic="executor" />
                <ProposalInput
                  error={addressError}
                  id="gov-executor"
                  data-testid="gov-external"
                  placeholder="0x…"
                  spellCheck={false}
                  value={external.executor}
                  onChange={(event) =>
                    setExternal({ ...external, executor: event.target.value.trim() })
                  }
                />
              </div>
              {(['creationData', 'submitData'] as const).map((key) => (
                <div key={key}>
                  <FieldLabel id={'gov-' + key} lang={ctx.lang} topic={key} />
                  <ProposalInput
                    error={key === 'creationData' ? creationError : !submitData ? t.hex : undefined}
                    id={'gov-' + key}
                    rows={key === 'creationData' ? 4 : 2}
                    data-testid={'gov-' + key}
                    spellCheck={false}
                    value={external[key]}
                    onChange={(event) => setExternal({ ...external, [key]: event.target.value })}
                  />
                  {key === 'creationData' && creationData && (
                    <small>
                      {(external[key].length - 2) / 2} / 16,384 {t.bytes}
                    </small>
                  )}
                </div>
              ))}
            </>
          ) : (
            <>
              <div>
                <FieldLabel id="gov-address" lang={ctx.lang} topic="address" />
                <ProposalInput
                  error={addressError}
                  id="gov-address"
                  data-testid="gov-executor"
                  placeholder="0x…"
                  value={executor}
                  onChange={(e) => setExecutor(e.target.value)}
                />
              </div>
              {ctx.account && (
                <button type="button" onClick={() => setExecutor(ctx.account!)}>
                  {t.useWallet}
                </button>
              )}
            </>
          )}
        </section>
        <button
          className="gov-action"
          data-testid="gov-create-send"
          disabled={disabled}
          onClick={() => void create()}
        >
          {t.submitNew}
        </button>
      </fieldset>
      {tx.status}
    </>
  );
}

function HistoryRecord({ ctx, data, round }: Context & { round: bigint }) {
  const t = copy[ctx.lang];
  const current = round === data.round;
  const snapshot = useHistorySnapshot(ctx, round + 2n === ctx.phase ? 'votes:' + round : undefined);
  const query = useSnapshot(snapshot, ['gov-history', round], async () => {
    const history = await readHistory(snapshot, round);
    const eligible = await Promise.all(
      history.rows.map((row) =>
        current
          ? false
          : reader(snapshot)<boolean>('Mint', 'isProposalIdWithReward', [
              ctx.token,
              round,
              row.head.id,
            ]),
      ),
    );
    return {
      ...history,
      eligible,
      dashboard: data,
      blockNumber: snapshot.blockNumber,
      blockHash: snapshot.blockHash,
    };
  });
  const h = query.data;
  if (!h)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const normal = threshold(h.total, h.dashboard.ratio);
  const options = new Set(h.rounds);
  const top = round + 12n < data.round ? round + 12n : data.round;
  for (let n = top; n > 0n && n > top - 48n; n--) options.add(n);
  options.add(data.round);
  return (
    <>
      <div className="gov-line">
        <label>
          {t.roundNumber}
          <select
            data-testid="gov-history-round"
            value={String(round)}
            onChange={(e) => {
              location.hash = '/governance?view=mine&round=' + e.target.value;
            }}
          >
            {[...options]
              .sort((a, b) => (a > b ? -1 : 1))
              .map((n) => (
                <option key={String(n)} value={String(n)}>
                  {t.round(n)}
                  {h.rounds.includes(n) ? ' · ' + t.marked : ''}
                </option>
              ))}
          </select>
        </label>
        <a href="#/governance?view=endorse&filter=authored">{t.authored}</a>
      </div>
      <section className="gov-card">
        {(
          [
            [t.voted, h.cast, h.total],
            [t.recorded, h.boost, h.totalBoost],
          ] as const
        ).map(([label, amount, total]) => (
          <section key={label}>
            <h3>{label}</h3>
            <Fact label={t.mine}>
              <NumberValue value={amount} lang={ctx.lang} />
            </Fact>
            <Fact label={t.community}>
              <NumberValue value={total} lang={ctx.lang} />
            </Fact>
            <Fact label={t.ratio}>{shareOf(amount, total)}</Fact>
          </section>
        ))}
        {current && (
          <>
            <Fact label={t.limit}>
              <NumberValue value={h.dashboard.limit} lang={ctx.lang} />
            </Fact>
            <Fact label={t.available}>
              <NumberValue value={h.dashboard.available} lang={ctx.lang} />
            </Fact>
            {h.dashboard.boost > h.boost && <p className="gov-dim">{t.increase}</p>}
          </>
        )}
        <Fact label={current ? t.reference : t.actual} id="gov-history-line">
          <NumberValue value={current ? h.dashboard.reference : normal || 1n} lang={ctx.lang} />
        </Fact>
      </section>
      <h3>{t.records}</h3>
      {h.rows.length ? (
        <div className="ov-list">
          {h.rows.map((row, i) => (
            <ProposalRow
              key={String(row.head.id)}
              ctx={current ? { ...ctx, blockNumber: h.blockNumber, blockHash: h.blockHash } : ctx}
              row={row}
              round={round}
              total={h.total}
              showChoice
              footer={
                current ? (
                  <a className="gov-history-vote" href={'#/governance?view=vote&id=' + row.head.id}>
                    {row.myVotes ? t.more : t.vote}
                  </a>
                ) : (
                  <a
                    className="gov-history-vote"
                    href={'#/actions?id=' + row.head.id + '&tab=history&round=' + round}
                  >
                    {h.eligible[i] ? t.eligible : t.below} · {t.disclosure} ›
                  </a>
                )
              }
            />
          ))}
        </div>
      ) : (
        <p className="ov-notice">{t.none}</p>
      )}
    </>
  );
}

export function HistoryPage({ ctx, data, round }: Context & { round: bigint }) {
  const t = copy[ctx.lang];
  return (
    <>
      <a href="#/governance">{t.back}</a>
      {ctx.memberId ? (
        <HistoryRecord ctx={ctx} data={data} round={round} />
      ) : (
        <button onClick={ctx.pick}>{t.choose}</button>
      )}
    </>
  );
}
