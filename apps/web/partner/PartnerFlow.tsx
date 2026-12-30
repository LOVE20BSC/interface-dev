import { useQueries } from '@tanstack/react-query';
import { CheckCircle2, CircleAlert, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Address, Hex } from 'viem';
import { isWalletCheckError, type WriteRequest } from '../../../packages/chain/wallet';
import { parseShares, percentOf, sameShares } from '../../../packages/protocol/partners';
import { copy } from './copy';
import { flowCopy, flowError, type FlowError } from './flowCopy';
import { money, percent } from './format';
import PartnerPage, { type PartnerConfiguration, type PartnerProps } from './PartnerPage';
import {
  findMember,
  maxPartners,
  planTransaction,
  verifyResult,
  type Operation,
  type Shares,
} from './transactions';
import './flow.css';

type FlowProps = PartnerProps & {
  account: Address;
  send: (request: WriteRequest) => Promise<Hex>;
  refreshed: () => Promise<void>;
};

type Row = { mode: 'id' | 'name'; value: string; percent: string };
const emptyRow: Row = { mode: 'id', value: '', percent: '' };
interface Review {
  names: string[];
  shares: Shares;
}

interface EditorProps {
  ctx: PartnerProps;
  config: PartnerConfiguration;
  busy: boolean;
  failure?: FlowError;
  onCancel: () => void;
  onConfirm: (shares: Shares) => void;
  onChange: () => void;
}

function Editor({ ctx, config, busy, failure, onCancel, onConfirm, onChange }: EditorProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const t = copy[ctx.lang];
  const text = flowCopy[ctx.lang];
  const [rows, setRows] = useState<Row[]>(() =>
    config.partners.length
      ? config.partners.map((partner) => ({
          mode: 'id',
          value: String(partner.memberId),
          percent: percentOf(partner.ratio),
        }))
      : [emptyRow],
  );
  const [review, setReview] = useState<Review>();
  const [problem, setProblem] = useState<FlowError>();
  const [blockNumber] = useState(ctx.blockNumber);
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  const members = useQueries({
    queries: rows.map(({ mode, value }, index) => ({
      queryKey: [
        'partner',
        ctx.client.uid,
        ctx.addresses.MemberNFT,
        String(blockNumber),
        'member',
        index,
        mode,
        value,
      ],
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        signal.throwIfAborted();
        return findMember({ ...ctx, blockNumber }, mode, value.trim());
      },
      enabled: !!value.trim(),
      staleTime: Infinity,
      retry: false,
    })),
  });
  const total = review?.shares.ratios.reduce((sum, ratio) => sum + ratio, 0n);
  function change(next: Row[]) {
    setRows(next);
    setProblem(undefined);
    onChange();
  }
  function update(index: number, fields: Partial<Row>) {
    change(rows.map((row, i) => (i === index ? { ...row, ...fields } : row)));
  }
  function check() {
    if (members.some((member) => member.isError)) {
      setProblem('read');
      return;
    }
    if (members.some((member) => !member.data)) {
      setProblem('invalidId');
      return;
    }
    try {
      const shares = parseShares(
        rows.map((row, i) => ({ id: String(members[i].data?.id), percent: row.percent.trim() })),
        config.groupId,
      );
      if (sameShares(config.partners, shares.ids, shares.ratios)) {
        setProblem('unchanged');
        return;
      }
      setProblem(undefined);
      setReview({ shares, names: members.map((member) => member.data?.name ?? '') });
    } catch (error) {
      setProblem(flowError(error));
    }
  }
  const error = failure ?? problem;
  return (
    <dialog
      data-testid="partner-editor"
      className="ps-dialog"
      ref={dialog}
      aria-labelledby="partner-editor-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <div className="partner-page ps-editor">
        <div className="ps-title">
          <h3 id="partner-editor-title">{review ? text.review : t.edit}</h3>
          <button
            type="button"
            className="ps-icon"
            aria-label={text.close}
            disabled={busy}
            onClick={onCancel}
          >
            <X size={19} />
          </button>
        </div>
        <div className="ps-context">
          <strong>
            {config.title} #{String(config.actionId)}
          </strong>
          <span>
            {config.groupName} #{String(config.groupId)} · {t.service} · {t.round(config.round)}
          </span>
        </div>
        {review ? (
          <div data-testid="partner-confirmation">
            {review.shares.ids.map((id, index) => (
              <div className="ps-line" key={String(id)}>
                <span>
                  {review.names[index]} #{String(id)}
                </span>
                <strong>{percent(review.shares.ratios[index])}</strong>
              </div>
            ))}
            {review.shares.ids.length === 0 && <p className="ps-warning">{text.clear}</p>}
            {total !== undefined && (
              <div className="ps-line ps-total">
                <span>{t.totalShare}</span>
                <strong>{percent(total)}</strong>
              </div>
            )}
          </div>
        ) : (
          <>
            <p className="ps-hint">{text.instructions}</p>
            {rows.map((row, index) => {
              const member = members[index];
              return (
                <div className="ps-entry" key={index}>
                  <div className="ps-fields">
                    <select
                      value={row.mode}
                      aria-label={text.member + ' ' + (index + 1)}
                      data-testid={'partner-mode-' + index}
                      onChange={(event) =>
                        update(index, {
                          mode: event.target.value === 'id' ? 'id' : 'name',
                          value: '',
                        })
                      }
                    >
                      <option value="id">{text.id}</option>
                      <option value="name">{text.name}</option>
                    </select>
                    <input
                      data-testid={'partner-id-' + index}
                      aria-label={text[row.mode] + ' ' + (index + 1)}
                      placeholder={row.mode === 'id' ? text.placeholder : text.byName}
                      value={row.value}
                      inputMode={row.mode === 'id' ? 'numeric' : 'text'}
                      autoComplete="off"
                      onChange={(event) => update(index, { value: event.target.value })}
                    />
                    <label>
                      <input
                        data-testid={'partner-percent-' + index}
                        aria-label={text.percent + ' ' + (index + 1)}
                        inputMode="decimal"
                        value={row.percent}
                        onChange={(event) => update(index, { percent: event.target.value })}
                      />
                      %
                    </label>
                    <button
                      type="button"
                      className="ps-icon"
                      data-testid={'partner-remove-' + index}
                      aria-label={text.remove + ' ' + (index + 1)}
                      onClick={() => change(rows.filter((_, i) => i !== index))}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                  <div className="ps-lookup" aria-live="polite">
                    {row.value.trim() &&
                      (member.isError ? (
                        <button type="button" onClick={() => void member.refetch()}>
                          {text.messages.read} {t.retry}
                        </button>
                      ) : member.isPending ? (
                        text.lookup
                      ) : member.data ? (
                        member.data.name + ' #' + member.data.id
                      ) : (
                        text.messages.lookup
                      ))}
                  </div>
                </div>
              );
            })}
            <button
              type="button"
              className="ps-add"
              disabled={rows.length >= maxPartners}
              onClick={() => change([...rows, emptyRow])}
              data-testid="partner-add"
            >
              <Plus size={17} />
              {text.add} · {rows.length}/{maxPartners}
            </button>
          </>
        )}
        {error && (
          <p className="ps-warning" role="alert" data-testid="partner-error">
            {text.messages[error]}
          </p>
        )}
        <div className="ps-editor-actions">
          <button
            type="button"
            disabled={busy}
            data-testid="partner-cancel"
            onClick={() => {
              if (review) {
                setReview(undefined);
                onChange();
              } else onCancel();
            }}
          >
            {review ? text.back : t.close}
          </button>
          {review ? (
            <button
              type="button"
              className="ps-primary"
              data-testid="partner-confirm"
              disabled={busy}
              onClick={() => onConfirm(review.shares)}
            >
              {busy ? t.sending : review.shares.ids.length ? text.confirm : text.confirmClear}
            </button>
          ) : (
            <button
              type="button"
              className="ps-primary"
              data-testid="partner-review"
              disabled={members.some((member) => member.isFetching)}
              onClick={check}
            >
              {text.review}
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}

type Result = { operation: Operation; hash?: Hex; error?: FlowError };

function Flow(props: FlowProps) {
  const { lang, send, refreshed } = props;
  const text = flowCopy[lang];
  const [config, setConfig] = useState<PartnerConfiguration>();
  const [pending, setPending] = useState<Operation>();
  const [result, setResult] = useState<Result>();
  const inFlight = useRef(false);
  async function execute(operation: Operation) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(operation);
    setResult(undefined);
    let hash: Hex | undefined;
    try {
      hash = await send(planTransaction(props, operation));
      const [verified, updated] = await Promise.allSettled([
        verifyResult(props, operation, hash),
        refreshed(),
      ]);
      setConfig(undefined);
      if (verified.status !== 'fulfilled' || !verified.value || updated.status !== 'fulfilled') {
        setResult({ operation, hash, error: 'unverified' });
      } else setResult({ operation, hash });
    } catch (error) {
      if (isWalletCheckError(error)) return;
      const code = flowError(error);
      setResult({ operation, error: hash ? 'unverified' : code, hash });
      if (hash || code === 'pending' || code === 'changed') {
        setConfig(undefined);
        await refreshed().catch(() => undefined);
      }
    } finally {
      inFlight.current = false;
      setPending(undefined);
    }
  }
  const minted = result?.operation.kind === 'mint' ? result.operation.request : undefined;
  return (
    <>
      <PartnerPage
        {...props}
        pending={pending?.kind === 'mint' ? pending.request : pending?.config}
        onEdit={(next) => {
          setResult(undefined);
          setConfig(next);
        }}
        onMint={(request) => void execute({ kind: 'mint', request })}
      />
      {config && (
        <Editor
          ctx={props}
          config={config}
          busy={!!pending}
          failure={result?.error}
          onChange={() => setResult(undefined)}
          onCancel={() => {
            setConfig(undefined);
            setResult(undefined);
          }}
          onConfirm={(shares) => void execute({ kind: 'edit', config, shares })}
        />
      )}
      {result && !config && (
        <div
          className="partner-page ps-result"
          data-testid={result.error ? 'partner-error' : 'partner-success'}
          role={result.error ? 'alert' : 'status'}
        >
          <div className={result.error ? 'ps-mismatch' : 'ps-match'}>
            {result.error ? <CircleAlert size={18} /> : <CheckCircle2 size={18} />}
            <strong>
              {result.error ? text.messages[result.error] : minted ? text.mintDone : text.editDone}
            </strong>
            <button
              type="button"
              className="ps-icon"
              aria-label={text.close}
              data-testid="partner-close"
              onClick={() => setResult(undefined)}
            >
              <X size={18} />
            </button>
          </div>
          {!result.error && minted?.currency && (
            <strong>{money(minted.amount, minted.currency)}</strong>
          )}
          {result.hash && (
            <details>
              <summary>{text.hash}</summary>
              <span>{result.hash}</span>
            </details>
          )}
        </div>
      )}
    </>
  );
}

export default function PartnerFlow(props: FlowProps) {
  return (
    <Flow
      key={[props.account, props.memberId, props.token, props.client.uid].join('-')}
      {...props}
    />
  );
}
