import { Check, PlugZap, Wallet, ChevronRight } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { connectWallet, type WalletStage } from '../../../packages/chain/walletConnection';
import {
  identities,
  deployment,
  chain,
  client,
  verifyDeployment,
} from '../../../packages/chain/deployment';
import {
  isWalletCheckError,
  local,
  verifyWalletAccount,
  watchWalletChanges,
  type WalletMismatch,
  type Identity,
} from '../../../packages/chain/wallet';
import {
  readForConnection,
  walletErrorKind,
  walletNetworkName,
  WalletReadError,
} from '../../../packages/chain/walletNetwork';
import { copy, roles, type Lang, type Role } from '../copy';
import { rolesForTesting, getRole } from '../preferences';
import { NumberValue } from './NumberValue';
import { AddressCopy, Sheet } from './Shared';

const HostedTestAccess = __LOCAL__ ? lazy(() => import('../local/HostedTestAccess')) : null;

function checkMessage(issue: WalletMismatch | WalletReadError, lang: Lang) {
  const message = copy[lang][issue.reason];
  return issue instanceof WalletReadError ? message + ' (RPC -32002)' : message;
}

function NetworkDetails({ showRpc, lang }: { showRpc: boolean; lang: Lang }) {
  return (
    <p className="subtext wallet-network">
      {walletNetworkName(chain)} · {chain.id} · {chain.nativeCurrency.symbol}
      {showRpc && (
        <span>
          <AddressCopy value={deployment.rpc} lang={lang} full />
        </span>
      )}
    </p>
  );
}

export function WalletCheckSheet({
  issue,
  lang,
  close,
}: {
  issue: WalletMismatch | WalletReadError;
  lang: Lang;
  close: () => void;
}) {
  return (
    <Sheet title={copy[lang].transactionNotSent} lang={lang} close={close}>
      <p role="alert" className="error-msg">
        {checkMessage(issue, lang)}
      </p>
      <NetworkDetails showRpc lang={lang} />
    </Sheet>
  );
}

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
  const [pending, setPending] = useState<WalletStage | 'lookup'>();
  const waiting = pending === 'waitAccount' || pending === 'waitNetwork';
  const [testInstance, setTestInstance] = useState(current?.testInstance);
  const testRoles = rolesForTesting(testInstance);
  const [entries, setEntries] = useState<Identity[]>();
  const attempt = useRef<AbortController | null>(null);
  const expectedAccount = useRef<Identity['account'] | undefined>(undefined);
  const balance = useQuery({
    queryKey: ['native', deployment.digest, current?.account],
    enabled: !!current,
    queryFn: () => client.getBalance({ address: current!.account }),
  });
  useEffect(() => {
    const provider = window.ethereum;
    const unsubscribe =
      provider &&
      watchWalletChanges(
        provider,
        () => expectedAccount.current,
        (reason) => {
          if (!expectedAccount.current && !attempt.current) return;
          attempt.current?.abort();
          attempt.current = null;
          expectedAccount.current = undefined;
          setEntries(undefined);
          setPending(undefined);
          setError(t[reason]);
        },
      );
    return () => {
      attempt.current?.abort();
      attempt.current = null;
      expectedAccount.current = undefined;
      unsubscribe?.();
    };
  }, [t]);
  function stopWaiting() {
    attempt.current?.abort();
    attempt.current = null;
    setPending(undefined);
  }
  async function connect() {
    if (attempt.current) return;
    const provider = window.ethereum;
    if (!provider) return setError(t.noWallet);
    const controller = new AbortController();
    attempt.current = controller;
    expectedAccount.current = undefined;
    function assertActive() {
      if (attempt.current !== controller || provider !== window.ethereum) throw Error('changed');
    }
    setError('');
    setEntries(undefined);
    try {
      const account = await connectWallet(
        provider,
        chain,
        controller.signal,
        setPending,
        verifyDeployment,
        assertActive,
      );
      assertActive();
      expectedAccount.current = account;
      setPending('lookup');
      const nfts = await readForConnection(
        'rpcIdentitiesUnavailable',
        () => identities(account),
        assertActive,
      );
      assertActive();
      await verifyWalletAccount(provider, account, assertActive);
      assertActive();
      if (!nfts.length) {
        select({ account, id: 0n, name: t.none });
        location.hash = '/nft?view=mint';
        return;
      }
      setEntries(nfts.map((nft) => ({ ...nft, account })));
    } catch (cause) {
      if (attempt.current !== controller) return;
      expectedAccount.current = undefined;
      if (isWalletCheckError(cause)) {
        setError(checkMessage(cause, lang));
        return;
      }
      if (
        cause instanceof Error &&
        (cause.message === 'walletTimeout' || cause.message === 'walletNoAccount')
      ) {
        setError(t[cause.message]);
        return;
      }
      const reason = walletErrorKind(cause);
      const hints = {
        rejected: t.walletRejected,
        unavailable: t.walletError,
        unsupported: t.walletUnsupported,
        network: t.walletNetwork,
        unknown:
          cause instanceof Error && cause.message === 'changed' ? t.walletChanged : t.walletError,
      };
      setError(hints[reason]);
    } finally {
      if (attempt.current === controller) {
        attempt.current = null;
        setPending(undefined);
      }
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
      {waiting && (
        <div role="status" className="wallet-wait">
          <strong>{t[pending]}</strong>
          <span>{t.walletWaitHint}</span>
        </div>
      )}
      <NetworkDetails showRpc={__LOCAL__ || !!error} lang={lang} />
      <button
        onClick={waiting ? stopWaiting : connect}
        disabled={!!pending && !waiting}
        className={testRoles.length || waiting ? 'cta outline' : 'cta'}
      >
        {!waiting && <Wallet size={17} />}
        {waiting ? t.stopWaiting : pending ? t[pending] : t.connect}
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
