import type { FeatureProps } from '../feature';
import { RoundClock } from '../ui/RoundClock';
export function Countdown({ ctx }: { ctx: FeatureProps }) {
  return (
    <span className="verify-time">
      <RoundClock ctx={ctx} />
    </span>
  );
}
