import { useQuery } from '@tanstack/react-query';
import { isAddressEqual, type Address } from 'viem';
import type { Recipient } from '../../../packages/protocol/asset';
import { Amount, Fact } from '../actions/shared';
import type { FeatureProps } from '../feature';
import { AddressCopy, Load } from '../ui/Shared';
import { copy } from './copy';
import { checkTransfer, type Order, type Sent } from './transactions';

export function Payee({ ctx, recipient }: { ctx: FeatureProps; recipient: Recipient }) {
  const { member, address } = recipient;
  return (
    <div data-testid="transfer-recipient">
      <div className="asset-line">
        {member && (
          <strong>
            {member.name} #{String(member.id)}
          </strong>
        )}
        {isAddressEqual(address, ctx.account!) && <small>{copy[ctx.lang].self}</small>}
        <AddressCopy value={address} lang={ctx.lang} />
      </div>
      <p className="asset-account">{address}</p>
    </div>
  );
}

export function Summary({ ctx, order }: { ctx: FeatureProps; order: Order }) {
  const t = copy[ctx.lang];
  const { asset, payments, total, gas } = order;
  return (
    <>
      <div className="asset-line">
        <small>{t.sender}</small>
        <AddressCopy value={ctx.account!} lang={ctx.lang} />
      </div>
      {!asset.native && (
        <div className="asset-line">
          <strong>{asset.symbol}</strong>
          <AddressCopy value={asset.address} lang={ctx.lang} />
        </div>
      )}
      <div className="asset-rows">
        {payments.map((payment) => (
          <div key={payment.line}>
            <div className="asset-line">
              {gas !== undefined && <small>{t.lines(String(payment.line))}</small>}
              <strong>
                <Amount exact asset={asset} value={payment.amount} />
              </strong>
            </div>
            <Payee ctx={ctx} recipient={payment} />
          </div>
        ))}
      </div>
      {gas !== undefined && (
        <>
          <Fact label={t.total(payments.length)}>
            <Amount exact asset={asset} value={total} />
          </Fact>
          <Fact label={t.gas}>{String(gas)}</Fact>
        </>
      )}
    </>
  );
}

export default function TransferReceipt({ ctx, sent }: { ctx: FeatureProps; sent: Sent }) {
  const { order, hash } = sent;
  const { asset } = order;
  const t = copy[ctx.lang];
  const query = useQuery({
    queryKey: [
      'transfer-receipt',
      ctx.client.uid,
      ctx.addresses.BatchTransfer,
      ctx.token,
      ctx.account,
      String(ctx.memberId),
      hash,
    ],
    queryFn: () => checkTransfer(ctx, sent),
    staleTime: Infinity,
  });
  const result = query.data;
  const matches = result?.verified && result.values.every((row) => !row.difference);
  return (
    <section
      className="card act-stack"
      data-testid="transfer-receipt"
      data-hash={hash}
      role={result ? (matches ? 'status' : 'alert') : undefined}
    >
      <div className="asset-line">
        <h2>{t.receipt}</h2>
        <AddressCopy value={hash} lang={ctx.lang} />
      </div>
      <Summary ctx={ctx} order={order} />
      {result ? (
        <>
          <Fact label={t.fee}>
            <Amount exact asset={ctx.client.chain!.nativeCurrency} value={result.fee} />
          </Fact>
          {!result.verified && <p role="alert">{t.receiptMismatch}</p>}
          {result.values.map((row) => (
            <div
              key={row.address}
              className="act-inset"
              data-testid={'transfer-result-' + row.address}
            >
              <BalanceAddress ctx={ctx} address={row.address} />
              <Fact label={t.before}>
                <Amount exact value={row.before} asset={asset} />
              </Fact>
              <Fact label={t.after}>
                <Amount exact value={row.after} asset={asset} />
              </Fact>
              <Fact label={t.net}>
                <Amount exact value={row.delta} asset={asset} />
              </Fact>
              {row.difference === 0n ? (
                <strong className="act-good">{t.matched}</strong>
              ) : (
                <strong role="alert">
                  {t.difference} <Amount exact value={row.difference} asset={asset} />
                </strong>
              )}
            </div>
          ))}
        </>
      ) : (
        <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
      )}
    </section>
  );
}

function BalanceAddress({ ctx, address }: { ctx: FeatureProps; address: Address }) {
  return (
    <div className="asset-line">
      {isAddressEqual(address, ctx.account!) && <small>{copy[ctx.lang].self}</small>}
      <AddressCopy value={address} lang={ctx.lang} />
    </div>
  );
}
