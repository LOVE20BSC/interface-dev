import { ArrowLeftRight, ArrowUpRight, ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { formatUnits } from 'viem';
import { Amount, Fact, useSnapshot } from '../actions/shared';
import { copy as appCopy } from '../copy';
import type { FeatureProps } from '../feature';
import { AddressCopy, Load, quantity } from '../ui/Shared';
import { copy } from './copy';
import { participations, portfolio, stakes } from './read';
import '../actions/actions.css';
import './assets.css';

function Entry({ href, children, testId }: { href: string; children: ReactNode; testId: string }) {
  return (
    <a className="asset-entry" href={href} data-testid={'asset-' + testId}>
      <div>{children}</div>
      <ChevronRight size={16} />
    </a>
  );
}

function WalletBalances({ ctx }: { ctx: FeatureProps }) {
  const { lang } = ctx;
  const t = copy[lang];
  const query = useSnapshot(ctx, ['portfolio'], () => portfolio(ctx));
  const data = query.data;
  return (
    <section>
      <div className="asset-title">
        <h2>{t.wallet}</h2>
        <a href="#/transfer">
          <ArrowUpRight size={16} />
          {t.transfer}
        </a>
        <a href="#/swap">
          <ArrowLeftRight size={16} />
          {t.swap}
        </a>
      </div>
      {!data ? (
        <Load lang={lang} retry={query.isError ? () => void query.refetch() : undefined} />
      ) : (
        <div className="card">
          {data.assets.map((asset) => (
            <div
              className="asset-entry"
              key={asset.address}
              data-testid={'asset-wallet-' + asset.address}
            >
              <div className="asset-line">
                <span>{asset.symbol}</span>
                <strong>{quantity(asset.balance, asset.decimals, lang, asset.decimals)}</strong>
              </div>
            </div>
          ))}
          {data.pools.map(({ asset, share, amount, other, parentAmount }) => (
            <Entry
              key={asset.address}
              testId={'pool-' + asset.address}
              href={'#/pools?lp=' + asset.address}
            >
              <div className="asset-line">
                <span>{asset.symbol}</span>
                <strong>{formatUnits(asset.balance, asset.decimals)}</strong>
              </div>
              <small>
                {t.share} {share}
              </small>
              <small>
                <Amount value={amount} asset={data.assets[0]} /> +{' '}
                <Amount value={parentAmount} asset={other} />
              </small>
            </Entry>
          ))}
        </div>
      )}
    </section>
  );
}

function MemberAssets({ ctx }: { ctx: FeatureProps }) {
  const { lang } = ctx;
  const t = copy[lang];
  const stakeQuery = useSnapshot(ctx, ['assets-stake'], () => stakes(ctx));
  const actions = useSnapshot(ctx, ['assets-actions'], () => participations(ctx));
  const stake = stakeQuery.data;
  const loading = (
    <Load lang={lang} retry={stakeQuery.isError ? () => void stakeQuery.refetch() : undefined} />
  );
  return (
    <>
      <section className="act-stack">
        <div className="asset-title">
          <h2>{t.stake}</h2>
          {stake?.unlock !== undefined && (
            <small>{ctx.phase >= stake.unlock ? t.ready : t.unlock(stake.unlock)}</small>
          )}
        </div>
        {stake ? (
          <div className="card">
            <Entry href="#/stake" testId="liquidity">
              <div className="asset-line">
                {t.liquidity}
                <strong>
                  {formatUnits(stake.shares, 18)} {t.shares}
                </strong>
              </div>
              <small>
                <Amount value={stake.amount} asset={stake.asset} /> +{' '}
                <Amount value={stake.parentAmount} asset={stake.parentAsset} />
              </small>
            </Entry>
            <Entry href="#/stake" testId="boost">
              <div className="asset-line">
                {t.boost}
                <strong>
                  {formatUnits(stake.boost, stake.asset.decimals)} {t.shares}
                </strong>
              </div>
            </Entry>
          </div>
        ) : (
          loading
        )}
      </section>
      <section className="act-stack">
        <div className="asset-title">
          <h2>{t.groupsStake}</h2>
          {!!stake?.joinRound && <small>{t.joining(stake.joinRound)}</small>}
        </div>
        {stake ? (
          <div className="card">
            <Entry href="#/groups" testId="activation">
              <div className="asset-line">
                {t.activation}
                <strong>
                  <Amount value={stake.activation} asset={stake.asset} />
                </strong>
              </div>
            </Entry>
            <Entry href="#/verify" testId="verifier">
              <div className="asset-line">
                {t.verifierStake}
                <strong>
                  {stake.verifier === undefined ? (
                    t.notStarted
                  ) : (
                    <Amount value={stake.verifier} asset={stake.asset} />
                  )}
                </strong>
              </div>
            </Entry>
          </div>
        ) : (
          loading
        )}
      </section>
      <section className="act-stack">
        <h2>{t.actions}</h2>
        {!actions.data ? (
          <Load lang={lang} retry={actions.isError ? () => void actions.refetch() : undefined} />
        ) : (
          <div className="card">
            {ctx.phase <= 1n ? (
              <small>{t.notStarted}</small>
            ) : (
              !actions.data.length && <small>{t.empty.joined}</small>
            )}
            {actions.data.map((action) => (
              <Entry
                key={String(action.id)}
                testId={'action-' + action.id}
                href={'#/actions?id=' + action.id}
              >
                <h3>
                  {action.title} #{String(action.id)}
                </h3>
                <Fact label={t.own}>
                  <Amount value={action.own} asset={action} />
                </Fact>
                {action.group && (
                  <Fact label={t.sponsored}>
                    <Amount value={action.trial} asset={action} />
                  </Fact>
                )}
              </Entry>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

export default function Assets(ctx: FeatureProps) {
  const t = appCopy[ctx.lang];
  if (!ctx.account)
    return (
      <button className="cta" onClick={ctx.pick}>
        {t.connect}
      </button>
    );
  return (
    <div className="act-root act-stack asset-page">
      <div className="asset-line">
        <AddressCopy value={ctx.account} lang={ctx.lang} />
        {!!ctx.memberId && <small>NFT #{String(ctx.memberId)}</small>}
      </div>
      <WalletBalances ctx={ctx} />
      {ctx.memberId ? (
        <MemberAssets ctx={ctx} />
      ) : (
        <button className="cta" onClick={ctx.pick}>
          {t.select}
        </button>
      )}
    </div>
  );
}
