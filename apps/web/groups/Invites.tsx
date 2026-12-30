import { useState } from 'react';
import { ChevronRight, Copy } from 'lucide-react';
import { isAddressEqual } from 'viem';
import { invitation, usable, type Grant } from '../../../packages/protocol/groups';
import { Amount, Fact, useSnapshot } from '../actions/shared';
import type { FeatureProps } from '../feature';
import { Load } from '../ui/Shared';
import { copy } from './copy';
import { compatibleActions, type Asset, type Choice, type NamedGrant } from './read';

export function GrantAmounts({
  ctx,
  asset,
  grant,
}: {
  ctx: FeatureProps;
  asset: Asset;
  grant: NamedGrant;
}) {
  const t = copy[ctx.lang];
  const binding = grant.binding;
  return (
    <div data-testid="quota-amounts">
      <Fact label={t.unused}>
        <Amount asset={asset} value={grant.unusedAmount} lang={ctx.lang} />
      </Fact>
      <Fact label={t.used}>
        <Amount asset={asset} value={grant.usedAmount} lang={ctx.lang} />
      </Fact>
      <Fact label={t.granted}>
        <Amount asset={asset} value={grant.quotaAmount} lang={ctx.lang} />
      </Fact>
      {binding && (
        <Fact label={t.actionBound}>
          <a className="link" href={'#/actions?id=' + binding.id + '&token=' + binding.token}>
            {binding.title} #{String(binding.id)}
          </a>
          {!isAddressEqual(binding.token, ctx.token) && <small>{binding.token}</small>}
        </Fact>
      )}
    </div>
  );
}

function ChoiceSummary({
  ctx,
  asset,
  grant,
  choice,
}: {
  ctx: FeatureProps;
  asset: Asset;
  grant: Grant;
  choice: Choice;
}) {
  const t = copy[ctx.lang];
  const { reason, limit } = usable(choice, grant);
  return (
    <div>
      <Fact label={t.available}>
        <Amount value={limit} asset={asset} lang={ctx.lang} />
      </Fact>
      <Fact label={t.minimum}>
        <Amount value={choice.minimum} asset={asset} lang={ctx.lang} />
      </Fact>
      {reason && <small>{t[reason]}</small>}
    </div>
  );
}

function useChoices(ctx: FeatureProps, asset: Asset, grant: Grant) {
  const { groupId, memberId } = grant;
  return useSnapshot(ctx, ['quota-actions', groupId, asset.address, memberId], () =>
    compatibleActions(ctx, groupId, asset.address, memberId),
  );
}

export function ActionChoices({
  ctx,
  asset,
  grant,
}: {
  ctx: FeatureProps;
  asset: Asset;
  grant: NamedGrant;
}) {
  const t = copy[ctx.lang];
  const query = useChoices(ctx, asset, grant);
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  if (!query.data.length) return <small>{t.noActions}</small>;
  const options = query.data
    .map((choice) => ({ choice, limit: usable(choice, grant).limit }))
    .sort((a, b) => Number(!!b.limit) - Number(!!a.limit));
  return (
    <div className="act-inset gf-gap">
      <small>{t.shareInfo}</small>
      {options.map(({ choice, limit }) => {
        const link = invitation(
          ctx.client.chain!.id,
          choice,
          grant.groupId,
          grant.providerId,
          grant.memberId,
        );
        const title = choice.title + ' #' + choice.id;
        return (
          <div key={link} className="gf-block" data-testid={'quota-choice-' + choice.id}>
            {limit ? (
              <a className="act-nav" href={link}>
                <span>{title}</span>
                <ChevronRight size={16} />
              </a>
            ) : (
              <h3>{title}</h3>
            )}
            {!isAddressEqual(choice.token, ctx.token) && (
              <small>
                {choice.community} · {choice.token}
              </small>
            )}
            <ChoiceSummary ctx={ctx} asset={asset} grant={grant} choice={choice} />
          </div>
        );
      })}
    </div>
  );
}

function CopyInvitation({ ctx, href }: { ctx: FeatureProps; href: string }) {
  const t = copy[ctx.lang];
  const [state, setState] = useState<'copied' | 'manual'>();
  const url = new URL(href, location.href).href;
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
      setState('copied');
    } catch {
      setState('manual');
    }
  }
  return (
    <>
      <button className="gf-link" data-testid="invite-copy" onClick={copyLink}>
        <Copy size={16} />
        {state === 'copied' ? t.copied : t.share}
      </button>
      {state === 'manual' && (
        <label>
          {t.manual}
          <textarea
            data-testid="invite-url"
            readOnly
            value={url}
            onFocus={(e) => e.target.select()}
            ref={(el) => {
              if (el) {
                el.focus();
                el.select();
              }
            }}
          />
        </label>
      )}
    </>
  );
}

export function Invitations({
  ctx,
  asset,
  grant,
  suggested,
}: {
  ctx: FeatureProps;
  asset: Asset;
  grant: Grant;
  suggested?: bigint;
}) {
  const t = copy[ctx.lang];
  const query = useChoices(ctx, asset, grant);
  const [selected, setSelected] = useState('');
  const [preview, setPreview] = useState(false);
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  if (!query.data.length) return <small>{t.noActions}</small>;
  const link = (choice: Choice) =>
    invitation(ctx.client.chain!.id, choice, grant.groupId, grant.providerId, grant.memberId);
  const action =
    query.data.find((a) => link(a) === selected) ??
    query.data.find(
      (a) => a.id === grant.boundActionId && isAddressEqual(a.token, grant.boundTokenAddress),
    ) ??
    query.data.find((a) => a.id === suggested && isAddressEqual(a.token, ctx.token)) ??
    query.data.find((a) => usable(a, grant).limit) ??
    query.data[0];
  const href = link(action);
  return (
    <div className="gf-gap">
      <label>
        {t.suggest}
        <select
          data-testid="invite-action"
          value={href}
          onChange={(e) => {
            setSelected(e.target.value);
            setPreview(false);
          }}
        >
          {query.data.map((item) => (
            <option key={link(item)} value={link(item)}>
              {item.title} #{String(item.id)} · {item.community}
            </option>
          ))}
        </select>
      </label>
      {!isAddressEqual(ctx.token, action.token) && <small>{action.token}</small>}
      <div className="gf-title">
        <CopyInvitation key={href} ctx={ctx} href={href} />
        <button
          className="link"
          data-testid="invite-preview"
          aria-expanded={preview}
          onClick={() => setPreview(!preview)}
        >
          {t.preview}
        </button>
      </div>
      {preview && (
        <div className="gf-gap">
          <a className="gf-link" data-testid="invite-link" href={href}>
            {action.title} #{String(action.id)}
            <ChevronRight size={16} />
          </a>
          <ChoiceSummary ctx={ctx} asset={asset} grant={grant} choice={action} />
          <small>{t.shareInfo}</small>
        </div>
      )}
    </div>
  );
}
