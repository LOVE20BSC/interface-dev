import { useState } from 'react';
import { formatUnits } from 'viem';
import { parseAmount } from '../../../packages/protocol/action';
import type { FeatureProps } from '../feature';
import { Fact, Amount, useSnapshot } from '../actions/shared';
import { AddressCopy, Load } from '../ui/Shared';
import { GrantAmounts, Invitations } from './Invites';
import { Approval } from './Shared';
import { copy } from './copy';
import { accountAsset, currentPosition, type Asset, type NamedGrant, type Member } from './read';
import type { QuotaOperation } from './transactions';
import type { Submit } from './Fund';

export function Impact({
  ctx,
  asset,
  used,
  own,
  refund,
}: {
  ctx: FeatureProps;
  asset: Asset;
  used: bigint;
  own?: bigint;
  refund: bigint;
}) {
  const t = copy[ctx.lang];
  return (
    <div data-testid="quota-impact">
      <Fact label={t.receive}>
        <Amount value={refund} asset={asset} exact />
      </Fact>
      <h3>{t.impact}</h3>
      {!used ? (
        <p>{t.unaffected}</p>
      ) : (
        <>
          <Fact label={t.usedChange}>
            <Amount value={used} asset={asset} exact />
          </Fact>
          {own ? (
            <Fact label={t.retain}>
              <Amount value={own} asset={asset} exact />
            </Fact>
          ) : (
            <p>{t.willExit}</p>
          )}
        </>
      )}
    </div>
  );
}

interface Props {
  ctx: FeatureProps;
  group: Member;
  asset: Asset;
  grant: NamedGrant;
  submit: Submit;
  cancel: () => void;
  busy: boolean;
  suggested?: bigint;
}

export function ManageQuota({ ctx, group, asset, grant, busy, submit, cancel, suggested }: Props) {
  const t = copy[ctx.lang];
  const [mode, setMode] = useState<QuotaOperation>('addProviderQuotas');
  const [input, setInput] = useState('');
  const adding = mode === 'addProviderQuotas';
  const revoke = mode === 'removeProviderQuotas';
  const amount = revoke ? grant.quotaAmount : parseAmount(input, asset.decimals);
  const query = useSnapshot(
    ctx,
    ['manage-quota', group.id, asset.address, grant.memberId],
    async () => {
      const [wallet, position] = await Promise.all([
        accountAsset(ctx, asset.address, ctx.addresses.GroupJoin),
        currentPosition(ctx, grant),
      ]);
      return { wallet, position };
    },
  );
  const wallet = query.data?.wallet;
  const own = query.data?.position?.ownAmount;
  const tooMuch = !!amount && !adding && !revoke && amount > grant.unusedAmount;
  const canSubmit = !!amount && !tooMuch && !!wallet && (!adding || amount <= wallet.balance);
  const needsApproval = adding && !!amount && !!wallet && wallet.allowance < amount;
  function change(value: QuotaOperation) {
    setMode(value);
    setInput('');
  }
  function confirm() {
    if (!canSubmit || !amount || !wallet) return;
    submit(
      {
        kind: mode,
        asset: wallet,
        groupId: group.id,
        rows: [{ memberId: grant.memberId, amount }],
        prior: [grant],
        own,
      },
      group,
    );
  }
  return (
    <fieldset disabled={busy}>
      <section className="card act-stack">
        <div>
          <small>
            {group.name} #{String(group.id)}
          </small>
          <h2>
            {grant.name} #{String(grant.memberId)}
          </h2>
          <Fact label={t.token}>
            {asset.symbol} <AddressCopy value={asset.address} lang={ctx.lang} />
          </Fact>
          <GrantAmounts ctx={ctx} asset={asset} grant={grant} />
        </div>
        {query.data ? (
          <>
            {revoke ? (
              <div className="act-inset act-stack">
                <Impact
                  ctx={ctx}
                  asset={asset}
                  refund={grant.quotaAmount}
                  used={grant.usedAmount}
                  own={own}
                />
                <button
                  className="cta gf-confirm"
                  data-testid="quota-submit"
                  disabled={!canSubmit}
                  onClick={confirm}
                >
                  {t.revokeConfirm}
                </button>
                <button className="link" onClick={() => change('addProviderQuotas')}>
                  {t.cancel}
                </button>
              </div>
            ) : (
              <>
                <div className="act-tabs gf-tabs">
                  <button
                    aria-pressed={adding}
                    data-testid="quota-increase"
                    onClick={() => change('addProviderQuotas')}
                  >
                    {t.increase}
                  </button>
                  <button
                    aria-pressed={!adding}
                    data-testid="quota-reclaim"
                    disabled={!grant.unusedAmount}
                    onClick={() => change('withdrawProviderQuotas')}
                  >
                    {t.takeIdle}
                  </button>
                </div>
                <label>
                  {adding ? t.quantity : t.take}
                  <input
                    data-testid="quota-adjust"
                    inputMode="decimal"
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    aria-invalid={(!!input && !amount) || tooMuch}
                  />
                </label>
                {adding ? (
                  <Approval
                    ctx={ctx}
                    asset={query.data.wallet}
                    amount={amount ?? 0n}
                    contract="GroupJoin"
                  />
                ) : (
                  <div className="gf-title">
                    <button
                      className="link"
                      onClick={() => setInput(formatUnits(grant.unusedAmount, asset.decimals))}
                    >
                      {t.useAll}
                    </button>
                    <Fact label={t.receive}>
                      <Amount value={amount ?? 0n} asset={asset} exact />
                    </Fact>
                  </div>
                )}
                {input && !amount && (
                  <p role="alert">
                    {t.invalid} {asset.decimals} {t.digits}
                  </p>
                )}
                {tooMuch && <p role="alert">{t.noQuota}</p>}
                <button
                  className="cta gf-confirm"
                  disabled={!canSubmit}
                  onClick={confirm}
                  data-testid="quota-submit"
                >
                  {needsApproval ? t.approval : adding ? t.increase : t.confirmWithdraw}
                </button>
                <Invitations ctx={ctx} asset={asset} grant={grant} suggested={suggested} />
                <button
                  className="gf-danger"
                  data-testid="quota-revoke"
                  onClick={() => change('removeProviderQuotas')}
                >
                  {t.revoke}
                </button>
              </>
            )}
          </>
        ) : (
          <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
        )}
        <button className="link" onClick={cancel}>
          {t.toList}
        </button>
      </section>
    </fieldset>
  );
}
