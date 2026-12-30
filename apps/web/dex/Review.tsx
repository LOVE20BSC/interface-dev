import { useState } from 'react';
import { formatUnits, isAddressEqual, type Hex } from 'viem';
import type { Order } from '../../../packages/protocol/dex';
import type { WalletAsset } from '../assets/read';
import { copy, type Lang } from '../copy';
import type { FeatureProps } from '../feature';
import { NumberValue } from '../ui/NumberValue';
import { AddressCopy, Sheet } from '../ui/Shared';
import { dex } from './copy';
import { amountText, Fact, underlying } from './Shared';
import type { Market } from './read';
import { destination, payments, result, submit, type Result, type Review } from './transactions';

function action({ order, data }: Review, lang: Lang) {
  const t = dex[lang];
  if (data.wrap) return data.token.native ? t.wrap : t.unwrap;
  return t[order.kind];
}

function Quote({ review, lang, full = false }: { review: Review; lang: Lang; full?: boolean }) {
  const t = dex[lang];
  const { data, order } = review;
  const { token, other, lp } = data;
  const amount = (value: bigint, asset: WalletAsset) =>
    full ? (
      amountText(value, asset)
    ) : (
      <NumberValue value={value} decimals={asset.decimals} symbol={asset.symbol} lang={lang} />
    );
  const amounts = (a: bigint, b: bigint) => (
    <>
      {amount(a, token)}
      <br />
      {amount(b, other)}
    </>
  );
  if (order.kind === 'swap')
    return (
      <>
        {full && (
          <>
            <Fact label={t.pay}>{amountText(order.input, token)}</Fact>
            <Fact label={t.receive}>{amountText(order.output, other)}</Fact>
          </>
        )}
        {!data.wrap &&
          (order.fixed === 'pay' ? (
            <Fact label={t.minOutput} id="limit">
              {amount(order.minOutput, other)}
            </Fact>
          ) : (
            <Fact label={t.maxInput} id="limit">
              {amount(order.maxInput, token)}
            </Fact>
          ))}
      </>
    );
  if (order.kind === 'remove')
    return (
      <>
        {full && <Fact label={t.withdraw}>{amountText(order.lp, lp)}</Fact>}
        <Fact label={t.receive} id="receive-amounts">
          {amounts(order.amount, order.otherAmount)}
        </Fact>
        <Fact label={t.minReceive} id="limit">
          {amounts(order.minimum, order.otherMinimum)}
        </Fact>
      </>
    );
  const fromToken = order.swap && isAddressEqual(order.swap.input, token.address);
  const paired = underlying(data);
  return (
    <>
      {full && <Fact label={t.deposit}>{amounts(order.amount, order.otherAmount)}</Fact>}
      {order.smart && (
        <>
          <Fact label={t.autoSwap} id="auto-swap">
            {order.swap ? (
              <>
                {amount(order.swap.amount, fromToken ? token : paired)} →{' '}
                {amount(order.swap.output, fromToken ? paired : token)}
              </>
            ) : (
              t.noSwap
            )}
          </Fact>
          <Fact label={t.used} id="balanced">
            {amount(order.used, token)}
            <br />
            {amount(order.otherUsed, paired)}
          </Fact>
        </>
      )}
      <Fact label={t.minted} id="minted">
        {amount(order.lp, lp)}
      </Fact>
      {order.smart ? (
        <Fact label={t.minLp} id="limit">
          {amount(order.minLp, lp)}
        </Fact>
      ) : (
        <Fact label={t.minDeposit} id="limit">
          {amounts(order.minimum, order.otherMinimum)}
        </Fact>
      )}
    </>
  );
}

function Receipt({ receipt, lang }: { receipt: Result; lang: Lang }) {
  const t = dex[lang];
  const { hash, left, right, lp, after } = receipt;
  const delta = (amount: bigint, asset: WalletAsset) => (
    <strong>
      {amount > 0n ? '+' : ''}
      {amountText(amount, asset)}
    </strong>
  );
  return (
    <div className="dex-receipt" data-testid="dex-receipt" role="status" data-hash={hash}>
      <div className="dex-row">
        <a href="#/history">{t.verified}</a>
        <AddressCopy value={hash} lang={lang} />
      </div>
      {left !== 0n && delta(left, after.token)}
      {right !== 0n && delta(right, after.other)}
      {lp !== 0n && delta(lp, after.lp)}
      {(after.token.native || after.other.native) && <small>{t.gasExcluded}</small>}
    </div>
  );
}

export function Trade({
  ctx,
  data,
  order,
  bps,
  error,
  clear,
}: {
  ctx: FeatureProps;
  data: Market;
  order?: Order;
  bps: bigint;
  error?: string;
  clear: () => void;
}) {
  const { lang, account } = ctx;
  const t = dex[lang];
  const [review, setReview] = useState<Review>();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState('');
  const [receipt, setReceipt] = useState<Result>();
  const [approvals, setApprovals] = useState<{ hash: Hex; symbol: string }[]>([]);
  const draft = order ? { data, order, bps } : undefined;
  const debits = draft ? payments(draft) : [];
  if (account && debits.some(({ asset, amount }) => amount > asset.balance)) error = t.insufficient;
  if (account && debits.some(({ asset, amount }) => asset.native && amount === asset.balance))
    error = t.gas;
  const label = draft ? action(draft, lang) : t.review;
  const authorizations =
    review && !review.data.wrap ? payments(review).filter(({ asset }) => !asset.native) : [];
  async function sign() {
    if (!review || pending) return;
    setPending(true);
    let sent = false;
    try {
      const { hash, before } = await submit(ctx, review, (hash, symbol) =>
        setApprovals((current) => [...current, { hash, symbol }]),
      );
      sent = true;
      setReceipt(await result(ctx, review, hash, before));
      clear();
    } catch (err) {
      const reason = err instanceof Error ? err.message : '';
      const messages: Record<string, string> = {
        changed: t.changed,
        paused: t.paused,
        insufficient: t.insufficient,
        pending: t.pending,
        cancelled: t.cancelled,
      };
      setFailure(sent ? t.unverified : (messages[reason] ?? t.failed));
    } finally {
      await ctx.refresh().catch(() => undefined);
      setPending(false);
      setReview(undefined);
    }
  }
  const approvalsView = approvals.map(({ hash, symbol }) => (
    <div className="dex-row" key={hash}>
      <span>
        {symbol} · {t.approved}
      </span>
      <AddressCopy lang={lang} value={hash} />
    </div>
  ));
  return (
    <>
      {draft && <Quote review={draft} lang={lang} />}
      {error && (
        <p className="dex-error" role="alert">
          {error}
        </p>
      )}
      <button
        className="cta"
        data-testid="dex-review"
        disabled={pending || (!!account && (!draft || !!error))}
        onClick={() => {
          if (!account) return ctx.pick();
          setFailure('');
          setReceipt(undefined);
          setApprovals([]);
          setReview(draft);
        }}
      >
        {!account ? copy[lang].connect : pending ? t.waiting : label}
      </button>
      {!review && approvalsView}
      {failure && (
        <p role="alert" className="dex-error">
          {failure}{' '}
          <a className="link" href="#/history">
            {copy[lang].history}
          </a>
        </p>
      )}
      {receipt && <Receipt receipt={receipt} lang={lang} />}
      {review && account && (
        <Sheet
          title={t.review + ' · ' + action(review, lang)}
          lang={lang}
          close={() => {
            if (!pending) setReview(undefined);
          }}
        >
          <div className="dex dex-sign">
            <Quote review={review} lang={lang} full />
            {[review.data.token, review.data.other]
              .filter((asset) => !asset.native)
              .map((asset) => (
                <Fact key={asset.address} label={asset.symbol}>
                  <AddressCopy lang={lang} value={asset.address} />
                </Fact>
              ))}
            {!review.data.wrap && (
              <>
                <Fact label={t.slippage}>{formatUnits(review.bps, 2)}%</Fact>
                <Fact label={t.deadline}>{t.duration}</Fact>
              </>
            )}
            {authorizations.length > 0 && (
              <Fact label={ctx.longApproval ? t.unlimited : t.approve}>
                {authorizations.map(({ amount, asset }) => (
                  <div key={asset.address}>
                    {ctx.longApproval ? asset.symbol : amountText(amount, asset)}
                  </div>
                ))}
              </Fact>
            )}
            <Fact label={t.contract}>
              {destination(review)}
              <br />
              <AddressCopy lang={lang} value={ctx.addresses[destination(review)]} />
            </Fact>
            <Fact label={t.recipient}>
              <AddressCopy lang={lang} value={account} />
            </Fact>
            {approvalsView}
            <button
              className="cta"
              data-testid="dex-confirm"
              disabled={pending}
              onClick={() => void sign()}
            >
              {pending ? t.waiting : t.confirm}
            </button>
            {!pending && (
              <button
                className="cta clear"
                data-testid="dex-cancel"
                onClick={() => setReview(undefined)}
              >
                {t.cancel}
              </button>
            )}
          </div>
        </Sheet>
      )}
    </>
  );
}
