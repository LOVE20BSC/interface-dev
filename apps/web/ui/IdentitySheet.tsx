import { Check, PlugZap, Wallet, ChevronRight } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getAddress } from 'viem';
import {
  identities,
  deployment,
  chain,
  client,
  verifyDeployment,
} from '../../../packages/chain/deployment';
import { local, verifyWalletAccount, type Identity } from '../../../packages/chain/wallet';
import {
  ensureWalletNetwork,
  walletErrorKind,
  walletNetworkName,
} from '../../../packages/chain/walletNetwork';
import { copy, roles, type Lang, type Role } from '../copy';
import { rolesForTesting, getRole } from '../preferences';
import { NumberValue } from './NumberValue';
import { AddressCopy, Sheet } from './Shared';

const HostedTestAccess = __LOCAL__ ? lazy(() => import('../local/HostedTestAccess')) : null;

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
  const [pending, setPending] = useState<'walletConnect' | 'walletSwitch' | 'lookup'>();
  const [testInstance, setTestInstance] = useState(current?.testInstance);
  const testRoles = rolesForTesting(testInstance);
  const [entries, setEntries] = useState<Identity[]>();
  const attempt = useRef(0);
  const revision = useRef(0);
  const balance = useQuery({
    queryKey: ['native', deployment.digest, current?.account],
    enabled: !!current,
    queryFn: () => client.getBalance({ address: current!.account }),
  });
  useEffect(() => {
    const provider = window.ethereum;
    function reset() {
      revision.current++;
      setEntries(undefined);
      setError('');
    }
    function disconnect() {
      attempt.current++;
      reset();
      setPending(undefined);
      setError(t.walletChanged);
    }
    provider?.on('accountsChanged', reset);
    provider?.on('chainChanged', reset);
    provider?.on('disconnect', disconnect);
    return () => {
      attempt.current++;
      revision.current++;
      provider?.removeListener('accountsChanged', reset);
      provider?.removeListener('chainChanged', reset);
      provider?.removeListener('disconnect', disconnect);
    };
  }, [t]);
  async function connect() {
    if (pending) return;
    const provider = window.ethereum;
    if (!provider) return setError(t.noWallet);
    const id = ++attempt.current;
    function assertActive() {
      if (attempt.current !== id || provider !== window.ethereum) throw Error('changed');
    }
    setError('');
    setEntries(undefined);
    setPending('walletConnect');
    try {
      const accounts = await provider.request({ method: 'eth_requestAccounts' });
      assertActive();
      if (!accounts[0]) throw Error('changed');
      const account = getAddress(accounts[0]);
      setPending('walletSwitch');
      await verifyDeployment();
      await ensureWalletNetwork(provider, chain, assertActive);
      // Switching may emit chainChanged. Only invalidate lookups started after the switch.
      const request = revision.current;
      setPending('lookup');
      const nfts = await identities(account);
      assertActive();
      await verifyWalletAccount(provider, account);
      assertActive();
      if (request !== revision.current) throw Error('changed');
      if (!nfts.length) {
        select({ account, id: 0n, name: t.none });
        location.hash = '/nft?view=mint';
        return;
      }
      setEntries(nfts.map((nft) => ({ ...nft, account })));
    } catch (cause) {
      if (attempt.current !== id) return;
      const reason = walletErrorKind(cause);
      const hints = {
        rejected: t.walletRejected,
        pending: t.walletPending,
        unsupported: t.walletUnsupported,
        network: t.walletNetwork,
        unknown:
          cause instanceof Error && cause.message === 'changed' ? t.walletChanged : t.walletError,
      };
      setError(hints[reason]);
    } finally {
      if (attempt.current === id) setPending(undefined);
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
      {__LOCAL__ && testRoles.length > 0 && (
        <>
          <h3>{t.scenes}</h3>
          <div className="sheet-list">
            {testRoles.map((item) => (
              <button
                key={item.id}
                data-testid={'identity-' + item.id}
                className="sheet-row"
                aria-pressed={current?.role === item.id && current.id === BigInt(item.memberId)}
                disabled={!!pending}
                onClick={() => select(getRole(item.id, testInstance))}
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
      <p className="subtext wallet-network">
        {walletNetworkName(chain)} · {chain.id} · {chain.nativeCurrency.symbol}
        {error && <span>{deployment.rpc}</span>}
      </p>
      <button
        onClick={connect}
        disabled={!!pending}
        className={testRoles.length ? 'cta outline' : 'cta'}
      >
        <Wallet size={17} />
        {pending ? t[pending] : t.connect}
      </button>
      {HostedTestAccess && !local && !testInstance && !pending && !entries && (
        <Suspense fallback={null}>
          <HostedTestAccess
            lang={lang}
            enable={(instance) => {
              setTestInstance(instance);
              setError('');
            }}
          />
        </Suspense>
      )}
      {current && (
        <button onClick={() => select()} className="cta clear">
          <PlugZap size={16} />
          {t.disconnect}
        </button>
      )}
    </Sheet>
  );
}
