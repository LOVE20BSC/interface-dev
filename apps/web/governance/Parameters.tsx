import { useBlockQuery, useHistorySnapshot } from '../useBlockQuery';
import { useState, type ReactNode, type ChangeEventHandler, type HTMLAttributes } from 'react';
import { formatUnits, type Address } from 'viem';
import { readChildren } from '../../../packages/chain/community';
import {
  byteLength,
  decodeConfig,
  proposalProviderLayers,
  type ConfigCheck,
  type NumericField,
  validAddress,
  type ActionConfig,
  type ActionType,
} from '../../../packages/protocol/voteProposal';
import type { FeatureProps } from '../feature';
import type { Category, Row } from '../overview/read';
import { NumberValue, PercentValue } from '../ui/NumberValue';
import { Load } from '../ui/Shared';
import { copy } from './copy';
import { FieldLabel, Help, type Topic } from './ProposalHelp';
import { checkServiceTarget, commonAssets, tokenInfo } from './read';

function decoded(row: Row) {
  try {
    if (row.kind !== 'other' && row.body.creationData)
      return decodeConfig(row.kind, row.body.creationData);
  } catch {
    return undefined;
  }
}
export function Parameters({ ctx, row }: { ctx: FeatureProps; row: Row }) {
  const t = copy[ctx.lang];
  const p = decoded(row);
  const asset = p && 'minJoinAmount' in p ? p.joinTokenAddress : undefined;
  const snapshot = useHistorySnapshot(ctx, asset ? 'proposal-asset:' + asset : undefined);
  const metadata = useBlockQuery(snapshot, {
    queryKey: ['proposal-asset', asset],
    queryFn: () => tokenInfo(snapshot, asset!, false),
    enabled: !!asset,
    staleTime: Infinity,
  });
  if (!p)
    return row.body.creationData && row.body.creationData !== '0x' ? (
      <div className="gov-raw">
        <details>
          <summary>creationData</summary>
          {row.body.creationData}
        </details>
        <Help lang={ctx.lang} topic="creationData" />
      </div>
    ) : null;
  const params: [Exclude<Topic, 'creationData' | 'submitData'>, ReactNode, string?][] = [];
  const ratio = (value: bigint) => <PercentValue ratio={value} lang={ctx.lang} />;
  if ('joinTokenAddress' in p)
    params.push([row.kind === 'lp' ? 'pair' : 'asset', p.joinTokenAddress]);
  if ('govRatioMultiplier' in p)
    params.push(['multiplier', <NumberValue value={p.govRatioMultiplier} lang={ctx.lang} />]);
  if ('actionTokenAddress' in p) {
    params.push(
      ['actionToken', p.actionTokenAddress],
      ['verifierRatio', ratio(p.publicVerifierRatio)],
    );
    p.providerIncentiveRatios.forEach((share, i) =>
      params.push(['providers', ratio(share), t.layer(i + 1)]),
    );
    if (!p.providerIncentiveRatios.length) params.push(['providers', '—']);
  }
  if ('minJoinAmount' in p) {
    const currency = metadata.data;
    params.push(
      [
        'minAmount',
        currency ? (
          <NumberValue
            value={p.minJoinAmount}
            decimals={currency.decimals}
            symbol={currency.symbol}
            lang={ctx.lang}
          />
        ) : metadata.isError ? (
          t.readFailed
        ) : (
          t.loading
        ),
      ],
      ['maxRatio', ratio(p.maxJoinAmountRatio)],
      [
        'activation',
        <NumberValue value={p.activationStakeAmount} lang={ctx.lang} symbol={ctx.symbol} />,
      ],
      [
        'deposit',
        <NumberValue value={p.verifierStakeAmount} lang={ctx.lang} symbol={ctx.symbol} />,
      ],
      ['punishment', ratio(p.verifierPunishmentRatio)],
      ['layers', String(p.providerTraceDepth)],
    );
    p.verificationKeys.forEach((name, i) =>
      params.push(['fields', p.verificationDescriptions[i] || '—', name]),
    );
  }
  return (
    <>
      {params.map(([topic, value, name], i) => (
        <div
          className={
            ['asset', 'pair', 'actionToken'].includes(topic) ? 'ov-info gov-address' : 'ov-info'
          }
          key={i}
        >
          <span>
            {name ?? t[topic]}
            <Help lang={ctx.lang} topic={topic} label={name} />
          </span>
          <strong>{value}</strong>
        </div>
      ))}
    </>
  );
}

export function useAsset(ctx: FeatureProps, asset: string, kind: Category) {
  const enabled = kind !== 'other' && validAddress(asset);
  const snapshot = useHistorySnapshot(ctx, enabled ? 'new-asset:' + kind + ':' + asset : undefined);
  return useBlockQuery(snapshot, {
    queryKey: ['newAsset', asset, kind],
    queryFn: async () => {
      if (kind === 'service') await checkServiceTarget(snapshot, asset as Address);
      return tokenInfo(snapshot, asset as Address, kind === 'lp');
    },
    enabled,
    retry: false,
    staleTime: Infinity,
  });
}

type ProposalInputProps = {
  id: string;
  value: string;
  error?: string;
  hint?: string;
  rows?: number;
  placeholder?: string;
  onChange: ChangeEventHandler<HTMLInputElement | HTMLTextAreaElement>;
} & HTMLAttributes<HTMLInputElement | HTMLTextAreaElement>;

export function ProposalInput({ error, hint, ...props }: ProposalInputProps) {
  const [touched, setTouched] = useState(false);
  const message = touched || props.value ? error : undefined;
  const noteId = props.id + '-note';
  const feedback = {
    'aria-invalid': !!message,
    'aria-describedby': message || hint ? noteId : undefined,
    onBlur: () => setTouched(true),
    onInput: () => setTouched(true),
  };
  return (
    <>
      {props.rows !== undefined ? (
        <textarea {...props} {...feedback} />
      ) : (
        <input {...props} {...feedback} />
      )}
      {message ? (
        <small id={noteId} role="alert">
          {message}
        </small>
      ) : (
        hint && <small id={noteId}>{hint}</small>
      )}
    </>
  );
}

interface AssetProps {
  ctx: FeatureProps;
  value: string;
  select: (value: string) => void;
}

function ServiceTarget({ ctx, value, select }: AssetProps) {
  const t = copy[ctx.lang];
  const [offset, setOffset] = useState(0n);
  const snapshot = useHistorySnapshot(ctx, 'service-children');
  const children = useBlockQuery(snapshot, {
    queryKey: ['service-children', String(offset)],
    queryFn: () => readChildren(snapshot.token, snapshot.blockNumber, offset),
    staleTime: Infinity,
  });
  const page = children.data;
  return (
    <div>
      <div>
        <FieldLabel id="gov-target" lang={ctx.lang} topic="actionToken" />
        <select
          id="gov-target"
          data-testid="gov-target"
          value={value}
          onChange={(event) => select(event.target.value)}
        >
          <option value={ctx.token}>
            {ctx.symbol} · {t.selectToken}
          </option>
          {page?.items.map((item) => (
            <option key={item.address} value={item.address}>
              {item.symbol} · {t.child}
            </option>
          ))}
          {value !== ctx.token && !page?.items.some((item) => item.address === value) && (
            <option value={value}>{value}</option>
          )}
        </select>
      </div>
      <small>{value}</small>
      {!page && (
        <Load
          lang={ctx.lang}
          retry={children.isError ? () => void children.refetch() : undefined}
        />
      )}
      {page && (offset > 0n || page.next !== undefined) && (
        <div className="gov-line">
          <button disabled={offset === 0n} onClick={() => setOffset(offset - 12n)}>
            {t.previous}
          </button>
          <button disabled={page.next === undefined} onClick={() => setOffset(page.next!)}>
            {t.next}
          </button>
        </div>
      )}
    </div>
  );
}

function ParticipationAsset({
  ctx,
  value,
  select,
  lp,
  error,
}: AssetProps & { lp: boolean; error?: string }) {
  const t = copy[ctx.lang];
  const snapshot = useHistorySnapshot(ctx, 'common-assets');
  const query = useBlockQuery(snapshot, {
    queryKey: ['commonAssets'],
    queryFn: () => commonAssets(snapshot),
    staleTime: Infinity,
  });
  const assets = query.data;
  function option(label: string, address?: string) {
    if (!address || !validAddress(address)) return null;
    return (
      <button
        type="button"
        aria-pressed={value.toLowerCase() === address.toLowerCase()}
        onClick={() => select(address)}
      >
        {label}
      </button>
    );
  }
  return (
    <div>
      <div>
        <FieldLabel id="gov-asset" lang={ctx.lang} topic={lp ? 'pair' : 'asset'} />
        <ProposalInput
          error={error}
          id="gov-asset"
          value={value}
          data-testid="gov-asset"
          placeholder="0x…"
          autoCapitalize="none"
          spellCheck={false}
          onChange={(event) => select(event.target.value.trim())}
        />
      </div>
      <div className="gov-options">
        {!lp && option(t.selectToken, ctx.token)}
        {option(t.selectPair, assets?.pair)}
        {!lp &&
          assets?.wrappedSymbol &&
          assets.wrappedSymbol !== 'TestWETH' &&
          option(assets.wrappedSymbol, assets.wrapped)}
        {!lp && assets?.stableSymbol && option(assets.stableSymbol, assets.stable)}
        {assets?.stablePair &&
          option(assets.wrappedSymbol + '/' + assets.stableSymbol + ' LP', assets.stablePair)}
      </div>
      {query.isError && <Load lang={ctx.lang} retry={() => void query.refetch()} />}
    </div>
  );
}

function isZero(value: string) {
  return /^0+(?:\.0+)?$/.test(value.trim());
}

function ProviderLayers({
  ctx,
  values,
  check,
  change,
}: {
  ctx: FeatureProps;
  check: ConfigCheck;
  values: string[];
  change: (values: string[]) => void;
}) {
  const t = copy[ctx.lang];
  const { total, providers } = check;
  return (
    <section className="gov-fields">
      <h3>
        {t.providers}
        <Help lang={ctx.lang} topic="providers" />
      </h3>
      <p className="gov-dim">{t.helpLayers}</p>
      {values.map((value, index) => (
        <div className="gov-line" key={index}>
          <div>
            <FieldLabel
              id={'gov-provider-' + index}
              lang={ctx.lang}
              topic="providers"
              label={t.layer(index + 1)}
            />
            <ProposalInput
              error={providers[index] && t[providers[index]]}
              hint={!value || isZero(value) ? t.zeroProvider : undefined}
              id={'gov-provider-' + index}
              data-testid={'gov-provider-' + index}
              inputMode="decimal"
              value={value}
              onChange={(event) =>
                change(values.map((item, i) => (i === index ? event.target.value : item)))
              }
            />
          </div>
          <button
            type="button"
            aria-label={t.remove + ' · ' + t.layer(index + 1)}
            onClick={() => change(values.filter((_, i) => i !== index))}
          >
            {t.remove}
          </button>
        </div>
      ))}
      <div className="gov-line">
        {values.length < proposalProviderLayers && (
          <button type="button" onClick={() => change([...values, ''])}>
            + {t.addLayer}
          </button>
        )}
        {total !== undefined && (
          <strong data-testid="gov-layers-total">{formatUnits(total, 16)}% / 100%</strong>
        )}
      </div>
      {check.issue === 'invalidLayers' && !providers.some(Boolean) && (
        <p role="alert">{t.invalidLayers}</p>
      )}
    </section>
  );
}

export function ActionFields({
  ctx,
  kind,
  values,
  check,
  change,
  metadata,
}: {
  ctx: FeatureProps;
  kind: ActionType;
  check: ConfigCheck;
  values: ActionConfig;
  change: (patch: Partial<ActionConfig>) => void;
  metadata: ReturnType<typeof useAsset>;
}) {
  const t = copy[ctx.lang];
  const assetProps = { ctx, value: values.asset, select: (asset: string) => change({ asset }) };
  const fields = values.fields;
  const zeroHints: Partial<Record<NumericField, string>> = {
    multiplier: kind === 'lp' ? t.zeroLp : t.zeroService,
    activation: t.zeroActivation,
    deposit: t.zeroDeposit,
    maxRatio: t.zeroCap,
    layers: t.zeroDepth,
  };
  function field(key: NumericField) {
    const issue = check.errors[key];
    const value = values[key];
    const error =
      issue === 'positiveAmount' ? t.positiveAmount(metadata.data!.decimals) : issue && t[issue];
    return (
      <div key={key}>
        <FieldLabel id={key} lang={ctx.lang} topic={key} />
        <ProposalInput
          id={key}
          inputMode={key === 'layers' ? 'numeric' : 'decimal'}
          value={value}
          error={error}
          hint={!value.trim() || isZero(value) ? zeroHints[key] : undefined}
          onChange={(event) => change({ [key]: event.target.value })}
        />
      </div>
    );
  }
  return (
    <>
      {kind === 'service' ? (
        <ServiceTarget {...assetProps} />
      ) : (
        <ParticipationAsset
          {...assetProps}
          lp={kind === 'lp'}
          error={
            !validAddress(values.asset)
              ? t.invalidAddress
              : metadata.isError
                ? t.invalidAsset
                : undefined
          }
        />
      )}
      {metadata.data ? (
        <p className="gov-dim" data-testid="gov-metadata">
          {(kind !== 'group' || values.asset !== ctx.token) && metadata.data.name + ' · '}
          {metadata.data.symbol} · {t.decimals} {metadata.data.decimals} · {t.supply}{' '}
          <NumberValue
            value={metadata.data.supply}
            decimals={metadata.data.decimals}
            lang={ctx.lang}
          />
        </p>
      ) : metadata.isFetching ? (
        <p className="gov-dim">{t.loading}</p>
      ) : (
        kind === 'service' && metadata.isError && <p role="alert">{t.invalidTarget}</p>
      )}
      {kind !== 'group' && (
        <div className="gov-numbers">
          {field('multiplier')}
          {kind === 'service' && field('verifierRatio')}
        </div>
      )}
      {kind === 'service' && (
        <>
          <ProviderLayers
            ctx={ctx}
            check={check}
            values={values.providers}
            change={(providers) => change({ providers })}
          />
        </>
      )}
      {kind === 'group' && (
        <>
          <div className="gov-numbers">
            {field('activation')}
            {field('minAmount')}
            {field('maxRatio')}
            {field('deposit')}
            {field('punishment')}
            {field('layers')}
          </div>
          <h3 className="gov-fields-heading">
            {t.fields}
            <Help lang={ctx.lang} topic="fields" />
            <small>{fields.length}/16</small>
          </h3>
          {fields.map((item, i) => (
            <section key={i} className="gov-fields">
              {(['name', 'description'] as const).map((key) => {
                const issue = check.fields[i][key];
                return (
                  <div key={key}>
                    <div className="gov-counted">
                      <FieldLabel
                        id={'gov-' + key + '-' + i}
                        lang={ctx.lang}
                        topic={key === 'name' ? 'field' : 'description'}
                      />
                      <small>
                        {byteLength(item[key])} / 1,024 {t.bytes}
                      </small>
                    </div>
                    <ProposalInput
                      error={issue && t[issue]}
                      id={'gov-' + key + '-' + i}
                      data-testid={'gov-' + key + '-' + i}
                      placeholder={key === 'description' ? t.optional : undefined}
                      value={item[key]}
                      onChange={(event) =>
                        change({
                          fields: fields.map((f, index) =>
                            index === i ? { ...f, [key]: event.target.value } : f,
                          ),
                        })
                      }
                    />
                  </div>
                );
              })}
              <button onClick={() => change({ fields: fields.filter((_, index) => i !== index) })}>
                {t.remove}
              </button>
            </section>
          ))}
          {check.issue === 'creationTooLong' && <p role="alert">{t.creationTooLong}</p>}
          {fields.length < 16 && (
            <button onClick={() => change({ fields: [...fields, { name: '', description: '' }] })}>
              + {t.add}
            </button>
          )}
        </>
      )}
    </>
  );
}
