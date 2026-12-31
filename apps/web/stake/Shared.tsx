import { useRef, useState, type ReactNode } from 'react';
import { formatUnits, type Hex } from 'viem';
import { positiveId } from '../../../packages/protocol/action';
import type { FeatureProps } from '../feature';
import { useApprovalReview } from '../ui/ApprovalPreview';
import { NumberValue } from '../ui/NumberValue';
import { AddressCopy } from '../ui/Shared';
import { copy } from './copy';
import type { Dashboard, MemberStake } from './read';
import { confirmed, submit, stakeFailure, stakePayments, type Operation } from './transactions';

export interface Context {
  ctx: FeatureProps;
  data: Dashboard;
}
export interface FormProps extends Context {
  member: MemberStake;
  action: ReturnType<typeof useStakeSend>;
}
export const fmt = (value: bigint, decimals = 18) => formatUnits(value, decimals);
export function stakeNumbers(lang: FeatureProps['lang']) {
  return (value: bigint, decimals = 18, symbol?: string) => (
    <NumberValue value={value} decimals={decimals} symbol={symbol} lang={lang} />
  );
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
    <div className="stake-fact">
      <span>{label}</span>
      <strong data-testid={id ? 'stake-' + id : undefined}>{children}</strong>
    </div>
  );
}
export function Pair({
  ctx,
  data,
  amount,
  parentAmount,
  id,
  format = fmt,
}: {
  amount: bigint;
  parentAmount: bigint;
  id?: string;
  format?: (value: bigint, decimals: number) => ReactNode;
} & Context) {
  return (
    <div className="stake-pair" data-testid={id ? 'stake-' + id : undefined}>
      <span>
        {format(amount, data.decimals)} <small>{ctx.symbol}</small>
      </span>
      <span>
        {format(parentAmount, data.parentDecimals)} <small>{data.parentSymbol}</small>
      </span>
    </div>
  );
}
export function Period({
  ctx,
  min,
  max,
  value,
  set,
}: {
  ctx: FeatureProps;
  min: bigint;
  max: bigint;
  value: string;
  set: (value: string) => void;
}) {
  const t = copy[ctx.lang];
  const n = positiveId(value);
  return (
    <label className="stake-field">
      {t.newPeriod} · {String(min)}–{String(max)} {t.phases}
      <input
        data-testid="stake-period"
        inputMode="numeric"
        value={value}
        onChange={(e) => set(e.target.value)}
      />
      {(!n || n < min || n > max) && <small className="stake-error">{t.periodError}</small>}
    </label>
  );
}
export function useStakeSend(ctx: FeatureProps, data: Dashboard) {
  const t = copy[ctx.lang];
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<keyof typeof t>();
  const [approvals, setApprovals] = useState<{ symbol: string; hash: Hex }[]>([]);
  const [result, setResult] = useState<{ hash: Hex; event?: ReturnType<typeof confirmed> }>();
  async function send(op: Operation, allowances: bigint[]) {
    if (lock.current || result) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    let hash: Hex | undefined;
    try {
      hash = await submit(ctx, data, op, allowances, (hash, symbol) =>
        setApprovals((list) => [...list, { symbol, hash }]),
      );
      const receipt = await ctx.client.getTransactionReceipt({ hash });
      const event = confirmed(ctx, op, receipt.logs);
      setResult({ hash, event });
    } catch (err) {
      if (hash) {
        setResult({ hash });
        setError('unverified');
      } else setError(stakeFailure(err));
    } finally {
      await ctx.refresh().catch(() => setError(hash ? 'unverified' : 'changed'));
      setBusy(false);
      lock.current = false;
      if (hash) window.scrollTo(0, 0);
    }
  }
  const event = result?.event;
  const values = event?.values;
  const feedback = (
    <>
      {approvals.map((item) => (
        <div key={item.hash} className="stake-row">
          <small>
            {item.symbol} · {t.approved}
          </small>
          <AddressCopy lang={ctx.lang} value={item.hash} />
        </div>
      ))}
      {busy && <p role="status">{t.pending}</p>}
      {error && (
        <p role="alert" className="stake-error">
          {t[error]}
          {error === 'awaiting' && (
            <a className="link" href="#/history">
              {' '}
              {t.receipt}
            </a>
          )}
          {(error === 'expired' || error === 'unverified') && (
            <button
              type="button"
              className="link"
              onClick={() => void ctx.refresh().catch(() => setError('changed'))}
            >
              {t.refresh}
            </button>
          )}
        </p>
      )}
      {result && (
        <section className="card stake-section" role="status" data-testid="stake-result">
          {event && values && (
            <>
              <h2 className="stake-success">
                {t[event.type]} · {t.success}
              </h2>
              <Fact label={t.phase}>{String(values.round)}</Fact>
              {event.type === 'liquidity' && (
                <>
                  <Fact label={t.actualShares}>{fmt(values.liquiditySharesAdded)}</Fact>
                  <Pair
                    ctx={ctx}
                    data={data}
                    amount={values.tokenAmount}
                    parentAmount={values.parentTokenAmount}
                  />
                </>
              )}
              {values.govPowerAdded > 0n && (
                <Fact label={t.actualGov}>{fmt(values.govPowerAdded)}</Fact>
              )}
              {event.type === 'boost' && (
                <Fact label={t.boostAmount}>
                  {fmt(values.boostAmount, data.decimals)} {ctx.symbol}
                </Fact>
              )}
              {event.type === 'unlock' && (
                <Fact label={t.earliest}>
                  {String(values.round + values.promisedWaitingPhases + 1n)}
                </Fact>
              )}
              {event.type === 'merge' && (
                <>
                  <Fact label={t.receiver}>#{String(values.targetMemberId)}</Fact>
                  <Fact label={t.governance}>{fmt(values.targetGovPower)}</Fact>
                </>
              )}
              {event.type === 'withdraw' && (
                <>
                  <h3>{t.actual}</h3>
                  <Pair
                    ctx={ctx}
                    data={data}
                    amount={values.tokenAmountForLiquidity + values.boostShares}
                    parentAmount={values.parentTokenAmountForLiquidity}
                  />
                  {values.withdrawableLpToMember > 0n && (
                    <b>{fmt(values.withdrawableLpToMember)} LP</b>
                  )}
                </>
              )}
              {event.type === 'abandonBoost' && (
                <Fact label={t.burned}>
                  {fmt(values.boostSharesBurned, data.decimals)} {ctx.symbol}
                </Fact>
              )}
              {event.type === 'abandonLiquidity' && (
                <Fact label={t.addedFee}>{fmt(values.lpToFeeLp)} LP</Fact>
              )}
            </>
          )}
          <div className="stake-row">
            <AddressCopy lang={ctx.lang} value={result.hash} />
            <a className="link" href="#/history">
              {t.receipt}
            </a>
          </div>
        </section>
      )}
    </>
  );
  return { ctx, data, send, busy, feedback, done: !!result, next: () => setResult(undefined) };
}

export function Confirm({
  action,
  op,
  label,
  danger,
}: {
  action: FormProps['action'];
  op?: Operation;
  label: string;
  danger?: boolean;
}) {
  const { ctx, data } = action;
  const { allowances, preview } = useApprovalReview(ctx, stakePayments(ctx, data, op));
  return (
    <>
      {preview}
      <button
        className={'cta' + (danger ? ' stake-danger' : '')}
        data-testid="stake-confirm"
        disabled={action.busy || !op || !allowances}
        onClick={() => op && allowances && void action.send(op, allowances)}
      >
        {label}
      </button>
    </>
  );
}
