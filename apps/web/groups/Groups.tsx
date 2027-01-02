import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { zeroAddress } from 'viem';
import { positiveId } from '../../../packages/protocol/action';
import type { FeatureProps } from '../feature';
import { Amount, Fact, groupMembersHref, useSnapshot } from '../actions/shared';
import { AddressCopy, Load } from '../ui/Shared';
import { Approval, Nav, Receipt, useWrite } from './Shared';
import { ownerIndex, ownerState, type OwnerState } from './read';
import { submitGroup, type Confirmation, type GroupOperation } from './transactions';
import { copy } from './copy';

function GroupList({ ctx }: { ctx: FeatureProps }) {
  const t = copy[ctx.lang];
  const query = useSnapshot(ctx, ['groups-index'], () => ownerIndex(ctx));
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const { member, asset, actions } = query.data;
  return (
    <>
      <section className="card act-stack">
        <h2>
          {member.name} #{String(member.id)}
        </h2>
        <small>{t.ownerRules}</small>
      </section>
      {actions.length ? (
        <section className="card">
          {actions.map((action) => (
            <a
              key={String(action.id)}
              className="gf-row"
              href={'#/groups?id=' + action.id}
              data-testid={'group-action-' + action.id}
            >
              <span>
                <strong>{action.title}</strong>
                <small>#{String(action.id)}</small>
              </span>
              <span>
                <strong className={action.active ? 'act-good' : ''}>
                  {action.active ? t.active : t.availableToActivate}
                </strong>
                <small>
                  <Amount value={action.stake} asset={asset} />
                </small>
              </span>
              <ChevronRight size={16} />
            </a>
          ))}
        </section>
      ) : (
        <p className="notice">{t.emptyGroups}</p>
      )}
    </>
  );
}

function Manage({ ctx, id }: { ctx: FeatureProps; id: bigint }) {
  const t = copy[ctx.lang];
  const query = useSnapshot(ctx, ['groups-state', id], () => ownerState(ctx, id));
  const [edit, setEdit] = useState<{
    state: OwnerState;
    description: string;
    kind: GroupOperation;
  }>();
  const [receipt, setReceipt] = useState<{ result: Confirmation; kind: GroupOperation }>();
  const tx = useWrite(ctx);
  if (query.data === null) return <p className="notice">{t.invalidScope}</p>;
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const state = query.data;
  const { asset, member, active, stake, activated, deactivated } = state;
  const bytes = new TextEncoder().encode(edit?.description).length;
  const activating = edit?.kind === 'activateGroup';
  const stopping = edit?.kind === 'deactivateGroup';
  const statusPhase = active ? activated : deactivated;
  const needsApproval = activating && stake > asset.allowance;
  function begin(kind: GroupOperation) {
    tx.clear();
    setReceipt(undefined);
    setEdit({ state, kind, description: state.description });
  }
  function submit() {
    if (!edit) return;
    const { kind, description } = edit;
    void tx.send(
      () => submitGroup(ctx, { ...edit.state, asset }, kind, description),
      (result) => {
        setReceipt({ result, kind });
        setEdit(undefined);
      },
    );
  }
  return (
    <>
      <section className="card act-stack">
        <h2>
          {state.title} <span className="act-id">#{String(id)}</span>
        </h2>
        <div className="gf-title">
          <strong>
            {member.name} #{String(member.id)}
          </strong>
          <div className="gf-count">
            {!!statusPhase && <small>{t.phase(statusPhase)}</small>}
            <span data-testid="group-status" className={active ? 'act-good' : 'act-id'}>
              {active ? t.active : deactivated ? t.deactivated : t.availableToActivate}
            </span>
          </div>
        </div>
        {activating && !!stake && (
          <Approval ctx={ctx} amount={stake} asset={asset} contract="GroupManager" />
        )}
        {(!edit || (activating && !stake)) && (
          <div className="act-inset gf-stake">
            <Fact label={active ? t.staked : t.stake} testId="group-stake">
              <Amount value={stake} asset={asset} lang={ctx.lang} />
            </Fact>
            {!!stake && <AddressCopy lang={ctx.lang} value={asset.address} full />}
          </div>
        )}
        {!active && (
          <small>
            {stake ? t.reclaim : t.samePhase} {state.created >= ctx.phase && t.inactiveTip}
          </small>
        )}
        {!edit && (active || state.description) && (
          <div className="act-inset">
            <div className="act-row">
              <small>{t.description}</small>
              {active && (
                <button
                  className="link"
                  disabled={tx.busy}
                  data-testid="group-edit"
                  onClick={() => begin('setGroupDescription')}
                >
                  {t.changeDescription}
                </button>
              )}
            </div>
            <p className="act-prose" data-testid="group-description">
              {state.description || t.noDescription}
            </p>
          </div>
        )}
        {tx.status}
        {receipt && (
          <Receipt ctx={ctx} result={receipt.result} kind={receipt.kind} asset={asset}>
            {receipt.kind === 'deactivateGroup' && (
              <Fact label={t.receive}>
                <Amount value={stake} asset={asset} exact />
              </Fact>
            )}
          </Receipt>
        )}
        {edit ? (
          <fieldset className="act-stack" disabled={tx.busy}>
            {stopping ? (
              <>
                <p>{t.stopTip}</p>
                <Fact label={t.receive}>
                  <Amount value={stake} asset={asset} exact />
                </Fact>
              </>
            ) : (
              <label>
                {t.description}
                <textarea
                  data-testid="group-input"
                  rows={3}
                  placeholder={t.optional}
                  value={edit.description}
                  onChange={(event) => setEdit({ ...edit, description: event.target.value })}
                  aria-invalid={bytes > 1024}
                />
                <small className={bytes > 1024 ? 'act-warning' : ''}>{bytes} / 1,024 B</small>
              </label>
            )}
            <button
              className="cta gf-confirm"
              data-testid="group-submit"
              disabled={
                bytes > 1024 ||
                (activating && stake > asset.balance) ||
                (edit.kind === 'setGroupDescription' && edit.description === edit.state.description)
              }
              onClick={submit}
            >
              {stopping
                ? t.stopConfirm
                : !activating
                  ? t.save
                  : needsApproval
                    ? t.approval
                    : t.activate}
            </button>
            <button
              className="link"
              onClick={() => {
                setEdit(undefined);
                tx.clear();
              }}
            >
              {t.cancel}
            </button>
          </fieldset>
        ) : (
          !active && (
            <button
              className="cta gf-confirm"
              data-testid="group-activate"
              disabled={tx.busy}
              onClick={() => begin('activateGroup')}
            >
              {t.activate}
            </button>
          )
        )}
      </section>
      {!edit && (
        <section className="card">
          {state.joinAsset !== zeroAddress && (
            <Nav href={groupMembersHref(id, member.id)}>{t.roster}</Nav>
          )}
          {active && ctx.phase > 2n && (
            <Nav
              href={'#/partner?round=' + (ctx.phase - 2n) + '&id=' + id + '&group=' + ctx.memberId}
            >
              {t.partner}
            </Nav>
          )}
          <Nav href={'#/chats?id=' + ctx.memberId}>{state.chat ? t.groupChat : t.activateChat}</Nav>
          <Nav
            href={
              '#/provider?' +
              (state.joinAsset !== zeroAddress ? 'id=' + id + '&' : '') +
              'group=' +
              ctx.memberId +
              '&tab=offered'
            }
          >
            {t.grants}
          </Nav>
          <Nav href={'#/actions?id=' + id + '&tab=history'}>{t.history}</Nav>
        </section>
      )}
      {active && !edit && (
        <section className="card gf-gap">
          <button
            className="gf-danger"
            data-testid="group-deactivate"
            disabled={activated >= ctx.phase || tx.busy}
            onClick={() => begin('deactivateGroup')}
          >
            {t.deactivate}
          </button>
          {activated >= ctx.phase && <small>{t.samePhase}</small>}
        </section>
      )}
      <a href="#/groups" className="gf-link">
        {t.backToGroups}
      </a>
    </>
  );
}

export default function Groups(ctx: FeatureProps) {
  const t = copy[ctx.lang];
  const id = positiveId(ctx.params.get('id'));
  if (!id && ctx.params.has('id')) return <p className="notice">{t.invalidId}</p>;
  return (
    <article className="act-stack act-root gf-root">
      {!ctx.memberId || !ctx.account ? (
        <section className="card act-stack">
          <p>{t.ownerRules}</p>
          <button className="cta" onClick={ctx.pick}>
            {t.select}
          </button>
        </section>
      ) : id ? (
        <Manage key={String(id)} ctx={ctx} id={id} />
      ) : (
        <GroupList ctx={ctx} />
      )}
    </article>
  );
}
