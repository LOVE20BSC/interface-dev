import { Check, Copy, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { formatUnits } from 'viem';
import { copy, type Lang } from '../copy';

export function quantity(value: bigint | undefined, decimals: number, lang: Lang, places = 6) {
  if (value === undefined) return '—';
  const [whole, fraction] = formatUnits(value, decimals).split('.');
  const digits = fraction?.slice(0, places).replace(/0+$/, '');
  if (value > 0n && whole === '0' && !digits) return '<0.' + '0'.repeat(places - 1) + '1';
  return (
    BigInt(whole).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US') + (digits ? '.' + digits : '')
  );
}
export const short = (address: string) =>
  address.length > 17 ? address.slice(0, 7) + '…' + address.slice(-5) : address;
export function AddressCopy({ value, lang }: { value: string; lang: Lang }) {
  const [result, setResult] = useState<'idle' | 'ok' | 'failed'>('idle');
  const t = copy[lang];
  useEffect(() => {
    if (result === 'idle') return;
    const timer = setTimeout(() => setResult('idle'), 2500);
    return () => clearTimeout(timer);
  }, [result]);
  return (
    <button
      type="button"
      title={value}
      className="address-copy"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setResult('ok');
        } catch {
          setResult('failed');
        }
      }}
      aria-label={t.copy + ' ' + value}
    >
      {result === 'ok' ? (
        <>
          {t.copied}
          <Check size={14} />
        </>
      ) : result === 'failed' ? (
        <span>{value}</span>
      ) : (
        <>
          {short(value)}
          <Copy size={13} />
        </>
      )}
    </button>
  );
}
export function Sheet({
  title,
  close,
  lang,
  children,
}: {
  title: string;
  close: () => void;
  lang: Lang;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={close}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="sheet-content">
        <div className="sheet-title">
          <h2>{title}</h2>
          <button onClick={close} aria-label={copy[lang].close} className="icon-button">
            <X size={21} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
export function Load({ lang, retry }: { lang: Lang; retry?: () => void }) {
  return (
    <div className="notice" role={retry ? 'alert' : 'status'}>
      {retry ? (
        <>
          {copy[lang].readError}
          <button className="link" onClick={retry}>
            {copy[lang].retry}
          </button>
        </>
      ) : (
        copy[lang].lookup
      )}
    </div>
  );
}
