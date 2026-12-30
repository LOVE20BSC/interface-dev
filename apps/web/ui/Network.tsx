import { useQuery } from '@tanstack/react-query';
import { addresses, client, deployment } from '../../../packages/chain/deployment';
import { type Lang, copy } from '../copy';
import { AddressCopy } from './Shared';
import { ReleaseDetails, type useReleaseCheck } from './Release';
import { saved } from '../preferences';
import { isHash } from 'viem';
export function Network({
  lang,
  blockNumber,
  account,
  release,
}: {
  lang: Lang;
  blockNumber?: bigint;
  account?: string;
  release: ReturnType<typeof useReleaseCheck>;
}) {
  const t = copy[lang];
  const hash = account ? saved('tx:' + account) : null;
  const receipt = useQuery({
    queryKey: ['receipt', hash],
    enabled: !!hash,
    queryFn: () => (hash && isHash(hash) ? client.getTransactionReceipt({ hash }) : null),
    retry: false,
    refetchInterval: (query) => (query.state.data ? false : 5000),
  });
  return (
    <>
      <div className="card data-card">
        {[
          [t.networkLabel, deployment.network],
          [t.chain, String(deployment.chainId)],
          [t.rpc, deployment.rpc],
          [t.block, blockNumber?.toLocaleString() ?? '—'],
          [t.firstBlock, deployment.block],
          [t.manifest, <AddressCopy lang={lang} value={deployment.digest} />],
        ].map(([k, v]) => (
          <div key={String(k)}>
            <span>{k}</span>
            <b>{v}</b>
          </div>
        ))}
      </div>
      <ReleaseDetails lang={lang} release={release} />
      {hash && (
        <>
          <h2 className="section-title">{t.activity}</h2>
          <div className="card data-card">
            <div>
              <span>
                {!receipt.data
                  ? t.checking
                  : receipt.data.status === 'success'
                    ? t.confirmed
                    : t.failed}
              </span>
              <AddressCopy value={hash} lang={lang} />
            </div>
          </div>
        </>
      )}
      <h2 className="section-title">{t.contracts}</h2>
      <div className="card data-card">
        {Object.entries(addresses).map(([key, value]) => (
          <div key={key}>
            <span>{key}</span>
            <AddressCopy lang={lang} value={value} />
          </div>
        ))}
      </div>
    </>
  );
}
