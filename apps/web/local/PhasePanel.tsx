import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Clock3,
  Minus,
  Pause,
  Plus,
  RefreshCw,
  SkipForward,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { formatUnits, type Address, type PublicClient } from 'viem';
import { phaseCopy } from './phaseCopy';
import {
  controlPhase,
  inspectPhase,
  type PhaseAction,
  type PhaseState,
} from '../../../packages/chain/phaseRpc';
import { isWalletCheckError, type Identity } from '../../../packages/chain/wallet';
import { walletErrorKind } from '../../../packages/chain/walletNetwork';
import './phase.css';

type Props = {
  currentIdentity: () => Identity | undefined;
  client: PublicClient;
  address: Address;
  lang: 'zh' | 'en';
  onChange: () => void;
};
type Failure = keyof typeof phaseCopy.en.error;
const icons: Partial<Record<PhaseAction, LucideIcon>> = {
  pause: Pause,
  auto: Zap,
  speed: Clock3,
  next: SkipForward,
};
type Outcome = {
  action: PhaseAction;
  block: bigint;
  blocks?: bigint;
  elapsed?: bigint;
  length: bigint | undefined;
  nextLength: bigint;
};

function failure(error: unknown, fallback: Failure): Failure {
  if (walletErrorKind(error) === 'rejected') return 'cancelled';
  if (isWalletCheckError(error)) return 'wallet';
  if (error instanceof Error && error.message === 'network') return 'endpoint';
  return error instanceof Error && Object.hasOwn(phaseCopy.en.error, error.message)
    ? (error.message as Failure)
    : fallback;
}

export default function PhasePanel({ client, address, lang, onChange, currentIdentity }: Props) {
  const t = phaseCopy[lang];
  const [state, setState] = useState<PhaseState>();
  const [failed, setFailed] = useState<Failure>();
  const [interrupted, setInterrupted] = useState<PhaseState>();
  const [outcome, setOutcome] = useState<Outcome>();
  const [busy, setBusy] = useState<PhaseAction>();
  const [input, setInput] = useState('9');
  const [refresh, setRefresh] = useState(0);
  const revision = useRef(0);
  const seconds = /^\d+$/.test(input) ? Number(input) : NaN;
  const valid = Number.isSafeInteger(seconds);

  useEffect(() => {
    if (busy) return;
    const request = ++revision.current;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const latest = await inspectPhase(client, address);
        if (request !== revision.current) return;
        setState(latest);
        setFailed((message) =>
          message === 'read' || message === 'endpoint' ? undefined : message,
        );
      } catch (error) {
        if (request !== revision.current) return;
        setState(undefined);
        setFailed(failure(error, 'read'));
      }
      timer = setTimeout(load, 1500);
    }
    void load();
    return () => {
      ++revision.current;
      clearTimeout(timer);
    };
  }, [client, address, busy, refresh]);

  async function perform(action: PhaseAction) {
    if (busy || !state) return;
    ++revision.current;
    setBusy(action);
    setOutcome(undefined);
    setFailed(undefined);
    setInterrupted(undefined);
    try {
      const step = action === 'pause' || action === 'auto' ? 0 : seconds;
      const result = await controlPhase(
        client,
        address,
        action,
        step,
        state.instance,
        currentIdentity,
      );
      setState({ ...result.state, instance: state.instance });
      setOutcome({
        action,
        block: result.state.number,
        blocks: result.blocks,
        elapsed: result.elapsed,
        length: result.state.length,
        nextLength: result.state.nextLength,
      });
    } catch (error) {
      setFailed(failure(error, 'command'));
      if (action === 'sync' || action === 'sample') {
        const latest = await inspectPhase(client, address).catch(() => undefined);
        if (latest?.instance === state.instance) {
          setState(latest);
          setInterrupted(latest);
        }
      }
    } finally {
      setBusy(undefined);
      onChange();
    }
  }

  function command(action: PhaseAction, label = t.action[action], disabled = false) {
    const Icon = icons[action];
    return (
      <button
        type="button"
        data-testid={'phase-' + action}
        className={'phase-button phase-' + action}
        disabled={Boolean(busy) || disabled}
        onClick={() => void perform(action)}
      >
        {Icon && <Icon size={15} aria-hidden />}
        {label}
      </button>
    );
  }

  const reload = (
    <button
      type="button"
      className="phase-refresh"
      disabled={Boolean(busy)}
      aria-label={t.refresh}
      onClick={() => {
        setFailed(undefined);
        setInterrupted(undefined);
        setOutcome(undefined);
        setRefresh((n) => n + 1);
      }}
    >
      <RefreshCw size={17} aria-hidden />
    </button>
  );
  if (!state)
    return (
      <div className="phase-tools phase-wait" role="status">
        {failed ? t.error[failed] : t.loading}
        {reload}
      </div>
    );

  const progress = state.length
    ? Number(((state.length - state.remaining) * 1000n) / state.length) / 10
    : 0;
  const eligiblePhase = state.eligible ? state.landing : state.phase + 1n;
  const syncLabel = state.remaining === 1n ? t.syncNext : state.eligible ? t.action.sync : t.synced;
  return (
    <div className="phase-tools" aria-busy={Boolean(busy)}>
      <section className="phase-summary">
        <div className="phase-line">
          <strong className="phase-title" data-testid="phase-number">
            {state.phase ? t.phase + ' ' + state.phase : t.notStarted}
          </strong>
          <span className={'phase-mode is-' + state.mode}>
            {t.mode[state.mode]}
            {state.interval && ' · ' + state.interval + ' ' + t.perBlock}
          </span>
          {reload}
        </div>
        <div className="phase-line phase-heights">
          <div>
            <span>{t.block}</span>
            <strong data-testid="phase-block">{state.number}</strong>
          </div>
          <div>
            <span>{t.remaining}</span>
            <strong data-testid="phase-remaining">{state.remaining}</strong>
          </div>
        </div>
        <div className="phase-track" aria-hidden>
          <div style={{ width: progress + '%' }} />
        </div>
        <div className="phase-line phase-bounds">
          <span>{state.start === undefined ? '—' : '#' + state.start}</span>
          {state.interval && (
            <span>
              {t.estimate} {state.remaining * BigInt(state.interval)} {t.seconds}
            </span>
          )}
          <span>#{state.nextStart}</span>
        </div>
        <div className="phase-line phase-prediction">
          <span>
            {t.length}{' '}
            <b>
              {state.length ?? '—'} {t.blocks}
            </b>
          </span>
          <span>
            {t.nextLength}{' '}
            <b>
              {state.nextLength} {t.blocks}
            </b>
          </span>
        </div>
      </section>

      {(busy || failed || outcome) && (
        <div className={'phase-feedback' + (failed ? ' error' : '')} role="status">
          {busy ? (
            t.running + ' · ' + t.action[busy]
          ) : failed ? (
            <>
              {t.error[failed]}
              {interrupted && (
                <span>
                  {t.afterStop} · {t.mode[interrupted.mode]} · #{interrupted.number} · {t.recorded}{' '}
                  {interrupted.synced ? t.phase + ' ' + interrupted.synced : t.noSync}
                </span>
              )}
            </>
          ) : (
            outcome && (
              <>
                <Check size={16} aria-hidden /> {t.success} · {t.action[outcome.action]} · #
                {outcome.block}
                {outcome.blocks !== undefined && (
                  <span>
                    {outcome.blocks} {t.blocks} / {outcome.elapsed} {t.seconds} · {outcome.length} →{' '}
                    {outcome.nextLength} {t.blocks}
                  </span>
                )}
              </>
            )
          )}
        </div>
      )}

      <section className="phase-section">
        <h3>{t.mining}</h3>
        <div className="phase-buttons">
          {command('pause')}
          {command('auto')}
        </div>
        <p>{t.modeHint[state.mode]}</p>
        <div className="phase-line phase-step">
          <label htmlFor="phase-step">{t.step}</label>
          <div className="phase-counter">
            <button
              type="button"
              aria-label={t.decrease}
              disabled={Boolean(busy) || !valid || seconds === 0}
              onClick={() => setInput(String(seconds - 1))}
            >
              <Minus size={16} />
            </button>
            <input
              id="phase-step"
              data-testid="phase-seconds"
              type="text"
              inputMode="numeric"
              disabled={Boolean(busy)}
              aria-invalid={!valid}
              value={input}
              onChange={(event) => setInput(event.target.value)}
            />
            <button
              type="button"
              aria-label={t.increase}
              disabled={Boolean(busy) || !valid}
              onClick={() => setInput(String(seconds + 1))}
            >
              <Plus size={16} />
            </button>
          </div>
        </div>
        {command('speed', t.action.speed, !valid || !seconds)}
        <p>{!valid || !seconds ? t.error.seconds : t.stepHint}</p>
      </section>

      <section className="phase-section">
        <h3>{t.manual}</h3>
        <div className="phase-buttons">
          {command('mine', t.action.mine, !valid)}
          {command('next', t.action.next, !valid)}
        </div>
        <p>{t.manualHint}</p>
      </section>

      <section className="phase-section">
        <h3>{t.calibration}</h3>
        <div className="phase-line phase-sync-data">
          <span>{t.recorded}</span>
          <strong>
            {state.synced ? t.phase + ' ' + state.synced + ' · #' + state.lastBlock : t.noSync}
          </strong>
        </div>
        <div className="phase-line phase-sync-data">
          <span>{t.available}</span>
          <strong>
            {t.phase} {eligiblePhase}
          </strong>
        </div>
        {state.remaining === 1n && <p className="phase-edge">{t.boundary}</p>}
        <div className="phase-buttons">
          {command('sync', syncLabel, !valid || !state.eligible)}
          {command('sample', t.action.sample, !valid || !seconds)}
        </div>
        <p>{t.sampleHint}</p>
        <details>
          <summary>{t.why}</summary>
          <p>{t.explain(state.target, formatUnits(state.threshold, 16))}</p>
        </details>
      </section>
    </div>
  );
}
