import { useEffect, useMemo, useState } from 'react';
import type { FeatureProps } from '../feature';
import { copy as overviewCopy } from '../overview/copy';

export function RoundClock({ ctx }: { ctx: FeatureProps }) {
  const average = ctx.secondsPerBlock ?? ctx.recentBlockTime;
  const deadline = useMemo(
    () => average && Date.now() + Number(ctx.remaining) * average * 1000,
    [average, ctx.remaining, ctx.phase],
  );
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!deadline) return;
    const update = () => setNow(Date.now());
    update();
    const timer = window.setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [deadline]);
  const seconds = deadline && Math.max(0, Math.ceil((deadline - now) / 1000));
  return (
    <span className="round-countdown">
      <span>
        {overviewCopy[ctx.lang].remaining}{' '}
        <strong data-testid="overview-remaining">{ctx.remaining.toLocaleString(ctx.lang)}</strong>
      </span>
      {seconds !== undefined && (
        <span
          className="round-estimate"
          data-testid="round-estimate"
          aria-label={ctx.lang === 'zh' ? '预计剩余时间' : 'Estimated time remaining'}
        >
          ≈ {String(Math.floor(seconds / 3600)).padStart(2, '0')}:
          {String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:
          {String(seconds % 60).padStart(2, '0')}
        </span>
      )}
    </span>
  );
}
