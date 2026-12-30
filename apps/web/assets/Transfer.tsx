import { useState } from 'react';
import { type Hex } from 'viem';
import { parseAmount, positiveId } from '../../../packages/protocol/action';
import {
  expectedChanges,
  parseBatch,
  paymentTotal,
  type Payment,
} from '../../../packages/protocol/asset';
import { Amount, Fact, useSnapshot } from '../actions/shared';
import type { FeatureProps } from '../feature';
import { AddressCopy, Load } from '../ui/Shared';
import { copy } from './copy';
import type { WalletAsset } from './read';
import { AssetPicker, Wallet, useTransaction } from './Shared';
import TransferReceipt, { Payee, Summary } from './TransferReceipt';
import { preview, sendTransfer, type Mode, type Order, type Sent } from './transactions';

interface Draft {
  to: string;
  amount: string;
  rows: string;
  gas: string;
  byName: boolean;
}
const empty: Draft = { to: '', amount: '', rows: '', gas: '100000', byName: false };
const drafts = new Map<string, Draft>();

function loadDraft(key: string): Draft {
  const current = drafts.get(key);
  if (current) return current;
  try {
    const draft = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (
      draft &&
      Object.keys(empty).every((k) => typeof draft[k] === typeof empty[k as keyof Draft])
    )
      return draft;
  } catch {
    /* Wallet webviews can block storage. */
  }
  return empty;
}
function saveDraft(key: string, draft: Draft) {
  drafts.set(key, draft);
  try {
    if (draft === empty) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(draft));
  } catch {
    /* Keep this session's in-memory drafts. */
  }
}

function Choice({
  labels,
  value,
  change,
}: {
  labels: [string, string];
  value: boolean;
  change: (next: boolean) => void;
}) {
  return (
    <div className="act-tabs">
      {labels.map((label, i) => (
        <button type="button" key={label} aria-pressed={value === !!i} onClick={() => change(!!i)}>
          {label}
        </button>
      ))}
    </div>
  );
}

function TransferForm({ ctx, assets }: { ctx: FeatureProps; assets: WalletAsset[] }) {
  const { account, lang } = ctx;
  const t = copy[lang];
  const [selected, setSelected] = useState(ctx.params.get('token') ?? ctx.token);
  const asset =
    assets.find((item) => item.address.toLowerCase() === selected.toLowerCase()) ?? assets[0];
  const [batch, setBatch] = useState(ctx.params.get('batch') === '1');
  const [nft, setNft] = useState(false);
  const [review, setReview] = useState<Order>();
  const [sent, setSent] = useState<Sent>();
  const [approvals, setApprovals] = useState<Hex[]>([]);
  const tx = useTransaction(ctx);
  const key = [
    'love20',
    'transfer',
    ctx.client.chain?.id,
    ctx.addresses.BatchTransfer,
    ctx.token,
    account,
    asset.address,
    batch,
    nft,
  ].join(':');
  const [state, setState] = useState<{ key: string; draft: Draft }>();
  const draft = state?.key === key ? state.draft : loadDraft(key);
  function reset() {
    setSent(undefined);
    setApprovals([]);
    tx.clear();
  }
  function update(next: Partial<Draft>) {
    const value = { ...draft, ...next };
    saveDraft(key, value);
    setState({ key, draft: value });
    reset();
  }
  const mode: Mode = !nft ? 'address' : !batch && draft.byName ? 'name' : 'id';
  const to = mode === 'id' ? draft.to.trim().replace(/^#/, '') : draft.to.trim();
  const amount = parseAmount(draft.amount.trim(), asset.decimals);
  const { rows, invalid } = batch
    ? parseBatch(draft.rows, nft, asset.decimals)
    : { rows: to ? [{ line: 1, to, amount }] : [], invalid: [] };
  const gas = batch ? positiveId(draft.gas.trim()) : undefined;
  const inputs = rows.map((row) => row.to);
  const query = useSnapshot(
    ctx,
    ['transfer-preview', asset.address, String(batch), mode, JSON.stringify(inputs)],
    () => preview(ctx, asset, batch, mode, inputs),
    !!inputs.length,
  );
  const data = query.data;
  const missing = rows.filter((_, i) => data && !data.recipients[i]).map((row) => row.line);
  const errors = [...invalid, ...missing].sort((a, b) => a - b);
  const payments: Payment[] = [];
  rows.forEach((row, i) => {
    const recipient = data?.recipients[i];
    if (recipient && row.amount)
      payments.push({ ...recipient, line: row.line, amount: row.amount });
  });
  const repeated = expectedChanges(account!, payments).filter((item) => item.lines.length > 1);
  const total = paymentTotal(payments);
  const balance = data?.balance ?? asset.balance;
  const valid =
    data &&
    total &&
    total <= balance &&
    payments.length === rows.length &&
    !errors.length &&
    (!batch || gas);
  async function submit(order: Order) {
    await tx.run(async () => {
      try {
        const result = await sendTransfer(ctx, order, (hash) =>
          setApprovals((current) => [...current, hash]),
        );
        setSent(result);
        saveDraft(key, empty);
        setState(undefined);
      } finally {
        setReview(undefined);
      }
    });
  }
  const approvalReceipts = approvals.map((hash) => (
    <div key={hash} className="asset-line act-good" data-testid="transfer-approval">
      {t.approved}
      <AddressCopy value={hash} lang={lang} />
    </div>
  ));
  if (review)
    return (
      <section className="card act-stack">
        <h2>{t.review}</h2>
        <Summary ctx={ctx} order={review} />
        {review.approved !== undefined && (
          <div className="act-inset">
            <div className="asset-line">
              <span>BatchTransfer</span>
              <AddressCopy value={ctx.addresses.BatchTransfer} lang={lang} />
            </div>
            {review.approved < review.total && (
              <small>
                {t.approvalNeeded} · {ctx.longApproval ? t.indefinite : t.exact}
              </small>
            )}
          </div>
        )}
        {approvalReceipts}
        {tx.status}
        <button
          className="cta"
          data-testid="transfer-submit"
          disabled={tx.busy}
          onClick={() => void submit(review)}
        >
          {t.submit}
        </button>
        <button className="cta clear" disabled={tx.busy} onClick={() => setReview(undefined)}>
          {t.cancel}
        </button>
      </section>
    );
  return (
    <>
      {approvalReceipts}
      {sent && <TransferReceipt ctx={ctx} sent={sent} />}
      <section className="card act-stack">
        <fieldset className="act-stack" disabled={tx.busy}>
          <Choice
            labels={[t.single, t.batch]}
            value={batch}
            change={(next) => {
              reset();
              setBatch(next);
            }}
          />
          <div>
            <AssetPicker
              ctx={ctx}
              assets={assets}
              value={asset}
              change={(token) => {
                reset();
                setSelected(token);
              }}
            />
            <Fact label={t.balance} testId="transfer-balance">
              <Amount lang={lang} asset={asset} value={balance} />
            </Fact>
            {asset.native && <small>{t.feeHint}</small>}
          </div>
          <Choice
            labels={[t.byAddress, batch ? t.byId : t.byNft]}
            value={nft}
            change={(next) => {
              reset();
              setNft(next);
            }}
          />
          {batch ? (
            <label>
              {nft ? t.nftRows : t.addressRows}
              <textarea
                data-testid="transfer-rows"
                rows={5}
                spellCheck={false}
                value={draft.rows}
                onChange={(e) => update({ rows: e.target.value })}
              />
              <small>{t.paste}</small>
            </label>
          ) : nft ? (
            <div className="asset-member-search">
              <select
                aria-label={t.lookupMode}
                value={mode}
                onChange={(e) => update({ to: '', byName: e.target.value === 'name' })}
              >
                <option value="id">{t.id}</option>
                <option value="name">{t.name}</option>
              </select>
              <input
                type="search"
                data-testid="transfer-to"
                value={draft.to}
                aria-label={draft.byName ? t.name : t.id}
                placeholder={draft.byName ? t.name : t.id}
                inputMode={draft.byName ? 'text' : 'numeric'}
                onChange={(e) => update({ to: e.target.value })}
              />
            </div>
          ) : (
            <label>
              {t.address}
              <textarea
                autoCapitalize="none"
                rows={2}
                className="asset-address-input"
                data-testid="transfer-to"
                placeholder="0x…"
                spellCheck={false}
                value={draft.to}
                onChange={(e) => update({ to: e.target.value })}
              />
            </label>
          )}
          {errors.length > 0 && (
            <p role="alert">
              {batch
                ? t.invalidRows + ' · ' + t.lines(errors.join(', '))
                : nft
                  ? t.invalidNft
                  : t.invalidAddress}
            </p>
          )}
          {repeated.map(({ address, lines }) => (
            <p key={address} className="asset-warning">
              {t.lines(lines.join(', '))} · {t.duplicate}
            </p>
          ))}
          {!!rows.length &&
            (!data ? (
              <Load lang={lang} retry={query.isError ? () => void query.refetch() : undefined} />
            ) : (
              <div className="asset-rows">
                {data.recipients.map(
                  (recipient, i) =>
                    recipient && (
                      <div key={rows[i].line}>
                        {batch && (
                          <div className="asset-line">
                            <small>{t.lines(String(rows[i].line))}</small>
                            <strong>
                              <Amount lang={lang} asset={asset} value={rows[i].amount!} />
                            </strong>
                          </div>
                        )}
                        <Payee ctx={ctx} recipient={recipient} />
                        {batch && (
                          <Fact label={t.before}>
                            <Amount
                              lang={lang}
                              asset={asset}
                              value={data.byAddress.get(recipient.address)!}
                            />
                          </Fact>
                        )}
                      </div>
                    ),
                )}
              </div>
            ))}
          {batch ? (
            <>
              {total !== undefined && (
                <Fact label={t.total(payments.length)} testId="transfer-total">
                  <Amount lang={lang} asset={asset} value={total} />
                </Fact>
              )}
              <details>
                <summary>{t.advanced}</summary>
                <label>
                  {t.gas}
                  <input
                    data-testid="transfer-gas"
                    inputMode="numeric"
                    value={draft.gas}
                    onChange={(e) => update({ gas: e.target.value })}
                  />
                </label>
                <small>{t.gasHint}</small>
              </details>
            </>
          ) : (
            <label>
              {t.amount}
              <input
                data-testid="transfer-amount"
                inputMode="decimal"
                value={draft.amount}
                onChange={(e) => update({ amount: e.target.value })}
              />
            </label>
          )}
          {!batch && draft.amount && !amount && (
            <p role="alert">
              {t.invalid} {asset.decimals} {t.digits}
            </p>
          )}
          {((total !== undefined && total > balance) || (payments.length > 0 && !total)) && (
            <p role="alert">{t.insufficient}</p>
          )}
        </fieldset>
        {tx.status}
        <button
          className="cta"
          data-testid="transfer-review"
          disabled={!valid || tx.busy}
          onClick={() => {
            if (valid && total) {
              reset();
              setReview({ asset, payments, total, gas, approved: data.approved });
            }
          }}
        >
          {t.review}
        </button>
      </section>
    </>
  );
}

export default function Transfer(ctx: FeatureProps) {
  return <Wallet ctx={ctx}>{(assets) => <TransferForm ctx={ctx} assets={assets} />}</Wallet>;
}
