import { useHistorySnapshot } from '../useBlockQuery';
import { useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { formatUnits, type Hex } from 'viem';
import { positiveId } from '../../../packages/protocol/action';
import { sharePercent } from '../../../packages/protocol/numbers';
import type { FeatureProps } from '../feature';
import { reader } from '../overview/read';
import { NumberValue, VoteValue } from '../ui/NumberValue';
import { AddressCopy, Load } from '../ui/Shared';
import { More } from '../chat/Alerts';
import type { Action, ProposalData } from './read';
import {
  groupHistory,
  groupMember,
  groupRow,
  lpHistory,
  lpMember,
  readHistory,
  recipient,
  rosterPage,
  serviceHistory,
  verificationProgress,
  type GroupHistory,
  type Roster,
} from './historyRead';
import { historyCopy } from './historyCopy';
import { mintMemberReward, type MemberReward } from './rewards';
import { Amount, Fact, Fields, useSnapshot } from './shared';
import GroupDisclosure from '../groups/Disclosure';

type Props = { ctx: FeatureProps; round: bigint; id: bigint };
type PositionProps = Props & { action: Action };
const money = (amount: bigint, ctx: FeatureProps) => (
  <NumberValue value={amount} decimals={18} lang={ctx.lang} symbol={ctx.symbol} />
);

function Receipt({ ctx, id, round }: Props) {
  const t = historyCopy[ctx.lang];
  const query = useSnapshot(ctx, ['recipient', round, id], () => recipient(ctx, id, round));
  if (query.data === undefined)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  if (!query.data) return <small>{t.missingRecord}</small>;
  return (
    <>
      <Fact label={t.recipient}>
        <AddressCopy lang={ctx.lang} value={query.data.recipient} />
      </Fact>
      <Fact label={t.record}>
        <AddressCopy lang={ctx.lang} value={query.data.hash} />
      </Fact>
    </>
  );
}

function Reward({ ctx, reward }: { ctx: FeatureProps; reward: MemberReward }) {
  const t = historyCopy[ctx.lang];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [hash, setHash] = useState<Hex>();
  const { status, round, pending, minted } = reward;
  const wait =
    round === ctx.phase - 1n
      ? t.waitingJoin
      : reward.kind !== 'lp' && round === ctx.phase - 2n
        ? t.waitingVerify
        : t.noReward;
  const claim = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await mintMemberReward(ctx, reward);
      setHash(result.hash);
      if (!result.matched) setError(t.receiptMismatch);
    } catch (failure) {
      setError(failure instanceof Error && failure.message === 'changed' ? t.changed : t.failedTx);
    } finally {
      try {
        await ctx.refresh();
      } catch {
        setError(t.refreshFailed);
      }
      setBusy(false);
    }
  };
  return (
    <div className="act-inset" data-testid="action-reward">
      <h3>{t.mine}</h3>
      {status === 0 && <small>{wait}</small>}
      {(status === 2 || minted > 0n) && <Fact label={t.settled}>{money(minted, ctx)}</Fact>}
      {status === 1 && (
        <>
          <Fact label={t.pending}>{money(pending, ctx)}</Fact>
          <button
            className="cta"
            data-testid="action-mint"
            disabled={busy || !!hash}
            onClick={() => void claim()}
          >
            {busy ? t.signing : t.mint}
          </button>
        </>
      )}
      {hash && (
        <div className="act-receipt" data-testid="action-mint-receipt" data-hash={hash}>
          {!error && t.success}
          <AddressCopy lang={ctx.lang} value={hash} />
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

function MemberInput({
  ctx,
  value,
  select,
}: {
  ctx: FeatureProps;
  value: string;
  select: (id: string) => void;
}) {
  return (
    <label>
      {historyCopy[ctx.lang].member}
      <input
        type="text"
        inputMode="numeric"
        value={value}
        onChange={(e) => select(e.currentTarget.value)}
        data-testid="action-member"
      />
    </label>
  );
}

function useMemberLookup(ctx: FeatureProps) {
  const [input, setInput] = useState(ctx.memberId ? String(ctx.memberId) : '');
  const target = useRef<HTMLDivElement>(null);
  const select = (member: bigint) => {
    setInput(String(member));
    target.current?.focus({ preventScroll: true });
    target.current?.scrollIntoView({ block: 'center' });
  };
  return { input, setInput, select, target };
}

type RosterProps = Props & {
  roster: Roster;
  offset?: bigint;
  action?: Action;
  select?: (member: bigint) => void;
};

function RosterPage(props: RosterProps) {
  const { ctx, id, round, roster, action, select, offset = 0n } = props;
  const t = historyCopy[ctx.lang];
  const [expanded, setExpanded] = useState(false);
  const query = useSnapshot(ctx, ['history-roster', id, round, roster, offset], () =>
    rosterPage(ctx, id, round, roster, offset),
  );
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const { items, next } = query.data;
  return (
    <>
      {!items.length && !offset && <small>{t.empty}</small>}
      {items.map(({ member, name, amount }) => {
        const label = name + ' #' + member;
        return action && select ? (
          <button
            className="gf-row"
            key={String(member)}
            onClick={() => select(member)}
            data-testid={'history-member-' + member}
          >
            <span>{label}</span>
            <span>
              <Amount value={amount} asset={action} />
            </span>
            <ChevronRight size={16} />
          </button>
        ) : (
          <Fact key={String(member)} label={label}>
            <VoteValue value={amount} lang={ctx.lang} />
          </Fact>
        );
      })}
      {next !== undefined &&
        (expanded ? (
          <RosterPage {...props} offset={next} />
        ) : (
          <More label={t.more} load={() => setExpanded(true)} />
        ))}
    </>
  );
}

function VotesList({
  roster,
  count,
  ...props
}: Props & { roster: 'voters' | 'candidates'; count?: bigint }) {
  const t = historyCopy[props.ctx.lang];
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{roster === 'voters' ? t.votesList + ' · ' + count : t.candidate}</summary>
      {open && <RosterPage {...props} roster={roster} />}
    </details>
  );
}

function SharedParticipation({ ctx, id, round, action }: PositionProps) {
  const t = historyCopy[ctx.lang];
  const totals = useSnapshot(ctx, ['shared-participation', id, round], async () => {
    const read = reader(ctx);
    const key = [ctx.token, round, id];
    const [total, member] = await Promise.all([
      read<bigint>('GroupJoin', 'joinedAmountByActionId', key),
      ctx.memberId
        ? read<bigint>('GroupJoin', 'joinedAmountByMemberId', [...key, ctx.memberId])
        : undefined,
    ]);
    return { total, member };
  });
  if (!totals.data)
    return (
      <Load lang={ctx.lang} retry={totals.isError ? () => void totals.refetch() : undefined} />
    );
  return (
    <section className="card">
      <Fact label={ctx.lang === 'zh' ? '总参与量' : 'Total participation'}>
        <Amount value={totals.data.total} asset={action} lang={ctx.lang} />
      </Fact>
      {totals.data.member !== undefined && (
        <Fact label={ctx.lang === 'zh' ? '我的参与量' : 'My contribution'}>
          <Amount value={totals.data.member} asset={action} lang={ctx.lang} />
        </Fact>
      )}
      <small>
        {t.executor} · <AddressCopy value={action.executor} lang={ctx.lang} />
      </small>
    </section>
  );
}

type Progress = Awaited<ReturnType<typeof verificationProgress>>;
type GroupListProps = PositionProps & {
  history: GroupHistory;
  results?: Progress;
  select: (member: bigint) => void;
};

function HistoryGroup({
  ctx,
  id,
  round,
  action,
  group,
  history,
  results,
  select,
}: GroupListProps & { group: bigint }) {
  const t = historyCopy[ctx.lang];
  const [open, setOpen] = useState(false);
  const listed = history.required.has(group);
  const query = useSnapshot(ctx, ['history-group', round, id, group, history.generated], () =>
    groupRow(ctx, id, round, group, listed ? history.generated : 0n),
  );
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const { name, total, count } = query.data;
  const state = results?.progress.get(group);
  const done = listed && (history.verified || state?.done);
  const score =
    query.data.score ??
    state?.score ??
    (results || !history.totalScore || !listed ? 0n : undefined);
  let status = t.outside;
  if (listed) {
    if (done) status = t.complete;
    else if (round + 2n > ctx.phase) status = t.awaiting;
    else status = results ? String(state?.scored ?? 0n) + ' / ' + count : '—';
  }
  return (
    <section className="act-inset" data-testid={'history-group-' + group}>
      <button
        className="act-nav"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        disabled={!count}
      >
        <span>
          {name} #{String(group)}
        </span>
        {!!count && (open ? <ChevronDown size={16} /> : <ChevronRight size={16} />)}
      </button>
      <Fact label={t.total}>
        <Amount value={total} asset={action} lang={ctx.lang} />
      </Fact>
      <Fact label={listed && !done && round + 2n <= ctx.phase ? t.ongoing : t.memberCount}>
        {(!listed || done || round + 2n > ctx.phase) && String(count) + ' · '}
        {status}
      </Fact>
      {round + 2n <= ctx.phase && (
        <Fact label={t.score}>
          {score === undefined ? (
            '—'
          ) : (
            <NumberValue value={score} decimals={action.decimals} lang={ctx.lang} />
          )}
        </Fact>
      )}
      {open && !!count && (
        <RosterPage
          ctx={ctx}
          id={id}
          round={round}
          roster={group}
          action={action}
          select={select}
        />
      )}
    </section>
  );
}

function GroupList(props: GroupListProps) {
  const { ctx, history, results } = props;
  const t = historyCopy[ctx.lang];
  const [filter, setFilter] = useState('all');
  const [input, setInput] = useState('');
  const [size, setSize] = useState(6);
  const target = positiveId(input);
  const groups = history.groups.filter((group) => {
    if (input && group !== target) return false;
    if (filter === 'all') return true;
    if (!history.required.has(group)) return filter === 'outside';
    const complete = history.verified || !!results?.progress.get(group)?.done;
    return filter === (complete ? 'done' : 'open');
  });
  return (
    <div className="act-stack gf-root">
      <label>
        {t.groupId}
        <input
          data-testid="history-group-input"
          inputMode="numeric"
          value={input}
          onChange={(event) => {
            setInput(event.target.value);
            setFilter('all');
            setSize(6);
          }}
        />
      </label>
      <div className="act-tabs" aria-label={t.filter}>
        {(['all', 'open', 'done', 'outside'] as const).map(
          (key) =>
            (key !== 'outside' || !!history.participation.outside.length) && (
              <button
                key={key}
                disabled={!results && (key === 'done' || key === 'open')}
                aria-pressed={filter === key}
                onClick={() => {
                  setFilter(key);
                  setSize(6);
                }}
              >
                {t[key]}
              </button>
            ),
        )}
      </div>
      {!groups.length && (
        <small>{input && !target ? t.invalidNft : input ? t.noGroup : t.empty}</small>
      )}
      {groups.slice(0, size).map((group) => (
        <HistoryGroup {...props} group={group} key={String(group)} />
      ))}
      {groups.length > size && <More label={t.more} load={() => setSize(size + 6)} />}
    </div>
  );
}

function GroupResults(props: PositionProps) {
  const { ctx, id, round } = props;
  const query = useSnapshot(ctx, ['group-history', round, id], () => groupHistory(ctx, id, round));
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const { blockNumber, blockHash } = query.data;
  return <GroupDetails {...props} ctx={{ ...ctx, blockNumber, blockHash }} history={query.data} />;
}

function GroupDetails({
  ctx,
  id,
  round,
  action,
  history,
}: PositionProps & { history: GroupHistory }) {
  const t = historyCopy[ctx.lang];
  const { input, setInput, select, target } = useMemberLookup(ctx);
  const member = positiveId(input);
  const detail = useSnapshot(
    ctx,
    ['group-member', round, id, input],
    () => groupMember(ctx, id, round, member!),
    !!member,
  );
  const {
    election: [winner, votes, status],
    required,
    totalScore,
    verified,
    generated,
  } = history;
  const started = round + 2n <= ctx.phase;
  const needsProgress =
    started && !!winner && !!required.size && !generated && (!verified || !!totalScore);
  const counted = useSnapshot(
    ctx,
    ['history-progress', id, round, totalScore, String(verified)],
    () => verificationProgress(ctx, id, round, history),
    needsProgress,
  );
  const results = needsProgress
    ? counted.data
    : { progress: new Map(), completed: verified ? required.size : 0 };
  const progress = round + 2n < ctx.phase ? t.overdue : t.ongoing;
  const data = detail.data;
  const listed = data && required.has(data.position.groupId);
  const amount = data ? data.position.ownAmount + data.position.providerAmount : 0n;
  return (
    <div className="act-stack">
      <div>
        <Fact label={t.verifier}>
          {winner ? (
            <>
              #{String(winner)} · <VoteValue value={votes} lang={ctx.lang} />
            </>
          ) : (
            t.election[status]
          )}
        </Fact>
        <VotesList ctx={ctx} id={id} round={round} roster="candidates" />
        {!!winner && !!required.size && started && !verified && results && (
          <Fact testId="history-progress" label={progress}>
            {results.completed} / {required.size}
          </Fact>
        )}
        {!results && (
          <Load
            lang={ctx.lang}
            retry={counted.isError ? () => void counted.refetch() : undefined}
          />
        )}
        <Fact label={t.totalScore}>
          <NumberValue value={totalScore} decimals={action.decimals} lang={ctx.lang} />
        </Fact>
        <a className="act-nav" href={'#/verify?id=' + id + '&round=' + round}>
          {t.verify}
          {!!winner && (verified || !started || !required.size) && (
            <small>{verified ? t.complete : t.election[status]}</small>
          )}
          <ChevronRight size={16} />
        </a>
      </div>
      <GroupDisclosure
        ctx={ctx}
        id={id}
        round={round}
        participation={history.participation}
        first={history.groups[0]}
        asset={action}
      />
      <h3>{t.roster}</h3>
      <div ref={target} tabIndex={-1}>
        <MemberInput ctx={ctx} value={input} select={setInput} />
        {input &&
          (!member ? (
            <small>{t.invalidNft}</small>
          ) : !data ? (
            <Load
              lang={ctx.lang}
              retry={detail.isError ? () => void detail.refetch() : undefined}
            />
          ) : !amount ? (
            <small>{t.notFound}</small>
          ) : (
            <div data-testid="action-member-details" className="act-inset">
              <strong>
                {data.name} #{input}
              </strong>
              <Fact label={t.group}>#{String(data.position.groupId)}</Fact>
              <Fact label={t.own}>
                <Amount value={data.position.ownAmount} asset={action} lang={ctx.lang} />
              </Fact>
              {!!data.position.providerId && (
                <Fact label={t.funded}>
                  #{String(data.position.providerId)} ·{' '}
                  <Amount value={data.position.providerAmount} asset={action} lang={ctx.lang} />
                </Fact>
              )}
              {!listed ? (
                <p>{t.outside}</p>
              ) : !data.origin[1] ? (
                <p>{t.unrated}</p>
              ) : (
                <>
                  <Fact label={t.original}>{String(data.origin[0])}</Fact>
                  <Fact label={t.final}>
                    <NumberValue value={data.final[0]} decimals={action.decimals} lang={ctx.lang} />
                  </Fact>
                  <details key={input}>
                    <summary>{t.scoreCalculation}</summary>
                    <p className="act-prose">
                      {formatUnits(amount, action.decimals)} × {String(data.origin[0])} ={' '}
                      {formatUnits(data.final[0], action.decimals)}
                    </p>
                  </details>
                </>
              )}
              <Fields data={data.fields} />
            </div>
          ))}
      </div>
      <GroupList
        ctx={ctx}
        id={id}
        round={round}
        action={action}
        history={history}
        results={results}
        select={select}
      />
    </div>
  );
}

function LpResults({ ctx, id, round, action }: PositionProps) {
  const t = historyCopy[ctx.lang];
  const { input, setInput, select, target } = useMemberLookup(ctx);
  const member = positiveId(input);
  const query = useSnapshot(ctx, ['lp-history', round, id], () => lpHistory(ctx, id, round));
  const detail = useSnapshot(
    ctx,
    ['lp-member', round, id, input],
    () => lpMember(ctx, id, round, member!),
    !!member,
  );
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const { total, deduction, count } = query.data;
  const data = detail.data;
  const show = (amount: bigint) => (
    <NumberValue value={amount} decimals={action.decimals} lang={ctx.lang} symbol="LP" />
  );
  return (
    <div className="act-stack">
      <div>
        <Fact label={t.total}>{show(total)}</Fact>
        <Fact label={t.deduction}>{show(deduction)}</Fact>
        <Fact label={t.effective}>{show(total - deduction)}</Fact>
      </div>
      <h3>
        {t.members} · {String(count)}
      </h3>
      <div ref={target} tabIndex={-1}>
        <MemberInput ctx={ctx} value={input} select={setInput} />
        {input &&
          (!member ? (
            <small>{t.invalidNft}</small>
          ) : !data ? (
            <Load
              lang={ctx.lang}
              retry={detail.isError ? () => void detail.refetch() : undefined}
            />
          ) : !data.amount && !data.records.length ? (
            <small>{t.notFound}</small>
          ) : (
            <div className="act-inset" data-testid="action-lp-details">
              <strong>
                {data.name} #{input}
              </strong>
              <Fact label={t.total}>{show(data.amount)}</Fact>
              <Fact label={t.deduction}>{show(data.deduction)}</Fact>
              <Fact label={t.effective}>{show(data.amount - data.deduction)}</Fact>
              <Fact label={t.fraction}>
                {sharePercent(data.amount - data.deduction, total - deduction)}
              </Fact>
              {data.status !== 0 && (
                <>
                  <Fact label={t.beforeCap}>{money(data.mint + data.burn, ctx)}</Fact>
                  <Fact label={t.afterCap}>{money(data.mint, ctx)}</Fact>
                  <Fact label={t.burn}>{money(data.burn, ctx)}</Fact>
                </>
              )}
              {!!data.records.length && <h3>{t.historyList}</h3>}
              {data.records.map((record, i) => (
                <div key={i} data-testid="action-lp-record">
                  <Fact
                    label={'#' + record.blockNumber + ' · ' + (record.isJoin ? t.added : t.removed)}
                  >
                    {show(record.amount)}
                  </Fact>
                  <small>
                    {t.effective} {show(record.effectiveAmount)}
                  </small>
                </div>
              ))}
            </div>
          ))}
      </div>
      <div className="gf-root">
        {count ? (
          <RosterPage ctx={ctx} id={id} round={round} roster="lp" action={action} select={select} />
        ) : (
          <small>{t.empty}</small>
        )}
      </div>
    </div>
  );
}

function ServiceResults({ ctx, id, round }: Props) {
  const t = historyCopy[ctx.lang];
  const query = useSnapshot(ctx, ['service-history', round, id], () =>
    serviceHistory(ctx, id, round),
  );
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const { roles, asset, sources, beforeCap, afterCap } = query.data;
  return (
    <div className="act-stack">
      {roles?.map((role, i) => (
        <div key={i} className="act-inset">
          <h3>{t.roles[i]}</h3>
          {i === 1 && beforeCap !== undefined && afterCap !== undefined && (
            <>
              <Fact label={t.beforeCap}>{money(beforeCap, ctx)}</Fact>
              <Fact label={t.afterCap}>{money(afterCap, ctx)}</Fact>
            </>
          )}
          <Fact label={t.pending}>{money(role.pendingAmount, ctx)}</Fact>
          <Fact label={t.settled}>{money(role.mintedAmount, ctx)}</Fact>
        </div>
      ))}
      <h3>
        {t.sources} · {asset.symbol}
      </h3>
      {!sources.length && <small>{t.empty}</small>}
      {sources.map((source) => (
        <Fact label={source.title + ' #' + source.sourceId} key={String(source.sourceId)}>
          <Amount asset={asset} value={source.amount} lang={ctx.lang} />
        </Fact>
      ))}
      <a className="act-nav" href={'#/rewards?type=service&id=' + id + '&round=' + round}>
        {t.rewards}
        <ChevronRight size={16} />
      </a>
    </div>
  );
}

function RecordView({
  ctx,
  data,
  action,
  round,
}: {
  ctx: FeatureProps;
  data: ProposalData;
  action?: Action;
  round: bigint;
}) {
  const t = historyCopy[ctx.lang];
  const id = data.row.head.id;
  const query = useSnapshot(ctx, ['history', id, round], () => readHistory(ctx, data.row, round));
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const {
    proposal,
    submitter,
    settlement: [amount, status],
    voters,
    reward,
  } = query.data;
  const { row, stats } = proposal;
  const props = { ctx, id, round };
  return (
    <>
      {reward && <Reward ctx={ctx} reward={reward} />}
      <div>
        <Fact label={t.submitter}>{submitter ? '#' + submitter : t.notSubmitted}</Fact>
        <Fact label={t.votesReceived}>
          <VoteValue value={row.votes} lang={ctx.lang} />
        </Fact>
        <Fact label={t.totalVotes}>
          <NumberValue value={stats.totalVotes} decimals={18} lang={ctx.lang} />
        </Fact>
        <Fact label={t.share}>{sharePercent(row.votes, stats.totalVotes)}</Fact>
        <Fact label={t.eligibility}>
          <NumberValue value={stats.threshold} lang={ctx.lang} />
        </Fact>
        <VotesList {...props} roster="voters" count={voters} />
        <Fact label={t.executor}>
          <AddressCopy lang={ctx.lang} value={row.body.executor} />
        </Fact>
        <Fact label={t.earned}>{money(amount, ctx)}</Fact>
        <Fact label={t.settledProposal}>{[t.unsettled, t.settled, t.cancelled][status]}</Fact>
        <Fact label={t.minted}>{money(status === 1 ? amount : 0n, ctx)}</Fact>
        {status === 1 && <Receipt {...props} />}
      </div>
      {action?.sharedJoin && <SharedParticipation {...props} action={action} />}
      {action &&
        !action.sharedJoin &&
        (action.lp ? (
          <LpResults {...props} action={action} />
        ) : (
          <GroupResults {...props} action={action} />
        ))}
      {row.kind === 'service' && <ServiceResults {...props} />}
    </>
  );
}

export default function History({
  ctx,
  data,
  action,
}: {
  ctx: FeatureProps;
  data: ProposalData;
  action?: Action;
}) {
  const t = historyCopy[ctx.lang];
  const requested = positiveId(ctx.params.get('round'));
  const [input, setInput] = useState(String(requested ?? data.round));
  const round = positiveId(input);
  // Group and service scores can still change during the verification round.
  const verifying = data.row.kind === 'group' || data.row.kind === 'service' || action?.sharedJoin;
  const lastClosed = ctx.phase - (verifying ? 3n : 2n);
  const snapshot = useHistorySnapshot(
    ctx,
    round && round <= lastClosed ? 'action:' + data.row.head.id + ':' + round : undefined,
  );
  const step = (delta: bigint) => setInput(String((round ?? data.round) + delta));
  return (
    <section className="card act-stack" data-testid="action-history">
      <div className="act-row">
        <button
          className="icon-button"
          aria-label={t.olderRound}
          disabled={!round || round <= 1n}
          onClick={() => step(-1n)}
        >
          <ChevronLeft />
        </button>
        <label>
          {t.chosen}
          <input
            data-testid="action-round"
            inputMode="numeric"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
        </label>
        <button
          className="icon-button"
          aria-label={t.newerRound}
          disabled={!round || round >= data.round}
          onClick={() => step(1n)}
        >
          <ChevronRight />
        </button>
      </div>
      {!round || round > data.round ? (
        <small>{t.invalidRound}</small>
      ) : round < data.created ? (
        <small>{t.untitled}</small>
      ) : (
        <RecordView key={String(round)} ctx={snapshot} data={data} action={action} round={round} />
      )}
    </section>
  );
}
