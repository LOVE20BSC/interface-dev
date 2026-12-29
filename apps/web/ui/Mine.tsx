import { useQuery } from '@tanstack/react-query';
import { ChevronRight, CircleDollarSign } from 'lucide-react';
import { addresses, client, type Clock } from '../../../packages/chain/deployment';
import { loadProfile, partnerTotals } from '../../../packages/chain/profile';
import type { Identity } from '../../../packages/chain/wallet';
import type { Community } from '../../../packages/chain/community';
import { copy, type Lang } from '../copy';
import Overview from '../overview/Overview';
import { Catalog } from './Catalog';
import { Load, quantity } from './Shared';

interface Props {
  community: Community;
  lang: Lang;
  clock: Clock;
  identity?: Identity;
  pick: () => void;
}
function Member({
  lang,
  clock,
  identity,
  community,
}: Omit<Props, 'pick' | 'identity'> & { identity: Identity }) {
  const t = copy[lang];
  const { id, account } = identity;
  const { blockNumber, phase } = clock;
  const { address: token, symbol } = community;
  const round = phase > 3n ? phase - 3n : 0n;
  const scope = [addresses.Launch, token, account, String(id), String(phase), clock.hash];
  const balances = useQuery({
    queryKey: ['balances', ...scope],
    queryFn: () => loadProfile(token, account, id, phase, blockNumber),
    placeholderData: (previous) => previous,
  });
  const shares = useQuery({
    queryKey: ['shares', ...scope],
    queryFn: () => partnerTotals(token, id, round, blockNumber),
    placeholderData: (previous) => previous,
  });
  const profile = balances.data;
  const pending = shares.data?.filter(([, x]) => x.pending > 0n);
  return (
    <>
      <section>
        <h2 className="section-title">
          {t.pending}
          {round > 0n && <small>{t.round(round)}</small>}
        </h2>
        {!pending ? (
          <Load lang={lang} retry={shares.isError ? () => void shares.refetch() : undefined} />
        ) : pending.length ? (
          pending.map(([address, entry]) => (
            <a
              key={address}
              className="card pending-share"
              href={'#/partner?round=' + round}
              data-testid="pending-share"
            >
              <CircleDollarSign size={23} />
              <div>
                <span>{t.pendingShare}</span>
                <strong>
                  {quantity(entry.pending, entry.decimals, lang)} <small>{entry.symbol}</small>
                </strong>
              </div>
              <ChevronRight size={19} />
            </a>
          ))
        ) : (
          <a className="card empty-task" href="#/partner">
            {t.emptyTask}
            <ChevronRight size={16} />
          </a>
        )}
      </section>
      <section>
        <h2 className="section-title">
          {t.accountBalance}
          <small>{phase > 0n ? t.phaseLabel(phase) : t.before}</small>
        </h2>
        {profile ? (
          <div className="card profile">
            <div className="asset-amount">
              {quantity(profile.balance, profile.decimals, lang)} <small>{symbol}</small>
            </div>
            <div className="powers">
              <div>
                {t.power}
                <b>{quantity(profile.gov, 18, lang)}</b>
              </div>
              <div>
                {t.boost}
                <b>{quantity(profile.boost, 18, lang)}</b>
              </div>
            </div>
          </div>
        ) : (
          <Load lang={lang} retry={balances.isError ? () => void balances.refetch() : undefined} />
        )}
      </section>
      <section>
        <h2 className="section-title">{t.joined}</h2>
        <Overview
          section="joined"
          client={client}
          addresses={addresses}
          memberId={id}
          token={token}
          lang={lang}
          blockNumber={blockNumber}
          remaining={clock.remaining}
        />
      </section>
    </>
  );
}
export function Mine({ lang, clock, identity, pick, community }: Props) {
  return (
    <>
      <Catalog compact lang={lang} />
      {identity ? (
        <Member
          key={[identity.account, identity.id, community.address, clock.phase].join(':')}
          lang={lang}
          clock={clock}
          identity={identity}
          community={community}
        />
      ) : (
        <button className="cta" onClick={pick}>
          {copy[lang].viewRoles}
        </button>
      )}
    </>
  );
}
