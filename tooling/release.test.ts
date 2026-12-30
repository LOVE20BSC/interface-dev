import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { build, createServer } from 'vite';
import { releaseBoot } from './release-build';

const runtime = readFileSync(new URL('./release-runtime.js', import.meta.url), 'utf8');
const directories: string[] = [];
const source = readFileSync('index.html', 'utf8').replace('/apps/web/main.tsx', '/main.js');
const resource = (path: string) => ({
  path,
  integrity: 'sha256-' + createHash('sha256').update(path).digest('base64'),
});
const manifest = {
  schema: 1,
  id: 'release-A',
  commit: 'a'.repeat(40),
  builtAt: '2026-12-30T12:00:00.000Z',
  entry: 'assets/main-12345678.js',
  css: ['assets/main-12345678.css'],
  resources: [
    resource('assets/main-12345678.js'),
    resource('assets/main-12345678.css'),
    resource('assets/vendor-12345678.js'),
  ],
};

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
  vi.useRealTimers();
});

it('builds a stable shell with unique identities, verified entry dependencies and ordered CSS', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'love20-release-')));
  directories.push(root);
  writeFileSync(join(root, 'index.html'), source);
  writeFileSync(
    join(root, 'main.js'),
    [
      "import './main.css';",
      "import { text } from './vendor.js';",
      "document.getElementById('root').textContent = text;",
      "import('./lazy.js');",
    ].join('\n'),
  );
  writeFileSync(join(root, 'main.css'), ':root{color:red}');
  writeFileSync(join(root, 'vendor.js'), "export const text = 'release A'");
  writeFileSync(join(root, 'lazy.js'), "export const lazy = 'lazy'");
  async function compile(outDir: string) {
    await build({
      root,
      configFile: false,
      base: './',
      logLevel: 'silent',
      plugins: [releaseBoot()],
      build: {
        outDir,
        rollupOptions: { output: { manualChunks: { vendor: [join(root, 'vendor.js')] } } },
      },
    });
    const release = JSON.parse(readFileSync(join(root, outDir, 'release.json'), 'utf8'));
    const html = readFileSync(join(root, outDir, 'index.html'), 'utf8');
    return { release, html };
  }
  const first = await compile('first');
  const repeated = await compile('repeated');
  writeFileSync(join(root, 'vendor.js'), "export const text = 'release B'");
  const second = await compile('second');
  expect(first.html).toBe(repeated.html);
  expect(first.html).toBe(second.html);
  expect(new Set([first.release.id, repeated.release.id, second.release.id]).size).toBe(3);
  expect(second.release.entry).not.toBe(first.release.entry);
  expect(first.release).toMatchObject({ schema: 1, commit: 'unknown' });
  expect(first.release.builtAt).toMatch(/^\d{4}-\d\d-\d\dT/);
  expect(first.release.css).toHaveLength(1);
  expect(first.release.resources).toHaveLength(3);
  expect(first.release.resources.some((item: { path: string }) => /vendor-/.test(item.path))).toBe(
    true,
  );
  expect(first.html).not.toMatch(/<(?:script|link)\b[^>]*(?:src|href)=/);
  for (const { path, integrity } of first.release.resources) {
    expect(integrity).toBe(
      'sha256-' +
        createHash('sha256')
          .update(readFileSync(join(root, 'first', path)))
          .digest('base64'),
    );
  }

  const server = await createServer({
    root,
    configFile: false,
    plugins: [releaseBoot()],
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  });
  try {
    const dev = await server.transformIndexHtml('/index.html', source);
    expect(dev).toContain('src="/main.js"');
    expect(dev).not.toContain('release.json');
  } finally {
    await server.close();
  }
});

function boot(options: { href?: string; failAsset?: boolean; release?: unknown } = {}) {
  const elements = new Map(
    ['love20-boot', 'love20-boot-status', 'love20-boot-detail', 'love20-boot-retry'].map((id) => [
      id,
      { textContent: '', hidden: true, onclick: null as (() => void) | null },
    ]),
  );
  const location = {
    href: options.href ?? 'https://fork.example/arbitrary/nested/app/?invite=abc#/join/123',
    reload: vi.fn(),
  };
  const window = { location } as unknown as Window;
  const fetch = vi.fn(async (url: URL, init: RequestInit) => {
    if (url.pathname.endsWith('/release.json'))
      return { ok: true, json: async () => options.release ?? structuredClone(manifest) };
    if (options.failAsset) throw Error('asset unavailable');
    if (init.signal?.aborted) throw Error('aborted');
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) };
  });
  const styles: Array<Record<string, unknown>> = [];
  const loadModule = vi.fn(async (path: string) => path);
  const errors = vi.fn();
  runInNewContext(
    // Substitute the browser's module loader. The complete inline bootstrap runs unchanged otherwise.
    runtime.replace('import(assetUrl(path).href)', 'loadModule(assetUrl(path).href)'),
    {
      window,
      URL,
      AbortController,
      Uint32Array,
      crypto,
      fetch,
      setTimeout,
      clearTimeout,
      loadModule,
      console: { error: errors },
      document: {
        getElementById: (id: string) => elements.get(id),
        createElement: () => ({ remove: vi.fn() }),
        head: {
          append(link: { onload: () => void }) {
            styles.push(link);
            queueMicrotask(link.onload);
          },
        },
      },
    },
  );
  return { window, elements, fetch, loadModule, styles, errors, location };
}

describe('release bootstrap', () => {
  it('reads the deployment directory, bypasses stale manifests and exposes immutable identities', async () => {
    const test = boot();
    await vi.waitFor(() => expect(test.loadModule).toHaveBeenCalledOnce());
    expect(test.location.href).toBe(
      'https://fork.example/arbitrary/nested/app/?invite=abc#/join/123',
    );
    expect(test.location.reload).not.toHaveBeenCalled();
    expect(test.window.__LOVE20_RELEASE__).toEqual({
      id: manifest.id,
      commit: manifest.commit,
      builtAt: manifest.builtAt,
    });
    expect(Object.isFrozen(test.window.__LOVE20_RELEASE__)).toBe(true);
    expect(Object.getOwnPropertyDescriptor(test.window, '__LOVE20_RELEASE__')).toMatchObject({
      writable: false,
      configurable: false,
    });
    const [url, init] = test.fetch.mock.calls[0];
    expect(url.pathname).toBe('/arbitrary/nested/app/release.json');
    expect(url.searchParams.get('_')).toBeTruthy();
    expect(init).toMatchObject({ cache: 'no-store', credentials: 'omit', redirect: 'error' });
    for (const [resourceUrl, options] of test.fetch.mock.calls.slice(1)) {
      expect(resourceUrl.pathname).toMatch(/^\/arbitrary\/nested\/app\/assets\//);
      expect(options).toMatchObject({
        cache: 'default',
        integrity: expect.stringMatching(/^sha256-/),
      });
    }
    expect(test.styles).toHaveLength(1);
    expect(test.styles[0]).toMatchObject({
      integrity: manifest.resources[1].integrity,
      crossOrigin: 'anonymous',
    });
    expect(test.loadModule).toHaveBeenCalledWith(
      'https://fork.example/arbitrary/nested/app/' + manifest.entry,
    );
    await test.window.__LOVE20_CHECK_RELEASE__!();
    await test.window.__LOVE20_CHECK_RELEASE__!();
    const requests = test.fetch.mock.calls.filter(([path]) =>
      path.pathname.endsWith('/release.json'),
    );
    expect(new Set(requests.map(([path]) => path.href)).size).toBe(3);
    test.fetch.mockRejectedValueOnce(Error('offline'));
    await expect(test.window.__LOVE20_CHECK_RELEASE__!()).rejects.toThrow('offline');
    await expect(test.window.__LOVE20_CHECK_RELEASE__!()).resolves.toMatchObject({
      id: manifest.id,
    });
  });

  it.each([
    '../assets/main-12345678.js',
    '/assets/main-12345678.js',
    '//evil.example/main-12345678.js',
    'https://evil.example/main-12345678.js',
    'assets/../main-12345678.js',
    'assets/%2e%2e/main-12345678.js',
    'assets/main-12345678.js?version=old',
    'assets/main-12345678.js#fragment',
    'assets/main.js',
    'assets/main-12345678.css',
  ])('rejects an unsafe entry before requesting any application resource %s', async (entry) => {
    const test = boot({ release: { ...manifest, entry } });
    await vi.waitFor(() => expect(test.errors).toHaveBeenCalledOnce());
    expect(test.fetch).toHaveBeenCalledOnce();
    expect(test.loadModule).not.toHaveBeenCalled();
    expect(test.elements.get('love20-boot-status')?.textContent).toContain('版本检查失败');
    expect(test.elements.get('love20-boot-status')?.textContent).toContain('Release check failed');
    expect(test.location.reload).not.toHaveBeenCalled();
  });

  it('retries only the corrupt cached asset once, bypassing its cache before startup', async () => {
    const test = boot();
    test.fetch.mockRejectedValueOnce(Error('integrity mismatch'));
    await vi.waitFor(() => expect(test.loadModule).toHaveBeenCalledOnce());
    const retries = test.fetch.mock.calls.filter(([, options]) => options.cache === 'reload');
    expect(retries).toHaveLength(1);
    expect(retries[0][0].href).toBe(test.fetch.mock.calls[1][0].href);
    expect(retries[0][1].integrity).toBe(test.fetch.mock.calls[1][1].integrity);
  });

  it('accepts a fresh release after a failed check without reloading the offline page', async () => {
    const test = boot({ release: { ...manifest, css: [] } });
    await vi.waitFor(() => expect(test.errors).toHaveBeenCalledOnce());
    test.fetch.mockResolvedValueOnce({ ok: true, json: async () => manifest });
    test.elements.get('love20-boot-retry')!.onclick!();
    await vi.waitFor(() => expect(test.loadModule).toHaveBeenCalledOnce());
    expect(test.location.reload).not.toHaveBeenCalled();
    expect(test.fetch.mock.calls[0][0].href).not.toBe(test.fetch.mock.calls[1][0].href);
  });

  it('shows a retry after an unavailable or inconsistent resource and runs no application module', async () => {
    const test = boot({ failAsset: true });
    await vi.waitFor(() => expect(test.errors).toHaveBeenCalledOnce());
    expect(test.loadModule).not.toHaveBeenCalled();
    expect(test.elements.get('love20-boot-status')?.textContent).toContain('版本资源加载失败');
    const retry = test.elements.get('love20-boot-retry')!;
    expect(retry.hidden).toBe(false);
    expect(test.location.reload).not.toHaveBeenCalled();
    retry.onclick!();
    expect(test.location.reload).toHaveBeenCalledOnce();
  });

  it('fails a stalled manifest request within twelve seconds', async () => {
    vi.useFakeTimers();
    const test = boot();
    await vi.advanceTimersByTimeAsync(0);
    expect(test.loadModule).toHaveBeenCalledOnce();
    test.fetch.mockImplementationOnce(
      (_, init) =>
        new Promise((_, reject) => {
          init.signal?.addEventListener('abort', () => reject(Error('timed out')));
        }),
    );
    const result = expect(test.window.__LOVE20_CHECK_RELEASE__!()).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(12001);
    await result;
  });
});
