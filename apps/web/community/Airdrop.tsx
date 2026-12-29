import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  BaseError,
  ContractFunctionRevertedError,
  isAddressEqual,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
} from 'viem';
import { readAt, registries, useCommand } from './shared';
import { parseEntry, recipient } from '../../../packages/protocol/community';
import { exactNumber } from '../../../packages/protocol/numbers';
import { NumberValue } from '../ui/NumberValue';
import { AddressCopy, Load } from '../ui/Shared';
import type { FeatureProps } from '../feature';
import { copy } from '../copy';

interface Info {
  tokenAddress: Address;
  merkleRoot: Hex;
  claimableFromRound: bigint;
  totalClaimedShare: bigint;
  totalRemainingShare: bigint;
  totalClaimedAmount: bigint;
  remainingAmount: bigint;
  snapshotUri: string;
}
const t = {
  zh: {
    batch: '选择空投批次',
    hold: '剩余空投',
    minted: '累计已铸造',
    mine: '我已铸造',
    ready: '本次可铸造',
    from: '开始轮次',
    source: '快照 URI',
    proof: '导入快照或我的证明',
    input: '粘贴 JSON 或选择文件',
    missing: '快照里没有当前账户。',
    error: '请检查快照、账户和份额。',
    claim: '铸造空投',
    save: '更新快照 URI',
    unavailable: '首批代币由其他地址分发',
    soon: '尚未进入可铸造轮次',
    noProof: '快照需包含 account、share、proof。',
    refresh: '换用其他快照',
    distributor: '分发器',
    more: '更多批次',
    retry: '重试',
  },
  en: {
    batch: 'Airdrop batches',
    hold: 'Remaining',
    minted: 'Minted to date',
    mine: 'Minted to my wallet',
    ready: 'Available to mint',
    from: 'First round',
    source: 'Snapshot URI',
    proof: 'Import snapshot or proof',
    input: 'Paste JSON or select a file',
    missing: 'Account not in snapshot.',
    error: 'Check the snapshot, account and share.',
    claim: 'Mint airdrop',
    save: 'Update snapshot URI',
    unavailable: 'Initial supply sent to another address',
    soon: 'Minting opens in a future round',
    noProof: 'Provide account, share and proof.',
    refresh: 'Change snapshot',
    distributor: 'Distributor',
    more: 'More batches',
    retry: 'Retry',
  },
};
async function lookup(ctx: FeatureProps, token: Address) {
  const read = readAt(ctx);
  if (!(await read<boolean>('Launch', 'isLOVE20Token', [token]))) throw Error('changed');
  const [symbol, decimals, distributor] = await Promise.all([
    read<string>('LOVE20Token', 'symbol', [], token),
    read<number>('LOVE20Token', 'decimals', [], token),
    read<Address>('Launch', 'distributorByTokenAddress', [token]),
  ]);
  if (
    !ctx.addresses.AirdropDistributor ||
    !isAddressEqual(distributor, ctx.addresses.AirdropDistributor)
  )
    return { symbol, decimals, distributor };
  const [info, claimed, received, maxUri] = await Promise.all([
    read<Info>('AirdropDistributor', 'airdropInfo', [token]),
    ctx.account ? read<boolean>('AirdropDistributor', 'isClaimed', [token, ctx.account]) : false,
    ctx.account ? read<bigint>('AirdropDistributor', 'claimedAmount', [token, ctx.account]) : 0n,
    read<bigint>('AirdropDistributor', 'MAX_SNAPSHOT_URI_BYTES'),
  ]);
  return { symbol, decimals, distributor, info, claimed, received, maxUri };
}

// The distributor checks the *current* owner of the launch NFT. Calling the
// same entry point read-only avoids a genesis-to-head scan for TokenLaunched.
async function mayUpdate(ctx: FeatureProps, token: Address) {
  try {
    await ctx.client.simulateContract({
      account: ctx.account!,
      address: ctx.addresses.AirdropDistributor,
      abi: registries.AirdropDistributor as Abi,
      functionName: 'updateSnapshotUri',
      args: [token, 'ipfs://snapshot'],
      blockNumber: ctx.blockNumber,
    });
    return true;
  } catch (error) {
    const cause =
      error instanceof BaseError && error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (
      cause instanceof ContractFunctionRevertedError &&
      cause.data?.errorName === 'NotSnapshotUriUpdater'
    )
      return false;
    throw error;
  }
}
async function defaultProof() {
  return __LOCAL__ ? (await import('../../../networks/dev/airdrop.json')).default : null;
}
function Batch({ ctx, token }: { ctx: FeatureProps; token: Address }) {
  const labels = t[ctx.lang];
  const [text, setText] = useState('');
  const [fileError, setFileError] = useState(false);
  const [uri, setUri] = useState('');
  const request = useCommand(ctx);
  const query = useQuery({
    queryKey: ['airdrop', token, ctx.account, ctx.blockHash],
    queryFn: () => lookup(ctx, token),
  });
  const data = query.data;
  const info = data?.info;
  const updater = useQuery({
    queryKey: ['snapshot-owner', token, ctx.account, ctx.blockHash],
    enabled: !!ctx.account && !!info && !isAddressEqual(token, ctx.addresses.LOVE20Token),
    queryFn: () => mayUpdate(ctx, token),
    placeholderData: (previous) => previous,
  });
  const active = !!ctx.account && !!info && !data.claimed && ctx.phase >= info.claimableFromRound;
  const loaded = useQuery({
    queryKey: ['airdropProof', token, ctx.account, info?.merkleRoot, text],
    enabled: active,
    queryFn: async () => {
      const local =
        !text && isAddressEqual(token, ctx.addresses.LOVE20Token)
          ? await defaultProof()
          : undefined;
      if (!text && !local) return null;
      return parseEntry(text || JSON.stringify(local), ctx.account!, info!.merkleRoot);
    },
    retry: false,
  });
  const proof = loaded.data;
  const quote = useQuery({
    queryKey: [
      'airdropQuote',
      token,
      ctx.account,
      ctx.blockHash,
      proof?.share.toString(),
      proof?.proof,
    ],
    enabled: active && !!proof,
    queryFn: () =>
      readAt(ctx)<bigint>('AirdropDistributor', 'claimableAmount', [
        token,
        ctx.account,
        proof!.share,
        proof!.proof,
      ]),
  });
  if (!data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const { decimals, symbol, distributor, received, claimed } = data;
  if (!info || info.tokenAddress === zeroAddress)
    return (
      <section className="card community-input">
        <strong>{symbol}</strong>
        <p>{labels.unavailable}</p>
        <AddressCopy value={distributor} lang={ctx.lang} />
      </section>
    );
  const amount = (n: bigint) => exactNumber(n, decimals) + ' ' + symbol;
  const ready =
    proof &&
    quote.data &&
    info.totalRemainingShare > 0n &&
    quote.data === (info.remainingAmount * proof.share) / info.totalRemainingShare;
  const command = { abi: registries.AirdropDistributor as Abi, address: distributor };
  async function claim() {
    if (!proof || !ready) return;
    await request.submit({
      ...command,
      method: 'claim',
      args: [token, proof.share, proof.proof],
      async before() {
        const latest = readAt({ ...ctx, blockNumber: await ctx.client.getBlockNumber() });
        if (
          (await latest<bigint>('AirdropDistributor', 'claimableAmount', [
            token,
            ctx.account,
            proof.share,
            proof.proof,
          ])) !== quote.data
        )
          throw Error('changed');
      },
    });
  }
  const canEdit =
    uri.trim().length > 0 &&
    uri.trim() !== info.snapshotUri &&
    BigInt(new TextEncoder().encode(uri.trim()).length) <= data.maxUri;
  return (
    <>
      <section className="card data-card">
        <div>
          <strong>{symbol}</strong>
          <AddressCopy lang={ctx.lang} value={token} />
        </div>
        <div>
          <span>{labels.from}</span>
          <b>{copy[ctx.lang].round(info.claimableFromRound)}</b>
        </div>
        <div>
          <span>{labels.minted}</span>
          <b data-testid="airdrop-minted">
            <NumberValue
              value={info.totalClaimedAmount}
              decimals={decimals}
              symbol={symbol}
              lang={ctx.lang}
            />
          </b>
        </div>
        <div>
          <span>{labels.hold}</span>
          <b data-testid="airdrop-left">
            <NumberValue
              value={info.remainingAmount}
              decimals={decimals}
              symbol={symbol}
              lang={ctx.lang}
            />
          </b>
        </div>
        <div>
          <span>{labels.distributor}</span>
          <AddressCopy lang={ctx.lang} value={distributor} />
        </div>
        <div>
          <span>Merkle</span>
          <AddressCopy lang={ctx.lang} value={info.merkleRoot} />
        </div>
        {info.snapshotUri && (
          <div>
            <span>{labels.source}</span>
            <AddressCopy lang={ctx.lang} value={info.snapshotUri} />
          </div>
        )}
      </section>
      {!ctx.account ? (
        <button className="cta" onClick={ctx.pick}>
          {copy[ctx.lang].connect}
        </button>
      ) : claimed ? (
        <section className="card data-card">
          <div>
            <span>{labels.mine}</span>
            <b data-testid="airdrop-received">{amount(received)}</b>
          </div>
        </section>
      ) : !active ? (
        <p className="notice">{labels.soon}</p>
      ) : (
        <section className="card community-input">
          {ready ? (
            <>
              <span>{labels.ready}</span>
              <strong data-testid="airdrop-quote">{amount(quote.data!)}</strong>
              <button
                className="cta"
                data-testid="airdrop-send"
                onClick={() => void claim()}
                disabled={request.pending}
              >
                {request.label(labels.claim)}
              </button>
            </>
          ) : null}
          <details open={!ready}>
            <summary>{ready ? labels.refresh : labels.proof}</summary>
            <div className="community-input">
              <p>{labels.noProof}</p>
              <input
                type="file"
                aria-label={labels.proof}
                accept="application/json,.json"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  try {
                    setText(await file.text());
                    setFileError(false);
                  } catch {
                    setFileError(true);
                  }
                }}
              />
              <textarea
                value={text}
                placeholder={labels.input}
                aria-label={labels.input}
                data-testid="airdrop-json"
                onChange={(e) => {
                  setText(e.target.value);
                  setFileError(false);
                }}
              />
            </div>
          </details>
          {(fileError || loaded.isError || quote.data === 0n) && (
            <p role="alert" className="error-msg">
              {loaded.error?.message === 'missing' ? labels.missing : labels.error}
            </p>
          )}
          {quote.isError && <Load lang={ctx.lang} retry={() => void quote.refetch()} />}
        </section>
      )}
      {updater.isError && <Load lang={ctx.lang} retry={() => void updater.refetch()} />}
      {updater.data && (
        <div className="card community-input">
          <label>
            {labels.source}
            <input data-testid="airdrop-uri" value={uri} onChange={(e) => setUri(e.target.value)} />
          </label>
          <button
            className="cta"
            disabled={!canEdit || request.pending}
            onClick={() =>
              void request.submit({
                ...command,
                method: 'updateSnapshotUri',
                args: [token, uri.trim()],
              })
            }
          >
            {request.label(labels.save)}
          </button>
        </div>
      )}
      {request.feedback}
    </>
  );
}
export default function Airdrop(ctx: FeatureProps) {
  const labels = t[ctx.lang];
  const token = recipient(ctx.params.get('token') ?? '') ?? ctx.token;
  const next = useRef<HTMLButtonElement>(null);
  const [block] = useState(ctx.blockNumber);
  const list = useInfiniteQuery({
    queryKey: ['batches', ctx.client.uid, String(block)],
    initialPageParam: 0n,
    queryFn: async ({ pageParam }) => {
      const read = readAt({ ...ctx, blockNumber: block });
      const [ids, total] = await read<[Address[], bigint]>('Launch', 'tokensByDistributor', [
        ctx.addresses.AirdropDistributor,
        pageParam,
        10n,
        true,
      ]);
      const items = await Promise.all(
        ids.map(async (address) => ({
          address,
          symbol: await read<string>('LOVE20Token', 'symbol', [], address),
        })),
      );
      const n = pageParam + BigInt(ids.length);
      return { items, next: n < total && ids.length ? n : undefined };
    },
    getNextPageParam: (page) => page.next,
  });
  useEffect(() => {
    if (!next.current || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && !list.isFetchingNextPage && !list.isFetchNextPageError)
        void list.fetchNextPage();
    });
    observer.observe(next.current);
    return () => observer.disconnect();
  }, [list.hasNextPage, list.isFetchingNextPage, list.fetchNextPage, list.isFetchNextPageError]);
  return (
    <div className="community-flow">
      <Batch ctx={ctx} token={token} key={token} />
      <h2>{labels.batch}</h2>
      {list.data ? (
        <div className="card">
          {list.data.pages
            .flatMap((p) => p.items)
            .map((row) => (
              <a key={row.address} className="sheet-row" href={'#/airdrop?token=' + row.address}>
                <strong>{row.symbol}</strong>
                <small>
                  {row.address.slice(0, 6)}…{row.address.slice(-4)}
                </small>
              </a>
            ))}
          {list.hasNextPage && (
            <button className="link" ref={next} onClick={() => void list.fetchNextPage()}>
              {list.isFetchNextPageError ? labels.retry : labels.more}
            </button>
          )}
        </div>
      ) : (
        <Load lang={ctx.lang} retry={list.isError ? () => void list.refetch() : undefined} />
      )}
    </div>
  );
}
