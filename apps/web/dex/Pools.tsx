import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { formatUnits, isAddressEqual, zeroAddress, type Address } from 'viem';
import { parseAmount } from '../../../packages/protocol/action';
import { poolPrice, removeOrder } from '../../../packages/protocol/dex';
import { lpAmounts, optionalAmount } from '../../../packages/protocol/stake';
import { shareOf } from '../../../packages/protocol/voting';
import type { WalletAsset } from '../assets/read';
import { copy } from '../copy';
import type { FeatureProps } from '../feature';
import { Slippage } from '../stake/Slippage';
import { NumberValue } from '../ui/NumberValue';
import { AddressCopy, Load } from '../ui/Shared';
import { dex } from './copy';
import { Trade } from './Review';
import { Choice, Exchange, Fact, Field, snapshot, underlying } from './Shared';
import { average, depositQuote, type Market } from './read';

export default function Pools(ctx: FeatureProps) {
  const [right, select] = useState<Address>();
  const [remove, setRemove] = useState(false);
  const t = dex[ctx.lang];
  return (
    <Exchange ctx={ctx} selection={{ pools: true, right }}>
      {(data) => {
        const current = { ...ctx, blockNumber: data.blockNumber, blockHash: data.blockHash };
        const { token, other, assets, lp } = data;
        const options = assets.filter((asset) => !isAddressEqual(asset.address, token.address));
        const available = !!(data.pool.token && data.pool.parent);
        return (
          <>
            <div className="dex-row dex-pair">
              <h2>{token.symbol} /</h2>
              <Choice
                id="paired"
                label={t.pairAsset}
                items={options}
                value={other}
                select={select}
              />
            </div>
            {available ? (
              <Position ctx={current} data={data} />
            ) : (
              <p className="subtext">
                {token.symbol} / {other.symbol} · {lp.address === zeroAddress ? t.noPair : t.empty}
              </p>
            )}
            <div className="lang-switch">
              <button
                data-testid="dex-add"
                aria-pressed={!remove || !available}
                onClick={() => setRemove(false)}
              >
                {t.add}
              </button>
              <button
                data-testid="dex-remove"
                aria-pressed={remove && available}
                disabled={!available}
                onClick={() => setRemove(true)}
              >
                {t.remove}
              </button>
            </div>
            {remove && available ? (
              <Remove ctx={current} data={data} />
            ) : (
              <Add ctx={current} data={data} />
            )}
          </>
        );
      }}
    </Exchange>
  );
}

type Props = { ctx: FeatureProps; data: Market };

function Position({ ctx, data }: Props) {
  const { token, pool, lp } = data;
  const other = underlying(data);
  const { lang, account } = ctx;
  const t = dex[lang];
  const { amount, parentAmount } = lpAmounts(pool, lp.balance);
  const mean = useQuery({
    queryKey: ['dex-mean', ...snapshot(ctx), lp.address],
    queryFn: () => average(ctx, data),
    retry: false,
  });
  const holding = (value: bigint, asset: WalletAsset) => (
    <NumberValue value={value} decimals={asset.decimals} symbol={asset.symbol} lang={lang} />
  );
  return (
    <section className="card dex-position">
      <div className="dex-row">
        <h3>
          {token.symbol} / {other.symbol}
        </h3>
        <AddressCopy value={lp.address} lang={lang} />
      </div>
      <Fact label={t.reserves} id="reserves">
        {holding(pool.token, token)}
        <br />
        {holding(pool.parent, other)}
      </Fact>
      <Fact label={t.rate} id="prices">
        1 {token.symbol} ≈ {poolPrice(pool.token, pool.parent, token.decimals, other.decimals)}{' '}
        {other.symbol}
        <br />1 {other.symbol} ≈{' '}
        {poolPrice(pool.parent, pool.token, other.decimals, token.decimals)} {token.symbol}
      </Fact>
      <Fact label={t.average} id="average">
        {mean.isError ? (
          <button className="link" onClick={() => void mean.refetch()}>
            {copy[lang].readError} · {copy[lang].retry}
          </button>
        ) : mean.isPending ? (
          copy[lang].lookup
        ) : mean.data === null ? (
          t.noObservation
        ) : (
          mean.data + ' ' + other.symbol
        )}
      </Fact>
      {account && (
        <div className="dex-holding">
          <div className="dex-row">
            <h3>{t.position}</h3>
            <span>
              {t.percentage} {shareOf(lp.balance, pool.supply)}
            </span>
          </div>
          <Fact label={t.available} id="position">
            {holding(lp.balance, lp)}
          </Fact>
          <Fact label={t.underlying} id="underlying">
            {holding(amount, token)}
            <br />
            {holding(parentAmount, other)}
          </Fact>
        </div>
      )}
    </section>
  );
}

function Add({ ctx, data }: Props) {
  const { pool, token, other } = data;
  const { lang } = ctx;
  const t = dex[lang];
  const [smart, setSmart] = useState(false);
  const [bps, setBps] = useState(50n);
  const [left, setLeft] = useState('');
  const [right, setRight] = useState('');
  const [first, setFirst] = useState(true);
  const initial = !pool.token || !pool.parent;
  const linked = !initial && !smart;
  const a = optionalAmount(left, token.decimals);
  const b = optionalAmount(right, other.decimals);
  const amount = linked && !first ? ((b ?? 0n) * pool.token) / pool.parent : a;
  const otherAmount = linked && first ? ((a ?? 0n) * pool.parent) / pool.token : b;
  const hasAmount = !!(amount || otherAmount);
  function error() {
    if (amount === undefined || otherAmount === undefined) return t.invalid;
    if (!hasAmount) return;
    if (initial && (!amount || !otherAmount)) return t.first;
    if (smart && other.native && !otherAmount)
      return t.nativeRequired(other.symbol, underlying(data).symbol);
    if (!smart && (!amount || !otherAmount)) return t.small;
    if (initial && amount * otherAmount < 1001n ** 2n) return t.small;
  }
  const message = error();
  const quote = useQuery({
    queryKey: [
      'dex-add',
      ...snapshot(ctx),
      other.address,
      smart,
      String(amount),
      String(otherAmount),
      String(bps),
    ],
    queryFn: () => depositQuote(ctx, data, smart, amount!, otherAmount!, bps),
    enabled: hasAmount && !message,
    retry: false,
  });
  const order = quote.data;
  function clear() {
    setLeft('');
    setRight('');
    setFirst(true);
  }
  return (
    <section className="card dex-form">
      <div className="dex-row">
        <label className="dex-smart">
          <input
            type="checkbox"
            role="switch"
            data-testid="dex-smart"
            checked={smart}
            onChange={(e) => {
              clear();
              setSmart(e.target.checked);
            }}
          />
          {t.smart}
        </label>
        <Slippage lang={lang} bps={bps} apply={setBps} />
      </div>
      <small>{initial ? t.first : smart ? t.smartNote : t.linked}</small>
      <Field
        ctx={ctx}
        id="left"
        label={t.deposit}
        asset={token}
        percent
        value={linked && !first ? (amount ? formatUnits(amount, token.decimals) : '') : left}
        edit={(value) => {
          setFirst(true);
          setLeft(value);
        }}
      />
      <Field
        ctx={ctx}
        id="right"
        label={t.deposit}
        asset={other}
        percent
        value={
          linked && first ? (otherAmount ? formatUnits(otherAmount, other.decimals) : '') : right
        }
        edit={(value) => {
          setFirst(false);
          setRight(value);
        }}
      />
      {quote.isError && <Load lang={lang} retry={() => void quote.refetch()} />}
      <Trade
        ctx={ctx}
        data={data}
        order={order}
        bps={bps}
        error={order && !order.lp ? t.small : message}
        clear={clear}
      />
    </section>
  );
}

function Remove({ ctx, data }: Props) {
  const { lang } = ctx;
  const t = dex[lang];
  const [bps, setBps] = useState(50n);
  const [input, setInput] = useState('');
  const [receive, setReceive] = useState(data.other.address);
  const paired = underlying(data);
  const options = data.assets.filter(
    (asset) => asset.native || isAddressEqual(asset.address, paired.address),
  );
  const other = options.find((asset) => isAddressEqual(asset.address, receive))!;
  const lp = parseAmount(input, data.lp.decimals);
  const order = lp ? removeOrder(data.effective, lp, bps) : undefined;
  const error =
    input && !lp ? t.invalid : order && (!order.amount || !order.otherAmount) ? t.small : undefined;
  return (
    <section className="card dex-form">
      <div className="dex-row">
        <h3>{t.remove}</h3>
        <Slippage lang={lang} bps={bps} apply={setBps} />
      </div>
      <Field
        ctx={ctx}
        id="lp"
        label={t.withdraw}
        asset={data.lp}
        value={input}
        edit={setInput}
        percent
      />
      {isAddressEqual(paired.address, ctx.addresses.WETH9) && (
        <div className="dex-row">
          <span>{t.receiveAs}</span>
          <Choice
            id="payout"
            label={t.receiveAs}
            items={options}
            value={other}
            select={setReceive}
          />
        </div>
      )}
      <Trade
        ctx={ctx}
        data={{ ...data, other }}
        order={order}
        bps={bps}
        error={error}
        clear={() => setInput('')}
      />
    </section>
  );
}
