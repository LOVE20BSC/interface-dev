import type { FeatureProps } from '../feature';
import { copy } from './copy';
export function Countdown({ ctx }: { ctx: FeatureProps }) {
  const seconds = ctx.secondsPerBlock
    ? Math.round(Number(ctx.remaining) * ctx.secondsPerBlock)
    : undefined;
  const time =
    seconds === undefined
      ? undefined
      : [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
          .map((n) => String(n).padStart(2, '0'))
          .join(':');
  return (
    <span className="verify-time">
      <span>
        {copy[ctx.lang].remaining}{' '}
        <strong data-testid="overview-remaining">{ctx.remaining.toLocaleString(ctx.lang)}</strong>
      </span>
      {time && <span>≈ {time}</span>}
    </span>
  );
}
