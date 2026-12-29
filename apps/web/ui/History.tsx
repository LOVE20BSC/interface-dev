import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { decodeFunctionData, decodeEventLog, formatEther, isAddressEqual, type Hex } from 'viem';
import { chain } from '../../../packages/chain/deployment';
import { localTransactions } from '../receipts';
import type { FeatureProps } from '../feature';
import { copy } from '../copy';
import { AddressCopy, Load } from './Shared';
import './history.css';

import receiptAbis from 'virtual:receipt-abis';
function getAbi(name: string) {
  return receiptAbis[name]?.();
}
const words = {
  zh: {
    empty: '此钱包在这台设备上还没有交易记录。',
    height: '区块',
    fee: '网络费',
    events: '事件',
    to: '接收地址',
    raw: '原始数据',
    more: '加载更多',
    hash: '交易哈希',
    method: '调用',
    transfer: '转账',
  },
  en: {
    empty: 'No transactions from this wallet on this device.',
    height: 'Block',
    fee: 'Network fee',
    events: 'Events',
    to: 'Destination',
    raw: 'Raw data',
    more: 'Load more',
    hash: 'Transaction hash',
    method: 'Call',
    transfer: 'Transfer',
  },
};
function Receipt({ hash, ctx }: { hash: Hex; ctx: FeatureProps }) {
  const { lang, client, account, addresses } = ctx;
  const [open, setOpen] = useState(false);
  const t = words[lang];
  const receipt = useQuery({
    queryKey: ['receipt', client.uid, hash, account],
    queryFn: async () => {
      const r = await client.getTransactionReceipt({ hash });
      if (!account || !isAddressEqual(account, r.from)) throw Error('changed');
      return r;
    },
    refetchInterval: (q) => (q.state.data ? false : 8000),
    retry: false,
  });
  const r = receipt.data;
  const binding = (address: string) =>
    Object.keys(addresses).find((key) => isAddressEqual(addresses[key], address as Hex));
  const contract = r?.to ? binding(r.to) : undefined;
  const details = useQuery({
    queryKey: ['call', client.uid, hash, r?.blockHash],
    enabled: open && !!r,
    queryFn: async () => {
      const tx = await client.getTransaction({ hash });
      const abi = contract ? await getAbi(contract) : undefined;
      let method: string | undefined;
      if (abi)
        try {
          method = decodeFunctionData({ abi, data: tx.input }).functionName;
        } catch {
          /* Unknown selector. */
        }
      const logs = await Promise.all(
        (r?.logs ?? []).map(async (log) => {
          const key = binding(log.address);
          const data = key ? await getAbi(key) : undefined;
          if (data)
            try {
              const event = decodeEventLog({ abi: data, data: log.data, topics: log.topics });
              return { label: key + '.' + event.eventName, args: event.args };
            } catch {
              /* Include unrecognised topics below. */
            }
          return { label: key ?? log.address, args: { topics: log.topics, data: log.data } };
        }),
      );
      return { method: method ?? (tx.input === '0x' ? t.transfer : tx.input.slice(0, 10)), logs };
    },
  });
  return (
    <article className="card tx-item">
      <button className="tx-summary" aria-expanded={open} onClick={() => setOpen(!open)}>
        <strong>{contract ?? (r?.to ? t.transfer : t.hash)}</strong>
        <span className={r?.status === 'success' ? 'paid' : r ? 'error-msg' : ''}>
          {r
            ? r.status === 'success'
              ? copy[lang].confirmed
              : copy[lang].failed
            : copy[lang].checking}
        </span>
      </button>
      <div>
        <AddressCopy value={hash} lang={lang} />
        {r && (
          <small>
            {t.height} {String(r.blockNumber)}
          </small>
        )}
      </div>
      {open && r && (
        <section className="tx-read">
          {r.to && (
            <div>
              <span>{t.to}</span>
              <AddressCopy value={r.to} lang={lang} />
            </div>
          )}
          <div>
            <span>{t.fee}</span>
            <b>
              {formatEther(r.gasUsed * r.effectiveGasPrice)} {chain.nativeCurrency.symbol}
            </b>
          </div>
          {details.data ? (
            <>
              <div>
                <span>{t.method}</span>
                <b>{details.data.method}</b>
              </div>
              <h3>
                {t.events} · {r.logs.length}
              </h3>
              {details.data.logs.map((log, i) => (
                <details key={i}>
                  <summary>{log.label}</summary>
                  <pre>
                    {JSON.stringify(
                      log.args,
                      (_k, v) => (typeof v === 'bigint' ? String(v) : v),
                      2,
                    )}
                  </pre>
                </details>
              ))}
            </>
          ) : (
            <Load lang={lang} retry={details.isError ? () => void details.refetch() : undefined} />
          )}
        </section>
      )}
    </article>
  );
}
export default function History(ctx: FeatureProps) {
  const [count, setCount] = useState(8);
  const more = useRef<HTMLButtonElement>(null);
  const ids = ctx.account ? localTransactions(ctx.account) : [];
  useEffect(() => {
    if (!more.current || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting) setCount((n) => n + 8);
    });
    observer.observe(more.current);
    return () => observer.disconnect();
  }, [count, ids.length]);
  if (!ctx.account)
    return (
      <button className="cta" onClick={ctx.pick}>
        {copy[ctx.lang].connect}
      </button>
    );
  if (!ids.length) return <p className="notice">{words[ctx.lang].empty}</p>;
  return (
    <>
      {ids.slice(0, count).map((hash) => (
        <Receipt key={hash} hash={hash} ctx={ctx} />
      ))}
      {count < ids.length && (
        <button ref={more} className="cta clear" onClick={() => setCount((n) => n + 8)}>
          {words[ctx.lang].more}
        </button>
      )}
    </>
  );
}
