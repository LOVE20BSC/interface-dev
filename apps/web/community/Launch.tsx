import { useBlockQuery } from '../useBlockQuery';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  getAddress,
  isAddressEqual,
  isHex,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
} from 'viem';
import { MemberField } from '../chat/Members';
import { exactNumber } from '../../../packages/protocol/numbers';
import { NumberValue } from '../ui/NumberValue';
import { AddressCopy, Load } from '../ui/Shared';
import { copy } from '../copy';
import type { FeatureProps } from '../feature';
import { readAt, registries, useCommand } from './shared';
import {
  eligibleThreshold,
  launchSymbol,
  recipient,
  snapshotData,
} from '../../../packages/protocol/community';
import { positiveId } from '../../../packages/protocol/action';
import { readCommunity, type Community } from '../../../packages/chain/community';

const wording = {
  zh: {
    rights: '可发射次数',
    issued: '社区已发放次数',
    credit: '待折算的治理激励',
    threshold: '当前每次门槛',
    title: '首批分发',
    direct: '直接分发至地址',
    drop: '快照空投',
    custom: '自定义分发器',
    symbol: '子币符号',
    bytes: '字节，首位为大写字母或汉字，后续可用数字',
    address: '接收地址',
    contract: '分发合约',
    data: '回调参数',
    root: '快照 Merkle 根',
    round: '起始轮次',
    first: '首批发行',
    next: '继续',
    back: '修改',
    send: '确认发射',
    taken: '这个符号已存在',
    require: '铸造治理激励，达到门槛后可以发射子币。',
    merge: '合并发射次数',
    quantity: '转出次数',
    to: '目标成员',
    done: '已发射',
    mint: '查看治理激励',
    enter: '切换到新社区',
    uri: '登记快照 URI',
    notice: '仅转移发射次数，治理激励累计额保留在当前身份。',
    invalid: '请检查符号、地址或分发参数。',
  },
  en: {
    rights: 'Available launches',
    issued: 'Community allocations',
    credit: 'Unused governance credit',
    threshold: 'Current threshold per launch',
    title: 'Initial distribution',
    direct: 'Direct to address',
    drop: 'Snapshot airdrop',
    custom: 'Custom distributor',
    symbol: 'Token symbol',
    bytes: 'bytes, uppercase or Chinese characters. Digits allowed after the first character.',
    address: 'Recipient',
    contract: 'Distributor address',
    data: 'Callback data',
    root: 'Snapshot Merkle root',
    round: 'First claim round',
    first: 'Initial supply',
    next: 'Continue',
    back: 'Edit',
    send: 'Launch token',
    taken: 'Symbol in use',
    require: 'Mint governance rewards to earn launch rights.',
    merge: 'Merge launch rights',
    quantity: 'Rights to transfer',
    to: 'Target member',
    done: 'Launched',
    mint: 'Governance rewards',
    enter: 'Enter new community',
    uri: 'Set snapshot URI',
    notice: 'Only launch rights move. Reward credit stays with this identity.',
    invalid: 'Check the symbol, address and distribution data.',
  },
};
async function eligibility(ctx: FeatureProps) {
  const read = readAt(ctx);
  const { token, memberId } = ctx;
  const [rights, issued, limit, credit, max, supply, ratio, initial, length, decimals] =
    await Promise.all([
      memberId ? read<bigint>('Launch', 'remainingLaunchCount', [token, memberId]) : undefined,
      read<bigint>('Launch', 'issuedLaunchCount', [token]),
      read<bigint>('Launch', 'MAX_LAUNCH_COUNT'),
      memberId ? read<bigint>('Mint', 'launchCredit', [token, memberId]) : undefined,
      read<bigint>('LOVE20Token', 'MAX_SUPPLY', [], token),
      read<bigint>('LOVE20Token', 'totalSupply', [], token),
      read<bigint>('Launch', 'LAUNCH_COUNT_THRESHOLD_RATIO'),
      read<bigint>('Launch', 'LAUNCH_AMOUNT'),
      read<bigint>('Launch', 'TOKEN_SYMBOL_LENGTH'),
      read<number>('LOVE20Token', 'decimals', [], token),
    ]);
  return {
    rights,
    issued,
    limit,
    credit,
    threshold: eligibleThreshold(max, supply, ratio),
    initial,
    length,
    decimals,
  };
}
function Merge({ ctx, rights }: { ctx: FeatureProps; rights: bigint }) {
  const t = wording[ctx.lang];
  const [target, setTarget] = useState<{ id: bigint; name: string }>();
  const [amount, setAmount] = useState('1');
  const count = positiveId(amount);
  const command = useCommand(ctx);
  async function submit() {
    if (!count || !target || count > rights || target.id === ctx.memberId) return;
    const tx = await command.submit({
      address: ctx.addresses.Launch,
      abi: registries.Launch as Abi,
      method: 'mergeLaunchCount',
      args: [ctx.token, ctx.memberId, target.id, count],
    });
    if (tx) setTarget(undefined);
  }
  return (
    <details className="card">
      <summary>{t.merge}</summary>
      <div className="community-input">
        <p>{t.notice}</p>
        <MemberField
          ctx={ctx}
          selected={[ctx.memberId]}
          select={(item) => {
            setTarget(item);
            command.reset();
          }}
          button={t.to}
        />
        {target && (
          <>
            <b>
              {t.to} · {target.name} #{String(target.id)}
            </b>
            <label>
              {t.quantity}
              <input
                inputMode="numeric"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </label>
            <button
              className="cta"
              disabled={command.pending || !count || count > rights}
              onClick={() => void submit()}
            >
              {command.label(t.merge)}
            </button>
          </>
        )}
        {command.feedback}
      </div>
    </details>
  );
}
export default function Launch(ctx: FeatureProps & { select: (child: Community) => void }) {
  const { lang, symbol, addresses, token, memberId } = ctx;
  const t = wording[lang];
  const [name, setName] = useState('');
  const [recipientText, setRecipient] = useState<string>(ctx.account ?? '');
  const [distributor, setDistributor] = useState('');
  const [mode, setMode] = useState('direct');
  const [root, setRoot] = useState('');
  const [round, setRound] = useState(String(ctx.phase || 1n));
  const [args, setArgs] = useState('0x');
  const [review, setReview] = useState(false);
  const [created, setCreated] = useState<{ address: Address; symbol: string; block: bigint }>();
  const registration = useQuery({
    queryKey: ['registered', created?.address, String(created?.block)],
    enabled: !!created,
    queryFn: async () => {
      const confirmed = await readCommunity(created!.address, created!.block);
      if (confirmed.symbol !== created!.symbol) throw Error('changed');
      return confirmed;
    },
  });
  const child = registration.data;
  const command = useCommand(ctx);
  const status = useBlockQuery(ctx, {
    queryKey: ['launch'],
    queryFn: () => eligibility(ctx),
  });
  const data = status.data;
  const fullName = data && launchSymbol(name, data.length, symbol);
  const registered = useBlockQuery(ctx, {
    queryKey: ['symbol', fullName],
    enabled: !!fullName,
    queryFn: () => readAt(ctx)<Address>('Launch', 'tokenAddressBySymbol', [fullName]),
  });
  const target =
    mode === 'drop'
      ? addresses.AirdropDistributor
      : recipient(mode === 'direct' ? recipientText : distributor);
  const payload =
    mode === 'direct'
      ? '0x'
      : mode === 'drop'
        ? snapshotData(root, round, ctx.phase)
        : isHex(args) && args.length % 2 === 0
          ? args
          : undefined;
  const free = registered.data === zeroAddress;
  const ready = !!(free && fullName && data?.rights && target && payload);
  async function submit() {
    if (!target || !ready || !fullName) return;
    const tx = await command.submit({
      address: addresses.Launch,
      abi: registries.Launch as Abi,
      method: 'launchToken',
      args: [name, token, memberId, target, mode === 'direct' ? 0 : 1, payload as Hex],
      async before() {
        const latest = readAt({ ...ctx, blockNumber: await ctx.client.getBlockNumber() });
        const [count, occupied] = await Promise.all([
          latest<bigint>('Launch', 'remainingLaunchCount', [token, memberId]),
          latest<Address>('Launch', 'tokenAddressBySymbol', [fullName]),
        ]);
        if (!count || occupied !== zeroAddress) throw Error('changed');
      },
    });
    if (!tx) return;
    const event = tx.events.find((log) => log.eventName === 'TokenLaunched')?.args as
      { tokenAddress: Address; parentTokenAddress: Address; symbol: string } | undefined;
    if (event && isAddressEqual(event.parentTokenAddress, token) && event.symbol === fullName) {
      setCreated({ address: getAddress(event.tokenAddress), symbol: fullName, block: tx.block });
    }
  }
  if (!data)
    return <Load lang={lang} retry={status.isError ? () => void status.refetch() : undefined} />;
  if (created && !child)
    return (
      <div className="community-flow card">
        {command.feedback}
        <Load
          lang={lang}
          retry={registration.isError ? () => void registration.refetch() : undefined}
        />
      </div>
    );
  if (child)
    return (
      <div className="community-flow card">
        <h2>
          {t.done} · {child.symbol}
        </h2>
        <AddressCopy lang={lang} value={child.address} />
        {command.feedback}
        <button
          className="cta"
          onClick={() => {
            ctx.select(child);
            location.hash = '/mine';
          }}
        >
          {t.enter}
        </button>
        {mode === 'drop' && (
          <a className="link" href={'#/airdrop?token=' + child.address}>
            {t.uri}
          </a>
        )}
      </div>
    );
  return (
    <div className="community-flow">
      <section className="card data-card">
        {data.rights !== undefined && (
          <div>
            <span>{t.rights}</span>
            <b data-testid="launch-count">{String(data.rights)}</b>
          </div>
        )}
        <div>
          <span>{t.issued}</span>
          <b>
            {String(data.issued)} / {String(data.limit)}
          </b>
        </div>
        {data.credit !== undefined && (
          <div>
            <span>{t.credit}</span>
            <b>
              <NumberValue
                value={data.credit}
                decimals={data.decimals}
                symbol={symbol}
                lang={lang}
              />
            </b>
          </div>
        )}
        <div>
          <span>{t.threshold}</span>
          <b>
            <NumberValue
              value={data.threshold}
              decimals={data.decimals}
              symbol={symbol}
              lang={lang}
            />
          </b>
        </div>
      </section>
      {!memberId ? (
        <button className="cta" onClick={ctx.pick}>
          {ctx.account ? copy[lang].select : copy[lang].connect}
        </button>
      ) : !data.rights && !review ? (
        <section className="card community-input">
          <p>{t.require}</p>
          <a className="link" href="#/rewards?type=gov">
            {t.mint}
          </a>
        </section>
      ) : null}
      {memberId > 0n && (
        <>
          <section className="card community-form">
            <h2>{review ? t.send : t.title}</h2>
            {!review ? (
              <>
                <label>
                  {t.symbol}
                  <input
                    data-testid="launch-symbol"
                    value={name}
                    autoComplete="off"
                    onChange={(e) => setName(e.target.value)}
                  />
                  <small>
                    {new TextEncoder().encode(name).length}/{String(data.length)} {t.bytes}
                  </small>
                </label>
                {fullName && (
                  <p role="status">
                    {fullName} ·{' '}
                    {registered.data && !free ? (
                      t.taken
                    ) : (
                      <NumberValue value={data.initial} decimals={data.decimals} lang={lang} />
                    )}
                  </p>
                )}
                <label>
                  {t.title}
                  <select
                    data-testid="launch-mode"
                    value={mode}
                    onChange={(e) => setMode(e.target.value)}
                  >
                    <option value="direct">{t.direct}</option>
                    <option value="drop">{t.drop}</option>
                    <option value="custom">{t.custom}</option>
                  </select>
                </label>
                {mode === 'direct' ? (
                  <label>
                    {t.address}
                    <textarea
                      rows={2}
                      className="encoded-value"
                      spellCheck={false}
                      autoCapitalize="none"
                      value={recipientText}
                      data-testid="launch-recipient"
                      onChange={(e) => setRecipient(e.target.value)}
                    />
                  </label>
                ) : mode === 'drop' ? (
                  <>
                    <label>
                      {t.root}
                      <textarea
                        rows={3}
                        className="encoded-value"
                        spellCheck={false}
                        autoCapitalize="none"
                        data-testid="launch-root"
                        value={root}
                        onChange={(e) => setRoot(e.target.value.trim())}
                      />
                    </label>
                    <label>
                      {t.round}
                      <input
                        inputMode="numeric"
                        value={round}
                        data-testid="launch-round"
                        onChange={(e) => setRound(e.target.value)}
                      />
                    </label>
                  </>
                ) : (
                  <>
                    <label>
                      {t.contract}
                      <textarea
                        rows={2}
                        className="encoded-value"
                        spellCheck={false}
                        autoCapitalize="none"
                        value={distributor}
                        onChange={(e) => setDistributor(e.target.value)}
                      />
                    </label>
                    <label>
                      {t.data}
                      <textarea value={args} onChange={(e) => setArgs(e.target.value)} />
                    </label>
                  </>
                )}
                {name && (!fullName || !target || !payload) && (
                  <p role="alert" className="error-msg">
                    {t.invalid}
                  </p>
                )}
                <button
                  className="cta"
                  data-testid="launch-review"
                  disabled={!ready}
                  onClick={() => setReview(true)}
                >
                  {t.next}
                </button>
              </>
            ) : (
              <>
                <div>
                  {t.symbol} ·{' '}
                  <b>
                    {fullName}@{symbol}
                  </b>
                </div>
                <div>
                  {t.first} · {exactNumber(data.initial, data.decimals)} {fullName}
                </div>
                {target && (
                  <div>
                    {mode === 'direct' ? t.address : t.contract} ·{' '}
                    <AddressCopy value={target} lang={lang} />
                  </div>
                )}
                {mode === 'drop' && (
                  <>
                    <div>
                      {t.root} · {root}
                    </div>
                    <div>
                      {t.round} · {round}
                    </div>
                  </>
                )}
                {mode === 'custom' && (
                  <div>
                    {t.data} · {args}
                  </div>
                )}
                {command.feedback}
                <button
                  className="cta"
                  data-testid="launch-send"
                  disabled={!ready || command.pending || !!command.hash}
                  onClick={() => void submit()}
                >
                  {command.label(t.send)}
                </button>
                <button
                  disabled={command.pending}
                  className="cta outline"
                  onClick={() => {
                    setReview(false);
                    command.reset();
                  }}
                >
                  {t.back}
                </button>
              </>
            )}
          </section>
          {!!data.rights && !review && <Merge ctx={ctx} rights={data.rights} />}
        </>
      )}
    </div>
  );
}
