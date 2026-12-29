import { Check, PlugZap, Wallet, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getAddress, isAddressEqual } from 'viem';
import { identities, deployment, chain, client } from '../../../packages/chain/deployment';
import type { Identity } from '../../../packages/chain/wallet';
import { copy, roles, type Lang, type Role } from '../copy';
import { rolesForTesting, getRole } from '../preferences';
import { NumberValue } from './NumberValue';
import { AddressCopy, Sheet } from './Shared';

export function IdentitySheet({
  current,
  select,
  close,
  lang,
}: {
  current?: Identity;
  select: (item?: Identity) => void;
  close: () => void;
  lang: Lang;
}) {
  const t = copy[lang];
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [entries, setEntries] = useState<Identity[]>();
  const revision = useRef(0);
  const balance = useQuery({
    queryKey: ['native', deployment.digest, current?.account],
    enabled: !!current,
    queryFn: () => client.getBalance({ address: current!.account }),
  });
  useEffect(() => {
    const provider = window.ethereum;
    if (!provider) return;
    function reset() {
      revision.current++;
      setEntries(undefined);
      setError('');
    }
    provider.on('accountsChanged', reset);
    provider.on('chainChanged', reset);
    provider.on('disconnect', reset);
    return () => {
      revision.current++;
      provider.removeListener('accountsChanged', reset);
      provider.removeListener('chainChanged', reset);
      provider.removeListener('disconnect', reset);
    };
  }, []);
  async function connect() {
    const provider = window.ethereum;
    if (!provider) return setError(t.noWallet);
    setError('');
    setEntries(undefined);
    setPending(true);
    try {
      const accounts = await provider.request({ method: 'eth_requestAccounts' });
      const request = revision.current;
      const network = await provider.request({ method: 'eth_chainId' });
      if (!accounts.length || Number(network) !== deployment.chainId) throw Error();
      const account = getAddress(accounts[0]);
      const nfts = await identities(account);
      const latest = await provider.request({ method: 'eth_accounts' });
      if (
        request !== revision.current ||
        provider !== window.ethereum ||
        !latest[0] ||
        !isAddressEqual(latest[0], account)
      )
        throw Error();
      if (!nfts.length) {
        select({ account, id: 0n, name: t.none });
        location.hash = '/nft?view=mint';
        return;
      }
      setEntries(nfts.map((nft) => ({ ...nft, account })));
    } catch {
      setError(t.walletError);
    } finally {
      setPending(false);
    }
  }
  return (
    <Sheet title={t.switch} close={close} lang={lang}>
      {current && (
        <>
          <div className="current-wallet">
            <span>{t.account}</span>
            <AddressCopy lang={lang} value={current.account} />
          </div>
          <div className="current-wallet">
            <span>{t.native}</span>
            <b>
              {balance.data === undefined ? (
                '—'
              ) : (
                <NumberValue
                  value={balance.data}
                  decimals={chain.nativeCurrency.decimals}
                  symbol={chain.nativeCurrency.symbol}
                  lang={lang}
                />
              )}
            </b>
          </div>
        </>
      )}
      {__LOCAL__ && rolesForTesting.length > 0 && (
        <>
          <h3>{t.scenes}</h3>
          <div className="sheet-list">
            {rolesForTesting.map((item) => (
              <button
                key={item.id}
                data-testid={'identity-' + item.id}
                className="sheet-row"
                aria-pressed={current?.role === item.id && current.id === BigInt(item.memberId)}
                onClick={() => select(getRole(item.id))}
              >
                <span className="member-tag">#{item.memberId}</span>
                <span className="sheet-description">
                  <strong>{roles[lang][item.id as Role]}</strong>
                  <small>{item.name}</small>
                </span>
                {current?.role === item.id && current.id === BigInt(item.memberId) ? (
                  <Check size={18} />
                ) : (
                  <ChevronRight size={16} />
                )}
              </button>
            ))}
          </div>
          <p className="subtext">{t.devNote}</p>
        </>
      )}
      {entries && (
        <>
          <h3>{t.select}</h3>
          {entries.length === 0
            ? t.none
            : entries.map((item) => (
                <button className="sheet-row" key={item.id} onClick={() => select(item)}>
                  #{item.id} · {item.name}
                  <ChevronRight size={16} />
                </button>
              ))}
        </>
      )}
      {error && (
        <p role="alert" className="error-msg">
          {error}
        </p>
      )}
      <button onClick={connect} disabled={pending} className="cta outline">
        <Wallet size={17} />
        {pending ? t.lookup : t.connect}
      </button>
      {current && (
        <button onClick={() => select()} className="cta clear">
          <PlugZap size={16} />
          {t.disconnect}
        </button>
      )}
    </Sheet>
  );
}
