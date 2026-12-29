import { Settings2 } from 'lucide-react';
import { useState } from 'react';
import { formatUnits } from 'viem';
import { slippageBps } from '../../../packages/protocol/stake';
import type { Lang } from '../copy';
import { Sheet } from '../ui/Shared';
import { copy } from './copy';
import './slippage.css';

export function Slippage({
  lang,
  bps,
  apply,
}: {
  lang: Lang;
  bps: bigint;
  apply: (bps: bigint) => void;
}) {
  const t = copy[lang];
  const [input, setInput] = useState<string>();
  const value = formatUnits(bps, 2);
  const next = input === undefined ? undefined : slippageBps(input);
  return (
    <>
      <button
        type="button"
        className="link slippage-open"
        data-testid="slippage-open"
        onClick={() => setInput(value)}
      >
        {t.slippage} {value}% <Settings2 size={15} />
      </button>
      {input !== undefined && (
        <Sheet lang={lang} title={t.slippage} close={() => setInput(undefined)}>
          <div className="slippage-options">
            {['0.1', '0.5', '1', '2'].map((preset) => (
              <button
                key={preset}
                type="button"
                aria-pressed={input === preset}
                onClick={() => setInput(preset)}
              >
                {preset}%
              </button>
            ))}
          </div>
          <label className="slippage-custom">
            {t.custom}
            <input
              inputMode="decimal"
              value={input}
              data-testid="slippage-input"
              onChange={(e) => setInput(e.target.value)}
            />
          </label>
          {next === undefined && (
            <p role="alert" className="error-msg">
              {t.range}
            </p>
          )}
          <button
            type="button"
            className="cta"
            data-testid="slippage-apply"
            disabled={next === undefined}
            onClick={() => {
              if (next !== undefined) {
                apply(next);
                setInput(undefined);
              }
            }}
          >
            {t.apply}
          </button>
        </Sheet>
      )}
    </>
  );
}
