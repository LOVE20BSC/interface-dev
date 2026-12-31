import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronLeft, ChevronRight, Check, X } from 'lucide-react';
import { useState } from 'react';
import { isAddressEqual, type Hex } from 'viem';
import { positiveId } from '../../../packages/protocol/action';
import { totals, serviceRoles, type Kind } from '../../../packages/protocol/reward';
import { copy, roles } from '../copy';
import type { FeatureProps } from '../feature';
import { AddressCopy, Load } from '../ui/Shared';
import { NumberValue } from '../ui/NumberValue';
import { rewardsCopy } from './copy';
import {
  rewardSnapshot,
  roundQuery,
  type Reward,
  type MemberEntry,
  type ServiceEntry,
} from './read';
import Details, { Line, type Controls } from './Details';
import { mint, validRecipient, type Claim } from './transactions';

interface Props {
  ctx: FeatureProps;
  kind: Kind;
  max: bigint;
  round: bigint;
}
function Picker({ ctx, max, round }: Props) {
  const { lang } = ctx;
  const t = rewardsCopy[lang];
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(String(round));
  const selected = positiveId(value);
  const valid = selected && selected <= max;
  function navigate(next: bigint) {
    const params = new URLSearchParams(ctx.params);
    params.set('round', String(next));
    location.replace('#/rewards?' + params);
    setEditing(false);
  }
  return (
    <div className="rw-toolbar">
      {editing ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) navigate(selected);
          }}
        >
          <input
            data-testid="rewards-round-input"
            inputMode="numeric"
            aria-label={t.select}
            value={value}
            autoFocus
            onChange={(e) => setValue(e.target.value)}
          />
          <button className="icon-button" type="submit" disabled={!valid} aria-label={t.apply}>
            <Check size={18} />
          </button>
          <button
            className="icon-button"
            type="button"
            aria-label={copy[lang].close}
            onClick={() => setEditing(false)}
          >
            <X size={18} />
          </button>
        </form>
      ) : (
        <div>
          <button
            className="icon-button"
            data-testid="rewards-previous"
            aria-label={t.previous}
            disabled={round <= 1n}
            onClick={() => navigate(round - 1n)}
          >
            <ChevronLeft size={18} />
          </button>
          <button
            data-testid="rewards-round"
            onClick={() => {
              setValue(String(round));
              setEditing(true);
            }}
          >
            {copy[lang].round(round)} <ChevronDown size={14} />
          </button>
          <button
            className="icon-button"
            data-testid="rewards-next"
            aria-label={t.next}
            disabled={round >= max}
            onClick={() => navigate(round + 1n)}
          >
            <ChevronRight size={18} />
          </button>
        </div>
      )}
      {editing && !valid && <small role="alert">{t.bound(max)}</small>}
    </div>
  );
}

function Roles({ ctx, row, busy, submit }: Controls & { ctx: FeatureProps; row: ServiceEntry }) {
  const t = rewardsCopy[ctx.lang];
  const amount = (value: bigint) => <NumberValue {...row.currency} value={value} lang={ctx.lang} />;
  return (
    <div className="rw-roles">
      {serviceRoles.map((role) => {
        const reward = row.roles[role];
        if (!reward.status) return null;
        return (
          <div key={role} data-testid={'rewards-role-' + role}>
            <span>
              <b>{roles[ctx.lang][role]}</b>
              {!!reward.pendingAmount && <strong>{amount(reward.pendingAmount)}</strong>}
              {!!reward.mintedAmount && (
                <small>
                  {t.paidPortion} · {amount(reward.mintedAmount)}
                </small>
              )}
              {role === 'owner' && !!row.burn && (
                <small>
                  {reward.status === 1 ? t.burn : t.burned} · {amount(row.burn)}
                </small>
              )}
            </span>
            {reward.status === 1 && (
              <button
                className="rw-small"
                disabled={busy}
                onClick={() => submit({ kind: 'role', row, role })}
              >
                {reward.pendingAmount ? t.mint : t.burnOnly}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Card({
  ctx,
  row,
  children,
  focus,
  busy,
  submit,
}: Controls & { ctx: FeatureProps; row: Reward; children?: React.ReactNode; focus: boolean }) {
  const { lang } = ctx;
  const t = rewardsCopy[lang];
  const [open, setOpen] = useState(focus);
  const [recipient, setRecipient] = useState<string>(ctx.account ?? '');
  const pending = row.status === 1;
  const amount = (value: bigint) => <NumberValue {...row.currency} value={value} lang={lang} />;
  const disabled = busy || (row.kind === 'other' && !validRecipient(recipient));
  function claim() {
    if (row.kind === 'gov') submit({ kind: 'gov', row });
    else if (row.kind === 'other') {
      if (validRecipient(recipient)) submit({ kind: 'other', row, recipient });
    } else submit({ kind: 'members', rows: [row] });
  }
  return (
    <article className="card rw-stack rw-card" data-testid={'rewards-card-' + row.id}>
      <div className="rw-heading">
        <h3>{row.kind === 'gov' ? t.kind.gov : row.title + ' #' + row.id}</h3>
        {children}
      </div>
      {row.kind === 'service' && (
        <small className="rw-muted">
          {row.currency.symbol} <AddressCopy lang={lang} value={row.token} />
        </small>
      )}
      {row.kind === 'other' && (row.cancelled || row.status === 0) ? (
        <p className="rw-muted">{row.cancelled ? t.cancelledProposal : t.ineligible}</p>
      ) : (
        <>
          <div className="rw-amount" data-testid="rewards-amount">
            <small>{pending ? t.expected : t.paid}</small>
            {amount(pending ? row.pending : row.minted)}
          </div>
          {pending && !!row.minted && <Line label={t.paidPortion}>{amount(row.minted)}</Line>}
          {row.kind === 'lp' && (
            <>
              <Line label={t.before}>{amount(row.pending + row.minted + row.burn)}</Line>
              <Line label={pending ? t.burn : t.burned}>{amount(row.burn)}</Line>
            </>
          )}
        </>
      )}
      {row.kind === 'other' && pending && (
        <label className="rw-recipient">
          {t.recipient}
          <input
            data-testid="rewards-recipient"
            value={recipient}
            autoCapitalize="none"
            spellCheck={false}
            onChange={(e) => setRecipient(e.target.value.trim())}
            disabled={busy}
          />
          {!validRecipient(recipient) && <span role="alert">{t.invalid}</span>}
        </label>
      )}
      {pending && (
        <button
          className="cta"
          data-testid={'rewards-mint-' + row.id}
          disabled={disabled}
          onClick={claim}
        >
          {!row.pending ? t.burnOnly : row.kind === 'service' ? t.mintRemaining : t.mint}
        </button>
      )}
      {row.kind === 'service' && <Roles ctx={ctx} row={row} busy={busy} submit={submit} />}
      <button
        className="rw-open"
        aria-expanded={open}
        data-testid={'rewards-details-' + row.id}
        onClick={() => setOpen(!open)}
      >
        {t.details}
        <ChevronDown size={16} />
      </button>
      {open && (
        <div className="rw-stack rw-details">
          <Details ctx={ctx} row={row} busy={busy} submit={submit} />
        </div>
      )}
    </article>
  );
}

function entryKey(row: Reward) {
  return row.currency.address + '-' + row.id;
}
function isMemberEntry(row: Reward): row is MemberEntry {
  return row.kind !== 'other' && row.kind !== 'gov';
}
type Failure = keyof (typeof rewardsCopy)['zh']['errors'];
export default function Round(props: Props) {
  const { ctx, kind, round } = props;
  const { lang } = ctx;
  const t = rewardsCopy[lang];
  const { client, addresses, token, account, memberId, phase } = ctx;
  const scope = [client.uid, token, account, memberId, kind, round, phase].join(':');
  const query = useQuery({
    queryKey: ['reward-round', scope, addresses, ctx.rewind],
    staleTime: 0,
    async queryFn({ client: cache }) {
      const snapshot = await rewardSnapshot(ctx);
      const { blockNumber, blockHash } = snapshot;
      const rows = await cache.fetchQuery(roundQuery(snapshot, kind, round));
      return { rows, blockNumber, blockHash };
    },
  });
  const focus = positiveId(ctx.params.get('id'));
  const entries = query.isError ? undefined : query.data?.rows;
  const snapshot = query.data
    ? { ...ctx, blockNumber: query.data.blockNumber, blockHash: query.data.blockHash }
    : ctx;
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure>();
  const [hash, setHash] = useState<Hex>();
  const isFocused = (row: Reward) =>
    row.id === focus && isAddressEqual(row.currency.address, ctx.token);
  const sorted = entries?.slice().sort((a, b) => Number(isFocused(b)) - Number(isFocused(a))) ?? [];
  const pending = sorted.filter((row) => row.status === 1);
  const settled = sorted.filter((row) => row.status === 2);
  const unavailable = sorted.filter((row) => row.status === 0);
  const actions = pending.filter(isMemberEntry);
  const picked = actions.filter((row) => selected.includes(entryKey(row)));
  // Mint revalidates the claim at the latest block before sending.
  const controls = { busy, submit };
  async function refresh() {
    await Promise.all([ctx.refresh(), query.refetch({ throwOnError: true })]);
  }
  async function submit(claim: Claim) {
    if (busy) return;
    setBusy(true);
    setFailure(undefined);
    setHash(undefined);
    try {
      const result = await mint(ctx, claim);
      setHash(result.hash);
      setSelected([]);
      if (!result.matched) setFailure('unverified');
      await refresh().catch(() => setFailure('unverified'));
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      setFailure(Object.hasOwn(t.errors, message) ? (message as Failure) : 'failed');
      if (message !== 'cancelled') await refresh().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="rw-stack">
      <Picker {...props} />
      {kind === 'other' && <p className="rw-muted">{t.executive}</p>}
      {!entries ? (
        <Load lang={lang} retry={query.isError ? () => void query.refetch() : undefined} />
      ) : !entries.length ? (
        <p className="notice">{t.empty}</p>
      ) : null}
      {(busy || failure || hash) && (
        <div
          className="card rw-receipt"
          data-testid="rewards-receipt"
          data-hash={hash}
          role={failure ? 'alert' : 'status'}
        >
          <strong>{failure ? t.errors[failure] : busy ? t.confirming : t.confirmed}</strong>
          {hash && <AddressCopy lang={lang} value={hash} />}
          {(hash || failure === 'pending') && (
            <a href="#/history" className="link">
              {t.receipt}
            </a>
          )}
        </div>
      )}
      {[pending, settled, unavailable].map(
        (rows, i) =>
          !!rows.length && (
            <section
              key={i}
              className="rw-stack"
              data-testid={['rewards-pending', 'rewards-settled', 'rewards-unavailable'][i]}
            >
              <div className="rw-heading">
                <h2>{[t.pending, t.settled, t.ineligible][i]}</h2>
                {i === 0 && rows.length > 1 && (
                  <div>
                    {totals(rows).map((asset) => (
                      <strong key={asset.address}>
                        <NumberValue
                          value={asset.pending}
                          decimals={asset.decimals}
                          symbol={asset.symbol}
                          lang={lang}
                        />
                      </strong>
                    ))}
                  </div>
                )}
              </div>
              {i === 0 && actions.length > 1 && <small className="rw-muted">{t.limit}</small>}
              {rows.map((row) => {
                const key = entryKey(row);
                const checked = selected.includes(key);
                const canBatch =
                  i === 0 &&
                  isMemberEntry(row) &&
                  actions.some(
                    (other) => other.id !== row.id && isAddressEqual(other.token, row.token),
                  );
                return (
                  <Card key={key} row={row} ctx={snapshot} focus={isFocused(row)} {...controls}>
                    {canBatch && (
                      <input
                        type="checkbox"
                        data-testid={'rewards-select-' + row.id}
                        aria-label={t.selectBatch + ' · ' + row.title}
                        checked={checked}
                        disabled={
                          controls.busy ||
                          (!checked &&
                            (picked.length >= 4 ||
                              (!!picked[0] &&
                                !isAddressEqual(picked[0].token, row.currency.address))))
                        }
                        onChange={() =>
                          setSelected(
                            checked ? selected.filter((item) => item !== key) : [...selected, key],
                          )
                        }
                      />
                    )}
                  </Card>
                );
              })}
              {i === 0 && picked.length > 1 && (
                <button
                  className="cta rw-batch"
                  disabled={controls.busy}
                  data-testid="rewards-batch"
                  onClick={() => void submit({ kind: 'members', rows: picked })}
                >
                  {t.batch} · {t.selected(picked.length)}
                </button>
              )}
            </section>
          ),
      )}
    </div>
  );
}
