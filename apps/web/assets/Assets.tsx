import { ArrowLeftRight, ArrowUpRight, ChevronRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { compactNumber, exactNumber } from '../../../packages/protocol/numbers';
import { Fact, useSnapshot } from '../actions/shared';
import { copy as appCopy } from '../copy';
import type { FeatureProps } from '../feature';
import { NumberValue } from '../ui/NumberValue';
import { AddressCopy, Load } from '../ui/Shared';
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

type AssetProps = { ctx: FeatureProps; full: boolean };

function assetNumbers(full: boolean) {
  const number = full ? exactNumber : compactNumber;
  const amount = (value: bigint, asset: { decimals: number; symbol: string }) =>
    number(value, asset.decimals) + ' ' + asset.symbol;
  return { number, amount };
}

function WalletBalances({ ctx, full }: AssetProps) {
  const { lang } = ctx;
  const t = copy[lang];
  const { number, amount } = assetNumbers(full);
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
                <strong>
                  {full ? (
                    exactNumber(asset.balance, asset.decimals)
                  ) : (
                    <NumberValue value={asset.balance} decimals={asset.decimals} lang={lang} />
                  )}
                </strong>
              </div>
            </div>
          ))}
          {data.pools.map(({ asset, share, amount: tokenAmount, other, parentAmount }) => (
            <Entry
              key={asset.address}
              testId={'pool-' + asset.address}
              href={'#/pools?lp=' + asset.address}
            >
              <div className="asset-line">
                <span>{asset.symbol}</span>
                <strong>{number(asset.balance, asset.decimals)}</strong>
              </div>
              <small>
                {t.share} {share}
              </small>
              <small>
                {amount(tokenAmount, data.assets[0])} + {amount(parentAmount, other)}
              </small>
            </Entry>
          ))}
        </div>
      )}
    </section>
  );
}

function MemberAssets({ ctx, full }: AssetProps) {
  const { lang } = ctx;
  const t = copy[lang];
  const { number, amount } = assetNumbers(full);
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
                  {number(stake.shares)} {t.shares}
                </strong>
              </div>
              <small>
                {amount(stake.amount, stake.asset)} +{' '}
                {amount(stake.parentAmount, stake.parentAsset)}
              </small>
            </Entry>
            <Entry href="#/stake" testId="boost">
              <div className="asset-line">
                {t.boost}
                <strong>
                  {number(stake.boost, stake.asset.decimals)} {t.shares}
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
                <strong>{amount(stake.activation, stake.asset)}</strong>
              </div>
            </Entry>
            <Entry href="#/verify" testId="verifier">
              <div className="asset-line">
                {t.verifierStake}
                <strong>
                  {stake.verifier === undefined
                    ? t.notStarted
                    : amount(stake.verifier, stake.asset)}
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
                <Fact label={t.own}>{amount(action.own, action)}</Fact>
                {action.group && <Fact label={t.sponsored}>{amount(action.trial, action)}</Fact>}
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
  const [full, setFull] = useState(false);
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
        <button className="small-link link" aria-pressed={full} onClick={() => setFull(!full)}>
          {full ? t.compactValue : t.fullValue}
        </button>
      </div>
      <WalletBalances ctx={ctx} full={full} />
      {ctx.memberId ? (
        <MemberAssets ctx={ctx} full={full} />
      ) : (
        <button className="cta" onClick={ctx.pick}>
          {t.select}
        </button>
      )}
    </div>
  );
}
