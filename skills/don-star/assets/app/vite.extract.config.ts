import path from 'node:path'
import { defineConfig } from 'vite'

/*
  Builds `src/dev/extract.ts` into ONE self-contained script that Playwright
  injects into each board frame (scripts/mcp-snapshots.ts, run by scripts/build-shots.ts). It is not part
  of the app bundle and never reaches a browser through the app.

  IIFE, not ESM: `page.addScriptTag({ content })` evaluates a classic script,
  so an `export` would be a syntax error. No externals: the file needs nothing
  already present in the page it lands in. Unminified, because whoever debugs
  the snapshot job reads it.

    npx vite build --config vite.extract.config.ts   # → .mcp-build/extract.js
*/
export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  // Without this the app's whole public/ folder is copied in beside the script.
  publicDir: false,
  build: {
    lib: {
      entry: path.resolve(__dirname, 'src/dev/extract.ts'),
      formats: ['iife'],
      name: '__rvdevExtract',
      fileName: () => 'extract.js',
    },
    outDir: '.mcp-build',
    emptyOutDir: true,
    minify: false,
    cssCodeSplit: false,
    target: 'es2022',
  },
})
