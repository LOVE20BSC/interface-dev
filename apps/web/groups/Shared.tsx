import { useRef, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { actionError } from '../actions/transactions';
import { Fact, Amount } from '../actions/shared';
import { AddressCopy } from '../ui/Shared';
import type { FeatureProps } from '../feature';
import type { Asset } from './read';
import { copy } from './copy';
import type { Confirmation, GroupOperation, QuotaOperation } from './transactions';
import '../actions/actions.css';
import './groups.css';

export function Nav({
  href,
  children,
  testId,
}: {
  href: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <a href={href} data-testid={testId} className="act-nav">
      <span>{children}</span>
      <ChevronRight size={16} />
    </a>
  );
}

export function Approval({
  ctx,
  asset,
  contract,
  amount,
}: {
  ctx: FeatureProps;
  asset: Asset & { balance: bigint; allowance: bigint };
  contract: 'GroupJoin' | 'GroupManager';
  amount: bigint;
}) {
  const t = copy[ctx.lang];
  return (
    <div>
      <Fact label={t.wallet}>
        <Amount value={asset.balance} asset={asset} lang={ctx.lang} />
      </Fact>
      {amount > 0n && (
        <>
          <Fact label={t.allowance}>
            <Amount value={asset.allowance} asset={asset} lang={ctx.lang} />
          </Fact>
          {asset.allowance < amount && (
            <>
              <Fact label={t.spender}>
                {contract} <AddressCopy value={ctx.addresses[contract]} lang={ctx.lang} />
              </Fact>
              <small>{ctx.longApproval ? t.indefinite : t.exact}</small>
            </>
          )}
        </>
      )}
      {amount > asset.balance && <p role="alert">{t.insufficient}</p>}
    </div>
  );
}

export function useWrite(ctx: FeatureProps) {
  const t = copy[ctx.lang];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  async function send(request: () => Promise<Confirmation>, done: (value: Confirmation) => void) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const receipt = await request();
      done(receipt);
    } catch (err) {
      const code = actionError(err);
      const messages: Record<string, string> = {
        changed: t.changed,
        pending: t.pending,
        cancelled: t.cancelled,
        paused: t.paused,
        roundChanged: t.roundChanged,
        GroupAlreadyActivated: t.changed,
        GroupNotActive: t.inactive,
        DeactivationLockedInActivatedPhase: t.samePhase,
        InsufficientProviderQuota: t.noQuota,
        QuotaMemberIsProvider: t.self,
        QuotaMemberIsGroupOwner: t.recipientOwner,
        ProviderNotInGroup: t.unrelated,
        QuotaNotGranted: t.changed,
      };
      setError(messages[code] ?? t.failedTx);
    } finally {
      try {
        await ctx.refresh();
      } catch {
        setError(t.refreshFailed);
      }
      lock.current = false;
      setBusy(false);
    }
  }
  const status = busy ? (
    <p role="status">{t.signing}</p>
  ) : error ? (
    <p role="alert">{error}</p>
  ) : null;
  return { busy, status, send, clear: () => setError('') };
}

export function Receipt({
  ctx,
  asset,
  result,
  kind,
  children,
}: {
  ctx: FeatureProps;
  asset: Asset;
  result: Confirmation;
  kind: GroupOperation | QuotaOperation;
  children?: ReactNode;
}) {
  const t = copy[ctx.lang];
  return (
    <div
      className="act-inset act-stack"
      data-testid="group-receipt"
      role={result.verified ? 'status' : 'alert'}
      data-hash={result.hash}
    >
      <div className="act-row">
        <strong className={result.verified ? 'act-good' : ''}>
          {result.verified ? t[kind] : t.receiptMismatch}
        </strong>
        <AddressCopy lang={ctx.lang} value={result.hash} />
      </div>
      {result.callbackFailed && <p role="alert">{t.notification}</p>}
      {result.verified && children}
      <div>
        {result.balance !== undefined && (
          <Fact label={t.afterBalance}>
            <Amount value={result.balance} asset={asset} exact />
          </Fact>
        )}
        {result.listed !== undefined && (
          <Fact label={t.verifyList}>{result.listed ? t.listed : t.unlisted}</Fact>
        )}
      </div>
    </div>
  );
}
