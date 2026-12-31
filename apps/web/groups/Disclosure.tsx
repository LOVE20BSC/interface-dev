import { useHistorySnapshot } from '../useBlockQuery';
import { useState } from 'react';
import { isAddressEqual, zeroAddress, type Address } from 'viem';
import { positiveId, type Position } from '../../../packages/protocol/action';
import { readAsset } from '../actions/read';
import { dueMembers, type GroupHistory } from '../actions/historyRead';
import { historyCopy } from '../actions/historyCopy';
import { Amount, Fact, useSnapshot } from '../actions/shared';
import { More } from '../chat/Alerts';
import { MemberField } from '../chat/Members';
import type { FeatureProps } from '../feature';
import { pages } from '../overview/read';
import { AddressCopy, Load } from '../ui/Shared';
import { groupReader, members, page, proposal, type Asset, type Member } from './read';
import { copy } from './copy';
import '../chat/chat.css';
import './groups.css';

interface Props {
  ctx: FeatureProps;
  id: bigint;
  round: bigint;
}
type Participation = GroupHistory['participation'];

// GroupManager records phase histories for community and group totals only. Read
// action-level balances and the active index at the last block of a closed phase.
async function stakeSnapshot(ctx: FeatureProps, id: bigint, phase: bigint) {
  const { token } = ctx;
  const read = groupReader(ctx);
  const [total, asset, [next]] = await Promise.all([
    read<bigint>('GroupManager', 'totalActivationStakeByPhase', [token, phase]),
    readAsset(ctx, token),
    read<[bigint, bigint]>('Phase', 'phaseInfo', [phase + 1n]),
  ]);
  const then = { ...ctx, phase, blockNumber: phase === ctx.phase ? ctx.blockNumber : next - 1n };
  const snapshot = groupReader(then);
  try {
    const [[ids, count], [, actions], stake, locked] = await Promise.all([
      snapshot<[bigint[], bigint]>('GroupManager', 'activeGroupIds', [token, id, 0n, 1n, false]),
      snapshot<[bigint[], bigint]>('GroupManager', 'actionIdsWithActiveGroups', [
        token,
        0n,
        0n,
        false,
      ]),
      snapshot<bigint>('GroupManager', 'activationStakeByActionId', [token, id]),
      snapshot<bigint>('GroupManager', 'totalActivationStake', [token]),
    ]);
    if (locked !== total) throw Error('changed');
    return {
      total,
      asset,
      details: {
        stake,
        first: ids[0],
        count,
        actions,
        blockNumber: then.blockNumber,
      },
    };
  } catch (error) {
    if (phase === ctx.phase) throw error;
    return { total, asset, details: undefined };
  }
}

async function stakeOf(
  ctx: FeatureProps,
  id: bigint,
  phase: bigint,
  group: bigint,
  blockNumber?: bigint,
) {
  const read = groupReader(ctx);
  const key = [ctx.token, id, group];
  const [amount, description, name] = await Promise.all([
    read<bigint>('GroupManager', 'activationStakeByPhaseByGroupId', [ctx.token, phase, group]),
    read<string>('GroupManager', 'groupDescriptionByPhase', [...key, phase]),
    read<string>('MemberNFT', 'memberName', [group]),
  ]);
  if (blockNumber === undefined) return { amount, description, name };
  const snapshot = groupReader({ ...ctx, blockNumber });
  const activation = await snapshot<[boolean, bigint, bigint, Address]>(
    'GroupManager',
    'groupActivation',
    key,
  );
  return { amount, description, name, activation };
}

type StakePageProps = {
  ctx: FeatureProps;
  id: bigint;
  blockNumber: bigint;
  offset: bigint;
  selected?: bigint;
  select: (value: Member) => void;
};

function StakePage(props: StakePageProps) {
  const { ctx, id, blockNumber, offset, selected, select } = props;
  const [expanded, setExpanded] = useState(false);
  const query = useSnapshot(ctx, ['stake-page', id, blockNumber, offset], async () => {
    const snapshot = groupReader({ ...ctx, blockNumber });
    const [ids, count] = await snapshot<[bigint[], bigint]>('GroupManager', 'activeGroupIds', [
      ctx.token,
      id,
      offset,
      8n,
      false,
    ]);
    if (!ids.length && count > offset) throw Error('Incomplete group list');
    return { groups: await members(ctx, ids), count };
  });
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const next = offset + BigInt(query.data.groups.length);
  return (
    <>
      {query.data.groups.map((item) => (
        <button
          key={String(item.id)}
          className="act-secondary"
          aria-pressed={selected === item.id}
          onClick={() => select(item)}
        >
          {item.name} #{String(item.id)}
        </button>
      ))}
      {next < query.data.count &&
        (expanded ? (
          <StakePage {...props} offset={next} />
        ) : (
          <More label={copy[ctx.lang].more} load={() => setExpanded(true)} />
        ))}
    </>
  );
}

function StakeDisclosure({
  ctx: live,
  id,
  defaultGroup,
}: {
  ctx: FeatureProps;
  id: bigint;
  defaultGroup?: bigint;
}) {
  const t = copy[live.lang];
  const [input, setInput] = useState(String(live.phase));
  const [chosen, setChosen] = useState<Member>();
  const phase = positiveId(input);
  const ctx = useHistorySnapshot(
    live,
    phase && phase < live.phase ? 'stake:' + id + ':' + phase : undefined,
  );
  const valid = !!phase && phase <= ctx.phase;
  const query = useSnapshot(
    ctx,
    ['stake-summary', id, input],
    () => stakeSnapshot(ctx, id, phase!),
    valid,
  );
  const data = query.data;
  const group = chosen?.id ?? defaultGroup ?? data?.details?.first;
  const detail = useSnapshot(
    ctx,
    ['stake-group', id, input, group ?? 0n, String(data?.details?.blockNumber)],
    () => stakeOf(ctx, id, phase!, group!, data?.details?.blockNumber),
    valid && !!data && !!group,
  );
  if (!valid || !data)
    return (
      <div className="gf-gap">
        <label>
          {t.atPhase}
          <input
            inputMode="numeric"
            data-testid="stake-phase"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
        </label>
        {!valid ? (
          <p role="alert">{t.badPhase}</p>
        ) : (
          <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
        )}
      </div>
    );
  const record = detail.data;
  const activation = record?.activation;
  return (
    <div className="gf-gap" data-testid="stake-disclosure">
      <label>
        {t.atPhase}
        <input
          inputMode="numeric"
          data-testid="stake-phase"
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
      </label>
      <Fact label={t.communityStake} testId="stake-community">
        <Amount value={data.total} asset={data.asset} lang={ctx.lang} />
      </Fact>
      {data.details ? (
        <>
          <Fact label={t.actionCount}>{String(data.details.actions)}</Fact>
          <Fact label={t.actionStake} testId="stake-action">
            <Amount value={data.details.stake} asset={data.asset} lang={ctx.lang} />
          </Fact>
          <Fact label={t.activatedCount}>{String(data.details.count)}</Fact>
          {!!data.details.count && (
            <div className="act-buttons" key={input}>
              <StakePage
                ctx={ctx}
                id={id}
                blockNumber={data.details.blockNumber}
                selected={group}
                select={setChosen}
                offset={0n}
              />
            </div>
          )}
        </>
      ) : (
        <p role="alert">
          {t.noArchive}{' '}
          <button className="link" onClick={() => void query.refetch()}>
            {t.retry}
          </button>
        </p>
      )}
      <div className="chat-section">
        <MemberField ctx={ctx} select={setChosen} button={t.lookupGroup} />
      </div>
      {group &&
        (record ? (
          <div className="act-inset" data-testid="stake-group">
            <h3>
              {record.name} #{String(group)}
            </h3>
            <Fact label={t.groupStake}>
              <Amount value={record.amount} asset={data.asset} lang={ctx.lang} />
            </Fact>
            {activation &&
              (activation[3] === zeroAddress ? (
                <small>{t.noGroupRecord}</small>
              ) : (
                <>
                  <Fact label={activation[0] ? t.active : t.deactivated}>
                    {t.phase(activation[0] ? activation[1] : activation[2])}
                  </Fact>
                  <Fact label={t.executor}>
                    <AddressCopy value={activation[3]} lang={ctx.lang} />
                  </Fact>
                </>
              ))}
            {(!activation || activation[3] !== zeroAddress) && (
              <p className="act-prose">{record.description || t.noDescription}</p>
            )}
          </div>
        ) : (
          <Load lang={ctx.lang} retry={detail.isError ? () => void detail.refetch() : undefined} />
        ))}
    </div>
  );
}

function currentIndex(ctx: FeatureProps, byGroup: boolean, id?: bigint) {
  const read = groupReader(ctx);
  const index = id
    ? byGroup
      ? 'currentMemberIdsByGroupId'
      : 'currentGroupIdsByMemberId'
    : byGroup
      ? 'currentGroupIds'
      : 'currentMemberIds';
  const key = id ? [id] : [];
  return pages<bigint>((offset) => read('GroupJoin', index, [...key, offset, 128n, false]));
}

function CurrentSelect({
  ctx,
  ids,
  value,
  select,
  label,
  testId,
}: {
  ctx: FeatureProps;
  ids: bigint[];
  value: bigint;
  select: (id: bigint) => void;
  label: string;
  testId: string;
}) {
  const t = copy[ctx.lang];
  const [missing, setMissing] = useState(false);
  const offset = Math.floor(ids.indexOf(value) / 8) * 8;
  const visible = ids.slice(offset, offset + 8);
  const query = useSnapshot(ctx, ['current-names', ...visible], () => members(ctx, visible));
  const pick = (id: bigint) => {
    const valid = ids.includes(id);
    setMissing(!valid);
    if (valid) select(id);
  };
  return (
    <div className="gf-gap">
      {query.data ? (
        <label>
          {label} · {ids.length}
          <select
            data-testid={testId}
            value={String(value)}
            onChange={(e) => pick(BigInt(e.target.value))}
          >
            {query.data.map((item) => (
              <option key={String(item.id)} value={String(item.id)}>
                {item.name} #{String(item.id)}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
      )}
      {ids.length > 8 && (
        <>
          <div className="act-row">
            <button className="link" disabled={offset === 0} onClick={() => pick(ids[offset - 8])}>
              {t.previous}
            </button>
            <small>
              {offset + 1}–{offset + visible.length}
            </small>
            <button
              className="link"
              disabled={offset + 8 >= ids.length}
              onClick={() => pick(ids[offset + 8])}
            >
              {t.next}
            </button>
          </div>
          <MemberField
            ctx={ctx}
            button={historyCopy[ctx.lang].show}
            select={(item) => pick(item.id)}
          />
          {missing && <small>{t.noJoined}</small>}
        </>
      )}
    </div>
  );
}

async function currentActions(ctx: FeatureProps, group: bigint, member: bigint) {
  const read = groupReader(ctx);
  const tokens = await pages<Address>((offset) =>
    read('GroupJoin', 'currentTokenAddressesByGroupIdByMemberId', [group, member, ...page(offset)]),
  );
  return Promise.all(
    tokens.map(async (token) => {
      const [community, ids] = await Promise.all([
        read<string>('LOVE20Token', 'symbol', [], token),
        pages<bigint>((offset) =>
          read('GroupJoin', 'currentActionIdsByMemberId', [token, member, ...page(offset)]),
        ),
      ]);
      const actions = await Promise.all(
        ids.map(async (id) => {
          const position = await read<Position>('GroupJoin', 'joinInfo', [
            token,
            ctx.phase - 1n,
            id,
            member,
          ]);
          if (position.groupId !== group) return null;
          const [row, address] = await Promise.all([
            proposal(ctx, token, id),
            read<Address>('GroupJoin', 'joinTokenAddress', [token, id]),
          ]);
          return {
            ...row,
            asset: await readAsset(ctx, address),
            amount: position.ownAmount + position.providerAmount,
          };
        }),
      );
      return { token, community, actions: actions.filter((item) => item !== null) };
    }),
  );
}

export function CurrentMembers({
  ctx,
  group,
  byGroup = true,
}: {
  ctx: FeatureProps;
  group?: bigint;
  byGroup?: boolean;
}) {
  const t = copy[ctx.lang];
  const [first, setFirst] = useState<bigint>();
  const [other, setOther] = useState<bigint>();
  const query = useSnapshot(
    ctx,
    ['participation-index', String(byGroup)],
    () => currentIndex(ctx, byGroup),
    !group,
  );
  const id = group ?? (first && query.data?.includes(first) ? first : query.data?.[0]);
  const people = useSnapshot(
    ctx,
    ['participation-ids', String(byGroup), id ?? 0n],
    () => currentIndex(ctx, byGroup, id!),
    !!id,
  );
  const second = other && people.data?.includes(other) ? other : people.data?.[0];
  const groupId = byGroup ? id : second;
  const memberId = byGroup ? second : id;
  const positions = useSnapshot(
    ctx,
    ['participation-actions', groupId ?? 0n, memberId ?? 0n],
    () => currentActions(ctx, groupId!, memberId!),
    !!groupId && !!memberId,
  );
  if (!group && !query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  if (!id) return <small>{t.noJoined}</small>;
  return (
    <div className="gf-gap">
      {query.data && (
        <CurrentSelect
          ctx={ctx}
          ids={query.data}
          value={id}
          label={byGroup ? t.selectGroup : t.selectedMember}
          testId="current-first"
          select={(value) => {
            setFirst(value);
            setOther(undefined);
          }}
        />
      )}
      {!people.data ? (
        <Load lang={ctx.lang} retry={people.isError ? () => void people.refetch() : undefined} />
      ) : !second ? (
        <small>{t.noJoined}</small>
      ) : (
        <>
          <CurrentSelect
            key={String(id)}
            ctx={ctx}
            ids={people.data}
            value={second}
            label={byGroup ? t.groupMember : t.myGroups}
            testId="current-second"
            select={setOther}
          />
          {positions.data ? (
            positions.data.map((row) => (
              <div key={row.token} className="act-inset" data-testid="current-actions">
                <h3>{row.community}</h3>
                {!isAddressEqual(row.token, ctx.token) && (
                  <AddressCopy value={row.token} lang={ctx.lang} />
                )}
                {row.actions.map((action) => (
                  <a
                    className="act-nav"
                    href={
                      '#/actions?id=' +
                      action.id +
                      '&token=' +
                      row.token +
                      '&chain=' +
                      ctx.client.chain!.id
                    }
                    key={String(action.id)}
                  >
                    <span>
                      {action.title} #{String(action.id)}
                    </span>
                    <strong>
                      <Amount value={action.amount} asset={action.asset} />
                    </strong>
                  </a>
                ))}
              </div>
            ))
          ) : (
            <Load
              lang={ctx.lang}
              retry={positions.isError ? () => void positions.refetch() : undefined}
            />
          )}
        </>
      )}
    </div>
  );
}

function ParticipationSummary({
  ctx,
  id,
  round,
  participation,
  asset,
}: Props & { participation: Participation; asset: Asset }) {
  const t = copy[ctx.lang];
  const { count, total, included, outside, listed } = participation;
  const query = useSnapshot(ctx, ['participation-due', id, round, count, ...outside], () =>
    dueMembers(ctx, id, round, participation),
  );
  const all = count === query.data;
  return (
    <div data-testid="history-participation">
      <Fact label={t.enrolled}>
        <Amount value={total} asset={asset} lang={ctx.lang} />
      </Fact>
      <Fact label={t.availableGroups}>{included.length + outside.length}</Fact>
      <Fact label={t.verificationGroups}>{listed}</Fact>
      {all ? (
        <Fact label={historyCopy[ctx.lang].everyone}>{String(count)}</Fact>
      ) : (
        <>
          <Fact label={t.allMembers}>{String(count)}</Fact>
          {query.data !== undefined ? (
            <Fact label={t.due}>{String(query.data)}</Fact>
          ) : (
            <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />
          )}
        </>
      )}
    </div>
  );
}

export default function GroupDisclosure({
  ctx,
  id,
  round,
  participation,
  first,
  asset,
}: { participation: Participation; first?: bigint; asset: Asset } & Props) {
  const t = copy[ctx.lang];
  const [stake, setStake] = useState(false);
  const [current, setCurrent] = useState(false);
  const [byGroup, setByGroup] = useState(true);
  return (
    <div className="gf-root">
      <ParticipationSummary
        ctx={ctx}
        id={id}
        round={round}
        participation={participation}
        asset={asset}
      />
      {round === ctx.phase - 1n && (
        <>
          <details onToggle={(e) => setStake(e.currentTarget.open)}>
            <summary>{t.stakeDisclosure}</summary>
            {stake && <StakeDisclosure ctx={ctx} id={id} defaultGroup={first} />}
          </details>
          <details onToggle={(e) => setCurrent(e.currentTarget.open)}>
            <summary>{t.currentMembers}</summary>
            {current && (
              <div className="gf-gap">
                <small>{t.allCurrent}</small>
                <div className="act-tabs gf-tabs">
                  <button aria-pressed={byGroup} onClick={() => setByGroup(true)}>
                    {t.byGroup}
                  </button>
                  <button aria-pressed={!byGroup} onClick={() => setByGroup(false)}>
                    {t.byParticipant}
                  </button>
                </div>
                <CurrentMembers ctx={ctx} key={String(byGroup)} byGroup={byGroup} />
              </div>
            )}
          </details>
        </>
      )}
    </div>
  );
}
