import { createRequire } from 'node:module';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { releaseBoot } from './tooling/release-build';

const { catalog } = createRequire(import.meta.url)('./tooling/catalog.mjs') as {
  catalog: () => {
    deployment: typeof __DEPLOYMENT__;
    scenarios: typeof __SCENARIOS__;
    abis: Map<string, Buffer>;
  };
};

const abiPrefix = '\0love20-abi:';

// Imports name the contract. Resolve them only to the bytes verified for this target.
function lockedAbis(abis: Map<string, Buffer>): Plugin {
  return {
    name: 'locked-abis',
    enforce: 'pre',
    resolveId(source) {
      if (source === 'virtual:receipt-abis') return '\0receipt-abis';
      if (source.startsWith('contract-abi:')) return abiPrefix + source.slice(13);
      const match = /^(?:\.\.\/)+networks\/abis\/([^/]+)\.json$/.exec(source);
      if (match) return abiPrefix + match[1];
    },
    load(id) {
      if (id === '\0receipt-abis') {
        const entries = [...abis.keys()].map((file) => {
          const name = file.slice(0, -5);
          return name + ':()=>import("contract-abi:' + name + '").then(mod=>mod.default)';
        });
        return 'export default {' + entries.join(',') + '}';
      }
      if (!id.startsWith(abiPrefix)) return;
      const name = id.slice(abiPrefix.length);
      const abi = abis.get(name + '.json');
      if (!abi) this.error('Unpinned ABI: ' + name);
      return 'export default ' + abi;
    },
  };
}

const publicBundle: Plugin = {
  name: 'public-bundle',
  apply: 'build',
  generateBundle(_, bundle) {
    for (const file of Object.values(bundle)) {
      if (file.type !== 'chunk') continue;
      if (
        file.moduleIds.some((id) => id.includes('/apps/web/local/')) ||
        /anvil_(metadata|getAutomine|getIntervalMining|setAutomine|setIntervalMining|mine)/.test(
          file.code,
        )
      ) {
        this.error('Local Anvil controls in public bundle: ' + file.fileName);
      }
    }
  },
};

export default defineConfig(() => {
  const { deployment, scenarios, abis } = catalog();
  const local = deployment.target === 'dev';
  return {
    base: './',
    cacheDir:
      process.env.E2E_PORT && /^[0-9]+$/.test(process.env.E2E_PORT)
        ? 'node_modules/.vite-e2e-' + process.env.E2E_PORT
        : undefined,
    plugins: [react(), lockedAbis(abis), !local && publicBundle, releaseBoot()],
    define: {
      __LOCAL__: local,
      __DEPLOYMENT__: JSON.stringify(deployment),
      __SCENARIOS__: JSON.stringify(scenarios),
    },
    build: {
      target: 'es2022',
      outDir: 'dist',
      emptyOutDir: true,
      rollupOptions: {
        output: {
          manualChunks(id, { getModuleInfo }) {
            if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react';
            if (id.includes('/node_modules/viem/') || id.includes('/node_modules/ox/'))
              return 'ethereum';
            // Only group ABIs already needed by the overview. Feature-only ABIs stay lazy.
            if (
              id.startsWith(abiPrefix) &&
              getModuleInfo(id)?.importers.some((file) => file.includes('/apps/web/overview/'))
            )
              return 'overview-abis';
          },
        },
      },
    },
    server: { host: '127.0.0.1', hmr: process.env.E2E_PORT ? false : undefined },
    preview: { host: '127.0.0.1' },
  };
});
