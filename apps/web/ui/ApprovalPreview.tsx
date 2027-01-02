import { maxUint256, type Address } from 'viem';
import { approvalLimit } from '../../../packages/chain/allowance';
import { exactNumber } from '../../../packages/protocol/numbers';
import { useSnapshot } from '../actions/shared';
import { copy } from '../actions/copy';
import type { FeatureProps } from '../feature';
import { reader } from '../overview/read';
import { AddressCopy, Load } from './Shared';

const words = {
  zh: {
    token: '授权代币',
    limit: '支出上限',
    current: '当前授权',
    amount: '本次最多使用',
    existing: '沿用已有额度',
    next: '先授权，再确认交易。',
    reset: '先清零旧额度，再授权并确认交易。',
    risk: '该合约可持续使用你持有和以后收到的这种代币，直至撤销授权。',
  },
  en: {
    token: 'Token',
    limit: 'Spending cap',
    current: 'Current allowance',
    amount: 'Maximum for this transaction',
    existing: 'Using existing allowance',
    next: 'Approve first, then confirm the transaction.',
    reset: 'Reset the existing allowance, approve the new cap, then confirm the transaction.',
    risk: 'Until revoked, this contract can spend your current and future balance of this token.',
  },
};

interface Payment {
  asset: { address: Address; symbol: string; decimals: number };
  amount: bigint;
}

export function ApprovalPreview({
  ctx,
  contract,
  asset,
  amount,
  allowance,
  amountLabel,
}: Payment & {
  ctx: FeatureProps;
  contract: string;
  allowance: bigint;
  amountLabel?: string;
}) {
  if (!amount) return null;
  const { lang } = ctx;
  const t = words[lang];
  const labels = copy[lang];
  const needsApproval = allowance < amount;
  const cap = needsApproval ? approvalLimit(amount, ctx.longApproval) : allowance;
  const unlimited = cap === maxUint256;
  return (
    <section className="approval-preview" data-testid="approval-preview">
      <div>
        <span>{amountLabel ?? t.token}</span>
        <strong>
          {amountLabel && exactNumber(amount, asset.decimals) + ' '}
          {asset.symbol}
        </strong>
      </div>
      <AddressCopy lang={lang} value={asset.address} full />
      <div>
        <span>{labels.spender}</span>
        <strong>{contract}</strong>
      </div>
      <AddressCopy lang={lang} value={ctx.addresses[contract]} full />
      {needsApproval && allowance > 0n && (
        <div>
          <span>{t.current}</span>
          <strong>
            {exactNumber(allowance, asset.decimals)} {asset.symbol}
          </strong>
        </div>
      )}
      {!amountLabel && cap !== amount && (
        <div>
          <span>{t.amount}</span>
          <strong>
            {exactNumber(amount, asset.decimals)} {asset.symbol}
          </strong>
        </div>
      )}
      <div>
        <span>{needsApproval ? t.limit : t.existing}</span>
        <strong className={unlimited ? 'unlimited' : ''}>
          {unlimited ? labels.indefinite : exactNumber(cap, asset.decimals) + ' ' + asset.symbol}
        </strong>
      </div>
      {unlimited && <small className="unlimited">{t.risk}</small>}
      {needsApproval && (
        <small>
          {!unlimited && labels.exact + ' · '}
          {allowance ? t.reset : t.next}
        </small>
      )}
    </section>
  );
}

// Stake and DEX routes can spend two different tokens in one operation.
export function useApprovalReview(
  ctx: FeatureProps,
  plan?: { contract: string; payments: Payment[] },
) {
  const { contract, payments } = plan ?? { contract: '', payments: [] };
  const spender = ctx.addresses[contract];
  const tokens = payments.map(({ asset }) => asset.address);
  const query = useSnapshot(
    ctx,
    ['approval', spender, ...tokens],
    () =>
      Promise.all(
        tokens.map((token) =>
          reader(ctx)<bigint>('LOVE20Token', 'allowance', [ctx.account, spender], token),
        ),
      ),
    !!ctx.account && tokens.length > 0,
  );
  const allowances = tokens.length ? query.data : [];
  const preview = allowances ? (
    payments.map((payment, index) => (
      <ApprovalPreview
        key={payment.asset.address}
        ctx={ctx}
        contract={contract}
        {...payment}
        allowance={allowances[index]}
      />
    ))
  ) : (
    <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
  );
  return { allowances, preview };
}
