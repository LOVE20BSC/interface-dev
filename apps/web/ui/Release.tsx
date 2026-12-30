import { Component, useEffect, type ReactNode } from 'react';
import { skipToken, useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { copy, type Lang } from '../copy';
import { language } from '../preferences';

const words = {
  zh: {
    version: '前端版本',
    built: '构建时间',
    check: '检查更新',
    checking: '正在检查…',
    latest: '已是最新版本',
    failed: '版本检查失败',
    available: '发现新版本',
    wait: '交易处理完成后可更新',
    update: '刷新更新',
    missing: '页面资源加载失败，请刷新以重新获取最新版本。',
  },
  en: {
    version: 'App version',
    built: 'Built',
    check: 'Check for updates',
    checking: 'Checking…',
    latest: 'Up to date',
    failed: 'Update check failed',
    available: 'Update available',
    wait: 'Finish the transaction to update',
    update: 'Reload',
    missing: 'Unable to load this page. Reload to fetch the latest version.',
  },
};

export function useReleaseCheck() {
  // The boot script already checked this release before it started the app.
  const current = window.__LOVE20_RELEASE__;
  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: ['release', current?.id],
    queryFn: window.__LOVE20_CHECK_RELEASE__ ?? skipToken,
    initialData: current,
    networkMode: 'always',
    refetchOnMount: false,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    refetchInterval: 120_000,
    retry: false,
  });
  useEffect(() => {
    if (!current) return;
    function resume(event: PageTransitionEvent) {
      if (event.persisted) void refetch({ cancelRefetch: false });
    }
    window.addEventListener('pageshow', resume);
    return () => window.removeEventListener('pageshow', resume);
  }, [current, refetch]);
  if (!current) return;
  return {
    current,
    changed: data?.id !== current.id,
    failed: isError,
    checking: isFetching,
    check: () => void refetch({ cancelRefetch: false }),
  };
}

type ReleaseProps = { lang: Lang; release: ReturnType<typeof useReleaseCheck> };

export function ReleaseNotice({ lang, release, busy }: ReleaseProps & { busy: boolean }) {
  if (!release || (!release.failed && !release.changed)) return null;
  const t = words[lang];
  return (
    <div role="status" className="release-notice" data-testid="release-notice">
      <span>{release.changed ? t.available : t.failed}</span>
      {release.changed ? (
        busy ? (
          <small>{t.wait}</small>
        ) : (
          <button type="button" className="link" onClick={() => location.reload()}>
            <RefreshCw size={14} /> {t.update}
          </button>
        )
      ) : (
        <button type="button" className="link" disabled={release.checking} onClick={release.check}>
          {release.checking ? t.checking : copy[lang].retry}
        </button>
      )}
    </div>
  );
}

export function ReleaseDetails({ release, lang }: ReleaseProps) {
  if (!release) return null;
  const t = words[lang];
  const { commit, builtAt, id } = release.current;
  const version = commit === 'unknown' ? id : commit;
  return (
    <section>
      <h2 className="section-title">
        {t.version}
        <button className="link" type="button" onClick={release.check} disabled={release.checking}>
          {release.checking ? t.checking : t.check}
        </button>
      </h2>
      <div className="card data-card">
        <div>
          <code data-testid="release-current" title={version}>
            {version.slice(0, 8)}
          </code>
          <span role="status">
            {release.changed ? t.available : release.failed ? t.failed : t.latest}
          </span>
        </div>
        <div>
          <span>{t.built}</span>
          <time dateTime={builtAt}>{new Date(builtAt).toLocaleString(lang)}</time>
        </div>
      </div>
    </section>
  );
}

// An old tab can navigate to a lazy route whose hashed file was removed in a deploy.
// Recover on demand without refreshing an in-flight wallet request or looping offline.
const failedImports = new WeakSet<Error>();
window.addEventListener('vite:preloadError', (event) => failedImports.add(event.payload));

export class ReleaseBoundary extends Component<{ children: ReactNode }> {
  state = { missing: false };

  static getDerivedStateFromError(error: Error) {
    if (!failedImports.has(error)) throw error;
    return { missing: true };
  }

  render() {
    if (!this.state.missing) return this.props.children;
    const t = words[language()];
    return (
      <main className="phone">
        <div className="card offline" role="alert">
          <p>{t.missing}</p>
          <button className="cta" onClick={() => location.reload()}>
            {t.update}
          </button>
        </div>
      </main>
    );
  }
}
