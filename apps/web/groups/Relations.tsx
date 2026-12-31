import { useHistorySnapshot } from '../useBlockQuery';
import { useState } from 'react';
import { isAddressEqual } from 'viem';
import { positiveId } from '../../../packages/protocol/action';
import { readAsset } from '../actions/read';
import { Amount, Fact, useSnapshot } from '../actions/shared';
import type { FeatureProps } from '../feature';
import { pages } from '../overview/read';
import { Load } from '../ui/Shared';
import { copy } from './copy';
import { groupReader, members, page, proposal, relationAddress, type Asset } from './read';

async function relationships(ctx: FeatureProps) {
  const { memberId, token } = ctx;
  const read = groupReader(ctx);
  const relation = await relationAddress(ctx);
  const [upstream, downstream, maxDepth] = await Promise.all([
    pages<bigint>((offset) =>
      read(
        'GroupMemberRelation',
        'groupIdsWithParentByMemberId',
        [memberId, ...page(offset)],
        relation,
      ),
    ),
    pages<bigint>((offset) =>
      read(
        'GroupMemberRelation',
        'groupIdsWithChildrenByParentId',
        [memberId, ...page(offset)],
        relation,
      ),
    ),
    read<bigint>('GroupActionExecutor', 'MAX_PROVIDER_LAYERS'),
  ]);
  const groups = await members(ctx, [...new Set([...upstream, ...downstream])]);
  return Promise.all(
    groups.map(async (group) => {
      const key = [group.id, memberId];
      const [[ids, phases, count], children, actions] = await Promise.all([
        read<[bigint[], bigint[], bigint]>(
          'GroupMemberRelation',
          'parentPath',
          [...key, maxDepth],
          relation,
        ),
        pages<{ id: bigint; phase: bigint }>(async (offset) => {
          const [ids, phases, total] = await read<[bigint[], bigint[], bigint]>(
            'GroupMemberRelation',
            'memberIdsByParentId',
            [...key, ...page(offset)],
            relation,
          );
          return [ids.map((id, i) => ({ id, phase: phases[i] })), total];
        }),
        pages<bigint>((offset) =>
          read('GroupManager', 'actionIdsByGroupId', [token, group.id, ...page(offset)]),
        ),
      ]);
      const [parents, people, depths] = await Promise.all([
        members(ctx, ids.slice(0, Number(count))),
        members(
          ctx,
          children.map((c) => c.id),
        ),
        Promise.all(
          actions.map(async (id) => {
            const row = await proposal(ctx, token, id);
            if (!isAddressEqual(row.executor, ctx.addresses.GroupActionExecutor)) return null;
            return {
              ...row,
              depth: await read<bigint>('GroupActionExecutor', 'providerTraceDepth', [token, id]),
            };
          }),
        ),
      ]);
      return {
        group,
        parents: parents.map((p, i) => ({ ...p, phase: phases[i] })),
        children: people.map((p, i) => ({ ...p, phase: children[i].phase })),
        depths: depths.filter((item) => item !== null),
      };
    }),
  );
}

export function Relationships({ ctx }: { ctx: FeatureProps }) {
  const t = copy[ctx.lang];
  const query = useSnapshot(ctx, ['quota-relations'], () => relationships(ctx));
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  return (
    <>
      <section className="card gf-gap">
        <h2>{t.relation}</h2>
        <p>{t.relationInfo}</p>
      </section>
      {query.data.length ? (
        query.data.map(({ group, parents, children, depths }) => (
          <section
            key={String(group.id)}
            className="card act-stack"
            data-testid={'relation-group-' + group.id}
          >
            <h2>
              {group.name} #{String(group.id)}
            </h2>
            {!!parents.length && (
              <div className="act-inset">
                <h3>{t.upstream}</h3>
                {parents.map((p, i) => (
                  <Fact testId={'relation-layer-' + i} key={String(p.id)} label={t.level(i)}>
                    {p.name} #{String(p.id)}
                    <small>{t.phase(p.phase)}</small>
                  </Fact>
                ))}
              </div>
            )}
            {!!children.length && (
              <div>
                <h3>{group.id === ctx.memberId ? t.children : t.childrenProvider}</h3>
                {children.map((p) => (
                  <Fact key={String(p.id)} label={p.name + ' #' + p.id}>
                    {t.phase(p.phase)}
                  </Fact>
                ))}
              </div>
            )}
            {!!depths.length && (
              <details>
                <summary>{t.actionDepth}</summary>
                {depths.map((action) => (
                  <Fact key={String(action.id)} label={action.title + ' #' + action.id}>
                    {String(action.depth)}
                  </Fact>
                ))}
              </details>
            )}
          </section>
        ))
      ) : (
        <p className="notice">{t.emptyRelation}</p>
      )}
    </>
  );
}

async function contributions(ctx: FeatureProps, round: bigint) {
  const { token, memberId } = ctx;
  const read = groupReader(ctx);
  const key = [token, round];
  const [external, owned, asset] = await Promise.all([
    pages<bigint>((offset) =>
      read('GroupActionExecutor', 'groupIdsWithProviderRewardByProviderId', [
        ...key,
        memberId,
        ...page(offset),
      ]),
    ),
    // The provider index only lists external providers. Include the owner's own group from the join snapshot.
    pages<bigint>((offset) =>
      read('GroupJoin', 'actionIdsByGroupId', [...key, memberId, ...page(offset)]),
    ),
    readAsset(ctx, token),
  ]);
  const groups = await members(ctx, owned.length ? [memberId, ...external] : external);
  const result = await Promise.all(
    groups.map(async (group) => {
      const owner = group.id === memberId;
      const scope = [...key, group.id, memberId];
      const [ids, totals] = await Promise.all([
        owner
          ? owned
          : pages<bigint>((offset) =>
              read('GroupActionExecutor', 'actionIdsWithProviderRewardByGroupIdByProviderId', [
                ...scope,
                ...page(offset),
              ]),
            ),
        read<bigint[]>(
          'GroupActionExecutor',
          'totalProviderGeneratedActionRewardsByGroupId',
          scope,
        ),
      ]);
      const rewards = await Promise.all(
        ids.map(async (id) => {
          const [row, [depth, layers]] = await Promise.all([
            proposal(ctx, token, id),
            read<[bigint, bigint[]]>(
              'GroupActionExecutor',
              'providerGeneratedActionRewardsByGroupId',
              [...key, id, group.id, memberId],
            ),
          ]);
          // Beyond trace depth the contract assigns all rewards to the group owner.
          return { ...row, depth, layers: owner ? layers : layers.slice(0, Number(depth)) };
        }),
      );
      const actions = rewards.filter((action) => action.layers.some((value) => value > 0n));
      if (
        totals.some(
          (value, i) => value !== actions.reduce((sum, act) => sum + (act.layers[i] ?? 0n), 0n),
        )
      )
        throw Error('changed');
      if (!actions.length) return null;
      return {
        group,
        owner,
        actions,
        totals: totals.slice(0, Math.max(...actions.map((a) => a.layers.length))),
      };
    }),
  );
  return { asset, groups: result.filter((item) => item !== null) };
}

function Layers({ ctx, layers, asset }: { ctx: FeatureProps; layers: bigint[]; asset: Asset }) {
  return (
    <div className="gf-facts">
      {layers.map((value, i) => (
        <Fact key={i} label={copy[ctx.lang].level(i)}>
          <Amount value={value} asset={asset} lang={ctx.lang} />
        </Fact>
      ))}
    </div>
  );
}

export function Contributions({ ctx }: { ctx: FeatureProps }) {
  const t = copy[ctx.lang];
  const last = ctx.phase > 2n ? ctx.phase - 2n : 0n;
  const [input, setInput] = useState(String(ctx.phase > 3n ? ctx.phase - 3n : last));
  const round = positiveId(input);
  const valid = !!round && round <= last;
  const snapshot = useHistorySnapshot(
    ctx,
    round && round < last ? 'contribution:' + round : undefined,
  );
  const query = useSnapshot(
    snapshot,
    ['quota-contribution', input],
    () => contributions(snapshot, round!),
    valid,
  );
  const data = query.data;
  return (
    <>
      <section className="card act-stack">
        <h2>{t.contribution}</h2>
        <label>
          {t.roundInput}
          <input
            inputMode="numeric"
            data-testid="contribution-round"
            value={input}
            onChange={(event) => setInput(event.target.value)}
          />
        </label>
        <small>{t.contributionInfo}</small>
      </section>
      {!valid ? (
        <p className="notice">{t.notStarted}</p>
      ) : !data ? (
        <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
      ) : !data.groups.length ? (
        <p className="notice">{t.noContribution}</p>
      ) : (
        data.groups.map(({ group, actions, totals, owner }) => (
          <section
            className="card act-stack"
            data-testid={'contribution-group-' + group.id}
            key={String(group.id)}
          >
            <h2>
              {group.name} #{String(group.id)}
            </h2>
            <div className="act-inset" data-testid="contribution-total">
              <h3>{t.groupTotal}</h3>
              <Layers ctx={ctx} asset={data.asset} layers={totals} />
            </div>
            {owner && <small>{t.ownerLayers}</small>}
            {actions.map((action) => (
              <div
                key={String(action.id)}
                className="gf-block"
                data-testid={'contribution-action-' + action.id}
              >
                <h3>
                  {action.title} #{String(action.id)}
                </h3>
                <small>
                  {t.actionDepth} · {String(action.depth)}
                </small>
                <Layers ctx={ctx} asset={data.asset} layers={action.layers} />
              </div>
            ))}
          </section>
        ))
      )}
    </>
  );
}
