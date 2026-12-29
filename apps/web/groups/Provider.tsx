import { useState } from 'react';
import { ChevronRight, Plus } from 'lucide-react';
import { isAddressEqual, type Address } from 'viem';
import { positiveId } from '../../../packages/protocol/action';
import { compactNumber, sharePercent } from '../../../packages/protocol/numbers';
import type { FeatureProps } from '../feature';
import { Amount, Fact, useSnapshot } from '../actions/shared';
import { More } from '../chat/Alerts';
import { MemberField } from '../chat/Members';
import { AddressCopy, Load } from '../ui/Shared';
import { ActionChoices, GrantAmounts, Invitations } from './Invites';
import { Fund, type Draft, type Submit } from './Fund';
import { Impact, ManageQuota } from './ManageQuota';
import { Relationships, Contributions } from './Relations';
import { Receipt, useWrite } from './Shared';
import {
  groupChoices,
  readBook,
  type Bucket,
  type Member,
  type NamedGrant,
  type Book,
} from './read';
import { submitQuota, type Confirmation, type AllocationRequest } from './transactions';
import { copy } from './copy';

function Received({ ctx, bucket }: { ctx: FeatureProps; bucket: Bucket }) {
  const t = copy[ctx.lang];
  const { group, asset, grants } = bucket;
  const [chosen, setChosen] = useState<bigint>();
  return (
    <div className="gf-block act-stack">
      <div className="gf-asset">
        <strong>{asset.symbol}</strong>
        <AddressCopy value={asset.address} lang={ctx.lang} />
      </div>
      {grants.map((grant) => (
        <div
          className="gf-block"
          key={String(grant.providerId)}
          data-testid={'quota-from-' + grant.providerId}
        >
          <h3>{grant.providerId === group.id ? t.owner : grant.name + ' #' + grant.providerId}</h3>
          <GrantAmounts ctx={ctx} asset={asset} grant={grant} />
          {!!grant.unusedAmount && (
            <>
              <button
                className="act-nav"
                data-testid="quota-choose"
                aria-expanded={chosen === grant.providerId}
                onClick={() =>
                  setChosen(chosen === grant.providerId ? undefined : grant.providerId)
                }
              >
                {grant.usedAmount ? t.append : t.selectAction}
                <ChevronRight size={16} />
              </button>
              {chosen === grant.providerId && (
                <ActionChoices ctx={ctx} asset={asset} grant={grant} />
              )}
            </>
          )}
        </div>
      ))}
    </div>
  );
}

interface OfferedProps {
  ctx: FeatureProps;
  bucket: Bucket;
  fund: (draft: Draft) => void;
  select: (grant: NamedGrant) => void;
}

function Offered({ ctx, bucket, fund, select }: OfferedProps) {
  const { asset, group, grants, sums } = bucket;
  const t = copy[ctx.lang];
  const [size, setSize] = useState(6);
  const [member, setMember] = useState<Member>();
  const expanded = size > 6;
  const shown = member
    ? grants.filter((item) => item.memberId === member.id)
    : grants.slice(0, size);
  return (
    <div className="gf-block gf-gap" data-testid={'quota-asset-' + asset.address}>
      <div className="gf-title">
        <strong>{asset.symbol}</strong>
        <AddressCopy value={asset.address} lang={ctx.lang} />
        <button className="link" data-testid="quota-manage" onClick={() => fund({ group, asset })}>
          {t.manageQuota}
        </button>
      </div>
      <div data-testid="quota-sums">
        <Fact label={t.used}>
          <Amount value={sums.used} asset={asset} lang={ctx.lang} />
        </Fact>
        <Fact label={t.granted}>
          <Amount value={sums.total} asset={asset} lang={ctx.lang} />
        </Fact>
        <Fact label={t.idle}>
          <Amount value={sums.unused} asset={asset} lang={ctx.lang} />
        </Fact>
        <Fact label={t.ratio}>{sharePercent(sums.used, sums.total)}</Fact>
        <progress value={Number(sums.percent)} max={10000} aria-label={t.ratio} />
      </div>
      {expanded && (
        <div className="chat-section">
          {member ? (
            <div className="gf-title">
              <strong>
                {member.name} #{String(member.id)}
              </strong>
              <button className="link" onClick={() => setMember(undefined)}>
                {t.clear}
              </button>
            </div>
          ) : (
            <MemberField ctx={ctx} select={setMember} button={t.search} />
          )}
        </div>
      )}
      <div>
        {!shown.length && <p>{t.noProvided}</p>}
        {shown.map((grant) => {
          const { memberId, quotaAmount, usedAmount, binding } = grant;
          const [label, color] = !usedAmount
            ? [t.unusedQuota, 'gf-inactive']
            : usedAmount === quotaAmount
              ? [t.full, 'gf-used']
              : [t.partial, 'gf-partial'];
          return (
            <button
              className="gf-row"
              key={String(memberId)}
              data-testid={'quota-member-' + memberId}
              onClick={() => select(grant)}
            >
              <span>
                <strong>
                  {grant.name} #{String(memberId)}
                </strong>
                {binding && (
                  <small>
                    {binding.title} #{String(binding.id)}
                    {!isAddressEqual(binding.token, ctx.token) && ' · ' + binding.token}
                  </small>
                )}
              </span>
              <span>
                {compactNumber(usedAmount, asset.decimals)} /{' '}
                {compactNumber(quotaAmount, asset.decimals)}
                <small className={color}>{label}</small>
              </span>
              <ChevronRight size={16} />
            </button>
          );
        })}
      </div>
      {!member &&
        size < grants.length &&
        (expanded ? (
          <More label={t.more} load={() => setSize(size + 16)} />
        ) : (
          <button className="link" onClick={() => setSize(size + 16)}>
            {t.all} · {grants.length}
          </button>
        ))}
    </div>
  );
}

type Completion = { request: AllocationRequest; result: Confirmation; group: Member };
function Summary({
  ctx,
  receipt,
  book,
  id,
  close,
}: {
  ctx: FeatureProps;
  receipt: Completion;
  book: Book;
  id?: bigint;
  close: () => void;
}) {
  const { request, result, group } = receipt;
  const { asset, rows, prior, kind } = request;
  const t = copy[ctx.lang];
  const total = rows.reduce((sum, row) => sum + row.amount, 0n);
  const bucket = book.offered.groups
    .get(group.id)
    ?.find((row) => isAddressEqual(row.asset.address, asset.address));
  const added = rows
    .slice(0, 6)
    .map((row) => bucket?.grants.find((g) => g.memberId === row.memberId))
    .filter((g) => g !== undefined);
  return (
    <section className="card act-stack">
      <h2>
        {group.name} #{String(group.id)}
      </h2>
      <Receipt ctx={ctx} asset={asset} kind={kind} result={result}>
        {kind === 'removeProviderQuotas' ? (
          <Impact
            ctx={ctx}
            asset={asset}
            refund={total}
            used={prior[0].usedAmount}
            own={request.own}
          />
        ) : (
          <Fact label={kind === 'addProviderQuotas' ? t.people(rows.length) : t.receive}>
            <Amount value={total} asset={asset} exact />
          </Fact>
        )}
      </Receipt>
      {kind === 'addProviderQuotas' &&
        result.verified &&
        added.map((grant) => (
          <div className="gf-block gf-gap" key={String(grant.memberId)}>
            <h3>
              {grant.name} #{String(grant.memberId)}
            </h3>
            <Invitations ctx={ctx} asset={asset} grant={grant} suggested={id} />
          </div>
        ))}
      <button className="link" data-testid="quota-book" onClick={close}>
        {t.showBook}
      </button>
    </section>
  );
}

type View = 'received' | 'offered' | 'relation' | 'contribution';
interface Props {
  ctx: FeatureProps;
  id?: bigint;
  groupId?: bigint;
}

function Quotas({ ctx, id, groupId }: Props) {
  const t = copy[ctx.lang];
  const [view, setView] = useState<View | undefined>(
    ctx.params.get('tab') === 'offered' ? 'offered' : undefined,
  );
  const [filter, setFilter] = useState<bigint>();
  const [draft, setDraft] = useState<Draft>();
  const [target, setTarget] = useState<{ group: bigint; asset: Address; member: bigint }>();
  const [receipt, setReceipt] = useState<Completion>();
  const book = useSnapshot(ctx, ['quota-book'], () => readBook(ctx));
  const choice = useSnapshot(ctx, ['quota-scope', id ?? 0n, groupId ?? 0n], () =>
    groupChoices(ctx, id, groupId),
  );
  const tx = useWrite(ctx);
  if (choice.data === null) return <p className="notice">{t.invalidScope}</p>;
  if (!choice.data)
    return (
      <Load lang={ctx.lang} retry={choice.isError ? () => void choice.refetch() : undefined} />
    );
  if (!book.data)
    return <Load lang={ctx.lang} retry={book.isError ? () => void book.refetch() : undefined} />;
  const { received, offered } = book.data;
  const { options, selected, asset, action } = choice.data;
  const active =
    view ??
    (!received.groups.size && (offered.groups.size || id || groupId) ? 'offered' : 'received');
  const seen = new Map<bigint, Member>();
  for (const index of [offered, received])
    for (const [key, buckets] of index.groups) seen.set(key, buckets[0].group);
  for (const member of options) seen.set(member.id, member);
  if (selected) seen.set(selected.id, selected);
  const selectedId = filter ?? selected?.id;
  const current = selectedId ? seen.get(selectedId) : undefined;
  const groups = [...seen.values()];
  function reset() {
    setTarget(undefined);
    setDraft(undefined);
    setReceipt(undefined);
    tx.clear();
    window.scrollTo(0, 0);
  }
  const submit: Submit = (request, group) => {
    void tx.send(
      () => submitQuota(ctx, request),
      (result) => {
        reset();
        setView('offered');
        setFilter(group.id);
        setReceipt({ result, request, group });
      },
    );
  };
  const bucket =
    target &&
    offered.groups
      .get(target.group)
      ?.find((row) => isAddressEqual(row.asset.address, target.asset));
  const grant = bucket?.grants.find((item) => item.memberId === target?.member);
  const suggested = asset ? { group: current, asset } : { group: current };
  const index = active === 'offered' ? offered : received;
  const visible = [...index.groups].filter(([key]) => !current || current.id === key);
  return (
    <>
      {tx.status}
      {receipt ? (
        <Summary ctx={ctx} receipt={receipt} book={book.data} close={reset} id={id} />
      ) : draft ? (
        <Fund
          ctx={ctx}
          options={groups}
          suggested={draft}
          submit={submit}
          busy={tx.busy}
          cancel={reset}
        />
      ) : target ? (
        bucket && grant ? (
          <ManageQuota
            ctx={ctx}
            suggested={id}
            group={bucket.group}
            asset={bucket.asset}
            grant={grant}
            submit={submit}
            busy={tx.busy}
            cancel={reset}
          />
        ) : (
          <div className="notice">
            {t.changed}
            <button className="link" onClick={reset}>
              {t.toList}
            </button>
          </div>
        )
      ) : (
        <>
          <nav className="act-tabs gf-tabs">
            <button
              data-testid="quota-received"
              aria-pressed={active === 'received'}
              onClick={() => setView('received')}
            >
              {t.earned}
            </button>
            <button
              data-testid="quota-offered"
              aria-pressed={active === 'offered'}
              onClick={() => setView('offered')}
            >
              {t.offered}
            </button>
          </nav>
          {active === 'relation' ? (
            <Relationships ctx={ctx} />
          ) : active === 'contribution' ? (
            <Contributions ctx={ctx} />
          ) : (
            <>
              {(!!id || !!groupId || !!current) && (
                <section className="card gf-gap">
                  {action && (
                    <h3>
                      {action.title} #{String(action.id)} · {asset.symbol}
                    </h3>
                  )}
                  <label>
                    {t.selectGroup}
                    <select
                      data-testid="quota-filter"
                      value={String(current?.id ?? 0n)}
                      onChange={(e) => setFilter(BigInt(e.target.value))}
                    >
                      <option value="0">{t.allGroups}</option>
                      {groups.map((item) => (
                        <option key={String(item.id)} value={String(item.id)}>
                          {item.name} #{String(item.id)}
                        </option>
                      ))}
                    </select>
                  </label>
                </section>
              )}
              {active === 'offered' && (
                <div className="gf-title gf-heading">
                  <strong data-testid="quota-counts">
                    {t.counts(offered.groups.size, offered.count)}
                  </strong>
                  <button
                    data-testid="quota-new"
                    className="gf-link"
                    onClick={() => {
                      reset();
                      setDraft(suggested);
                    }}
                  >
                    <Plus size={17} />
                    {t.provide}
                  </button>
                </div>
              )}
              {visible.length ? (
                visible.map(([key, buckets]) => (
                  <section
                    className="card act-stack"
                    data-testid={'quota-group-' + key}
                    key={String(key)}
                  >
                    <h2>
                      {buckets[0].group.name} #{String(key)}
                    </h2>
                    {buckets.map((item) =>
                      active === 'offered' ? (
                        <Offered
                          key={item.asset.address}
                          ctx={ctx}
                          bucket={item}
                          fund={(draft) => {
                            reset();
                            setDraft(draft);
                          }}
                          select={(grant) => {
                            reset();
                            setTarget({
                              group: key,
                              asset: item.asset.address,
                              member: grant.memberId,
                            });
                          }}
                        />
                      ) : (
                        <Received key={item.asset.address} ctx={ctx} bucket={item} />
                      ),
                    )}
                  </section>
                ))
              ) : (
                <p className="notice">{active === 'offered' ? t.noProvided : t.noReceived}</p>
              )}
              <section className="card">
                <details>
                  <summary>{t.conditions}</summary>
                  <p>{t.grantRules}</p>
                  <p>{t.shareInfo}</p>
                </details>
                <button
                  className="act-nav"
                  data-testid="quota-relation"
                  onClick={() => {
                    setView('relation');
                    window.scrollTo(0, 0);
                  }}
                >
                  {t.relation}
                  <ChevronRight size={16} />
                </button>
                <button
                  className="act-nav"
                  data-testid="quota-contribution"
                  onClick={() => {
                    setView('contribution');
                    window.scrollTo(0, 0);
                  }}
                >
                  {t.contribution}
                  <ChevronRight size={16} />
                </button>
              </section>
            </>
          )}
        </>
      )}
    </>
  );
}

export default function Provider(ctx: FeatureProps) {
  const t = copy[ctx.lang];
  const id = positiveId(ctx.params.get('id'));
  const group = positiveId(ctx.params.get('group'));
  if ((!id && ctx.params.has('id')) || (!group && ctx.params.has('group')))
    return <p className="notice">{t.invalidScope}</p>;
  return (
    <article className="act-stack act-root gf-root">
      {!ctx.memberId || !ctx.account ? (
        <section className="card act-stack">
          <p>{t.grantRules}</p>
          <p>{t.shareInfo}</p>
          <button className="cta" onClick={ctx.pick}>
            {t.select}
          </button>
        </section>
      ) : (
        <Quotas ctx={ctx} id={id} groupId={group} key={ctx.params.toString()} />
      )}
    </article>
  );
}
