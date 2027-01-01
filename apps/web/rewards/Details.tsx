import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { governanceReward, lpReward, share } from '../../../packages/protocol/reward';
import { PRECISION } from '../../../packages/protocol/partnerReward';
import { groupMember, lpMember, recipient } from '../actions/historyRead';
import { actionReader, readAsset, readProposal } from '../actions/read';
import { useSnapshot } from '../actions/shared';
import type { Address } from 'viem';
import { copy, roles, type Lang } from '../copy';
import type { FeatureProps } from '../feature';
import { decimal, money, percent } from '../partner/format';
import { reader } from '../partner/read';
import Proof from '../partner/Proof';
import '../partner/partner.css';
import { NumberValue } from '../ui/NumberValue';
import { AddressCopy, Load } from '../ui/Shared';
import { rewardsCopy } from './copy';
import type { GovEntry, Reward, ServiceEntry } from './read';
import {
  partnerProof,
  providerProof,
  serviceProof,
  sources,
  type SourceRole,
  type Source,
} from './service';
import type { Claim } from './transactions';

export interface Controls {
  busy: boolean;
  submit: (claim: Claim) => void;
}
interface Props {
  ctx: FeatureProps;
  row: Reward;
}
interface ServiceProps extends Controls {
  ctx: FeatureProps;
  row: ServiceEntry;
}

export function Line({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="rw-line">
      <span>{label}</span>
      <strong>{children}</strong>
    </div>
  );
}
function Matched({ lang, ok }: { lang: Lang; ok: boolean }) {
  const t = rewardsCopy[lang];
  return (
    <p className={ok ? 'rw-match' : 'rw-error'} data-testid="rewards-match">
      {ok ? t.match : t.mismatch}
    </p>
  );
}
function Fetch<T>({
  ctx,
  keys,
  read,
  children,
}: {
  ctx: FeatureProps;
  keys: (string | bigint)[];
  read: () => Promise<T>;
  children: (data: T) => ReactNode;
}) {
  const query = useSnapshot(ctx, ['rewards', ...keys], read);
  if (query.data === undefined)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  return children(query.data);
}
async function govDetails(ctx: FeatureProps, round: bigint) {
  const read = actionReader(ctx);
  const key = [ctx.token, round];
  const [pool, votes, total, boost, totalBoost] = await Promise.all([
    read<bigint>('Mint', 'govReward', key),
    read<bigint>('Vote', 'voteAmountByMemberId', [...key, ctx.memberId]),
    read<bigint>('Vote', 'totalVoteAmount', key),
    read<bigint>('Vote', 'voterBoost', [...key, ctx.memberId]),
    read<bigint>('Vote', 'totalVoterBoost', key),
  ]);
  return {
    pool,
    votes,
    total,
    boost,
    totalBoost,
    computed: governanceReward(pool, votes, total, boost, totalBoost),
  };
}
function Governance({ ctx, row }: { ctx: FeatureProps; row: GovEntry }) {
  const t = rewardsCopy[ctx.lang];
  const { round, currency } = row;
  // The ended round's vote and boost inputs are independent of settlement.
  const scope = [ctx.client.uid, ctx.token, ctx.memberId, round, row.vote, row.boost].join(':');
  const query = useQuery({
    queryKey: ['governance-reward-details', scope, ctx.addresses, ctx.rewind],
    queryFn: () => govDetails(ctx, round),
    staleTime: Infinity,
  });
  if (!query.data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const { pool, votes, total, boost, totalBoost, computed } = query.data;
  return (
    <>
      <Line label={t.govPool}>{money(pool, currency)}</Line>
      <Line label={t.vote}>{money(row.vote, currency)}</Line>
      <p>
        {decimal(computed.votePool, currency.decimals)} × {decimal(votes, 18)} ÷{' '}
        {decimal(total, 18)} = {money(computed.vote, currency)}
      </p>
      <Line label={t.boost}>{money(row.boost, currency)}</Line>
      <p>{totalBoost ? t.boostHint : t.noBoost}</p>
      {!!totalBoost && (
        <p>
          {decimal(computed.boostPool, currency.decimals)} × {decimal(boost, 18)} ÷{' '}
          {decimal(totalBoost, 18)} = {money(computed.boost, currency)}
        </p>
      )}
      <Matched lang={ctx.lang} ok={computed.vote === row.vote && computed.boost === row.boost} />
      <a className="link" href={'#/governance?view=mine&round=' + round}>
        {t.check}
      </a>
    </>
  );
}
async function groupDetails(ctx: FeatureProps, id: bigint, round: bigint) {
  const key = [ctx.token, round, id];
  const read = actionReader(ctx);
  const [member, total, [verifier], address, verified] = await Promise.all([
    groupMember(ctx, id, round, ctx.memberId),
    read<bigint>('GroupActionExecutor', 'totalActionFinalScore', key),
    read<[bigint, bigint, number]>('GroupActionExecutor', 'verifierElectionByRound', key),
    read<Address>('GroupJoin', 'joinTokenAddress', [ctx.token, id]),
    read<boolean>('GroupActionExecutor', 'isRoundVerified', key),
  ]);
  const { groupId, ownAmount, providerAmount } = member.position;
  const [groupName, verifierName, asset] = await Promise.all([
    read<string>('MemberNFT', 'memberName', [groupId]),
    read<string>('MemberNFT', 'memberName', [verifier]),
    readAsset(ctx, address),
  ]);
  return {
    member,
    total,
    asset,
    verified,
    amount: ownAmount + providerAmount,
    group: groupName + ' #' + groupId,
    verifier: verifierName + ' #' + verifier,
  };
}
function Group({ ctx, row, budget }: Props & { budget: bigint }) {
  const { round, currency, id } = row;
  const t = rewardsCopy[ctx.lang];
  return (
    <Fetch ctx={ctx} keys={['group', round, id]} read={() => groupDetails(ctx, id, round)}>
      {({ member, total, asset, amount, group, verifier, verified }) => {
        const score = amount * member.origin[0];
        const reward = share(budget, score, total);
        return (
          <>
            <Line label={t.group}>{group}</Line>
            <Line label={t.verifier}>{verifier}</Line>
            <Line label={t.participation}>{money(amount, asset)}</Line>
            <Line label={t.score}>
              {member.origin[1] && verified ? t.verified : t.unverified} ·{' '}
              {String(member.origin[0])}
            </Line>
            <Line label={t.final}>
              {decimal(amount, asset.decimals)} × {String(member.origin[0])} ={' '}
              {decimal(member.final[0], asset.decimals)}
            </Line>
            <Line label={t.total}>{decimal(total, asset.decimals)}</Line>
            <p>
              {decimal(budget, currency.decimals)} × {decimal(score, asset.decimals)} ÷{' '}
              {decimal(total, asset.decimals)} = {money(reward, currency)}
            </p>
            <Matched
              lang={ctx.lang}
              ok={verified && score === member.final[0] && reward === row.pending + row.minted}
            />
          </>
        );
      }}
    </Fetch>
  );
}

async function lpDetails(ctx: FeatureProps, id: bigint, round: bigint, budget: bigint) {
  const read = actionReader(ctx);
  const key = [ctx.token, round, id];
  const phase = round + 1n;
  const [member, total, deduction, [govRatio], multiplier, power, totalPower] = await Promise.all([
    lpMember(ctx, id, round, ctx.memberId),
    read<bigint>('LpExecutor', 'joinedAmountByActionId', key),
    read<bigint>('LpExecutor', 'deductionByRound', key),
    read<[bigint, boolean]>('LpExecutor', 'govRatio', [...key, ctx.memberId]),
    read<bigint>('LpExecutor', 'govRatioMultiplier', [ctx.token, id]),
    reader(ctx)<bigint>('Stake', 'govPower', [ctx.token, phase, ctx.memberId]),
    reader(ctx)<bigint>('Stake', 'totalGovPower', [ctx.token, phase]),
  ]);
  const effective = member.amount - member.deduction;
  const supply = total - deduction;
  const computed = lpReward(
    budget,
    effective,
    supply,
    share(PRECISION, power, totalPower),
    multiplier,
    totalPower,
  );
  return { member, effective, supply, govRatio, multiplier, computed };
}
function LP({ ctx, row, budget }: Props & { budget: bigint }) {
  const { round, currency, id } = row;
  const t = rewardsCopy[ctx.lang];
  return (
    <Fetch ctx={ctx} keys={['lp', round, id]} read={() => lpDetails(ctx, id, round, budget)}>
      {({ member, effective, supply, govRatio, multiplier, computed }) => (
        <>
          <Line label={t.lpBalance}>{decimal(member.amount, 18)} LP</Line>
          <Line label={t.deduction}>{decimal(member.deduction, 18)} LP</Line>
          <Line label={t.effective}>{decimal(effective, 18)} LP</Line>
          <Line label={t.effectiveTotal}>{decimal(supply, 18)} LP</Line>
          <Line label={t.before}>{money(computed.beforeCap, currency)}</Line>
          <p>
            {decimal(budget, currency.decimals)} × {decimal(effective, 18)} ÷ {decimal(supply, 18)}{' '}
            = {money(computed.beforeCap, currency)}
          </p>
          <Line label={t.power}>
            {t.phase(round + 1n)} · {percent(govRatio)}
          </Line>
          <Line label={t.cap}>
            {computed.cap === null
              ? t.noCap
              : decimal(budget, currency.decimals) +
                ' × ' +
                percent(govRatio) +
                ' × ' +
                decimal(multiplier, 18) +
                ' = ' +
                money(computed.cap, currency)}
          </Line>
          <Line label={row.status === 1 ? t.expected : t.paid}>{money(member.mint, currency)}</Line>
          <Line label={row.status === 1 ? t.burn : t.burned}>{money(member.burn, currency)}</Line>
          <Matched
            lang={ctx.lang}
            ok={computed.minted === member.mint && computed.burn === member.burn}
          />
        </>
      )}
    </Fetch>
  );
}

function SourceDetails({
  ctx,
  row,
  role,
  source,
}: {
  ctx: FeatureProps;
  row: ServiceEntry;
  role: SourceRole;
  source: Source;
}) {
  const t = rewardsCopy[ctx.lang];
  const { currency } = row;
  const [open, setOpen] = useState(false);
  const keys = [role, row.token, row.round, row.id, source.groupId, source.actionId];
  return (
    <>
      <button className="rw-open" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t.sourceDetail}
        <ChevronDown size={16} />
      </button>
      {open &&
        (role === 'partner' ? (
          <Fetch ctx={ctx} keys={keys} read={() => partnerProof(ctx, row, source)}>
            {(data) => (
              <div className="partner-page">
                <Proof
                  ctx={{ ...ctx, token: row.source }}
                  groupId={source.groupId}
                  round={row.round}
                  data={data}
                  currency={{ ...currency, title: row.title }}
                  amount={source.amount}
                  waiting={false}
                />
              </div>
            )}
          </Fetch>
        ) : (
          <Fetch ctx={ctx} keys={keys} read={() => providerProof(ctx, row, source)}>
            {({ asset, budget, beforeCap, groupWeight, layers, matched }) => (
              <>
                <Line label={t.groupWeight}>{money(groupWeight, asset)}</Line>
                <Line label={t.before}>{money(beforeCap, currency)}</Line>
                <Line label={t.after}>{money(budget, currency)}</Line>
                {layers.map((layer, i) => (
                  <div key={i}>
                    <Line label={t.layer(i + 1) + ' · ' + percent(layer.ratio)}>
                      {money(layer.amount, currency)}
                    </Line>
                    <Line label={t.contribution}>{money(layer.weight, asset)}</Line>
                    <p>
                      {decimal(layer.pool, currency.decimals)} ×{' '}
                      {decimal(layer.weight, asset.decimals)} ÷{' '}
                      {decimal(groupWeight, asset.decimals)} = {money(layer.amount, currency)}
                    </p>
                  </div>
                ))}
                <Matched lang={ctx.lang} ok={matched} />
              </>
            )}
          </Fetch>
        ))}
    </>
  );
}

function Sources({ ctx, row, role, busy, submit }: ServiceProps & { role: SourceRole }) {
  const { round, id, token, currency } = row;
  const t = rewardsCopy[ctx.lang];
  const [selected, setSelected] = useState<string[]>([]);
  const key = (source: Source) => source.groupId + '-' + source.actionId;
  return (
    <Fetch
      ctx={ctx}
      keys={['sources', token, round, id, role]}
      read={() => sources(ctx, row, role)}
    >
      {(items) => {
        const pending = items.filter((item) => !item.minted);
        const picked = pending.filter((item) => selected.includes(key(item)));
        return (
          <div className="rw-stack">
            {pending.length > 1 && <p>{t.sourcesLimit}</p>}
            {items.map((item) => {
              const sourceKey = key(item);
              const checked = selected.includes(sourceKey);
              return (
                <div
                  key={sourceKey}
                  className="rw-source"
                  data-testid={'rewards-source-' + role + '-' + sourceKey}
                >
                  <label>
                    {!item.minted && pending.length > 1 && (
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={busy || (!checked && picked.length >= 32)}
                        onChange={() =>
                          setSelected(
                            checked
                              ? selected.filter((x) => x !== sourceKey)
                              : [...selected, sourceKey],
                          )
                        }
                      />
                    )}
                    {item.groupName} #{String(item.groupId)} · {item.title} #{String(item.actionId)}
                  </label>
                  <Line label={item.minted ? t.settled : t.pending}>
                    <NumberValue {...currency} value={item.amount} lang={ctx.lang} />
                  </Line>
                  <SourceDetails ctx={ctx} row={row} role={role} source={item} />
                  {!item.minted && (
                    <button
                      className="rw-small"
                      disabled={busy}
                      onClick={() => submit({ kind: 'sources', row, role, sources: [item] })}
                    >
                      {t.mint}
                    </button>
                  )}
                </div>
              );
            })}
            {picked.length > 1 && (
              <button
                className="cta"
                disabled={busy}
                onClick={() => submit({ kind: 'sources', row, role, sources: picked })}
              >
                {t.batch} · {t.selected(picked.length)}
              </button>
            )}
          </div>
        );
      }}
    </Fetch>
  );
}

function Service(props: ServiceProps) {
  const { ctx, row } = props;
  const { round, id, token, currency } = row;
  const t = rewardsCopy[ctx.lang];
  return (
    <>
      <Fetch ctx={ctx} keys={['service', token, round, id]} read={() => serviceProof(ctx, row)}>
        {({
          asset,
          config,
          totalWeight,
          groupWeight,
          actions,
          verification,
          owner,
          verifier,
          govRatio,
          cap,
          matched,
        }) => (
          <>
            <Line label={t.source}>
              {asset.symbol} <AddressCopy value={asset.address} lang={ctx.lang} />
            </Line>
            <Line label={t.allocated}>{percent(config.verifier)}</Line>
            <Line label={t.totalWeight}>{money(totalWeight, asset)}</Line>
            {actions.map((action) => (
              <div key={String(action.actionId)} className="rw-source">
                <Line label={action.title + ' #' + action.actionId}>
                  {money(action.reward, asset)}
                </Line>
                <Line label={t.verifier}>#{String(action.verifier)}</Line>
                {owner && <Line label={t.groupWeight}>{money(action.groupReward, asset)}</Line>}
              </div>
            ))}
            {!!verification && (
              <>
                <Line label={t.verifierWeight}>{money(verification, asset)}</Line>
                <p>
                  {decimal(row.service.rewardAmount, currency.decimals)} ×{' '}
                  {percent(config.verifier)} × {decimal(verification, asset.decimals)} ÷{' '}
                  {decimal(totalWeight, asset.decimals)} = {money(verifier, currency)}
                </p>
              </>
            )}
            {owner && (
              <>
                <Line label={t.groupWeight}>{money(groupWeight, asset)}</Line>
                <Line label={t.before}>{money(row.beforeCap, currency)}</Line>
                <p>
                  {decimal(row.service.rewardAmount, currency.decimals)} ×{' '}
                  {percent(PRECISION - config.verifier)} × {decimal(groupWeight, asset.decimals)} ÷{' '}
                  {decimal(totalWeight, asset.decimals)}
                </p>
                <Line label={t.power}>
                  {t.phase(round + 2n)} · {percent(govRatio)}
                </Line>
                <Line label={t.cap}>
                  {cap === null
                    ? t.noCap
                    : decimal(row.service.rewardAmount, currency.decimals) +
                      ' × ' +
                      percent(govRatio) +
                      ' × ' +
                      decimal(config.multiplier, 18) +
                      ' = ' +
                      money(cap, currency)}
                </Line>
                <Line label={t.after}>{money(row.budget, currency)}</Line>
                <Line label={row.roles.owner.status === 1 ? t.burn : t.burned}>
                  {money(row.burn, currency)}
                </Line>
                {owner.layers.map((layer, i) => (
                  <div key={i}>
                    <Line label={t.layer(i + 1) + ' · ' + percent(layer.ratio)}>
                      {money(layer.pool, currency)}
                    </Line>
                    <Line label={t.ownerShare}>{money(layer.amount, currency)}</Line>
                  </div>
                ))}
                <Line label={t.otherProviders}>{money(owner.providers, currency)}</Line>
                <Line label={t.partners}>{money(owner.partnerAmount, currency)}</Line>
                {owner.partners.map((p) => (
                  <Line
                    key={p.actionId + '-' + p.id}
                    label={'#' + p.actionId + ' → #' + p.id + ' · ' + percent(p.ratio)}
                  >
                    {money(p.amount, currency)}
                  </Line>
                ))}
                <Line label={roles[ctx.lang].owner}>{money(owner.amount, currency)}</Line>
              </>
            )}
            <Matched lang={ctx.lang} ok={matched} />
          </>
        )}
      </Fetch>
      {(['provider', 'partner'] as const).map(
        (role) =>
          row.roles[role].status > 0 && (
            <section className="rw-stack" key={role}>
              <h3>
                {roles[ctx.lang][role]} · {t.sources}
              </h3>
              <Sources {...props} role={role} />
            </section>
          ),
      )}
    </>
  );
}

export default function Details({ ctx, row, ...controls }: Props & Controls) {
  const t = rewardsCopy[ctx.lang];
  if (row.kind === 'gov') return <Governance ctx={ctx} row={row} />;
  const { id, round, currency } = row;
  const target = { ...ctx, token: currency.address };
  return (
    <>
      <Fetch
        ctx={ctx}
        keys={['proposal', currency.address, id, round]}
        read={() => readProposal(target, id, round)}
      >
        {({ stats, budget, row: proposal }) => (
          <>
            <Line label={t.pool}>{money(stats.pool, currency)}</Line>
            <Line label={t.votes}>{decimal(proposal.votes, 18)}</Line>
            <Line label={t.totalVotes}>{decimal(stats.totalVotes, 18)}</Line>
            <Line label={t.threshold}>{decimal(stats.threshold, 18)}</Line>
            <Line label={t.proposal}>{money(budget, currency)}</Line>
            {!!stats.totalVotes && proposal.votes >= stats.threshold && (
              <p>
                {decimal(stats.pool, currency.decimals)} × {decimal(proposal.votes, 18)} ÷{' '}
                {decimal(stats.totalVotes, 18)} = {money(budget, currency)}
              </p>
            )}
            {row.kind === 'group' && <Group ctx={ctx} row={row} budget={budget} />}
            {row.kind === 'lp' && <LP ctx={ctx} row={row} budget={budget} />}
            {row.kind === 'other' && (
              <>
                <Line label={t.executive}>
                  <AddressCopy lang={ctx.lang} value={row.executor} />
                </Line>
                {row.minted > 0n && (
                  <Fetch
                    ctx={ctx}
                    keys={['recipient', round, id]}
                    read={() => recipient(ctx, id, round)}
                  >
                    {(data) => (
                      <Line label={t.recipient}>
                        {data ? (
                          <AddressCopy lang={ctx.lang} value={data.recipient} />
                        ) : (
                          copy[ctx.lang].readError
                        )}
                      </Line>
                    )}
                  </Fetch>
                )}
              </>
            )}
          </>
        )}
      </Fetch>
      {row.kind === 'service' && <Service ctx={ctx} row={row} {...controls} />}
    </>
  );
}
