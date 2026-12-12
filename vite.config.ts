import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root: resolve(repoRoot, 'src/renderer'),
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      '@shared': resolve(repoRoot, 'src/shared'),
    },
  },
  build: {
    outDir: resolve(repoRoot, 'dist-renderer'),
    emptyOutDir: true,
    manifest: true,
    sourcemap: true,
    rollupOptions: {
      output: {
        /**
         * Split the long-lived vendor layers out of the app entry so editing our
         * own code does not invalidate React/Markdown/icon chunks in the cache.
         */
        manualChunks(id: string) {
          const normalized = id.replace(/\\/g, '/');
          if (normalized.endsWith('/src/renderer/utils/english.json')) return 'locale-en';
          if (!normalized.includes('/node_modules/')) return undefined;
          if (/\/node_modules\/(?:react|react-dom|scheduler)\//.test(normalized)) {
            return 'vendor-react';
          }
          if (
            /\/node_modules\/(?:react-markdown|remark-[^/]+|(?:mdast|micromark|unist|hast|vfile)[^/]*|property-information)\//.test(
              normalized,
            )
          ) {
            return 'vendor-markdown';
          }
          if (/\/node_modules\/lucide-react\//.test(normalized)) {
            return 'vendor-icons';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5178,
    strictPort: true,
  },
});
