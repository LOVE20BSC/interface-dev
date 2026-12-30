import { useQuery } from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  RefreshCw,
  Users,
  X,
} from 'lucide-react';
import { useState } from 'react';
import { copy, type Language } from './copy';
import { compactNumber } from '../../../packages/protocol/numbers';
import { PercentValue } from '../ui/NumberValue';
import Proof from './Proof';
import {
  readGroup,
  readProof,
  readReward,
  readRound,
  readService,
  type ChainContext,
  type PartnerConfiguration,
  type PartnerMint,
  type RoundData,
  type Service,
} from './read';
import './partner.css';

export type { PartnerConfiguration, PartnerMint } from './read';

export interface PartnerProps extends ChainContext {
  initialRound: bigint;
  lang: Language;
  onEdit?: (config: PartnerConfiguration) => void;
  onMint?: (request: PartnerMint) => void;
  pending?: PartnerMint | PartnerConfiguration;
}

type Tab = 'partnered' | 'owned';

function scope(ctx: ChainContext) {
  return [
    'partner',
    ctx.client.uid,
    ctx.addresses.GroupServiceExecutor,
    ctx.token,
    String(ctx.memberId),
  ];
}

function ErrorNotice({ lang, retry }: { lang: Language; retry: () => void }) {
  return (
    <div role="alert" className="ps-error">
      {copy[lang].readError}
      <button type="button" onClick={retry}>
        {copy[lang].retry}
      </button>
    </div>
  );
}

function Loading({ lang }: { lang: Language }) {
  return (
    <div className="ps-loading" role="status">
      {copy[lang].loading}
    </div>
  );
}

interface PickerProps {
  lang: Language;
  round: bigint;
  max: bigint;
  onChange: (round: bigint) => void;
}

function RoundPicker({ lang, round, max, onChange }: PickerProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const t = copy[lang];
  const number = draft && /^\d+$/.test(draft) ? BigInt(draft) : 0n;
  const valid = number > 0n && number <= max;
  if (draft !== null)
    return (
      <form
        className="ps-picker"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) {
            onChange(number);
            setDraft(null);
          }
        }}
      >
        <input
          autoFocus
          data-testid="partner-round-input"
          aria-label={t.jump}
          value={draft}
          inputMode="numeric"
          maxLength={78}
          onFocus={(event) => event.currentTarget.select()}
          aria-invalid={!valid}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setDraft(null);
          }}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button type="submit" disabled={!valid} className="ps-primary">
          {t.go}
        </button>
        <button
          type="button"
          aria-label={t.close}
          className="ps-icon"
          onClick={() => setDraft(null)}
        >
          <X size={18} />
        </button>
        {!valid && <span role="alert">{t.range(max)}</span>}
      </form>
    );
  return (
    <div className="ps-switcher">
      <button
        type="button"
        data-testid="partner-prev-round"
        className="ps-icon"
        aria-label={t.previous}
        disabled={round <= 1n || max === 0n}
        onClick={() => onChange(round - 1n)}
      >
        <ChevronLeft size={20} />
      </button>
      <button
        type="button"
        data-testid="partner-round"
        className="ps-round"
        disabled={!max}
        aria-label={t.jump + ' · ' + t.round(round)}
        onClick={() => setDraft(String(round))}
      >
        {t.round(round)} <ChevronDown size={15} />
      </button>
      <button
        type="button"
        data-testid="partner-next-round"
        className="ps-icon"
        aria-label={t.next}
        disabled={round >= max}
        onClick={() => onChange(round + 1n)}
      >
        <ChevronRight size={20} />
      </button>
    </div>
  );
}

interface ServiceProps {
  ctx: PartnerProps;
  config: PartnerConfiguration;
  service: Service;
  ratio: bigint;
  current: boolean;
}

function ServiceRow({ ctx, config, service, ratio, current }: ServiceProps) {
  const { lang, blockNumber, memberId, onMint, pending } = ctx;
  const { round, groupId, actionId } = config;
  const { serviceTokenAddress, serviceActionId } = service;
  const t = copy[lang];
  const [open, setOpen] = useState(false);
  const serviceKey = [
    ...scope(ctx),
    String(blockNumber),
    serviceTokenAddress,
    String(serviceActionId),
  ];
  const rowKey = [...serviceKey, String(round), String(groupId), String(actionId)];
  const meta = useQuery({
    queryKey: [...serviceKey, 'meta'],
    queryFn: () => readService(ctx, service),
    staleTime: Infinity,
  });
  const reward = useQuery({
    queryKey: [...rowKey, 'amount'],
    queryFn: () => readReward(ctx, config, service),
    staleTime: Infinity,
  });
  const proof = useQuery({
    queryKey: [...rowKey, 'proof'],
    queryFn: () => readProof(ctx, config, service, ratio),
    staleTime: Infinity,
    enabled: open && !!meta.data && !!reward.data,
  });
  const retry = () => {
    if (meta.isError) void meta.refetch();
    if (reward.isError) void reward.refetch();
  };
  const state = current
    ? 'waiting'
    : reward.data?.minted
      ? 'minted'
      : reward.data?.amount
        ? 'pending'
        : 'noReward';
  const testId = 'partner-service-' + serviceTokenAddress.toLowerCase() + '-' + serviceActionId;
  const minting =
    pending &&
    'serviceActionId' in pending &&
    pending.round === round &&
    pending.groupId === groupId &&
    pending.sourceActionId === actionId &&
    pending.serviceActionId === serviceActionId &&
    pending.serviceTokenAddress === serviceTokenAddress;
  return (
    <div className="ps-service">
      <button
        type="button"
        data-testid={testId}
        className="ps-row"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="ps-service-name">
          {meta.data?.title ?? t.service} <span>#{String(serviceActionId)}</span>
        </span>
        <span className="ps-open">
          {open ? <ChevronUp size={17} /> : <ChevronDown size={17} />}
        </span>
        {meta.data && reward.data && (
          <>
            <span className={'ps-status ps-' + state}>{t[state]}</span>
            <strong className="ps-amount">
              {!current && compactNumber(reward.data.amount, meta.data.decimals) + ' '}
              {meta.data.symbol}
            </strong>
          </>
        )}
      </button>
      {meta.isError || reward.isError ? (
        <ErrorNotice lang={lang} retry={retry} />
      ) : !meta.data || !reward.data ? (
        <Loading lang={lang} />
      ) : (
        <>
          {state === 'pending' && onMint && (
            <button
              type="button"
              data-testid={'partner-mint-' + serviceActionId}
              className="ps-primary ps-mint"
              disabled={!!pending}
              aria-busy={!!minting}
              onClick={() =>
                onMint({
                  serviceTokenAddress,
                  round,
                  serviceActionId,
                  sourceActionId: actionId,
                  groupId,
                  partnerId: memberId,
                  amount: reward.data.amount,
                  currency: meta.data,
                })
              }
            >
              {minting ? t.sending : t.mint}
            </button>
          )}
          {open &&
            (proof.isError ? (
              <ErrorNotice lang={lang} retry={() => void proof.refetch()} />
            ) : proof.data ? (
              <Proof
                ctx={ctx}
                round={round}
                groupId={groupId}
                currency={meta.data}
                data={proof.data}
                amount={reward.data.amount}
                waiting={current}
              />
            ) : (
              <Loading lang={lang} />
            ))}
        </>
      )}
    </div>
  );
}

interface GroupProps {
  ctx: PartnerProps;
  roundData: RoundData;
  group: { groupId: bigint; actionIds: bigint[] };
  refresh: () => void;
}

function Group({ ctx, roundData, group, refresh }: GroupProps) {
  const { groupId, actionIds } = group;
  const { lang, memberId, onEdit } = ctx;
  const { round, verifyRound, services, blockNumber } = roundData;
  const t = copy[lang];
  const current = round === verifyRound;
  const owner = groupId === memberId;
  const query = useQuery({
    queryKey: [
      ...scope(ctx),
      'group',
      String(blockNumber),
      String(round),
      String(groupId),
      actionIds.map(String),
    ],
    queryFn: () => readGroup(ctx, round, group),
    staleTime: Infinity,
  });
  if (query.isError) return <ErrorNotice lang={lang} retry={() => void query.refetch()} />;
  if (!query.data) return <Loading lang={lang} />;
  const { actions, actionNames, names } = query.data;
  if (!actions.length) return null;
  return (
    <section className="ps-group" data-testid={'partner-group-' + groupId}>
      <header>
        <Users size={19} aria-hidden="true" />
        <h3>
          {names.get(groupId)} <span>#{String(groupId)}</span>
        </h3>
        <span>{t.actions(actions.length)}</span>
      </header>
      {actions.map((config) => {
        const { actionId, partners } = config;
        const mine = partners.find((item) => item.memberId === memberId);
        return (
          <div
            key={String(actionId)}
            data-testid={'partner-action-' + actionId}
            className="ps-action"
          >
            <div className="ps-action-heading">
              <h4>
                {actionNames.get(actionId)} <span>#{String(actionId)}</span>
              </h4>
              {mine && (
                <span>
                  {t.share}{' '}
                  <b>
                    <PercentValue ratio={mine.ratio} lang={lang} />
                  </b>
                </span>
              )}
            </div>
            {owner && (
              <>
                {partners.length === 0 ? (
                  <p className="ps-note">{t.emptyConfig}</p>
                ) : (
                  <>
                    {partners.map((partner) => (
                      <div key={String(partner.memberId)} className="ps-line">
                        <span>
                          {names.get(partner.memberId)} #{String(partner.memberId)}
                        </span>
                        <strong>
                          <PercentValue ratio={partner.ratio} lang={lang} />
                        </strong>
                      </div>
                    ))}
                    <div className="ps-line ps-total">
                      <span>{t.totalShare}</span>
                      <strong>
                        <PercentValue
                          ratio={partners.reduce((sum, item) => sum + item.ratio, 0n)}
                          lang={lang}
                        />
                      </strong>
                    </div>
                  </>
                )}
                {current && onEdit && (
                  <button
                    type="button"
                    className="ps-edit"
                    data-testid={'partner-edit-' + actionId}
                    disabled={!!ctx.pending}
                    onClick={() =>
                      onEdit({
                        ...config,
                        title: actionNames.get(actionId),
                        groupName: names.get(groupId),
                      })
                    }
                  >
                    {t.edit}
                  </button>
                )}
              </>
            )}
            {mine &&
              (services === null ? (
                <ErrorNotice lang={lang} retry={refresh} />
              ) : services.length === 0 ? (
                <p className="ps-note">{t.emptyServices}</p>
              ) : (
                <>
                  <div className="ps-services-label">{t.service}</div>
                  {services.map((service) => (
                    <ServiceRow
                      key={service.serviceTokenAddress + '-' + service.serviceActionId}
                      ctx={ctx}
                      config={config}
                      service={service}
                      ratio={mine.ratio}
                      current={current}
                    />
                  ))}
                </>
              ))}
          </div>
        );
      })}
    </section>
  );
}

export default function PartnerPage(props: PartnerProps) {
  const { initialRound, lang, memberId } = props;
  const [choice, setChoice] = useState<bigint | null>(null);
  const [tab, setTab] = useState<Tab | null>(null);
  const t = copy[lang];
  const requested = choice ?? initialRound;
  // Pin all downstream reads to the same block. A new block alone does not
  // invalidate the entire group tree. A refresh obtains a new snapshot.
  const query = useQuery({
    queryKey: [...scope(props), 'round', String(requested)],
    queryFn: async ({ signal, client, queryKey }) => {
      const cached = client.getQueryData<RoundData>(queryKey);
      const blockNumber = cached
        ? await props.client.getBlockNumber({ cacheTime: 0 })
        : props.blockNumber;
      return readRound({ ...props, blockNumber }, requested, signal);
    },
    staleTime: 20_000,
    refetchOnWindowFocus: false,
  });
  const { data } = query;
  const refresh = () => void query.refetch();
  const round = data?.round ?? requested;
  const selected =
    tab ?? (data?.groups?.length === 0 && data.owned?.length ? 'owned' : 'partnered');
  const groups =
    selected === 'partnered'
      ? data?.groups
      : data?.owned && (data.owned.length ? [{ groupId: memberId, actionIds: data.owned }] : []);
  return (
    <div className="partner-page" data-testid="partner-page">
      <div className="ps-tools">
        <div>
          <strong>{t.service}</strong>
          {!!data?.round && <span>{round === data.verifyRound ? t.verifying : t.minting}</span>}
        </div>
        {round > 0n && (
          <RoundPicker
            lang={lang}
            round={round}
            max={data?.verifyRound ?? 0n}
            onChange={setChoice}
          />
        )}
        <button
          type="button"
          className="ps-icon ps-refresh"
          onClick={refresh}
          disabled={query.isFetching}
          aria-label={t.refresh}
        >
          <RefreshCw size={16} />
        </button>
      </div>
      {query.isError ? (
        <ErrorNotice lang={lang} retry={refresh} />
      ) : data?.round === 0n ? (
        <p className="ps-empty">{t.notStarted}</p>
      ) : (
        <>
          <div className="ps-tabs">
            {(['partnered', 'owned'] as const).map((key) => (
              <button
                key={key}
                type="button"
                data-testid={'partner-' + key}
                aria-pressed={selected === key}
                onClick={() => setTab(key)}
              >
                {t[key]}
              </button>
            ))}
          </div>
          {!data ? (
            <Loading lang={lang} />
          ) : !groups ? (
            <ErrorNotice lang={lang} retry={refresh} />
          ) : groups.length === 0 ? (
            <p className="ps-empty">{selected === 'partnered' ? t.emptyPartner : t.emptyOwner}</p>
          ) : (
            groups.map((group) => (
              <Group
                key={String(group.groupId) + '-' + round}
                ctx={{ ...props, blockNumber: data.blockNumber }}
                group={group}
                roundData={data}
                refresh={refresh}
              />
            ))
          )}
        </>
      )}
    </div>
  );
}
