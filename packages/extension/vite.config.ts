import { build, defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';

const sharedResolve = {
  alias: {
    '@': resolve(__dirname, 'src'),
    '@buglens/shared': resolve(__dirname, '../../packages/shared/src/index.ts'),
  },
};

function bundleContentScriptPlugin() {
  return {
    name: 'bundle-content-script-iife',
    async closeBundle() {
      // Content scripts in MV3 manifest.json load as classic scripts and cannot use ES imports.
      await build({
        configFile: false,
        resolve: sharedResolve,
        build: {
          outDir: resolve(__dirname, 'dist'),
          emptyOutDir: false,
          lib: {
            entry: resolve(__dirname, 'src/content/index.ts'),
            name: 'BugLensContent',
            formats: ['iife'],
            fileName: () => 'content.js',
          },
          rollupOptions: {
            output: {
              inlineDynamicImports: true,
            },
          },
        },
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), bundleContentScriptPlugin()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    modulePreload: false,
    rollupOptions: {
      input: {
        background: resolve(__dirname, 'src/background/index.ts'),
        popup: resolve(__dirname, 'src/popup/index.html'),
        sidepanel: resolve(__dirname, 'src/sidepanel/index.html'),
        devtools: resolve(__dirname, 'src/devtools/index.html'),
        'devtools-panel': resolve(__dirname, 'src/devtools/devtools.ts'),
        'devtools-ui': resolve(__dirname, 'src/devtools/panel.html'),
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash].[ext]',
      },
    },
  },
  resolve: sharedResolve,
});
