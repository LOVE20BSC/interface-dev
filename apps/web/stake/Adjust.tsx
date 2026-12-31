import { useState } from 'react';
import { useBlockQuery } from '../useBlockQuery';
import { parseAmount, positiveId } from '../../../packages/protocol/action';
import { compactNumber } from '../../../packages/protocol/numbers';
import { shareOf } from '../../../packages/protocol/voting';
import { AddressCopy, Load } from '../ui/Shared';
import { copy } from './copy';
import { boostFactors } from './read';
import { Confirm, Fact, Pair, Period, fmt, stakeNumbers, type FormProps } from './Shared';

function Boost({ ctx, data, member, action }: FormProps) {
  const [amount, setAmount] = useState('');
  const [expanded, setExpanded] = useState(false);
  const factors = useBlockQuery(ctx, {
    queryKey: ['stake-factors', String(ctx.phase)],
    queryFn: () => boostFactors(ctx),
    enabled: expanded,
  });
  const t = copy[ctx.lang];
  const display = stakeNumbers(ctx.lang);
  const { cap, used, balance, maximum, decimals } = data;
  const value = parseAmount(amount, decimals);
  const valid = !!value && value <= maximum;
  const f = factors.data;
  return (
    <section className="card stake-section">
      <Fact label={t.period}>
        {String(member.period)} {t.phases}
      </Fact>
      <Fact label={t.cap} id="cap">
        {display(cap, decimals)}
      </Fact>
      <Fact label={t.used}>{display(used, decimals)}</Fact>
      <Fact label={t.balance}>{display(balance, decimals, ctx.symbol)}</Fact>
      <details onToggle={(e) => setExpanded(e.currentTarget.open)}>
        <summary>{t.factors}</summary>
        {expanded &&
          (f ? (
            <div className="stake-section">
              <Fact label={t.principal}>
                {fmt(f.principal, decimals)} {ctx.symbol}
              </Fact>
              <Fact label={t.minted}>{shareOf(f.supply, f.maxSupply)}</Fact>
              <Fact label={t.currentGov}>{fmt(data.gov)}</Fact>
              <Fact label={t.totalGov}>{fmt(data.totalGov)}</Fact>
              <Fact label={t.govShare}>{shareOf(data.gov, data.totalGov)}</Fact>
              <p>
                {t.principal} × {t.minted} × {String(f.equivalence)} × {String(f.factor)} ×{' '}
                {t.govShare} × {String(f.multiplier)}
              </p>
            </div>
          ) : (
            <Load
              lang={ctx.lang}
              retry={factors.isError ? () => void factors.refetch() : undefined}
            />
          ))}
      </details>
      <label className="stake-field">
        {t.boostAmount} · {ctx.symbol}
        <input
          inputMode="decimal"
          value={amount}
          data-testid="stake-boost-input"
          onChange={(e) => setAmount(e.target.value)}
        />
      </label>
      <button
        className="link"
        disabled={!maximum}
        data-testid="stake-max"
        onClick={() => setAmount(fmt(maximum, decimals))}
      >
        {t.maximum} {compactNumber(maximum, decimals)}
      </button>
      {amount && !valid && <p className="stake-error">{value ? t.overCap : t.invalid}</p>}
      {valid && (
        <Fact label={t.power}>
          {display(data.power, decimals)} → {display(data.power + value, decimals)}
        </Fact>
      )}
      <p>{t.deadline}</p>
      <Confirm
        action={action}
        label={t.boost}
        op={valid ? { type: 'boost', amount: value } : undefined}
      />
    </section>
  );
}

function Extend({ ctx, data, member, action }: FormProps) {
  const t = copy[ctx.lang];
  const display = stakeNumbers(ctx.lang);
  const min = member.period + 1n;
  const [next, setNext] = useState(String(min));
  const period = positiveId(next);
  const valid = !!period && period >= min && period <= data.max;
  const extra = valid ? member.shares * (period - member.period) : 0n;
  return (
    <section className="card stake-section">
      <Fact label={t.liquidityShares}>{display(member.shares)}</Fact>
      <Fact label={t.oldPeriod}>
        {String(member.period)} {t.phases}
      </Fact>
      <Period ctx={ctx} min={min} max={data.max} value={next} set={setNext} />
      {valid && (
        <>
          <Fact label={t.newGov} id="extra">
            {display(extra)}
          </Fact>
          <Fact label={t.currentGov}>
            {display(data.gov)} → {display(data.gov + extra)}
          </Fact>
          <Fact label={t.totalGov}>
            {display(data.totalGov)} → {display(data.totalGov + extra)}
          </Fact>
        </>
      )}
      <Confirm
        action={action}
        label={t.extend}
        op={valid ? { type: 'extend', period } : undefined}
      />
    </section>
  );
}

export function Adjust(
  props: FormProps & { view: 'boost' | 'extend' | 'unlock' | 'withdraw' | 'abandon' },
) {
  const { ctx, data, member, action, view } = props;
  const t = copy[ctx.lang];
  if (view === 'boost') return <Boost {...props} />;
  if (view === 'extend') return <Extend {...props} />;
  const boostFirst = view === 'abandon' && !!member.boost;
  const abandon = boostFirst ? 'abandonBoost' : 'abandonLiquidity';
  return (
    <section className="card stake-section">
      {view === 'abandon' && <h3>{t[abandon]}</h3>}
      {!boostFirst && (
        <>
          <Fact label={t.liquidityShares}>{fmt(member.shares)}</Fact>
          <Fact label={view === 'abandon' ? t.addedFee : t.withdrawable}>
            {fmt(data.memberLp)} LP
          </Fact>
          <Pair ctx={ctx} data={data} amount={member.amount} parentAmount={member.parentAmount} />
        </>
      )}
      {view !== 'abandon' || boostFirst ? (
        <Fact label={t.boostAmount}>
          {fmt(member.boost, data.decimals)} {ctx.symbol}
        </Fact>
      ) : null}
      {view === 'abandon' ? (
        <>
          <Fact label={t.received}>0</Fact>
          <p className="stake-error">{boostFirst ? t.burn : t.toFees}</p>
          <Confirm action={action} label={t[abandon]} op={{ type: abandon }} danger />
        </>
      ) : (
        <>
          <Fact label={t.period}>
            {String(member.period)} {t.phases}
          </Fact>
          <Fact label={t.earliest} id="earliest">
            {String((member.requested || data.phase) + member.period + 1n)}
          </Fact>
          {view === 'unlock' ? (
            <>
              <Fact label={t.governance}>{fmt(data.gov)} → 0</Fact>
              <Fact label={t.power}>{fmt(data.power, data.decimals)} → 0</Fact>
              <p>{t.unlocking}</p>
            </>
          ) : (
            <>
              <h3>{t.payout}</h3>
              {data.memberLp > 0n && (!member.amount || !member.parentAmount) ? (
                <>
                  <p>{t.smallLp}</p>
                  <strong>
                    {fmt(data.memberLp)} LP + {fmt(member.boost, data.decimals)} {ctx.symbol}
                  </strong>
                </>
              ) : (
                <Pair
                  ctx={ctx}
                  data={data}
                  amount={member.amount + member.boost}
                  parentAmount={member.parentAmount}
                />
              )}
              <Fact label={t.destination}>
                <AddressCopy value={member.holder} lang={ctx.lang} />
              </Fact>
              <p>{t.deadline}</p>
            </>
          )}
          <Confirm action={action} label={t[view]} op={{ type: view }} />
        </>
      )}
    </section>
  );
}
