import { useState } from 'react';
import { useBlockQuery } from '../useBlockQuery';
import { parseAmount, positiveId } from '../../../packages/protocol/action';
import { minimumShares, optionalAmount } from '../../../packages/protocol/stake';
import type { Lang } from '../copy';
import { NumberValue } from '../ui/NumberValue';
import { Load } from '../ui/Shared';
import { copy } from './copy';
import { quote, type Deposit, type Route } from './read';
import { Confirm, Fact, Pair, Period, fmt, stakeNumbers, type FormProps } from './Shared';
import { Slippage } from './Slippage';

function Amount({
  symbol,
  decimals,
  balance,
  lang,
  value,
  set,
  id,
}: {
  symbol: string;
  decimals: number;
  balance: bigint;
  lang: Lang;
  value: string;
  set: (value: string) => void;
  id: string;
}) {
  return (
    <div className="stake-section">
      <label className="stake-field">
        <b>{symbol}</b>
        <input
          inputMode="decimal"
          value={value}
          placeholder="0"
          data-testid={'stake-' + id}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <small>
        {copy[lang].balance}{' '}
        <NumberValue value={balance} decimals={decimals} symbol={symbol} lang={lang} />
      </small>
      <div className="stake-percent">
        {[25, 50, 75, 100].map((n) => (
          <button
            key={n}
            disabled={!balance}
            onClick={() => set(fmt((balance * BigInt(n)) / 100n, decimals))}
          >
            {n}%
          </button>
        ))}
      </div>
    </div>
  );
}

function Preview({
  ctx,
  data,
  action,
  deposit,
  bps,
}: FormProps & { deposit: Deposit; bps: bigint }) {
  const t = copy[ctx.lang];
  const { amount, parentAmount, period, route } = deposit;
  const query = useBlockQuery(ctx, {
    queryKey: [
      'stake-quote',
      String(ctx.phase),
      route,
      String(amount),
      String(parentAmount),
      String(period),
    ],
    queryFn: () => quote(ctx, data, deposit),
    staleTime: Infinity,
    gcTime: 15000,
    retry: false,
  });
  const preview = query.data;
  if (!preview)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  if (!preview.shares) return <p className="stake-error">{t.tooSmall}</p>;
  const swap = 'swap' in preview ? preview.swap : undefined;
  const display = stakeNumbers(ctx.lang);
  const token = (n: bigint) => display(n, data.decimals, ctx.symbol);
  const parent = (n: bigint) => display(n, data.parentDecimals, data.parentSymbol);
  const direct = route === 'direct';
  const minimum = direct ? 0n : minimumShares(preview.shares, bps);
  return (
    <>
      {!direct && (
        <Fact label={t.swap} id="swap">
          {swap ? (
            <>
              {swap.tokenIn ? token(swap.input) : parent(swap.input)} →{' '}
              {swap.tokenIn ? parent(swap.output) : token(swap.output)}
            </>
          ) : (
            t.noSwap
          )}
        </Fact>
      )}
      <h3>{t.usable}</h3>
      <Pair
        ctx={ctx}
        data={data}
        amount={preview.amount}
        parentAmount={preview.parentAmount}
        format={display}
      />
      <Fact label={t.added} id="estimate">
        {display(preview.shares)}
      </Fact>
      <Fact label={t.newGov} id="extra">
        {display(preview.gov)}
      </Fact>
      {!direct && (
        <Fact label={t.minimum} id="minimum">
          {display(minimum)}
        </Fact>
      )}
      <p>{t.deadline}</p>
      <Confirm
        action={action}
        label={t.liquidity}
        op={{ type: 'liquidity', ...deposit, minimum, expected: preview.shares }}
      />
    </>
  );
}

export function Liquidity(props: FormProps) {
  const { ctx, data, member } = props;
  const t = copy[ctx.lang];
  const [route, setRoute] = useState<Route>(
    data.nativeSymbol ? 'native' : data.hub ? 'hub' : 'direct',
  );
  const [smart, setSmart] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [parentInput, setParentInput] = useState('');
  const [lastToken, setLastToken] = useState(true);
  const [periodInput, setPeriodInput] = useState(String(data.min));
  const [bps, setBps] = useState(50n);
  const { pool, decimals, parentDecimals } = data;
  if (!pool) return <div className="notice">{t.missing}</div>;
  const direct = route === 'direct';
  const native = route === 'native';
  const initial = !pool.token || !pool.parent;
  const linked = !initial && (!smart || direct);
  const symbol = native ? data.nativeSymbol! : data.parentSymbol;
  const balance = native ? data.nativeBalance : data.parentBalance;
  const period = member.period || positiveId(periodInput);
  let tokenValue = tokenInput,
    parentValue = parentInput;
  if (linked) {
    const typed = parseAmount(
      lastToken ? tokenInput : parentInput,
      lastToken ? decimals : parentDecimals,
    );
    if (lastToken)
      parentValue = typed ? fmt((typed * pool.parent) / pool.token, parentDecimals) : '';
    else tokenValue = typed ? fmt((typed * pool.token) / pool.parent, decimals) : '';
  }
  const amount = optionalAmount(tokenValue, decimals);
  const parentAmount = optionalAmount(parentValue, parentDecimals);
  const filled = !!(tokenValue || parentValue);
  function validate() {
    if (amount === undefined || parentAmount === undefined || (!amount && !parentAmount))
      return t.invalid;
    if (initial && (!amount || !parentAmount)) return t.initial;
    if (native && !parentAmount) return t.nativeRequired;
    if (linked && (!amount || !parentAmount)) return t.tooSmall;
    if (amount > data.balance || parentAmount > balance) return t.insufficient;
    if (native && parentAmount === balance) return t.keepGas;
  }
  const error = filled && validate();
  return (
    <>
      <section className="card stake-section">
        <label className="stake-field">
          {t.route}
          <select
            data-testid="stake-route"
            value={route}
            onChange={(e) => {
              const next = e.target.value as Route;
              setRoute(next);
              if (next === 'direct') setSmart(false);
            }}
          >
            {data.nativeSymbol && <option value="native">{data.nativeSymbol} · Hub</option>}
            {data.hub && <option value="hub">{data.parentSymbol} · Hub</option>}
            <option value="direct">
              {data.parentSymbol} · {t.direct}
            </option>
          </select>
        </label>
        {!direct && (
          <div className="stake-row">
            <label className="stake-row">
              {t.smart}
              <input
                type="checkbox"
                checked={smart}
                data-testid="stake-smart"
                onChange={(e) => {
                  setTokenInput(tokenValue);
                  setParentInput(parentValue);
                  setSmart(e.target.checked);
                }}
              />
            </label>
            <Slippage lang={ctx.lang} bps={bps} apply={setBps} />
          </div>
        )}
        <p>{initial ? t.initial : direct ? t.plain : smart ? t.independent : t.linked}</p>
        <Amount
          id="token"
          symbol={ctx.symbol}
          lang={ctx.lang}
          decimals={decimals}
          balance={data.balance}
          value={tokenValue}
          set={(value) => {
            setLastToken(true);
            setTokenInput(value);
          }}
        />
        <hr />
        <Amount
          id="parent"
          symbol={symbol}
          lang={ctx.lang}
          decimals={parentDecimals}
          balance={balance}
          value={parentValue}
          set={(value) => {
            setLastToken(false);
            setParentInput(value);
          }}
        />
        {!native && data.nativeSymbol && (
          <a className="link" href="#/swap">
            {t.wrap}
          </a>
        )}
        {error && (
          <p className="stake-error" role="alert">
            {error}
          </p>
        )}
      </section>
      <section className="card stake-section">
        {member.period ? (
          <>
            <Fact label={t.period}>
              {String(member.period)} {t.phases}
            </Fact>
            <p>
              {t.samePeriod}{' '}
              {member.period < data.max && (
                <a className="link" href="#/stake?view=extend">
                  {t.extend}
                </a>
              )}
            </p>
          </>
        ) : (
          <Period
            ctx={ctx}
            value={periodInput}
            min={data.min}
            max={data.max}
            set={setPeriodInput}
          />
        )}
        {filled &&
          !error &&
          amount !== undefined &&
          parentAmount !== undefined &&
          period !== undefined &&
          period >= data.min &&
          period <= data.max && (
            <Preview {...props} deposit={{ route, amount, parentAmount, period }} bps={bps} />
          )}
      </section>
    </>
  );
}
