import { useState } from 'react';
import { ChevronRight, Check } from 'lucide-react';
import { isAddress, isAddressEqual, zeroAddress, type Address } from 'viem';
import type { Member } from '../../../packages/protocol/chat';
import type { FeatureProps } from '../feature';
import { Load } from '../ui/Shared';
import { MemberField, Tags } from './Members';
import { More } from './Alerts';
import { copy } from './copy';
import { reader, namesFor, useChatQuery, type Page, type RoomState } from './read';
import { checkConfig, request, useTransaction, type Transaction } from './transactions';
import { Ballot } from './Ballot';

type Props = { ctx: FeatureProps; state: RoomState };
type List = 'admins' | 'members' | 'banned';
const operations = {
  admins: ['GroupAdmin', 'addAdmins', 'removeAdmins'],
  members: ['GroupMember', 'addMemberIds', 'removeMemberIds'],
  banned: ['GroupChatBanList', 'banBySenderIds', 'unbanBySenderIds'],
} as const;
function edit({ ctx, state }: Props, list: List, add: boolean, ids: bigint[]) {
  const [contract, insert, remove] = operations[list];
  return request(
    ctx,
    contract,
    add ? insert : remove,
    [state.id, ctx.memberId, ids],
    checkConfig(state.info),
  );
}

export function Moderate({ ctx, state, target }: Props & { target: Member }) {
  const t = copy[ctx.lang];
  const tx = useTransaction(ctx);
  const query = useChatQuery(
    ctx,
    ['moderate', String(state.id), String(target.id)],
    async () => {
      const read = reader(ctx);
      const [[listed, , by], [, reason]] = await Promise.all([
        read<[boolean[], Address[], bigint[]]>('GroupChatBanList', 'senderIdBanDetails', [
          state.id,
          [target.id],
        ]),
        read<[boolean, number]>('GroupChat', 'canPost', [state.id, target.id]),
      ]);
      return { listed: listed[0], operator: by[0], reason };
    },
    state.operator,
  );
  if (state.governed) return <Ballot ctx={ctx} state={state} target={target} />;
  if (!state.operator || target.id === state.id) return null;
  const data = query.data;
  if (!data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  return (
    <div className="chat-section">
      <p>
        {t.rejected[data.reason]}{' '}
        {data.listed && (
          <small>
            {t.setBy} #{String(data.operator)}
          </small>
        )}
      </p>
      {state.listed || data.listed ? (
        <button
          className="cta outline"
          data-testid="chat-mute"
          disabled={tx.busy}
          onClick={() => tx.send(edit({ ctx, state }, 'banned', !data.listed, [target.id]))}
        >
          {data.listed ? t.unban : t.ban}
        </button>
      ) : (
        <>
          <small>{t.banHelp}</small>
          {state.owner && (
            <button
              className="cta outline"
              disabled={tx.busy}
              onClick={() =>
                tx.send(
                  request(
                    ctx,
                    'GroupChat',
                    'setBanSource',
                    [state.id, ctx.memberId, ctx.addresses.AdminBanSource],
                    checkConfig(state.info),
                  ),
                )
              }
            >
              {t.enable}
            </button>
          )}
        </>
      )}
      {tx.status}
    </div>
  );
}

async function members(ctx: FeatureProps, groupId: bigint, list: List, size: number) {
  const read = reader(ctx);
  const args = [groupId, 0n, BigInt(size), true];
  let ids: bigint[], total: bigint;
  let by: bigint[] = [];
  if (list === 'admins') {
    ids = await read<bigint[]>('GroupAdmin', 'adminIds', [groupId]);
    total = BigInt(ids.length);
  } else if (list === 'members') {
    [ids, total] = await read<Page<bigint>>('GroupMember', 'memberIds', args);
  } else {
    [ids, , by, total] = await read<[bigint[], Address[], bigint[], bigint]>(
      'GroupChatBanList',
      'senderIdBanList',
      args,
    );
  }
  const names = await namesFor(ctx, [...ids, ...by]);
  return { ids, total, by, names };
}
function Directory({ ctx, state, list }: Props & { list: List }) {
  const t = copy[ctx.lang];
  const [size, setSize] = useState(6);
  const [adding, setAdding] = useState<Member[]>([]);
  const [selected, setSelected] = useState<bigint[]>([]);
  const tx = useTransaction(ctx);
  const query = useChatQuery(ctx, ['directory', String(state.id), list, size], () =>
    members(ctx, state.id, list, size),
  );
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const { ids, total, by, names } = query.data;
  const canEdit = list === 'admins' ? state.owner : state.operator;
  const remove = async () => {
    if (await tx.send(edit({ ctx, state }, list, false, selected))) setSelected([]);
  };
  const submit = async () => {
    if (
      await tx.send(
        edit(
          { ctx, state },
          list,
          true,
          adding.map((item) => item.id),
        ),
      )
    )
      setAdding([]);
  };
  const blocklist = list === 'banned';
  return (
    <div className="chat-section">
      <h3>
        {t[list]} · {String(total)}
        {list === 'admins' && ' / ' + state.maxAdmins}
      </h3>
      {blocklist && !state.listed && <small>{t.banHelp}</small>}
      {canEdit && (!blocklist || state.listed) && (
        <>
          <MemberField
            ctx={ctx}
            selected={[...ids, ...adding.map((item) => item.id)]}
            limit={list === 'admins' ? state.maxAdmins : undefined}
            select={(member) => {
              setAdding([...adding, member]);
              tx.reset();
            }}
          />
          {adding.length > 0 && (
            <>
              <div className="chat-tags">
                <Tags
                  items={adding}
                  remove={(id) => setAdding(adding.filter((item) => item.id !== id))}
                />
              </div>
              <button
                className="cta"
                data-testid="chat-confirm-add"
                disabled={tx.busy}
                onClick={submit}
              >
                {blocklist ? t.ban : t.confirm} ({adding.length})
              </button>
            </>
          )}
        </>
      )}
      {tx.status}
      {ids.length > 0 ? (
        <div className="sheet-list">
          {ids.slice(0, size).map((id, index) => (
            <label className="chat-choice" key={String(id)}>
              <span>
                {names.get(id)} #{String(id)}
                {by[index] && (
                  <small>
                    {t.setBy} {names.get(by[index])} #{String(by[index])}
                  </small>
                )}
              </span>
              {canEdit && (
                <input
                  type="checkbox"
                  checked={selected.includes(id)}
                  onChange={(e) =>
                    setSelected(
                      e.target.checked ? [...selected, id] : selected.filter((item) => item !== id),
                    )
                  }
                />
              )}
            </label>
          ))}
        </div>
      ) : (
        <p className="notice">{t.empty}</p>
      )}
      {total > size && <More label={t.more} load={() => setSize(size + 6)} />}
      {selected.length > 0 && (
        <button
          className="cta outline"
          data-testid="chat-remove"
          disabled={tx.busy}
          onClick={remove}
        >
          {blocklist ? t.unban : t.remove} ({selected.length})
        </button>
      )}
    </div>
  );
}

function Plugin({ ctx, state, before, tx }: Props & { before: boolean; tx: Transaction }) {
  const t = copy[ctx.lang];
  const initial = before ? state.info.beforePostPlugin : state.info.afterPostPlugin;
  const [value, setValue] = useState(
    isAddressEqual(initial, zeroAddress) ? '' : initial.toString(),
  );
  const next = value.trim() || zeroAddress;
  const valid = isAddress(next);
  return (
    <div className="chat-field">
      <label>
        {before ? t.before : t.after}
        <input placeholder={t.address} value={value} onChange={(e) => setValue(e.target.value)} />
      </label>
      {!valid && <small role="alert">{t.invalid}</small>}
      <div className="chat-inline">
        <button className="link" onClick={() => setValue('')}>
          {t.clear}
        </button>
        <button
          className="cta outline"
          disabled={tx.busy || !valid || isAddressEqual(initial, next as Address)}
          onClick={() =>
            tx.send(
              request(
                ctx,
                'GroupChat',
                before ? 'setBeforePostPlugin' : 'setAfterPostPlugin',
                [state.id, ctx.memberId, next],
                checkConfig(state.info),
              ),
            )
          }
        >
          {t.save}
        </button>
      </div>
    </div>
  );
}

export function Manage({ ctx, state, search }: Props & { search: () => void }) {
  const t = copy[ctx.lang];
  const [tab, setTab] = useState<List | 'plugins' | 'scope' | 'managed'>();
  const [target, setTarget] = useState<Member>();
  const tx = useTransaction(ctx);
  const { info, id, room } = state;
  const source = info.scopeSource;
  const options = [
    [zeroAddress, t.everyoneScope],
    [ctx.addresses.GroupMemberScopeSource, t.memberScope],
    [ctx.addresses.GroupJoinScopeSource, t.joinScope],
  ] as const;
  const scopeName =
    options.find(([address]) => isAddressEqual(address, source))?.[1] ?? t.otherScope;
  const change = (method: string, value: Address | boolean) =>
    tx.send(request(ctx, 'GroupChat', method, [id, ctx.memberId, value], checkConfig(info)));
  const query = useChatQuery(
    ctx,
    ['recent', room.manager],
    () => reader(ctx)<bigint>(room.manager!, 'RECENT_ROUNDS'),
    !!room.action,
  );
  const back = () => {
    setTab(undefined);
    setTarget(undefined);
    tx.reset();
  };
  const settings = (key: NonNullable<typeof tab>, detail?: string) => (
    <button
      className="sheet-row"
      data-testid={'chat-' + key}
      onClick={() => {
        tx.reset();
        setTab(key);
      }}
    >
      <span className="sheet-description">
        {t[key]}
        {detail && <small>{detail}</small>}
      </span>
      <ChevronRight size={16} />
    </button>
  );
  if (tab)
    return (
      <div className="chat-section">
        <button className="link chat-option" onClick={back}>
          ‹ {t.settings}
        </button>
        {tab === 'plugins' ? (
          <>
            <Plugin ctx={ctx} state={state} tx={tx} before />
            <Plugin ctx={ctx} state={state} tx={tx} before={false} />
          </>
        ) : tab === 'scope' ? (
          <>
            <h3>{t.scope}</h3>
            {options.map(([address, label]) => (
              <button
                className="chat-option"
                key={address}
                disabled={tx.busy || isAddressEqual(address, source)}
                onClick={() => change('setScopeSource', address)}
              >
                {label}
                {isAddressEqual(address, source) && <Check size={16} />}
              </button>
            ))}
            <h3>{t.banSource}</h3>
            <p>
              {state.listed
                ? t.adminSource
                : isAddressEqual(info.banSource, zeroAddress)
                  ? t.disabled
                  : t.otherScope}
            </p>
            <button
              className="cta outline"
              disabled={tx.busy}
              onClick={() =>
                change('setBanSource', state.listed ? zeroAddress : ctx.addresses.AdminBanSource)
              }
            >
              {state.listed ? t.disable : t.enable}
            </button>
          </>
        ) : tab === 'managed' ? (
          <>
            <MemberField ctx={ctx} select={setTarget} button={t.managed} />
            {target && <Ballot key={String(target.id)} ctx={ctx} state={state} target={target} />}
          </>
        ) : (
          <Directory ctx={ctx} state={state} list={tab} />
        )}
        {tx.status}
      </div>
    );
  const rules = {
    TokenMainManager: t.tokenMain,
    TokenGovManager: t.tokenGov,
    GroupActionMainManager: t.actionMain,
    GroupActionGovManager: t.actionGov,
  };
  return (
    <div className="chat-section">
      <strong>
        {room.title} #{String(id)}
      </strong>
      <small>
        {room.manager ? rules[room.manager] : scopeName}
        {query.data && ' · ' + t.recent + ' ' + query.data}
      </small>
      <div className="sheet-list">
        <button className="sheet-row" onClick={search}>
          {t.search}
          <ChevronRight size={16} />
        </button>
        {state.governed && settings('managed')}
        {!room.manager && (
          <>
            {settings('admins')}
            {settings('members')}
            {settings('banned', state.listed ? t.adminSource : t.disabled)}
          </>
        )}
        {state.owner && (
          <>
            {settings('scope', scopeName)}
            {settings('plugins')}
          </>
        )}
      </div>
      {state.owner && (
        <button
          className="cta outline"
          data-testid="chat-toggle-post"
          disabled={tx.busy}
          onClick={() => change('setPostingAllowed', !info.postingAllowed)}
        >
          {info.postingAllowed ? t.pause : t.resume}
        </button>
      )}
      {tx.status}
    </div>
  );
}
