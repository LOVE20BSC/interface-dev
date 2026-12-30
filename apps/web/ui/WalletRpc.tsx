import { useEffect, useRef, useState } from 'react';
import type { Address } from 'viem';
import { chain, deployment } from '../../../packages/chain/deployment';
import {
  isWalletCheckError,
  verifyWalletAccount,
  verifyWalletBlock,
  type WalletMismatch,
} from '../../../packages/chain/wallet';
import {
  addWalletNetwork,
  walletErrorKind,
  walletNetworkName,
  WalletReadError,
} from '../../../packages/chain/walletNetwork';
import { copy, type Lang } from '../copy';
import { AddressCopy, Sheet } from './Shared';

type Issue = WalletMismatch | WalletReadError;

export function checkMessage(issue: Issue, lang: Lang) {
  const t = copy[lang];
  const message = t[issue.reason];
  if (!(issue instanceof WalletReadError)) return message;
  const wait = issue.retryAfterSeconds ? ' ' + t.walletRetryDelay(issue.retryAfterSeconds) : '';
  return message + wait + ' (RPC -32002)';
}

export function NetworkDetails({ showRpc, lang }: { showRpc: boolean; lang: Lang }) {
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

type Props = { account?: Address; lang: Lang; issue?: Issue };

// Recovery is independent of the original write. It must never replay an approval or mint.
export function WalletRpcCheck({ account, lang, issue }: Props) {
  const t = copy[lang];
  const [provider] = useState(() => window.ethereum);
  const [problem, setProblem] = useState(issue);
  const [feedback, setFeedback] = useState('');
  const [pending, setPending] = useState<'check' | 'configure'>();
  const [verified, setVerified] = useState(false);
  const active = useRef(true);
  const busy = useRef(false);
  const canConfigure =
    problem &&
    [
      'walletRpcPaused',
      'walletBlockUnavailable',
      'walletMissingBlock',
      'walletBlockMismatch',
    ].includes(problem.reason);

  async function check(configure: boolean) {
    if (!account || !provider || busy.current || !active.current) return;
    busy.current = true;
    setPending(configure ? 'configure' : 'check');
    setFeedback('');
    setVerified(false);
    function assertCurrent() {
      if (!active.current || provider !== window.ethereum) throw Error('changed');
    }
    try {
      assertCurrent();
      if (configure) {
        await verifyWalletAccount(provider, account, assertCurrent);
        await addWalletNetwork(provider, chain);
        assertCurrent();
        setPending('check');
      }
      // Adding an already known chain may succeed without changing its default endpoint.
      await verifyWalletBlock(provider, account);
      await verifyWalletAccount(provider, account, assertCurrent);
      setProblem(undefined);
      setVerified(true);
    } catch (error) {
      if (!active.current) return;
      if (isWalletCheckError(error)) setProblem(error);
      else if (provider !== window.ethereum) setFeedback(t.walletChanged);
      else if (walletErrorKind(error) === 'rejected') setFeedback(t.walletConfigureCancelled);
      else if (walletErrorKind(error) === 'unavailable') setFeedback(t.walletConfigureBusy);
      else setFeedback(configure ? t.walletConfigureManual : t.walletError);
    } finally {
      busy.current = false;
      if (active.current) setPending(undefined);
    }
  }

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  return (
    <div className="wallet-rpc">
      {(problem || feedback) && (
        <p role="alert" className="error-msg">
          {feedback || (problem && checkMessage(problem, lang))}
        </p>
      )}
      {verified && (
        <p role="status" className="wallet-verified">
          {issue ? t.walletRecovered : t.walletReady}
        </p>
      )}
      {problem?.reason === 'walletRpcPaused' && !feedback && (
        <p className="subtext">{__LOCAL__ ? t.walletConfigureLocal : t.walletConfigureManual}</p>
      )}
      <NetworkDetails showRpc={__LOCAL__ || !!problem || !!feedback} lang={lang} />
      {account && provider && !(issue && verified) && (
        <>
          <button
            className={issue || problem ? 'cta' : 'link'}
            type="button"
            data-testid="wallet-check-retry"
            disabled={!!pending}
            onClick={() => void check(false)}
          >
            {pending === 'check' ? t.walletChecking : problem ? t.walletRecheck : t.walletCheck}
          </button>
          {canConfigure && (
            <button
              className="cta clear"
              type="button"
              data-testid="wallet-configure-network"
              disabled={!!pending}
              onClick={() => void check(true)}
            >
              {pending === 'configure' ? t.walletConfigureWait : t.walletConfigure}
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function WalletCheckSheet({ close, ...props }: Props & { issue: Issue; close: () => void }) {
  return (
    <Sheet title={copy[props.lang].transactionNotSent} lang={props.lang} close={close}>
      <WalletRpcCheck {...props} />
    </Sheet>
  );
}
