import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronRight, Plus } from 'lucide-react';
import { encodeFunctionData, erc20Abi, isAddressEqual, parseAbi, parseEventLogs } from 'viem';
import { ensureAllowance } from '../../../packages/chain/allowance';
import { isWalletCheckError } from '../../../packages/chain/wallet';
import { owner } from '../../../packages/chain/deployment';
import { copy } from '../copy';
import type { FeatureProps } from '../feature';
import { exactNumber } from '../../../packages/protocol/numbers';
import { NumberValue } from '../ui/NumberValue';
import { ApprovalPreview } from '../ui/ApprovalPreview';
import { AddressCopy, Load } from '../ui/Shared';
import { useWalletNfts } from './useWalletNfts';
import './identity.css';

const abi = parseAbi([
  'function MAX_NAME_LENGTH() view returns (uint256)',
  'function totalBurnedForMint() view returns (uint256)',
  'function totalSupply() view returns (uint256)',
  'function memberId(string) view returns (uint256)',
  'function calculateMintCost(string) view returns (uint256)',
  'function mint(string) returns (uint256,uint256)',
  'event MemberMinted(uint256 indexed memberId,address indexed owner,uint256 cost,uint256 totalBurnedForMint,string name,string normalizedName)',
]);
const labels = {
  zh: {
    name: '成员名称',
    used: '该名称已被使用',
    bad: '名称含空格或无效字符',
    length: '名称太长',
    bytes: '字节',
    price: '本次铸造销毁',
    low: '首币余额不足',
    count: '累计铸造 NFT',
    total: '成员 NFT 铸造销毁',
    stats: '社区累计',
    balance: '可用余额',
    ok: '已铸造',
    current: '当前身份',
    submit: '铸造成员 NFT',
    busy: '确认中…',
    approve: '授权并铸造',
    choose: '设为当前身份',
    back: '查看我的 NFT',
    cancel: '已取消签名。',
    changed: '名称或费用已变化，请核对后重试。',
    fail: '交易未完成，请查看交易记录。',
    network: '回执待核对，请到交易记录查看进度。',
  },
  en: {
    name: 'Member name',
    used: 'Name is already taken',
    bad: 'Remove whitespace or invisible characters',
    length: 'Name is too long',
    bytes: 'bytes',
    price: 'Burn to mint',
    low: 'Insufficient genesis token balance',
    count: 'NFTs minted',
    total: 'Burned to mint NFTs',
    stats: 'Network totals',
    balance: 'Available',
    ok: 'Minted',
    current: 'Current',
    submit: 'Mint member NFT',
    busy: 'Confirming…',
    approve: 'Approve & mint',
    choose: 'Use this identity',
    back: 'View my NFTs',
    cancel: 'Signature declined.',
    changed: 'Name or cost changed. Check again.',
    fail: 'Transaction incomplete. View history.',
    network: 'Check transactions for the final receipt.',
  },
};

type Props = FeatureProps & { choose: (entry: { id: bigint; name: string }) => void };
function Creation(ctx: Props) {
  const { lang, addresses, account, blockNumber, client, memberId } = ctx;
  const t = labels[lang];
  const [name, setName] = useState('');
  const [quoted, setQuoted] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [minted, setMinted] = useState<bigint>();
  const base = { abi, address: addresses.MemberNFT } as const;
  const first = { address: addresses.LOVE20Token, abi: erc20Abi, blockNumber } as const;
  const summary = useQuery({
    queryKey: ['nft-stats', account, ctx.blockHash],
    enabled: !!account,
    queryFn: async () => {
      const [limit, total, burned, balance, allowance, symbol, decimals] = await Promise.all([
        client.readContract({ ...base, functionName: 'MAX_NAME_LENGTH', blockNumber }),
        client.readContract({ ...base, functionName: 'totalSupply', blockNumber }),
        client.readContract({ ...base, functionName: 'totalBurnedForMint', blockNumber }),
        client.readContract({ ...first, functionName: 'balanceOf', args: [account!] }),
        client.readContract({
          ...first,
          functionName: 'allowance',
          args: [account!, base.address],
        }),
        client.readContract({ ...first, functionName: 'symbol' }),
        client.readContract({ ...first, functionName: 'decimals' }),
      ]);
      return { limit, total, burned, balance, allowance, symbol, decimals };
    },
  });
  const stats = summary.data;
  const bytes = new TextEncoder().encode(name).length;
  const invalid =
    stats && BigInt(bytes) > stats.limit
      ? t.length
      : /\u034f|[\p{Cc}\p{Cs}\p{White_Space}\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\u2800\u3164\ufeff\uffa0]/u.test(
            name,
          )
        ? t.bad
        : '';
  useEffect(() => {
    const timer = setTimeout(() => setQuoted(name), 220);
    return () => clearTimeout(timer);
  }, [name]);
  async function quote(block?: bigint) {
    const [cost, existing] = await Promise.all([
      client.readContract({
        ...base,
        functionName: 'calculateMintCost',
        args: [name],
        blockNumber: block,
      }),
      client.readContract({ ...base, functionName: 'memberId', args: [name], blockNumber: block }),
    ]);
    return { cost, existing };
  }
  const price = useQuery({
    queryKey: ['nft-price', name, ctx.blockHash],
    enabled: !!stats && !!name && !invalid && name === quoted && !minted,
    queryFn: () => quote(blockNumber),
  });
  const cost = price.data?.cost;
  const reason =
    invalid ||
    (price.data?.existing
      ? t.used + ' #' + price.data.existing
      : stats && cost !== undefined && stats.balance < cost
        ? t.low
        : '');
  async function mint() {
    if (!account || !stats || !name || busy || reason || cost === undefined) return;
    setBusy(true);
    setError('');
    try {
      async function checkPrice() {
        const next = await quote();
        if (next.existing || next.cost !== cost) throw Error('changed');
      }
      await ensureAllowance(ctx, first.address, base.address, cost, stats.allowance, checkPrice);
      const data = encodeFunctionData({ abi, functionName: 'mint', args: [name] });
      const hash = await ctx.send({
        memberId,
        address: base.address,
        data,
        async check(call) {
          if (
            call.address !== base.address ||
            call.data !== data ||
            call.memberId !== memberId ||
            call.value
          )
            throw Error('changed');
          await checkPrice();
        },
      });
      const receipt = await client.getTransactionReceipt({ hash });
      const event = parseEventLogs({ abi, eventName: 'MemberMinted', logs: receipt.logs }).find(
        (log) => isAddressEqual(log.address, base.address),
      );
      if (
        !event ||
        event.args.name !== name ||
        !isAddressEqual(event.args.owner, account) ||
        !isAddressEqual(await owner(event.args.memberId, receipt.blockNumber), account)
      )
        throw Error('pending');
      setMinted(event.args.memberId);
    } catch (err) {
      if (isWalletCheckError(err)) return;
      const code = err instanceof Error ? err.message : '';
      setError(
        code === 'cancelled'
          ? t.cancel
          : code === 'changed'
            ? t.changed
            : code === 'pending'
              ? t.network
              : t.fail,
      );
    } finally {
      await ctx.refresh().catch(() => undefined);
      setBusy(false);
    }
  }
  if (!stats)
    return <Load lang={lang} retry={summary.isError ? () => void summary.refetch() : undefined} />;
  return (
    <div className="nft-page">
      <h2>{copy[lang].mintIdentity}</h2>
      {minted ? (
        <section className="card nft-result">
          <b role="status" data-testid="nft-result">
            {t.ok} · {name} #{String(minted)}
          </b>
          <button className="cta" onClick={() => ctx.choose({ id: minted, name })}>
            {t.choose}
          </button>
          <a className="link" href="#/nft">
            {t.back}
          </a>
        </section>
      ) : (
        <form
          className="card nft-form"
          onSubmit={(e) => {
            e.preventDefault();
            void mint();
          }}
        >
          <label>
            {t.name}
            <small>
              {bytes}/{String(stats.limit)} {t.bytes}
            </small>
            <input
              autoComplete="off"
              disabled={busy}
              value={name}
              data-testid="nft-name"
              onChange={(e) => {
                setName(e.target.value);
                setError('');
              }}
            />
          </label>
          {reason && (
            <p role="alert" className="error-msg">
              {reason}
            </p>
          )}
          {price.isError && <Load lang={lang} retry={() => void price.refetch()} />}
          <div>
            <span>{t.balance}</span>
            <strong>
              <NumberValue
                value={stats.balance}
                decimals={stats.decimals}
                symbol={stats.symbol}
                lang={lang}
              />
            </strong>
          </div>
          <div>
            <span>{t.price}</span>
            <strong data-testid="nft-cost">
              {cost === undefined || invalid ? (
                '—'
              ) : (
                <NumberValue
                  value={cost}
                  decimals={stats.decimals}
                  symbol={stats.symbol}
                  lang={lang}
                />
              )}
            </strong>
          </div>
          {cost !== undefined && !reason && (
            <ApprovalPreview
              ctx={ctx}
              contract="MemberNFT"
              asset={{ address: first.address, symbol: stats.symbol, decimals: stats.decimals }}
              amount={cost}
              allowance={stats.allowance}
            />
          )}
          {error && (
            <p role="alert" className="error-msg">
              {error}
            </p>
          )}
          <button
            type="submit"
            className="cta"
            data-testid="nft-mint"
            disabled={busy || !name || !!reason || cost === undefined}
          >
            {busy ? t.busy : cost && stats.allowance < cost ? t.approve : t.submit}
          </button>
        </form>
      )}
      <h2>{t.stats}</h2>
      <div className="card data-card" data-testid="nft-stats">
        <div>
          <span>{t.count}</span>
          <b>{exactNumber(stats.total, 0)}</b>
        </div>
        <div>
          <span>{t.total}</span>
          <b>
            <NumberValue
              value={stats.burned}
              decimals={stats.decimals}
              symbol={stats.symbol}
              lang={lang}
            />
          </b>
        </div>
      </div>
    </div>
  );
}
export default function Nft(props: Props) {
  const { account, memberId, lang } = props;
  const t = labels[lang];
  const creating = props.params.get('view') === 'mint';
  const list = useWalletNfts(creating ? undefined : account, props.blockHash);
  if (!account)
    return (
      <button className="cta" onClick={props.pick}>
        {copy[lang].connect}
      </button>
    );
  if (creating) return <Creation {...props} />;
  return (
    <div className="nft-page">
      <div className="current-wallet">
        <span>{copy[lang].account}</span>
        <AddressCopy lang={lang} value={account} />
      </div>
      {list.data?.length ? (
        <div className="card">
          {list.data.map((entry) => (
            <button
              className="sheet-row"
              key={entry.id}
              aria-pressed={entry.id === memberId}
              onClick={() => props.choose(entry)}
            >
              <span>
                {entry.name} #{String(entry.id)}
              </span>
              {entry.id === memberId ? (
                <strong>
                  {t.current} <Check size={16} />
                </strong>
              ) : (
                <ChevronRight size={16} />
              )}
            </button>
          ))}
        </div>
      ) : list.data ? (
        <p className="notice">{copy[lang].none}</p>
      ) : (
        <Load lang={lang} retry={list.isError ? () => void list.refetch() : undefined} />
      )}
      <a className="cta" href="#/nft?view=mint" data-testid="nft-create">
        <Plus size={18} />
        {copy[lang].mintIdentity}
      </a>
    </div>
  );
}
