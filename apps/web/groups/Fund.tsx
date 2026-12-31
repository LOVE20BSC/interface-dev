import { useState } from 'react';
import { X } from 'lucide-react';
import { getAddress, isAddress, isAddressEqual, zeroAddress, type Address } from 'viem';
import { parseAllocations } from '../../../packages/protocol/groups';
import type { FeatureProps } from '../feature';
import { Amount, Fact, useSnapshot } from '../actions/shared';
import { MemberField } from '../chat/Members';
import { AddressCopy, Load } from '../ui/Shared';
import { copy } from './copy';
import { accountAsset, checkRecipients, groupReader, type Asset, type Member } from './read';
import { Approval } from './Shared';
import type { AllocationRequest } from './transactions';
import '../chat/chat.css';

export interface Draft {
  group?: Member;
  asset?: Asset;
}
export type Submit = (request: AllocationRequest, group: Member) => void;

interface Props {
  ctx: FeatureProps;
  suggested: Draft;
  options: Member[];
  cancel: () => void;
  submit: Submit;
  busy: boolean;
}

function AssetPicker({
  ctx,
  asset,
  choose,
}: {
  ctx: FeatureProps;
  asset?: Asset;
  choose: (value: Asset) => void;
}) {
  const t = copy[ctx.lang];
  const [input, setInput] = useState<string>(asset?.address ?? ctx.token);
  const read = groupReader(ctx);
  const pair = useSnapshot(ctx, ['fund-pair'], () =>
    read<Address>('Stake', 'pairAddress', [ctx.token]),
  );
  const valid = isAddress(input) && input !== zeroAddress;
  const query = useSnapshot(
    ctx,
    ['fund-asset', input],
    () => accountAsset(ctx, getAddress(input), ctx.addresses.GroupJoin),
    valid,
  );
  const choices = new Map<Address, string>();
  choices.set(ctx.token, ctx.symbol);
  if (pair.data && pair.data !== zeroAddress) choices.set(getAddress(pair.data), t.pairAsset);
  if (ctx.addresses.WETH9) choices.set(getAddress(ctx.addresses.WETH9), 'WBNB');
  if (asset && !choices.has(getAddress(asset.address)))
    choices.set(getAddress(asset.address), asset.symbol);
  return (
    <div className="gf-gap">
      <h3>{t.chooseAsset}</h3>
      <div className="act-buttons">
        {[...choices].map(([address, label]) => (
          <button
            className="act-secondary"
            key={address}
            aria-pressed={valid && isAddressEqual(input, address)}
            onClick={() => setInput(address)}
          >
            {label}
          </button>
        ))}
      </div>
      <label>
        {t.custom}
        <input
          type="text"
          aria-label={t.custom}
          autoCapitalize="off"
          spellCheck={false}
          value={input}
          onChange={(e) => setInput(e.target.value.trim())}
        />
      </label>
      {!valid ? (
        <p role="alert">{t.invalidToken}</p>
      ) : query.data ? (
        <>
          <Fact label={t.wallet}>
            <Amount asset={query.data} value={query.data.balance} lang={ctx.lang} />
          </Fact>
          <button
            className="cta gf-confirm"
            data-testid="quota-assign"
            onClick={() => choose(query.data)}
          >
            {t.assign}
          </button>
        </>
      ) : query.isError ? (
        <p role="alert">
          {t.noAsset}{' '}
          <button className="link" onClick={() => void query.refetch()}>
            {t.retry}
          </button>
        </p>
      ) : (
        <Load lang={ctx.lang} />
      )}
    </div>
  );
}

interface Entry extends Member {
  input: string;
}

function Recipients({
  ctx,
  group,
  asset,
  submit,
}: {
  ctx: FeatureProps;
  group: Member;
  asset: Asset;
  submit: Submit;
}) {
  const t = copy[ctx.lang];
  const [batch, setBatch] = useState(false);
  const [input, setInput] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const lines = batch ? input : entries.map((entry) => entry.id + ' ' + entry.input).join('\n');
  const { rows, total, errors } = parseAllocations(lines, asset.decimals, group.id, ctx.memberId);
  const ids = rows.map((row) => row.memberId);
  const query = useSnapshot(
    ctx,
    ['quota-recipients', group.id, ...ids],
    () => checkRecipients(ctx, group.id, ids),
    !!rows.length,
  );
  const wallet = useSnapshot(ctx, ['fund-asset', asset.address], () =>
    accountAsset(ctx, asset.address, ctx.addresses.GroupJoin),
  );
  const recipients = query.data;
  const canSubmit =
    !!wallet.data &&
    total > 0n &&
    total <= wallet.data.balance &&
    !errors.size &&
    !!recipients &&
    recipients.every((member) => !member.error);
  const needsApproval = !!wallet.data && wallet.data.allowance < total;
  return (
    <div className="act-stack">
      <div className="act-tabs gf-tabs">
        <button aria-pressed={!batch} onClick={() => setBatch(false)}>
          {t.byMember}
        </button>
        <button aria-pressed={batch} onClick={() => setBatch(true)}>
          {t.paste}
        </button>
      </div>
      {batch ? (
        <label>
          {t.pasteHint}
          <textarea
            rows={5}
            data-testid="quota-batch"
            autoCorrect="off"
            spellCheck={false}
            placeholder={'218 0.5\n443 10'}
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
        </label>
      ) : (
        <div className="chat-section">
          {entries.map((entry, index) => (
            <div className="gf-grant" key={String(entry.id)}>
              <label>
                {entry.name} #{String(entry.id)}
                <input
                  placeholder={t.quantity}
                  inputMode="decimal"
                  data-testid={'quota-amount-' + entry.id}
                  value={entry.input}
                  onChange={(e) =>
                    setEntries(
                      entries.map((item, i) =>
                        i === index ? { ...item, input: e.target.value } : item,
                      ),
                    )
                  }
                />
              </label>
              <button
                aria-label={t.clear + ' #' + entry.id}
                className="icon-button"
                onClick={() => setEntries(entries.filter((person) => person.id !== entry.id))}
              >
                <X size={17} />
              </button>
            </div>
          ))}
          <MemberField
            ctx={ctx}
            selected={entries.map((e) => e.id)}
            select={(person) => setEntries([...entries, { ...person, input: '' }])}
            button={t.newRecipient}
          />
        </div>
      )}
      {!!errors.size && (
        <div role="alert" className="gf-alert">
          {[...errors].map(([line, error]) => (
            <p key={line}>
              {t.line(line)} · {t[error]}
            </p>
          ))}
        </div>
      )}
      {rows.length > 0 &&
        (recipients ? (
          <div>
            {recipients.map((member, i) => {
              const row = rows[i];
              if (member.error)
                return (
                  <p key={row.line} role="alert">
                    {t.line(row.line)} · {t[member.error]}
                  </p>
                );
              return batch ? (
                <Fact key={row.line} label={member.name + ' #' + member.id}>
                  <Amount asset={asset} value={row.amount} exact />
                </Fact>
              ) : null;
            })}
          </div>
        ) : (
          <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
        ))}
      <div className="act-inset">
        <Fact label={t.total} testId="quota-total">
          <Amount asset={asset} value={total} exact />
        </Fact>
        {wallet.data ? (
          <Approval ctx={ctx} amount={total} asset={wallet.data} contract="GroupJoin" />
        ) : (
          <Load lang={ctx.lang} retry={wallet.isError ? () => void wallet.refetch() : undefined} />
        )}
      </div>
      <button
        data-testid="quota-submit"
        className="cta gf-confirm"
        disabled={!canSubmit}
        onClick={() =>
          wallet.data &&
          submit(
            { kind: 'addProviderQuotas', asset: wallet.data, groupId: group.id, rows, prior: [] },
            group,
          )
        }
      >
        {needsApproval ? t.approval : t.provide}
      </button>
    </div>
  );
}

export function Fund({ ctx, suggested, options, cancel, submit, busy }: Props) {
  const t = copy[ctx.lang];
  const [group, setGroup] = useState(suggested.group);
  const [asset, setAsset] = useState<Asset>();
  return (
    <fieldset disabled={busy}>
      <section className="card act-stack">
        <h2>{t.provide}</h2>
        {group ? (
          <div className="gf-title">
            <strong data-testid="quota-group">
              {group.name} #{String(group.id)}
            </strong>
            <button
              className="link"
              onClick={() => {
                setGroup(undefined);
                setAsset(undefined);
              }}
            >
              {t.clear}
            </button>
          </div>
        ) : (
          <>
            {!!options.length && (
              <label>
                {t.selectGroup}
                <select
                  value=""
                  onChange={(e) =>
                    setGroup(options.find((option) => String(option.id) === e.target.value))
                  }
                >
                  <option value="">{t.selectGroup}</option>
                  {options.map((item) => (
                    <option key={String(item.id)} value={String(item.id)}>
                      {item.name} #{String(item.id)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="chat-section">
              <h3>{t.findOwner}</h3>
              <MemberField ctx={ctx} select={setGroup} button={t.selectGroup} />
            </div>
          </>
        )}
        <small>{t.grantRules}</small>
        {group &&
          (asset ? (
            <>
              <div className="gf-title">
                <strong>{asset.symbol}</strong>
                <AddressCopy value={asset.address} lang={ctx.lang} />
                <button className="link" onClick={() => setAsset(undefined)}>
                  {t.selectAsset}
                </button>
              </div>
              <Recipients ctx={ctx} group={group} asset={asset} submit={submit} />
            </>
          ) : (
            <AssetPicker ctx={ctx} asset={suggested.asset} choose={setAsset} />
          ))}
        <button className="link" onClick={cancel}>
          {t.cancel}
        </button>
      </section>
    </fieldset>
  );
}
