import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';

const assetPath = /^assets\/[A-Za-z0-9_][A-Za-z0-9_.-]*-[A-Za-z0-9_-]{8,}\.(js|css)$/;

function gitCommit(root: string) {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

// The HTML contains no build-specific asset URLs. Even an older cached copy reads release.json.
export function releaseBoot(): Plugin {
  let root: string;
  let entry: string;
  let css: string[];
  return {
    name: 'release-boot',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      root = config.root;
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, context) {
        if (!context.chunk || context.path !== '/index.html')
          throw Error('Release boot requires a single index.html entry');
        entry = context.chunk.fileName;
        css = [];
        const scripts = html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) ?? [];
        if (scripts.length !== 1 || !scripts[0].includes('src="./' + entry + '"'))
          throw Error('Unexpected executable scripts in release HTML');
        const runtime = readFileSync(new URL('./release-runtime.js', import.meta.url), 'utf8');
        html = html.replace(scripts[0], () => '<script type="module">' + runtime + '</script>');
        html = html.replace(/<link\b[^>]*>/gi, (tag) => {
          if (/rel="stylesheet"/.test(tag)) {
            const file = /href="\.\/([^"]+)"/.exec(tag)?.[1];
            if (!file || !assetPath.test(file) || !file.endsWith('.css'))
              throw Error('Unexpected stylesheet in release HTML');
            css.push(file);
            return '';
          }
          return /rel="modulepreload"/.test(tag) ? '' : tag;
        });
        if (!css.length) throw Error('Missing release stylesheet');
        return html;
      },
    },
    // Vite rewrites preload references during generateBundle. Hash only the final bytes.
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        const startup = new Set<string>(css);
        function visit(file: string) {
          if (startup.has(file)) return;
          const chunk = bundle[file];
          if (chunk?.type !== 'chunk') throw Error('Missing release chunk ' + file);
          startup.add(file);
          chunk.imports.forEach(visit);
        }
        visit(entry);
        const resources = [...startup].sort().map((path) => {
          const file = bundle[path];
          if (!assetPath.test(path) || !file) throw Error('Invalid release asset ' + path);
          const bytes = file.type === 'chunk' ? file.code : file.source;
          return {
            path,
            integrity: 'sha256-' + createHash('sha256').update(bytes).digest('base64'),
          };
        });
        const digest = createHash('sha256').update(JSON.stringify(resources)).digest('hex');
        const release = {
          schema: 1,
          id: randomUUID() + '-' + digest.slice(0, 16),
          commit: gitCommit(root),
          builtAt: new Date().toISOString(),
          entry,
          css,
          resources,
        };
        this.emitFile({
          type: 'asset',
          fileName: 'release.json',
          source: JSON.stringify(release, null, 2) + '\n',
        });
      },
    },
  };
}
