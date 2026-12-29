import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { formatUnits } from 'viem';
import {
  compactNumber,
  exactNumber,
  zeroCompressionThreshold,
} from '../../../packages/protocol/numbers';
import { copy, type Lang } from '../copy';
import { Sheet } from './Shared';

function FullValue({
  raw,
  symbol,
  lang,
  close,
}: {
  raw: string;
  symbol?: string;
  lang: Lang;
  close: () => void;
}) {
  const [result, setResult] = useState<'idle' | 'ok' | 'failed'>('idle');
  const t = copy[lang];
  const zeros = raw.match(/^-?0[.](0+)/)?.[1].length ?? 0;
  async function copyValue() {
    try {
      await navigator.clipboard.writeText(raw);
      setResult('ok');
    } catch {
      setResult('failed');
    }
  }
  return createPortal(
    <Sheet title={t.fullValue} close={close} lang={lang}>
      <div className="full-number">
        {symbol && <small>{symbol}</small>}
        <b dir="ltr">{raw}</b>
        {zeros >= zeroCompressionThreshold && <small>{t.zeroCount(zeros)}</small>}
        <button className="cta" type="button" onClick={copyValue}>
          {result === 'ok' ? <Check size={17} /> : <Copy size={17} />}
          {result === 'ok' ? t.copied : t.copyNumber}
        </button>
        {result === 'failed' && <p role="alert">{t.selectNumber}</p>}
      </div>
    </Sheet>,
    document.body,
  );
}

// Use compactNumber directly inside links or controls which already have a primary action.
export function NumberValue({
  value,
  decimals = 18,
  lang,
  symbol,
}: {
  value: bigint;
  decimals?: number;
  lang: Lang;
  symbol?: string;
}) {
  const [open, setOpen] = useState(false);
  const compact = compactNumber(value, decimals);
  const full = exactNumber(value, decimals);
  return (
    <>
      {compact === full ? (
        compact
      ) : (
        <button
          type="button"
          className="number-value"
          aria-haspopup="dialog"
          aria-label={[copy[lang].fullValue, full, symbol].filter(Boolean).join(' ')}
          onClick={() => setOpen(true)}
        >
          {compact}
        </button>
      )}
      {symbol && (
        <>
          {' '}
          <span className="number-unit">{symbol}</span>
        </>
      )}
      {open && (
        <FullValue
          key={full}
          raw={formatUnits(value, decimals)}
          symbol={symbol}
          lang={lang}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}
