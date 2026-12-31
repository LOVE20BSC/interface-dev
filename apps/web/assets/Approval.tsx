import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { erc20Abi, isAddressEqual, maxUint256, parseEventLogs, type Address, type Hex } from 'viem';
import { approvalRequest } from '../../../packages/chain/allowance';
import { Amount, useSnapshot } from '../actions/shared';
import type { FeatureProps } from '../feature';
import { reader } from '../overview/read';
import { save, saved } from '../preferences';
import { AddressCopy, Load, Sheet } from '../ui/Shared';
import { copy } from './copy';
import type { WalletAsset } from './read';
import { AssetPicker, Wallet, useTransaction } from './Shared';

function allowance(ctx: FeatureProps, token: Address, spender: Address) {
  return reader(ctx)<bigint>('LOVE20Token', 'allowance', [ctx.account, spender], token);
}

async function activeApprovals(ctx: FeatureProps, token: Address) {
  const entries = await Promise.all(
    Object.entries(ctx.addresses).map(async ([name, spender]) => ({
      name,
      spender,
      value: await allowance(ctx, token, spender),
    })),
  );
  return entries.filter((entry) => entry.value > 0n);
}

type ApprovalEntry = Awaited<ReturnType<typeof activeApprovals>>[number];

async function revoke(ctx: FeatureProps, token: Address, { spender, value }: ApprovalEntry) {
  return ctx.send(
    approvalRequest(token, spender, 0n, ctx.memberId, async () => {
      const blockNumber = await ctx.client.getBlockNumber({ cacheTime: 0 });
      if ((await allowance({ ...ctx, blockNumber }, token, spender)) !== value)
        throw Error('changed');
    }),
  );
}

async function checkRevoke(ctx: FeatureProps, token: Address, spender: Address, hash: Hex) {
  const receipt = await ctx.client.getTransactionReceipt({ hash });
  const remaining = await allowance({ ...ctx, blockNumber: receipt.blockNumber }, token, spender);
  const events = parseEventLogs({ abi: erc20Abi, eventName: 'Approval', logs: receipt.logs });
  return (
    remaining === 0n &&
    events.some(
      (event) =>
        isAddressEqual(event.address, token) &&
        isAddressEqual(event.args.owner, ctx.account!) &&
        isAddressEqual(event.args.spender, spender) &&
        event.args.value === 0n,
    )
  );
}

function Approvals({ ctx, assets }: { ctx: FeatureProps; assets: WalletAsset[] }) {
  const { lang, account } = ctx;
  const t = copy[lang];
  const [selected, setSelected] = useState(ctx.token);
  const [long, setLong] = useState(ctx.longApproval);
  const [confirming, setConfirming] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [result, setResult] = useState<{ hash: Hex; entry: ApprovalEntry; token: Address }>();
  const tx = useTransaction(ctx);
  const asset = assets.find((item) => isAddressEqual(item.address, selected)) ?? assets[0];
  const query = useSnapshot(ctx, ['asset-approvals', asset.address], () =>
    activeApprovals(ctx, asset.address),
  );
  const receipt = useQuery({
    queryKey: [
      'asset-revoke',
      ctx.client.uid,
      ctx.addresses.Launch,
      ctx.token,
      ctx.account,
      String(ctx.memberId),
      result?.hash,
    ],
    queryFn: () => checkRevoke(ctx, result!.token, result!.entry.spender, result!.hash),
    enabled: !!result,
    staleTime: Infinity,
  });
  function savePreference(unlimited: boolean) {
    const key = 'approve:' + account!.toLowerCase();
    const next = unlimited ? 'yes' : 'no';
    save(key, next);
    const stored = saved(key);
    setLong(stored === 'yes');
    setSaveError(stored !== next);
    setConfirming(false);
  }
  return (
    <>
      <section className="card act-stack">
        <button
          role="switch"
          aria-checked={long}
          className="asset-switch"
          onClick={() => (long ? savePreference(false) : setConfirming(true))}
        >
          {t.indefinite}
          <span />
        </button>
        <small>{t.indefiniteHint}</small>
        {confirming && (
          <Sheet lang={lang} title={t.indefinite} close={() => setConfirming(false)}>
            <p>{t.unlimitedRisk}</p>
            <button className="cta outline" onClick={() => savePreference(true)}>
              {t.confirmUnlimited}
            </button>
            <button className="cta clear" onClick={() => setConfirming(false)}>
              {t.keepExact}
            </button>
          </Sheet>
        )}
        {saveError && <p role="alert">{t.saveFailed}</p>}
      </section>
      <section className="card act-stack">
        <div className="asset-line">
          <h2>{t.allowanceTitle}</h2>
          <AddressCopy value={account!} lang={lang} />
        </div>
        <fieldset className="act-stack" disabled={tx.busy}>
          <AssetPicker
            ctx={ctx}
            assets={assets}
            value={asset}
            change={(token) => {
              setSelected(token);
              setResult(undefined);
              tx.clear();
            }}
          />
          {!query.data ? (
            <Load lang={lang} retry={query.isError ? () => void query.refetch() : undefined} />
          ) : !query.data.length ? (
            <small>{t.noApproval}</small>
          ) : (
            query.data.map((entry) => (
              <div
                className="act-inset act-stack"
                key={entry.spender}
                data-testid={'approval-' + entry.name}
              >
                <div className="asset-line">
                  <strong>{entry.name}</strong>
                  <AddressCopy value={entry.spender} lang={lang} />
                </div>
                <div className="asset-line">
                  <span>
                    {entry.value === maxUint256 ? (
                      t.indefinite
                    ) : (
                      <Amount lang={lang} asset={asset} value={entry.value} />
                    )}
                  </span>
                  <button
                    className="link"
                    onClick={() =>
                      void tx.run(async () => {
                        setResult(undefined);
                        const hash = await revoke(ctx, asset.address, entry);
                        setResult({ hash, entry, token: asset.address });
                      })
                    }
                  >
                    {t.revoke}
                  </button>
                </div>
              </div>
            ))
          )}
        </fieldset>
        {tx.status}
        {result && (
          <div className="act-inset" data-testid="approval-receipt" data-hash={result.hash}>
            <div className="asset-line">
              {result.entry.name}
              <AddressCopy value={result.hash} lang={lang} />
            </div>
            {receipt.data === undefined ? (
              <Load
                lang={lang}
                retry={receipt.isError ? () => void receipt.refetch() : undefined}
              />
            ) : receipt.data ? (
              <p className="act-good" role="status">
                {t.revoked}
              </p>
            ) : (
              <p role="alert">{t.receiptMismatch}</p>
            )}
          </div>
        )}
      </section>
    </>
  );
}

export default function Approval(ctx: FeatureProps) {
  return (
    <Wallet ctx={ctx}>
      {(assets) => <Approvals ctx={ctx} assets={assets.filter((asset) => !asset.native)} />}
    </Wallet>
  );
}
