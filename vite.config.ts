import { createRequire } from 'node:module';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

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
      const match = /^(?:\.\.\/)+networks\/abis\/([^/]+)\.json$/.exec(source);
      if (match) return abiPrefix + match[1];
    },
    load(id) {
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
    plugins: [react(), lockedAbis(abis), !local && publicBundle],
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
    server: { host: '127.0.0.1' },
    preview: { host: '127.0.0.1' },
  };
});
