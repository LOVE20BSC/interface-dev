import { Check } from 'lucide-react';
import { copy, themes, type Theme, type Lang } from '../copy';
export function Appearance({
  lang,
  theme,
  setLang,
  setTheme,
}: {
  lang: Lang;
  theme: Theme;
  setLang: (lang: Lang) => void;
  setTheme: (theme: Theme) => void;
}) {
  const t = copy[lang];
  return (
    <>
      <h2 className="section-title">{t.language}</h2>
      <div className="lang-switch">
        {(['zh', 'en'] as const).map((key) => (
          <button
            key={key}
            aria-pressed={lang === key}
            data-testid={'language-' + key}
            onClick={() => setLang(key)}
          >
            {key === 'zh' ? '简体中文' : 'English'}
            {key === lang && <Check size={16} />}
          </button>
        ))}
      </div>
      <h2 className="section-title">{t.theme}</h2>
      <div className="theme-list">
        {(Object.keys(themes.zh) as Theme[]).map((key) => (
          <button
            key={key}
            data-testid={'theme-' + key}
            aria-pressed={key === theme}
            onClick={() => setTheme(key)}
          >
            <span data-skin={key} className="preview-theme">
              <i />
              <b />
              <em />
            </span>
            <span>
              {themes[lang][key]}
              {key === theme && <Check size={16} />}
            </span>
          </button>
        ))}
      </div>
    </>
  );
}
