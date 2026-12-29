import { useQuery } from '@tanstack/react-query';
import { ArrowDownUp } from 'lucide-react';
import { useState } from 'react';
import { formatUnits, isAddressEqual, zeroAddress, type Address } from 'viem';
import { parseAmount } from '../../../packages/protocol/action';
import type { Side } from '../../../packages/protocol/dex';
import type { FeatureProps } from '../feature';
import { Slippage } from '../stake/Slippage';
import { AddressCopy, Load, quantity } from '../ui/Shared';
import { dex } from './copy';
import { Trade } from './Review';
import { Exchange, Fact, Field, snapshot } from './Shared';
import { swapQuote, type Market, type Selection } from './read';

export default function Swap(ctx: FeatureProps) {
  const [selection, setSelection] = useState<Selection>({ pools: false });
  return (
    <Exchange ctx={ctx} selection={selection}>
      {(data) => (
        <SwapForm
          ctx={{ ...ctx, blockNumber: data.blockNumber, blockHash: data.blockHash }}
          data={data}
          select={(left, right) => setSelection({ pools: false, left, right })}
        />
      )}
    </Exchange>
  );
}

function SwapForm({
  ctx,
  data,
  select,
}: {
  ctx: FeatureProps;
  data: Market;
  select: (left: Address, right: Address) => void;
}) {
  const { token, other, assets, wrap, pool, lp } = data;
  const { lang } = ctx;
  const t = dex[lang];
  const [fixed, setFixed] = useState<Side>('pay');
  const [input, setInput] = useState('');
  const [bps, setBps] = useState(50n);
  const pay = fixed === 'pay';
  const amount = parseAmount(input, pay ? token.decimals : other.decimals);
  const missing = lp.address === zeroAddress;
  const available = wrap || !!(pool.token && pool.parent);
  const tooMuch = !wrap && !pay && !!amount && amount >= pool.parent;
  const quote = useQuery({
    queryKey: [
      'dex-swap',
      ...snapshot(ctx),
      token.address,
      other.address,
      fixed,
      input,
      String(bps),
    ],
    queryFn: () => swapQuote(ctx, data, fixed, amount!, bps),
    enabled: available && !!amount && !tooMuch,
    retry: false,
  });
  const order = quote.data;
  const left = pay ? input : order ? formatUnits(order.input, token.decimals) : '';
  const right = !pay ? input : order ? formatUnits(order.output, other.decimals) : '';
  const flip = () => select(other.address, token.address);
  function change(side: Side, value: string) {
    setFixed(side);
    setInput(value);
  }
  function error() {
    if (input && !amount) return t.invalid;
    if (tooMuch) return t.empty;
    if (order && (!order.input || !order.output)) return t.small;
  }
  const paired = isAddressEqual(token.address, ctx.token)
    ? other
    : isAddressEqual(other.address, ctx.token)
      ? token
      : undefined;
  return (
    <>
      {!wrap && (
        <div className="lang-switch">
          <button aria-pressed={pay} onClick={() => change('pay', left)}>
            {t.fixedPay}
          </button>
          <button aria-pressed={!pay} onClick={() => change('receive', right)}>
            {t.fixedReceive}
          </button>
        </div>
      )}
      <section className="card dex-form">
        <div className="dex-sides">
          <Field
            ctx={ctx}
            id="pay"
            label={t.pay}
            value={left}
            asset={token}
            items={assets}
            percent
            select={(address) =>
              isAddressEqual(address, other.address) ? flip() : select(address, other.address)
            }
            edit={(value) => change('pay', value)}
          />
          <button className="dex-flip" data-testid="dex-flip" aria-label={t.flip} onClick={flip}>
            <ArrowDownUp size={18} />
          </button>
          <Field
            ctx={ctx}
            id="receive"
            label={t.receive}
            value={right}
            asset={other}
            items={assets}
            select={(address) =>
              isAddressEqual(address, token.address) ? flip() : select(token.address, address)
            }
            edit={(value) => change('receive', value)}
          />
        </div>
        {available ? (
          <>
            {wrap ? (
              <Fact label={token.native ? t.wrap : t.unwrap}>
                1 {token.symbol} = 1 {other.symbol}
              </Fact>
            ) : (
              <>
                <div className="dex-row">
                  <span>{t.rate}</span>
                  <Slippage lang={lang} bps={bps} apply={setBps} />
                </div>
                <strong>
                  1 {token.symbol} ≈{' '}
                  {quantity(
                    (pool.parent * 10n ** BigInt(token.decimals)) / pool.token,
                    other.decimals,
                    lang,
                    10,
                  )}{' '}
                  {other.symbol}
                </strong>
              </>
            )}
            {quote.isError && <Load lang={lang} retry={() => void quote.refetch()} />}
            <Trade
              ctx={ctx}
              data={data}
              order={order}
              error={error()}
              bps={bps}
              clear={() => setInput('')}
            />
          </>
        ) : (
          <p role="status">
            {token.symbol} / {other.symbol} · {missing ? t.noPair : t.empty}
          </p>
        )}
      </section>
      {!wrap && (
        <div className="dex-row">
          {paired ? (
            <a className="link" href={'#/pools?token=' + paired.address}>
              {t.pool}
            </a>
          ) : (
            <span>{t.direct}</span>
          )}
          {!missing && <AddressCopy lang={lang} value={lp.address} />}
        </div>
      )}
    </>
  );
}
