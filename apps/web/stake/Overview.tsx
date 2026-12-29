import { ChevronRight, Clock3, Plus } from 'lucide-react';
import { shareOf } from '../../../packages/protocol/voting';
import { NumberValue } from '../ui/NumberValue';
import { copy } from './copy';
import { Fact, Pair, type Context } from './Shared';

export function Overview({ ctx, data, community = false }: { community?: boolean } & Context) {
  const t = copy[ctx.lang];
  const { member, total, fees, canWithdraw, phase } = data;
  const position = community ? total : member;
  if (!position)
    return (
      <button className="cta" onClick={ctx.pick}>
        {t.choose}
      </button>
    );
  const active = !community && !!member && !!phase && !member.requested;
  const staked = active && !!member?.shares;
  const gov = community ? data.totalGov : data.gov;
  const boost = community ? data.totalPower : data.power;
  const display = (value: bigint, decimals = 18) => (
    <NumberValue value={value} decimals={decimals} lang={ctx.lang} />
  );
  return (
    <>
      <section className="card stake-section">
        <div className="stake-row">
          <span>{community ? ctx.symbol : member?.name + ' #' + ctx.memberId}</span>
          <small>
            {t.phase} {String(phase)}
          </small>
        </div>
        <div className="stake-power">
          <div>
            <small>{t.governance}</small>
            <strong data-testid="stake-gov">{display(gov)}</strong>
            {!community && <small>{shareOf(gov, data.totalGov)}</small>}
          </div>
          <div>
            <small>{t.power}</small>
            <strong data-testid="stake-power">{display(boost, data.decimals)}</strong>
            {!community && <small>{shareOf(boost, data.totalPower)}</small>}
          </div>
        </div>
        {!community && (
          <>
            <Fact label={t.voted}>{display(data.voted)}</Fact>
            <Fact label={t.available} id="available">
              {display(data.available)}
            </Fact>
          </>
        )}
        {!!position.firstRound && <Fact label={t.firstRound}>{String(position.firstRound)}</Fact>}
      </section>
      <section className="card stake-section">
        <div className="stake-row">
          <h2>{t.liquidityShares}</h2>
          {active && (
            <a className="link" href="#/stake?view=liquidity" aria-label={t.liquidity}>
              <Plus size={15} />
              {t.add}
            </a>
          )}
        </div>
        <strong className="stake-amount" data-testid="stake-shares">
          {display(position.shares)}
        </strong>
        {community && (
          <Fact label={t.totalLp} id="total-lp">
            {display(total.totalLp)}
          </Fact>
        )}
        <Fact label={t.withdrawable} id="withdrawable">
          {display(community ? total.withdrawable : data.memberLp)}
        </Fact>
        <Pair ctx={ctx} data={data} {...position} id="assets" format={display} />
        {community && (
          <>
            <Fact label={t.fee} id="fee">
              {display(total.fee)}
            </Fact>
            <Pair
              ctx={ctx}
              data={data}
              amount={fees?.amount ?? 0n}
              parentAmount={fees?.parentAmount ?? 0n}
              id="fees"
              format={display}
            />
          </>
        )}
      </section>
      <section className="card stake-section">
        <div className="stake-row">
          <h2>{t.boostShares}</h2>
          {staked && (
            <a className="link" href="#/stake?view=boost" aria-label={t.boost}>
              <Plus size={15} />
              {t.add}
            </a>
          )}
        </div>
        <strong className="stake-amount" data-testid="stake-boost">
          {display(position.boost, data.decimals)} <small>{ctx.symbol}</small>
        </strong>
      </section>
      {!community && member && !!member.shares && (
        <section className="card stake-section">
          <Fact label={t.period} id="duration">
            {String(member.period)} {t.phases}{' '}
            {staked && member.period < data.max && (
              <a className="link" aria-label={t.extend} href="#/stake?view=extend">
                {t.raise}
              </a>
            )}
          </Fact>
          {!!member.requested && (
            <>
              <Fact label={t.requested}>{String(member.requested)}</Fact>
              <Fact label={t.earliest} id="earliest">
                {String(member.requested + member.period + 1n)} ·{' '}
                {canWithdraw ? t.ready : t.waiting}
              </Fact>
            </>
          )}
          {!!phase && (!member.requested || canWithdraw) && (
            <a className="cta" href={'#/stake?view=' + (canWithdraw ? 'withdraw' : 'unlock')}>
              <Clock3 size={16} />
              {canWithdraw ? t.withdraw : t.unlock}
            </a>
          )}
        </section>
      )}
      <section className="card stake-links">
        {staked && (
          <>
            <a href="#/stake?view=merge">
              {t.merge}
              <ChevronRight size={16} />
            </a>
            <a href="#/stake?view=abandon">
              {t.abandon}
              <ChevronRight size={16} />
            </a>
          </>
        )}
        <a href={'#/stake?view=history' + (community ? '&scope=community' : '')}>
          {t.history}
          <ChevronRight size={16} />
        </a>
      </section>
    </>
  );
}
