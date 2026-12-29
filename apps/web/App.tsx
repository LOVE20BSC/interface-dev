import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ChevronDown, Wallet, WifiOff } from 'lucide-react';
import { getAddress, isAddress } from 'viem';
import { readCommunity, type Community } from '../../packages/chain/community';
import {
  addresses,
  client,
  deployment,
  readClock,
  verifyDeployment,
  type Clock,
} from '../../packages/chain/deployment';
import { local, sendWrite, type Identity } from '../../packages/chain/wallet';
import { copy, roles, type Lang, type Role, type Theme } from './copy';
import { firstIdentity, language, save, saved, theme } from './preferences';
import { Catalog, Navigation, currentPage, isDetail } from './ui/Catalog';
import { Mine } from './ui/Mine';
import { Appearance } from './ui/Appearance';
import { IdentitySheet } from './ui/IdentitySheet';
import { Network } from './ui/Network';
import { Load } from './ui/Shared';
import Overview from './overview/Overview';

const PartnerFlow = lazy(() => import('./partner/PartnerFlow'));
const CommunitySheet = lazy(() => import('./ui/CommunitySheet'));
const PhasePanel = __LOCAL__ ? lazy(() => import('./local/PhasePanel')) : null;
const clockKey = ['clock', addresses.Launch];

function selectedRound(phase: bigint, identity: Identity, hash: string) {
  const request = new URLSearchParams(hash.split('?')[1]).get('round');
  const max = phase > 2n ? phase - 2n : 0n;
  if (request && /^\d{1,78}$/.test(request) && BigInt(request) > 0n && BigInt(request) <= max)
    return BigInt(request);
  if (
    __LOCAL__ &&
    local &&
    (identity.role === 'partner' || identity.role === 'provider') &&
    __SCENARIOS__.round !== '0'
  )
    return BigInt(__SCENARIOS__.round);
  return max;
}

export default function App() {
  const [lang, setLanguage] = useState<Lang>(language);
  const [skin, setSkin] = useState<Theme>(theme);
  const [hash, setHash] = useState(location.hash);
  const [sheet, setSheet] = useState<'identity' | 'community'>();
  const [identity, setIdentity] = useState<Identity | undefined>(firstIdentity);
  const [token, setToken] = useState(() => {
    const last = saved('community');
    return getAddress(last && isAddress(last) ? last : addresses.LOVE20Token);
  });
  const selectedToken = useRef(token);
  const active = useRef(identity);
  const previous = useRef<string | null>(null);
  const page = currentPage();
  const t = copy[lang];
  const query = useQueryClient();
  const network = useQuery({
    queryKey: ['deployment', addresses.Launch],
    queryFn: verifyDeployment,
    staleTime: 60000,
    refetchInterval: 60000,
  });
  const clockRead = useQuery({
    queryKey: clockKey,
    enabled: !!network.data && !network.isError,
    queryFn: () => readClock(query.getQueryData<Clock>(clockKey)),
    refetchInterval: 2500,
    staleTime: 1600,
  });
  const clock = clockRead.data;
  const connected = clock && !clockRead.isError && !network.isError;
  const communityKey = ['community', addresses.Launch, token];
  const activeCommunity = useQuery({
    queryKey: communityKey,
    enabled: !!connected,
    queryFn: () => readCommunity(token, clock!.blockNumber),
    staleTime: 60000,
  });
  const community = activeCommunity.data;
  function selectCommunity(next: Community) {
    selectedToken.current = next.address;
    query.setQueryData(['community', addresses.Launch, next.address], next);
    setToken(next.address);
    save('community', next.address);
  }
  const openIdentity = () => setSheet('identity');
  function selectIdentity(item?: Identity) {
    active.current = item;
    setIdentity(item);
    save('role', item?.role ?? 'none');
    setSheet(undefined);
  }
  useEffect(() => {
    const navigate = (event: HashChangeEvent) => {
      previous.current = new URL(event.oldURL).hash;
      setHash(location.hash);
      setSheet(undefined);
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  useEffect(() => {
    const provider = window.ethereum;
    if (!provider || identity?.role || !identity) return;
    const changed = () => selectIdentity();
    provider.on('accountsChanged', changed);
    provider.on('chainChanged', changed);
    provider.on('disconnect', changed);
    return () => {
      provider.removeListener('accountsChanged', changed);
      provider.removeListener('chainChanged', changed);
      provider.removeListener('disconnect', changed);
    };
  }, [identity]);
  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-Hans' : 'en';
    document.documentElement.dataset.skin = skin;
    document.title = t[page] + ' · LOVE20';
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute(
        'content',
        getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
      );
  }, [lang, skin, t, page]);
  useEffect(() => {
    void query.invalidateQueries({ queryKey: ['partner'] });
  }, [query, clock?.phase]);
  async function refresh() {
    await clockRead.refetch({ throwOnError: true });
    await Promise.all(
      ['partner', 'shares', 'balances', 'overview', 'receipt'].map((key) =>
        query.invalidateQueries({ queryKey: [key] }),
      ),
    );
  }
  function render() {
    if (page === 'apps') return <Catalog lang={lang} />;
    if (page === 'appearance')
      return (
        <Appearance
          lang={lang}
          theme={skin}
          setLang={(next) => {
            setLanguage(next);
            save('language', next);
          }}
          setTheme={(next) => {
            setSkin(next);
            save('theme', next);
          }}
        />
      );
    if (page === 'network')
      return <Network lang={lang} blockNumber={clock?.blockNumber} account={identity?.account} />;
    if (!connected || !clock) {
      if (network.isError || clockRead.isError)
        return (
          <div className="card offline" role="alert">
            <WifiOff size={26} />
            <h2>{t.offline}</h2>
            <p>{t.checkRpc}</p>
            <button
              className="cta"
              onClick={() =>
                void network.refetch().then((next) => {
                  if (next.isSuccess) void clockRead.refetch();
                })
              }
            >
              {t.retry}
            </button>
            <a href="#/network">{t.network}</a>
          </div>
        );
      return <Load lang={lang} />;
    }
    if (page === 'phase' && PhasePanel && local)
      return (
        <PhasePanel
          client={client}
          address={addresses.Phase}
          lang={lang}
          onChange={() => void refresh().catch(() => undefined)}
        />
      );
    if (activeCommunity.isError)
      return (
        <div className="card offline">
          <Load lang={lang} retry={() => void activeCommunity.refetch()} />
          {token !== getAddress(addresses.LOVE20Token) && (
            <button
              className="cta"
              onClick={() => {
                const first = getAddress(addresses.LOVE20Token);
                selectedToken.current = first;
                save('community', first);
                setToken(first);
              }}
            >
              {t.firstToken}
            </button>
          )}
        </div>
      );
    if (!community) return <Load lang={lang} />;
    const context = {
      client,
      addresses,
      token: community.address,
      memberId: identity?.id ?? 0n,
      blockNumber: clock.blockNumber,
      remaining: clock.remaining,
      lang,
    };
    if (page === 'mine')
      return (
        <Mine
          clock={clock}
          community={community}
          lang={lang}
          identity={identity}
          pick={openIdentity}
        />
      );
    if (page === 'partner') {
      if (!identity)
        return (
          <div className="card offline">
            <Wallet size={26} />
            <p>{t.noAccount}</p>
            <button className="cta" onClick={openIdentity}>
              {t.viewRoles}
            </button>
          </div>
        );
      return (
        <PartnerFlow
          {...context}
          initialRound={selectedRound(clock.phase, identity, hash)}
          account={identity.account}
          refreshed={refresh}
          send={(request) =>
            sendWrite(
              identity,
              request,
              () => active.current === identity && selectedToken.current === community.address,
              (tx) => save('tx:' + identity.account, tx),
            )
          }
        />
      );
    }
    if (page === 'actions' || page === 'governance' || page === 'chats')
      return <Overview {...context} section={page} />;
  }
  const showBack = isDetail(page);
  return (
    <div className="phone">
      <header className="app-header">
        {showBack && (
          <button
            className="icon-button back"
            onClick={() => {
              if (previous.current !== null) history.back();
              else location.hash = '/mine';
            }}
            aria-label={t.back}
          >
            <ArrowLeft size={21} />
          </button>
        )}
        <h1>{t[page]}</h1>
        <div className="session">
          <button
            className="token-switch"
            data-testid="community-switch"
            aria-label={t.community}
            title={community?.symbol}
            onClick={() => {
              if (connected && community) setSheet('community');
              else location.hash = '/network';
            }}
          >
            <i className={connected ? 'online' : ''} />
            <span>{community?.symbol ?? 'LOVE20'}</span>
          </button>
          <button
            className="identity-switch"
            data-testid="identity-switch"
            onClick={openIdentity}
            aria-label={t.switch}
          >
            {identity ? (
              <>
                <span>
                  {__LOCAL__ && identity.role ? roles[lang][identity.role as Role] : identity.name}
                </span>
                <b>#{identity.id}</b>
              </>
            ) : (
              <Wallet size={17} />
            )}
            <ChevronDown size={14} />
          </button>
        </div>
      </header>
      {deployment.target === 'test' && (
        <div className="test-channel">
          {t.test} · {deployment.network}
        </div>
      )}
      <main>
        <Suspense fallback={<Load lang={lang} />}>{render()}</Suspense>
      </main>
      <Navigation lang={lang} page={page} />
      {sheet === 'community' && community && clock && (
        <Suspense fallback={null}>
          <CommunitySheet
            current={community}
            blockNumber={clock.blockNumber}
            lang={lang}
            select={selectCommunity}
            close={() => setSheet(undefined)}
          />
        </Suspense>
      )}
      {sheet === 'identity' && (
        <IdentitySheet
          current={identity}
          lang={lang}
          close={() => setSheet(undefined)}
          select={selectIdentity}
        />
      )}
    </div>
  );
}
