import { useState } from 'react';
import { Check, PencilLine } from 'lucide-react';
import { formatUnits, type Hex } from 'viem';
import {
  canWithdraw,
  parseAmount,
  positiveId,
  sourceLimits,
  validField,
} from '../../../packages/protocol/action';
import type { FeatureProps } from '../feature';
import { NumberValue } from '../ui/NumberValue';
import { AddressCopy, Load } from '../ui/Shared';
import { copy } from './copy';
import { findGroup, groupById, readQuotas, type Action, type Group } from './read';
import { actionError, submitAction, type Operation } from './transactions';
import { Amount, Fact, Fields, useSnapshot } from './shared';

type Props = { ctx: FeatureProps; action: Action };
type Mode = 'info' | 'lookup' | Operation['kind'];
type Text = (typeof copy)['zh'];

function showError(code: string, t: Text) {
  const errors: Record<string, string> = {
    ZeroParticipationAmount: t.invalidAmount,
    InsufficientProviderQuota: t.noQuota,
    ActionMaxJoinAmountExceeded: t.cap,
    BelowMinJoinAmount: t.invalidAmount,
    WithdrawBelowMinJoinAmount: t.withdrawMin,
    WithdrawAmountExceeded: t.invalidAmount,
    ProviderSourceConflict: t.otherProvider,
    AlreadyInOtherGroup: t.otherGroup,
    VerificationValueEmpty: t.invalidFields,
    VerificationValueTooLong: t.invalidFields,
    GroupNotActive: t.inactive,
    JoinNotOpen: t.started,
    NotMemberOwner: t.changed,
    ProviderQuotaInUse: t.bound,
    QuotaNotGranted: t.noQuota,
    NotJoined: t.changed,
    RoundNotStarted: t.roundChanged,
  };
  if (Object.hasOwn(errors, code)) return errors[code];
  const message = t[code as keyof Text];
  return typeof message === 'string' ? message : t.failedTx;
}

function GroupMatch({
  ctx,
  action,
  proceed,
}: {
  ctx: FeatureProps;
  action: Action;
  proceed: (group: Group) => void;
}) {
  const [name, setName] = useState('');
  const query = useSnapshot(
    ctx,
    ['find', action.id, name],
    () => findGroup(ctx, action.id, name),
    !!name,
  );
  const t = copy[ctx.lang];
  const match = query.data;
  return (
    <div className="act-stack">
      <label>
        {t.findGroup}
        <input
          data-testid="action-group"
          autoComplete="off"
          value={name}
          placeholder={t.fullName}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      {!!name &&
        (match === undefined ? (
          <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
        ) : match === null || !match.name ? (
          <p role="alert">{t.missing}</p>
        ) : (
          <>
            <div className="act-inset" data-testid="action-match">
              <strong>
                {match.name} #{String(match.groupId)}
              </strong>
              <p className="act-prose">{match.description || t.noDescription}</p>
            </div>
            {match.active ? (
              <button className="cta" data-testid="action-next" onClick={() => proceed(match)}>
                {t.nextStep}
              </button>
            ) : (
              <p role="alert">{t.inactive}</p>
            )}
          </>
        ))}
    </div>
  );
}

function PublicFields({
  action,
  values,
  edit,
  t,
}: {
  action: Action;
  values: string[];
  edit: (values: string[]) => void;
  t: Text;
}) {
  if (!action.schema[0].length) return null;
  return (
    <div className="act-stack">
      <div>
        <h3>{t.public}</h3>
        <small>{t.fieldHint}</small>
      </div>
      {action.schema[0].map((name, i) => {
        const bytes = new TextEncoder().encode(values[i]).length;
        return (
          <label key={name}>
            {name}
            {action.schema[1][i] && <small>{action.schema[1][i]}</small>}
            <textarea
              rows={2}
              data-testid={'action-field-' + i}
              value={values[i] ?? ''}
              onChange={(e) => {
                const next = [...values];
                next[i] = e.target.value;
                edit(next);
              }}
              aria-invalid={bytes > 1024}
            />
            <small className={bytes > 1024 ? 'act-warning' : ''}>{bytes} / 1,024 B</small>
          </label>
        );
      })}
    </div>
  );
}

export default function Participation({ ctx, action }: Props) {
  const t = copy[ctx.lang];
  const { position, total, id, lp, address, fields, schema, decimals } = action;
  const { ownAmount, providerAmount } = position;
  const params = ctx.params;
  const requestedGroup = positiveId(params.get('group'));
  const requestedProvider = positiveId(params.get('provider'));
  const recipient = positiveId(params.get('member'));
  const mismatch =
    (params.has('member') && recipient !== ctx.memberId) ||
    (params.has('token') && params.get('token')?.toLowerCase() !== ctx.token.toLowerCase()) ||
    (params.has('chain') && params.get('chain') !== String(ctx.client.chain?.id));
  const differentGroup = !!(
    position.groupId &&
    requestedGroup &&
    requestedGroup !== position.groupId
  );
  const invite = !mismatch && !differentGroup && !lp && requestedGroup && ctx.memberId;
  const [mode, setMode] = useState<Mode>(invite ? 'join' : 'info');
  const [selected, setSelected] = useState(invite ? requestedGroup : undefined);
  const [provider, setProvider] = useState(invite && requestedProvider ? requestedProvider : 0n);
  const [input, setInput] = useState('');
  const [values, setValues] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'approving' | 'signing'>();
  const [receipt, setReceipt] = useState<{
    hash: Hex;
    matched: boolean;
    kind: Operation['kind'];
    blockNumber: bigint;
  }>();
  const groupId = position.groupId || selected || 0n;
  const selectedGroup = useSnapshot(
    ctx,
    ['lookup', id, groupId],
    () => groupById(ctx, id, groupId),
    !!groupId && !position.groupId,
  );
  const group = action.group ?? selectedGroup.data;
  const grants = useSnapshot(
    ctx,
    ['grants', id, groupId, address],
    () => readQuotas(ctx, address, groupId),
    !!ctx.memberId && !!groupId,
  );
  const grant = grants.data?.find((q) => q.providerId === provider);
  const used = grants.data?.find((q) => q.providerId === position.providerId);
  const { min, limit, reason } = sourceLimits(action, grant);
  const amount = parseAmount(input, decimals);
  const joining = mode === 'join';
  const take = mode === 'withdraw';
  const editing = mode === 'updateVerificationInfo';
  const needsFields = editing || (joining && !total);
  const preview = amount ?? 0n;
  const needsApproval = joining && !provider && preview > action.allowance;
  const money = (value: bigint) => <Amount value={value} asset={action} lang={ctx.lang} />;
  const exactAmount = (value: bigint) => <Amount value={value} asset={action} exact />;
  const loadingSource = joining && !lp && (!group || (!!provider && !grants.data));
  let warning: string | undefined;
  if (joining && !loadingSource) {
    if (!lp && !group?.active) warning = t.inactive;
    else if (provider && !grant) warning = t.noQuota;
    else if (reason) warning = t[reason];
  }
  const invalid =
    (take || joining) &&
    input &&
    (!amount
      ? t.invalid + ' ' + decimals + ' ' + t.digits
      : take
        ? !canWithdraw(ownAmount, amount, action.minimum) && t.withdrawMin
        : (preview < min || preview > limit) && t.invalidAmount);
  const complete =
    (!needsFields || schema[0].every((_, i) => validField(values[i] ?? ''))) &&
    (!editing || values.some((v, i) => v !== fields[i]));
  const valid =
    !loadingSource && complete && !warning && !invalid && (!(take || joining) || !!amount);

  function open(next: Mode, chosenGroup?: Group) {
    setMode(next);
    setInput('');
    setValues(next === 'updateVerificationInfo' ? fields : []);
    setProvider(0n);
    setSelected(chosenGroup?.groupId);
    setError('');
    setReceipt(undefined);
  }

  async function confirm() {
    if (!valid || busy || mode === 'info' || mode === 'lookup') return;
    const op: Operation = joining
      ? {
          kind: 'join',
          amount: preview,
          providerId: provider,
          groupId,
          values: total ? [] : values,
        }
      : take
        ? { kind: 'withdraw', amount: preview }
        : editing
          ? { kind: 'updateVerificationInfo', values }
          : { kind: 'exit' };
    setError('');
    setBusy(needsApproval ? 'approving' : 'signing');
    try {
      const result = await submitAction(ctx, action, op, () => setBusy('signing'));
      open('info');
      setReceipt({ ...result, kind: op.kind });
    } catch (failure) {
      setError(actionError(failure));
    } finally {
      try {
        await ctx.refresh();
      } catch {
        setError('refreshFailed');
      }
      setBusy(undefined);
    }
  }

  if (!ctx.memberId || !ctx.account)
    return (
      <button className="cta" onClick={ctx.pick}>
        {t.select}
      </button>
    );
  if (receipt && action.blockNumber < receipt.blockNumber)
    return <Load lang={ctx.lang} retry={busy ? undefined : () => void ctx.refresh()} />;
  return (
    <div className="act-stack" data-testid="action-position">
      {mismatch && <p role="alert">{t.inviteMismatch}</p>}
      {differentGroup && <p role="alert">{t.otherGroup}</p>}
      {!!total && (
        <div>
          <Fact label={t.participation} testId="action-total">
            {money(total)}
          </Fact>
          {action.group && (
            <>
              <Fact label={t.group}>
                {action.group.name} #{String(position.groupId)}
              </Fact>
              <Fact label={t.joinedAt}>{t.round(position.joinedRound)}</Fact>
              <Fact label={t.own} testId="action-own">
                {money(ownAmount)}
              </Fact>
              {!action.group.active && <p role="alert">{t.inactive}</p>}
            </>
          )}
          {!!providerAmount && (
            <div className="act-inset">
              <Fact label={t.provider}>
                {used?.name} #{String(position.providerId)}
              </Fact>
              <Fact label={t.used} testId="action-used">
                {money(providerAmount)}
              </Fact>
              {used && (
                <>
                  <Fact label={t.grant}>{money(used.quotaAmount)}</Fact>
                  <Fact label={t.unused}>{money(used.unusedAmount)}</Fact>
                </>
              )}
            </div>
          )}
          {action.pair && !!action.pair.supply && (
            <div className="act-inset">
              <Fact label={action.pair.first.symbol}>
                <NumberValue
                  value={(total * action.pair.reserve0) / action.pair.supply}
                  decimals={action.pair.first.decimals}
                  lang={ctx.lang}
                />
              </Fact>
              <Fact label={action.pair.second.symbol}>
                <NumberValue
                  value={(total * action.pair.reserve1) / action.pair.supply}
                  decimals={action.pair.second.decimals}
                  lang={ctx.lang}
                />
              </Fact>
            </div>
          )}
        </div>
      )}
      {receipt && (
        <div
          className="act-receipt"
          role={receipt.matched ? 'status' : 'alert'}
          data-testid="action-receipt"
          data-hash={receipt.hash}
        >
          {receipt.matched && <Check size={17} />}
          {receipt.matched ? t.operationDone[receipt.kind] : t.receiptMismatch}
          <AddressCopy value={receipt.hash} lang={ctx.lang} />
        </div>
      )}
      {mode === 'info' && !busy && (
        <>
          {!total ? (
            <button
              data-testid="action-join"
              className="cta"
              onClick={() => open(lp ? 'join' : 'lookup')}
            >
              {t.join}
            </button>
          ) : (
            <>
              <div className="act-buttons">
                {(lp || action.group?.active) && (
                  <button data-testid="action-append" className="cta" onClick={() => open('join')}>
                    {t.append}
                  </button>
                )}
                {!!ownAmount && (
                  <button
                    data-testid="action-withdraw"
                    className="act-secondary"
                    onClick={() => open('withdraw')}
                  >
                    {t.withdraw}
                  </button>
                )}
                <button
                  data-testid="action-exit"
                  className="act-secondary"
                  onClick={() => open('exit')}
                >
                  {t.exit}
                </button>
              </div>
              {!!schema[0].length && (
                <section className="act-fields-block">
                  <div className="act-row">
                    <h3>{t.public}</h3>
                    <button
                      data-testid="action-edit"
                      className="link"
                      onClick={() => open('updateVerificationInfo')}
                    >
                      <PencilLine size={15} /> {t.edit}
                    </button>
                  </div>
                  <Fields data={[schema[0], fields]} />
                </section>
              )}
            </>
          )}
        </>
      )}
      {mode === 'lookup' && (
        <GroupMatch ctx={ctx} action={action} proceed={(match) => open('join', match)} />
      )}
      {mode !== 'info' && mode !== 'lookup' && (
        <fieldset className="act-stack" disabled={!!busy}>
          {joining &&
            !lp &&
            !total &&
            (group ? (
              <strong>
                {group.name} #{String(group.groupId)}
              </strong>
            ) : (
              <Load
                lang={ctx.lang}
                retry={selectedGroup.isError ? () => void selectedGroup.refetch() : undefined}
              />
            ))}
          {joining && (
            <>
              {!lp && grants.isError && (
                <Load lang={ctx.lang} retry={() => void grants.refetch()} />
              )}
              {!lp && (!!grants.data?.length || !!provider) && (
                <label>
                  {t.source}
                  <select
                    data-testid="action-source"
                    value={String(provider)}
                    onChange={(e) => {
                      setProvider(BigInt(e.target.value));
                      setError('');
                    }}
                  >
                    <option value="0">{t.own}</option>
                    {grants.data?.map((q) => (
                      <option key={String(q.providerId)} value={String(q.providerId)}>
                        {t.funded} · {q.name} #{String(q.providerId)}
                      </option>
                    ))}
                    {!!provider && !grant && (
                      <option value={String(provider)}>#{String(provider)}</option>
                    )}
                  </select>
                </label>
              )}
              <div className="act-inset">
                {grant ? (
                  <>
                    <Fact label={t.grant}>{money(grant.quotaAmount)}</Fact>
                    <Fact label={t.unused}>{money(grant.unusedAmount)}</Fact>
                  </>
                ) : (
                  !provider && <Fact label={t.wallet}>{money(action.balance)}</Fact>
                )}
                {!lp && (
                  <>
                    <Fact label={t.minimum}>{exactAmount(action.minimum)}</Fact>
                    <Fact label={t.maximum}>{exactAmount(action.maximum)}</Fact>
                  </>
                )}
                <Fact label={t.available}>
                  {loadingSource ? '—' : exactAmount(warning ? 0n : limit)}
                </Fact>
              </div>
            </>
          )}
          {(joining || take) && (
            <>
              <label>
                {joining ? t.amount : t.take} · {action.symbol}
                <input
                  data-testid="action-amount"
                  inputMode="decimal"
                  value={input}
                  placeholder="0"
                  onChange={(e) => {
                    setInput(e.target.value);
                    setError('');
                  }}
                />
              </label>
              <div className="act-buttons">
                {[25n, 50n, 75n, 100n].map((p) => (
                  <button
                    key={String(p)}
                    className="act-secondary"
                    onClick={() =>
                      setInput(formatUnits(((take ? ownAmount : limit) * p) / 100n, decimals))
                    }
                  >
                    {p === 100n ? t.useAll : String(p) + '%'}
                  </button>
                ))}
              </div>
              {(warning || invalid) && <p role="alert">{warning || invalid}</p>}
              {amount && !invalid && !warning && (
                <Fact label={t.after}>{exactAmount(take ? total - amount : total + amount)}</Fact>
              )}
            </>
          )}
          {needsFields && <PublicFields action={action} values={values} edit={setValues} t={t} />}
          {mode === 'exit' && (
            <div className="act-inset">
              <Fact label={t.receive}>{exactAmount(ownAmount)}</Fact>
              {!!providerAmount && <Fact label={t.restore}>{exactAmount(providerAmount)}</Fact>}
              <Fact label={t.after}>{exactAmount(0n)}</Fact>
            </div>
          )}
          {needsApproval && !invalid && !warning && (
            <div className="act-inset">
              <strong>{t.approve}</strong>
              <Fact label={t.spender}>
                {lp ? 'LpExecutor' : 'GroupJoin'}{' '}
                <AddressCopy value={action.spender} lang={ctx.lang} />
              </Fact>
              <small>{ctx.longApproval ? t.indefinite : t.exact}</small>
            </div>
          )}
          <button
            className="cta"
            data-testid="action-submit"
            disabled={!valid}
            onClick={() => void confirm()}
          >
            {editing ? t.save : joining ? t.submit : take ? t.confirmWithdraw : t.confirmExit}
          </button>
        </fieldset>
      )}
      {busy && <p role="status">{t[busy]}</p>}
      {!!error && <p role="alert">{showError(error, t)}</p>}
      {mode !== 'info' && !busy && (
        <div className="act-buttons">
          {joining && !total && !lp && (
            <button className="link" onClick={() => open('lookup')}>
              {t.back}
            </button>
          )}
          <button className="link" onClick={() => open('info')}>
            {t.cancel}
          </button>
        </div>
      )}
    </div>
  );
}
