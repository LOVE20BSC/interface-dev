import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ChevronDown, Wallet, WifiOff } from 'lucide-react';
import { getAddress, isAddress, isAddressEqual, type Address } from 'viem';
import { readCommunity, type Community } from '../../packages/chain/community';
import {
  addresses,
  client,
  deployment,
  identities,
  nftAbi,
  owner,
  readClock,
  verifyDeployment,
  type Clock,
} from '../../packages/chain/deployment';
import {
  isWalletCheckError,
  local,
  sendWrite,
  verifyWalletAccount,
  watchWalletChanges,
  type Identity,
  type WalletMismatch,
} from '../../packages/chain/wallet';
import type { WalletReadError } from '../../packages/chain/walletNetwork';
import { copy, roles, type Lang, type Role, type Theme } from './copy';
import {
  firstIdentity,
  language,
  save,
  saved,
  saveWalletHint,
  theme,
  walletHint,
} from './preferences';
import { Catalog, Navigation, currentPage, isDetail } from './ui/Catalog';
import { Mine } from './ui/Mine';
import { Appearance } from './ui/Appearance';
import { IdentitySheet } from './ui/IdentitySheet';
import { WalletCheckSheet } from './ui/WalletRpc';
import { Network } from './ui/Network';
import { ReleaseNotice, useReleaseCheck } from './ui/Release';
import { Load } from './ui/Shared';
import type { FeatureProps } from './feature';
import { remember } from './receipts';
const TokenPage = lazy(() => import('./community/Token'));
const Maintain = lazy(() => import('./community/Maintain'));
const LaunchPage = lazy(() => import('./community/Launch'));
const Rewards = lazy(() => import('./rewards/Rewards'));
const Airdrop = lazy(() => import('./community/Airdrop'));
const StakePage = lazy(() => import('./stake/Stake'));
const SwapPage = lazy(() => import('./dex/Swap'));
const PoolsPage = lazy(() => import('./dex/Pools'));
const AssetsPage = lazy(() => import('./assets/Assets'));
const TransferPage = lazy(() => import('./assets/Transfer'));
const ApprovalPage = lazy(() => import('./assets/Approval'));
const Governance = lazy(() => import('./governance/Governance'));
const HistoryPage = lazy(() => import('./ui/History'));

const Actions = lazy(() => import('./actions/Actions'));
const Nft = lazy(() => import('./identity/Nft'));
const Verify = lazy(() => import('./verify/Verify'));
const Groups = lazy(() => import('./groups/Groups'));
const Provider = lazy(() => import('./groups/Provider'));
const Chats = lazy(() => import('./chat/Chats'));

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
    __E2E__ &&
    (identity.role === 'partner' || identity.role === 'provider') &&
    __SCENARIOS__.round !== '0'
  )
    return BigInt(__SCENARIOS__.round);
  return max;
}

function actionCommunity(hash: string) {
  const [path, search] = hash.split('?');
  if (path !== '#/actions') return;
  const params = new URLSearchParams(search);
  if (params.has('chain') && params.get('chain') !== String(deployment.chainId)) return;
  const address = params.get('token');
  if (address && isAddress(address)) return getAddress(address);
}

async function restoredMember(account: Address, id: bigint, blockNumber: bigint) {
  if (!id || !isAddressEqual(await owner(id, blockNumber), account)) return;
  const name = await client.readContract({
    address: addresses.MemberNFT,
    abi: nftAbi,
    functionName: 'memberName',
    args: [id],
    blockNumber,
  });
  return { account, id, name };
}

export default function App() {
  const [lang, setLanguage] = useState<Lang>(language);
  const [skin, setSkin] = useState<Theme>(theme);
  const [hash, setHash] = useState(location.hash);
  const [sheet, setSheet] = useState<'identity' | 'community'>();
  const [walletIssue, setWalletIssue] = useState<WalletMismatch | WalletReadError>();
  const [writes, setWrites] = useState(0);
  const release = useReleaseCheck();
  const [remembered, setRemembered] = useState(walletHint);
  const [identity, setIdentity] = useState<Identity | undefined>(() =>
    remembered ? undefined : firstIdentity(),
  );
  const [token, setToken] = useState(() => {
    const last = actionCommunity(hash) ?? saved('community');
    return getAddress(last && isAddress(last) ? last : addresses.LOVE20Token);
  });
  const selectedToken = useRef(token);
  const active = useRef(identity);
  const [restore] = useState(() => identity);
  const previous = useRef<string | null>(null);
  const testing = local;
  const page = currentPage(testing);
  const params = new URLSearchParams(hash.split('?')[1]);
  if (page === 'create') params.set('view', 'create');
  const t = copy[lang];
  const title = page === 'governance' && params.get('view') === 'endorse' ? t.nominate : t[page];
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
    queryFn: async () => {
      const previous = query.getQueryData<Clock & { rewind?: string }>(clockKey);
      const next = await readClock(previous);
      if (previous && next.hash !== previous.hash && next.blockNumber <= previous.blockNumber) {
        return { ...next, rewind: next.hash };
      }
      return { ...next, rewind: previous?.rewind };
    },
    refetchInterval: 2500,
    staleTime: 1600,
  });
  const clock = clockRead.data;
  async function latestClock() {
    const { data } = await clockRead.refetch({ cancelRefetch: false, throwOnError: true });
    if (!data) throw Error('missing clock');
    return data;
  }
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
    if (next.address !== token && hash.includes('?')) location.hash = '/' + page;
  }
  function openIdentity() {
    setRemembered(undefined);
    setSheet('identity');
  }
  function setSession(item?: Identity) {
    setRemembered(undefined);
    setWalletIssue(undefined);
    active.current = item;
    setIdentity(item);
    saveWalletHint(item);
    if (__E2E__) {
      save('role', item?.role ?? 'none');
      if (item?.role) save('member:' + item.role, String(item.id));
    }
  }
  function walletConnected(account: Address) {
    const current = active.current;
    if (current && !current.role && isAddressEqual(account, current.account)) return;
    setSession({ account, id: 0n, name: '' });
  }
  function selectIdentity(item?: Identity) {
    setSession(item);
    setSheet(undefined);
  }
  useEffect(() => {
    const provider = window.ethereum;
    if (!remembered || !provider || !connected || !clock) return;
    const { account, id } = remembered;
    let cancelled = false;
    const stopWatching = watchWalletChanges(
      provider,
      () => account,
      () => {
        cancelled = true;
        setSession();
      },
    );
    // A refresh never requests access or switches networks. A missing or transferred
    // NFT only clears the selection, not a wallet that is still connected.
    const member = restoredMember(account, id, clock.blockNumber).catch(() => undefined);
    void member.then(async (entry) => {
      if (cancelled) return;
      try {
        await verifyWalletAccount(provider, account);
        if (!cancelled && provider === window.ethereum)
          setSession(entry ?? { account, id: 0n, name: '' });
      } catch {
        if (!cancelled) setSession();
      }
    });
    return () => {
      cancelled = true;
      stopWatching();
    };
  }, [connected, remembered]);
  useEffect(() => {
    if (!__E2E__ || !restore?.role || !connected || active.current !== restore) return;
    const id = saved('member:' + restore.role);
    if (!id || id === String(restore.id)) return;
    let cancelled = false;
    void identities(restore.account)
      .then((members) => {
        if (cancelled || active.current !== restore) return;
        const entry = members.find((m) => String(m.id) === id);
        if (entry) {
          const current = { ...restore, ...entry };
          active.current = current;
          setIdentity(current);
        } else save('member:' + restore.role, String(restore.id));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [restore, connected]);
  useEffect(() => {
    if (community && !activeCommunity.isError && community.address === actionCommunity(hash)) {
      save('community', community.address);
    }
  }, [community, hash, activeCommunity.isError]);
  useEffect(() => {
    const navigate = (event: HashChangeEvent) => {
      const oldHash = new URL(event.oldURL).hash;
      // Round changes and the direct-link fallback replace the current entry.
      if (!oldHash.startsWith('#/rewards?') || !location.hash.startsWith('#/rewards?')) {
        previous.current = oldHash;
      }
      const fromInvite = actionCommunity(location.hash);
      if (fromInvite) {
        selectedToken.current = fromInvite;
        setToken(fromInvite);
      }
      setHash(location.hash);
      setWalletIssue(undefined);
      setSheet(undefined);
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  useEffect(() => {
    const provider = window.ethereum;
    if (!provider || identity?.role || !identity) return;
    const changed = () => {
      if (active.current !== identity) return;
      setSession();
    };
    return watchWalletChanges(provider, () => identity.account, changed);
  }, [identity]);
  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-Hans' : 'en';
    document.documentElement.dataset.skin = skin;
    document.title = title + ' · LOVE20';
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute(
        'content',
        getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
      );
  }, [lang, skin, title]);
  useEffect(() => {
    void query.invalidateQueries({ queryKey: ['partner'] });
  }, [query, clock?.phase]);
  async function refresh() {
    await clockRead.refetch({ throwOnError: true });
    await Promise.all(
      [
        'partner',
        'shares',
        'balances',
        'overview',
        'receipt',
        'reward-summary',
        'history-block',
      ].map((key) => query.invalidateQueries({ queryKey: [key] })),
    );
  }
  const context: FeatureProps | undefined =
    connected && clock && community && !activeCommunity.isError
      ? {
          client,
          addresses,
          token: community.address,
          memberId: identity?.id ?? 0n,
          blockNumber: clock.blockNumber,
          blockHash: clock.hash,
          rewind: clock.rewind,
          latestClock,
          remaining: clock.remaining,
          phase: clock.phase,
          secondsPerBlock: clock.secondsPerBlock,
          recentBlockTime: clock.recentBlockTime,
          lang,
          symbol: community.symbol,
          account: identity?.account,
          params,
          pick: openIdentity,
          refresh,
          longApproval: !!identity && saved('approve:' + identity.account.toLowerCase()) === 'yes',
          async send(request) {
            if (!identity) throw Error('changed');
            const current = () =>
              active.current === identity && selectedToken.current === community.address;
            setWrites((count) => count + 1);
            try {
              return await sendWrite(identity, request, current, (tx, replaced) =>
                remember(identity.account, tx, replaced),
              );
            } catch (error) {
              if (current() && isWalletCheckError(error)) setWalletIssue(error);
              throw error;
            } finally {
              setWrites((count) => count - 1);
            }
          },
        }
      : undefined;
  function render() {
    if (page === 'apps')
      return <Catalog key={hash} lang={lang} member={identity?.id} testing={testing} />;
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
      return (
        <Network
          lang={lang}
          blockNumber={clock?.blockNumber}
          account={identity?.account}
          release={release}
        />
      );
    if (!connected || !clock) {
      if (network.isError || clockRead.isError)
        return (
          <div className="card offline" role="alert">
            <WifiOff size={26} />
            <h2>{t.offline}</h2>
            <p>{__LOCAL__ && !local ? t.localRpc : t.checkRpc}</p>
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
    if (page === 'phase' && PhasePanel && testing)
      return (
        <PhasePanel
          currentIdentity={() => active.current}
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
                location.hash = '/mine';
              }}
            >
              {t.firstToken}
            </button>
          )}
        </div>
      );
    if (!community || !context) return <Load lang={lang} />;
    if (page === 'token')
      return (
        <TokenPage {...context} select={selectCommunity} browse={() => setSheet('community')} />
      );
    if (page === 'maintain') return <Maintain {...context} />;
    if (page === 'launch') return <LaunchPage {...context} select={selectCommunity} />;
    if (page === 'rewards') return <Rewards {...context} />;
    if (page === 'airdrop') return <Airdrop {...context} />;
    if (page === 'stake') return <StakePage {...context} />;
    if (page === 'swap') return <SwapPage {...context} />;
    if (page === 'pools') return <PoolsPage {...context} />;
    if (page === 'assets') return <AssetsPage {...context} />;
    if (page === 'transfer') return <TransferPage key={hash} {...context} />;
    if (page === 'approval') return <ApprovalPage {...context} />;
    if (page === 'history') return <HistoryPage {...context} />;
    if (page === 'verify') return <Verify {...context} />;
    if (page === 'groups') return <Groups {...context} />;
    if (page === 'provider') return <Provider {...context} />;
    if (page === 'nft')
      return (
        <Nft
          {...context}
          choose={(entry) => {
            if (!identity || active.current !== identity) return;
            selectIdentity({ ...identity, ...entry });
            location.hash = '/mine';
          }}
        />
      );
    if (page === 'mine') return <Mine {...context} testing={testing} />;
    if (page === 'partner') {
      if (!identity?.id)
        return (
          <div className="card offline">
            <Wallet size={26} />
            <p>{identity ? t.selectIdentityHint : t.noAccount}</p>
            <button className="cta" onClick={openIdentity}>
              {identity ? t.viewRoles : t.connect}
            </button>
          </div>
        );
      return (
        <PartnerFlow
          {...context}
          initialRound={selectedRound(clock.phase, identity, hash)}
          account={identity.account}
          refreshed={refresh}
          send={context.send}
        />
      );
    }
    if (page === 'actions') return <Actions {...context} />;
    if (page === 'chats') return <Chats {...context} />;
    if (page === 'governance' || page === 'create') return <Governance {...context} />;
  }
  const showBack = isDetail(page) || (page !== 'mine' && !!hash.split('?')[1]);
  return (
    <div className="phone">
      <header className="app-header">
        {showBack && (
          <button
            className="icon-button back"
            onClick={() => {
              if (previous.current !== null) history.back();
              else if (page === 'create') location.hash = '/governance?view=endorse';
              else if (page === 'governance' && params.get('view') === 'endorse')
                location.hash = params.has('id') ? '/governance?view=endorse' : '/governance';
              else if (page === 'rewards' && params.has('type')) {
                history.replaceState(history.state, '', '#/rewards');
                setHash(location.hash);
                window.scrollTo(0, 0);
              } else if (
                page === 'governance' &&
                (params.has('register') || params.get('view') === 'vote')
              )
                location.hash = '/governance';
              else location.hash = '/mine';
            }}
            aria-label={t.back}
          >
            <ArrowLeft size={21} />
          </button>
        )}
        <h1>{title}</h1>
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
                  {__E2E__ &&
                  identity.role &&
                  __SCENARIOS__.roles.some(
                    (r) => r.id === identity.role && BigInt(r.memberId) === identity.id,
                  )
                    ? roles[lang][identity.role as Role]
                    : identity.id
                      ? identity.name
                      : t.select}
                </span>
                {!!identity.id && <b>#{identity.id}</b>}
              </>
            ) : (
              <Wallet size={17} />
            )}
            <ChevronDown size={14} />
          </button>
        </div>
      </header>
      <ReleaseNotice lang={lang} release={release} busy={writes > 0} />
      {deployment.target === 'test' && (
        <div className="test-channel">
          {t.test} · {deployment.network}
        </div>
      )}
      <main key={page === 'phase' ? 'phase' : [identity?.account, identity?.id, token].join(':')}>
        <Suspense fallback={<Load lang={lang} />}>{render()}</Suspense>
      </main>
      <Navigation lang={lang} page={page} context={context} />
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
          blockHash={clock?.hash}
          connected={walletConnected}
          lang={lang}
          close={() => setSheet(undefined)}
          select={selectIdentity}
        />
      )}
      {walletIssue && (
        <WalletCheckSheet
          issue={walletIssue}
          account={identity?.role ? undefined : identity?.account}
          lang={lang}
          close={() => setWalletIssue(undefined)}
        />
      )}
    </div>
  );
}
