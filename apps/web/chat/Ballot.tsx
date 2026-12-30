import { useState } from 'react';
import { banThreshold, type Member } from '../../../packages/protocol/chat';
import { compactNumber, sharePercent } from '../../../packages/protocol/numbers';
import type { FeatureProps } from '../feature';
import { NumberValue } from '../ui/NumberValue';
import { Load } from '../ui/Shared';
import { More } from './Alerts';
import { copy } from './copy';
import { reader, namesFor, useChatQuery, type RoomState } from './read';
import { checkConfig, request, useTransaction } from './transactions';

const source = 'GovVotedBanSource';
async function readBallot(ctx: FeatureProps, state: RoomState, target: bigint, size: number) {
  const read = reader(ctx);
  const id = state.id;
  const manager = state.room.manager!;
  const [
    [banned, support, oppose],
    [ids, yes, no, count],
    mine,
    weight,
    total,
    multiplier,
    ratio,
    precision,
  ] = await Promise.all([
    read<[boolean, bigint, bigint]>(source, 'voteStatusBySenderId', [id, target]),
    read<[bigint[], bigint[], bigint[], bigint]>(source, 'votersBySenderId', [
      id,
      target,
      0n,
      BigInt(size),
      true,
    ]),
    ctx.memberId
      ? read<[bigint[], bigint[]]>(source, 'voteWeightsBySenderIdsByVoterId', [
          id,
          [target],
          ctx.memberId,
        ])
      : undefined,
    ctx.memberId ? read<bigint>(manager, 'voteWeight', [id, ctx.memberId]) : undefined,
    read<bigint>(manager, 'totalVoteWeight', [id]),
    read<bigint>(source, 'MIN_SUPPORT_TO_OPPOSE_MULTIPLIER'),
    read<bigint>(source, 'BAN_THRESHOLD_RATIO'),
    read<bigint>(source, 'PRECISION'),
  ]);
  const names = await namesFor(ctx, ids);
  const computed = banThreshold(support, oppose, total, multiplier, ratio, precision);
  return {
    banned,
    support,
    oppose,
    ids,
    yes,
    no,
    count,
    mineFor: mine?.[0][0],
    mineAgainst: mine?.[1][0],
    weight,
    total,
    multiplier,
    ratio,
    precision,
    computed,
    names,
  };
}
export function Ballot({
  ctx,
  state,
  target,
}: {
  ctx: FeatureProps;
  state: RoomState;
  target: Member;
}) {
  const t = copy[ctx.lang];
  const tx = useTransaction(ctx);
  const [size, setSize] = useState(6);
  const [selected, setSelected] = useState<bigint[]>([]);
  const query = useChatQuery(ctx, ['ballot', String(state.id), String(target.id), size], () =>
    readBallot(ctx, state, target.id, size),
  );
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const data = query.data;
  const cast = async (method: string, ...args: unknown[]) => {
    const sent = await tx.send(
      request(ctx, source, method, [state.id, target.id, ...args], checkConfig(state.info)),
    );
    if (sent) setSelected([]);
  };
  return (
    <section className="chat-section">
      <h3>
        {t.managed} · {target.name} #{String(target.id)}
      </h3>
      <p className={data.banned ? 'chat-error' : 'chat-selected'} data-testid="chat-vote-status">
        {data.banned ? t.activeBan : t.noBan}
      </p>
      <div className="card data-card">
        <div>
          <span>{t.support}</span>
          <NumberValue value={data.support} lang={ctx.lang} />
        </div>
        <div>
          <span>{t.against}</span>
          <NumberValue value={data.oppose} lang={ctx.lang} />
        </div>
        <div>
          <span>{t.totalPower}</span>
          <NumberValue value={data.total} lang={ctx.lang} />
        </div>
        {data.weight !== undefined && (
          <div>
            <span>{t.votePower}</span>
            <NumberValue value={data.weight} lang={ctx.lang} />
          </div>
        )}
      </div>
      <small>
        {t.requirements} · {t.support} &gt; {compactNumber(data.multiplier, 0)} × {t.against}{' '}
        {t.threshold} {sharePercent(data.ratio, data.precision)}
      </small>
      {data.computed !== data.banned && <small>{t.recalc}</small>}
      {tx.status}
      {!!ctx.memberId && (
        <>
          <div className="chat-inline">
            <button
              className="cta"
              disabled={tx.busy || !data.weight || data.mineFor === data.weight}
              onClick={() => cast('voteByTargetSenderId', ctx.memberId, true)}
            >
              {t.vote}
            </button>
            <button
              className="cta outline"
              disabled={tx.busy || !data.weight || data.mineAgainst === data.weight}
              onClick={() => cast('voteByTargetSenderId', ctx.memberId, false)}
            >
              {t.oppose}
            </button>
          </div>
          {!!(data.mineFor || data.mineAgainst) && (
            <button
              className="link"
              disabled={tx.busy}
              onClick={() => cast('clearVoteByTargetSenderId', ctx.memberId)}
            >
              {t.withdraw}
            </button>
          )}
        </>
      )}
      {data.count > 0n && (
        <>
          <h3>
            {t.voters} · {String(data.count)}
          </h3>
          <div className="sheet-list">
            {data.ids.map((id, index) => (
              <label className="chat-choice" key={String(id)}>
                <span>
                  {data.names.get(id)} #{String(id)}
                  <small>
                    {data.yes[index] ? t.support : t.against}{' '}
                    {compactNumber(data.yes[index] || data.no[index])}
                  </small>
                </span>
                {ctx.account && (
                  <input
                    type="checkbox"
                    checked={selected.includes(id)}
                    onChange={(e) =>
                      setSelected(
                        e.target.checked
                          ? [...selected, id]
                          : selected.filter((item) => item !== id),
                      )
                    }
                  />
                )}
              </label>
            ))}
          </div>
          {data.count > size && <More label={t.more} load={() => setSize(size + 6)} />}
          {ctx.account && (
            <button
              className="cta outline"
              disabled={tx.busy || !selected.length}
              onClick={() => cast('refreshVotesByTargetSenderId', selected)}
            >
              {t.refresh} ({selected.length})
            </button>
          )}
        </>
      )}
    </section>
  );
}
