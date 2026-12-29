import { useQuery } from '@tanstack/react-query';
import { BookOpen, ChevronRight, ExternalLink } from 'lucide-react';
import { formatUnits, isAddressEqual, type Address } from 'viem';
import { useState } from 'react';
import type { FeatureProps } from '../feature';
import { compactNumber, exactNumber, sharePercent } from '../../../packages/protocol/numbers';
import { copy } from '../copy';
import { AddressCopy, Load } from '../ui/Shared';
import { readAt } from './shared';
import { readChildren, type Community } from '../../../packages/chain/community';

const labels = {
  zh: {
    docs: '了解 LOVE20 协议',
    supply: '当前供应量',
    max: '供应上限',
    reward: '激励储备',
    minted: '累计铸造激励',
    reserved: '累计预留',
    cancelled: '累计取消',
    active: '有效预留',
    available: '可用于新激励',
    gov: '治理预算比例',
    proposal: '提案预算比例',
    burn: '按来源查看销毁',
    nft: '成员 NFT 铸造销毁',
    stake: '质押合约销毁 · 社区币',
    parentBurn: '质押合约销毁 · 父币',
    contracts: '合约公示',
    parent: '父币',
    token: '社区代币',
    children: '子币',
    more: '查看子币',
    launch: '发射子币',
    airdrop: '创世空投',
    distributor: '首批分发地址',
  },
  en: {
    docs: 'Explore the LOVE20 protocol',
    supply: 'Current supply',
    max: 'Maximum supply',
    reward: 'Reward reserves',
    minted: 'Rewards minted',
    reserved: 'Reserved to date',
    cancelled: 'Cancelled to date',
    active: 'Active reserves',
    available: 'Available for rewards',
    gov: 'Governance allocation',
    proposal: 'Proposal allocation',
    burn: 'Burns by source',
    nft: 'Member NFT mint burns',
    stake: 'Stake contract · community',
    parentBurn: 'Stake contract · parent',
    contracts: 'Contracts',
    parent: 'Parent token',
    token: 'Community token',
    children: 'Child tokens',
    more: 'View children',
    launch: 'Launch token',
    airdrop: 'Genesis airdrop',
    distributor: 'Initial distributor',
  },
};
async function tokenStats(ctx: FeatureProps) {
  const read = readAt(ctx);
  const { token, addresses } = ctx;
  const genesis = isAddressEqual(token, addresses.LOVE20Token);
  const value = (method: string) => read<bigint>('Mint', method, [token]);
  const [
    parent,
    decimals,
    cap,
    supply,
    reserved,
    available,
    minted,
    allocated,
    cancelled,
    gov,
    proposal,
    nft,
    burned,
    parentBurn,
    children,
    distributor,
  ] = await Promise.all([
    read<Address>('Launch', 'parentToken', [token]),
    read<number>('LOVE20Token', 'decimals', [], token),
    read<bigint>('LOVE20Token', 'MAX_SUPPLY', [], token),
    read<bigint>('LOVE20Token', 'totalSupply', [], token),
    value('reservedAvailable'),
    value('rewardAvailable'),
    value('totalRewardMinted'),
    value('totalRewardReserved'),
    value('totalRewardCancelled'),
    read<bigint>('Mint', 'ROUND_REWARD_GOV_RATIO'),
    read<bigint>('Mint', 'ROUND_REWARD_PROPOSAL_RATIO'),
    genesis ? read<bigint>('MemberNFT', 'totalBurnedForMint') : undefined,
    read<bigint>('Stake', 'totalBurnedToken', [token]),
    read<bigint>('Stake', 'totalParentTokenBurned', [token]),
    readChildren(token, ctx.blockNumber, 0n),
    read<Address>('Launch', 'distributorByTokenAddress', [token]),
  ]);
  if (reserved !== allocated - minted - cancelled || available !== cap - supply - reserved)
    throw Error('inconsistent snapshot');
  const [parentName, parentDecimals] = await Promise.all([
    read<string>('LOVE20Token', 'symbol', [], parent),
    read<number>('LOVE20Token', 'decimals', [], parent),
  ]);
  return {
    parent,
    parentName,
    parentDecimals,
    decimals,
    cap,
    supply,
    reserved,
    available,
    minted,
    allocated,
    cancelled,
    gov,
    proposal,
    nft,
    burned,
    parentBurn,
    children,
    distributor,
  };
}
export default function Token(
  ctx: FeatureProps & { select: (c: Community) => void; browse: () => void },
) {
  const { token, lang, symbol, addresses } = ctx;
  const t = labels[lang];
  const [all, setAll] = useState(false);
  const [precision, setPrecision] = useState(false);
  const query = useQuery({
    queryKey: ['token', token, ctx.blockHash],
    queryFn: () => tokenStats(ctx),
  });
  const data = query.data;
  if (!data)
    return <Load lang={lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const number = (v: bigint, d = data.decimals) =>
    precision ? exactNumber(v, d) : compactNumber(v, d);
  const percent = (v: bigint) =>
    precision ? formatUnits(v, 16) + '%' : sharePercent(v, 10n ** 18n);
  const bar = (v: bigint) => ({
    width: data.cap ? Number((v * 10000n) / data.cap) / 100 + '%' : '0%',
  });
  return (
    <div className="community-flow">
      <a
        href="https://love20bsc.github.io/docs/"
        target="_blank"
        rel="noreferrer"
        className="card external-link"
      >
        <BookOpen size={18} />
        {t.docs}
        <ExternalLink size={16} />
      </a>
      <section className="card token-banner">
        <div className="token-links">
          <small>
            {t.supply} · {symbol}
          </small>
          <button
            className="link"
            aria-pressed={precision}
            onClick={() => setPrecision(!precision)}
          >
            {precision ? copy[lang].compactValue : copy[lang].fullValue}
          </button>
        </div>
        <strong data-testid="token-supply">{number(data.supply)}</strong>
        <div className="asset-proportion">
          <i style={bar(data.supply)} />
          <i style={bar(data.reserved)} />
        </div>
        <small>
          {t.max} · {number(data.cap)}
        </small>
      </section>
      <h2>
        {t.reward} · {symbol}
      </h2>
      <div className="card data-card">
        {(
          ['minted', 'allocated', 'cancelled', 'reserved', 'available', 'gov', 'proposal'] as const
        ).map((key) => (
          <div key={key}>
            <span>{t[key === 'allocated' ? 'reserved' : key === 'reserved' ? 'active' : key]}</span>
            <b data-testid={'token-' + key}>
              {key === 'gov' || key === 'proposal' ? percent(data[key]) : number(data[key])}
            </b>
          </div>
        ))}
      </div>
      <details className="card data-card">
        <summary>{t.burn}</summary>
        {data.nft !== undefined && (
          <div>
            <span>{t.nft}</span>
            <b>
              {number(data.nft)} {symbol}
            </b>
          </div>
        )}
        <div>
          <span>{t.stake}</span>
          <b>
            {number(data.burned)} {symbol}
          </b>
        </div>
        <div>
          <span>{t.parentBurn}</span>
          <b>
            {number(data.parentBurn, data.parentDecimals)} {data.parentName}
          </b>
        </div>
      </details>
      <section className="card">
        <div className="token-links">
          <strong>
            {t.children} · {String(data.children.total)}
          </strong>
          <a href="#/launch">
            {t.launch}
            <ChevronRight size={14} />
          </a>
        </div>
        {data.children.items.map((child) => (
          <button className="sheet-row" key={child.address} onClick={() => ctx.select(child)}>
            {child.symbol}
            <ChevronRight size={16} />
          </button>
        ))}
        {data.children.total > BigInt(data.children.items.length) && (
          <button className="link" onClick={ctx.browse}>
            {t.more}
          </button>
        )}
      </section>
      <h2>{t.contracts}</h2>
      <div className="card data-card">
        {[
          [t.parent, data.parent],
          [t.token, token],
          [t.distributor, data.distributor],
          ...(all ? Object.entries(addresses) : []),
        ].map(([label, address]) => (
          <div key={label}>
            <span>{label}</span>
            <AddressCopy value={address} lang={lang} />
          </div>
        ))}
        <button className="sheet-row" onClick={() => setAll(!all)} aria-expanded={all}>
          {all
            ? lang === 'zh'
              ? '收起'
              : 'Collapse'
            : (lang === 'zh' ? '全部合约' : 'All contracts') +
              ' · ' +
              Object.keys(addresses).length}
          <ChevronRight size={15} />
        </button>
      </div>
    </div>
  );
}
