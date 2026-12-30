// Inlined after Vite processes HTML, with no build-specific values.
(() => {
  const directory = new URL('./', window.location.href);
  const status = document.getElementById('love20-boot-status');
  const detail = document.getElementById('love20-boot-detail');
  const retry = document.getElementById('love20-boot-retry');
  document.getElementById('love20-boot').hidden = false;
  const assetPath = /^assets\/[A-Za-z0-9_][A-Za-z0-9_.-]*-[A-Za-z0-9_-]{8,}\.(js|css)$/;
  let request = 0;

  function assetUrl(path) {
    if (typeof path !== 'string' || !assetPath.test(path))
      throw Error('Invalid release asset path');
    const url = new URL(path, directory);
    if (url.origin !== directory.origin || !url.pathname.startsWith(directory.pathname + 'assets/'))
      throw Error('Release assets must be in this deployment directory');
    return url;
  }

  function identity(manifest) {
    return Object.freeze({ id: manifest.id, commit: manifest.commit, builtAt: manifest.builtAt });
  }

  function validate(manifest) {
    if (
      !manifest ||
      manifest.schema !== 1 ||
      typeof manifest.id !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(manifest.id) ||
      typeof manifest.commit !== 'string' ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64}|unknown)$/.test(manifest.commit) ||
      typeof manifest.builtAt !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(manifest.builtAt) ||
      !Number.isFinite(Date.parse(manifest.builtAt)) ||
      !Array.isArray(manifest.css) ||
      !manifest.css.length ||
      !Array.isArray(manifest.resources) ||
      !manifest.resources.length
    )
      throw Error('Invalid release manifest');
    const resources = new Map();
    for (const resource of manifest.resources) {
      if (
        !resource ||
        typeof resource.integrity !== 'string' ||
        !/^sha256-[A-Za-z0-9+/]{43}=$/.test(resource.integrity) ||
        resources.has(resource.path)
      )
        throw Error('Invalid release resource integrity');
      assetUrl(resource.path);
      resources.set(resource.path, resource);
    }
    assetUrl(manifest.entry);
    if (!manifest.entry.endsWith('.js') || !resources.has(manifest.entry))
      throw Error('Missing release entry');
    const styles = new Set();
    for (const path of manifest.css) {
      assetUrl(path);
      if (!path.endsWith('.css') || !resources.has(path) || styles.has(path))
        throw Error('Invalid release stylesheet');
      styles.add(path);
    }
    for (const path of resources.keys()) {
      if (path.endsWith('.css') && !styles.has(path)) throw Error('Missing release stylesheet');
    }
    return manifest;
  }

  async function readManifest() {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const url = new URL('release.json', directory);
      // A fresh URL also bypasses shared caches that ignore the browser's cache mode.
      const nonce = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
      url.searchParams.set('_', Date.now() + '-' + ++request + '-' + nonce);
      const response = await fetch(url, {
        cache: 'no-store',
        credentials: 'omit',
        mode: 'same-origin',
        redirect: 'error',
        signal: controller.signal,
      });
      if (!response.ok) throw Error('Release manifest HTTP ' + response.status);
      return validate(await response.json());
    } finally {
      clearTimeout(timeout);
    }
  }

  async function verifyResource(resource, signal, cache = 'default') {
    try {
      const response = await fetch(assetUrl(resource.path), {
        cache,
        credentials: 'omit',
        mode: 'same-origin',
        redirect: 'error',
        integrity: resource.integrity,
        signal,
      });
      if (!response.ok) throw Error('Release asset HTTP ' + response.status + ' ' + resource.path);
      await response.arrayBuffer();
    } catch (error) {
      // A bad cached response must not permanently strand this content-addressed URL.
      if (cache === 'reload' || signal.aborted) throw error;
      await verifyResource(resource, signal, 'reload');
    }
  }

  async function verifyResources(manifest) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      await Promise.all(
        manifest.resources.map((resource) => verifyResource(resource, controller.signal)),
      );
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
  }

  function loadStyle(resource) {
    return new Promise((resolve, reject) => {
      const link = document.createElement('link');
      const timeout = setTimeout(() => {
        link.remove();
        reject(Error('Release stylesheet timed out'));
      }, 15000);
      link.rel = 'stylesheet';
      link.href = assetUrl(resource.path).href;
      link.integrity = resource.integrity;
      link.crossOrigin = 'anonymous';
      link.onload = () => {
        clearTimeout(timeout);
        resolve();
      };
      link.onerror = () => {
        clearTimeout(timeout);
        link.remove();
        reject(Error('Release stylesheet failed to load'));
      };
      document.head.append(link);
    });
  }

  function importEntry(path) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('Release entry timed out')), 20000);
      import(assetUrl(path).href).then(resolve, reject).finally(() => clearTimeout(timeout));
    });
  }

  async function start() {
    let stage = 'check';
    try {
      const manifest = await readManifest();
      stage = 'resources';
      status.textContent = '正在加载最新版本 / Loading the latest release…';
      await verifyResources(manifest);
      await Promise.all(
        manifest.css.map((path) =>
          loadStyle(manifest.resources.find((item) => item.path === path)),
        ),
      );
      Object.defineProperties(window, {
        __LOVE20_RELEASE__: { value: identity(manifest) },
        __LOVE20_CHECK_RELEASE__: { value: async () => identity(await readManifest()) },
      });
      stage = 'start';
      await importEntry(manifest.entry);
    } catch (error) {
      const messages = {
        check: '版本检查失败 / Release check failed',
        resources: '版本资源加载失败 / Release assets could not be loaded',
        start: '应用启动失败 / The app could not start',
      };
      status.textContent = messages[stage];
      detail.textContent =
        '请检查网络后重试。部署更新也可能尚未完成。 / Check your connection and retry. A deployment may still be updating.';
      retry.hidden = false;
      // Retry an offline check in place. A navigation also clears partial CSS and failed imports.
      retry.onclick = () => {
        if (stage !== 'check') return window.location.reload();
        retry.hidden = true;
        detail.textContent = '';
        status.textContent = '正在检查最新版本 / Checking for the latest release…';
        void start();
      };
      console.error('LOVE20 release boot failed', error);
    }
  }

  void start();
})();
