import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * Stamp the bundle with what it was built from.
 *
 * The footer shows this so "which code am I actually running" becomes something
 * a user can check against a published repo, instead of something they have to
 * take on faith. It is a tripwire, not a guarantee — the server can still serve
 * a different bundle than the one it advertises — but it turns a silent
 * substitution into a visible mismatch.
 */
function buildStamp(): Plugin {
  let commit = 'unknown';
  try {
    commit = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
    // A dirty tree means the bundle is NOT what that commit says it is; say so
    // rather than showing a SHA that quietly lies.
    const dirty = execSync('git status --porcelain --untracked-files=no', {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
    if (dirty) commit += '+dirty';
  } catch {
    // Building from a tarball with no .git is fine; the bundle hash still works.
  }

  const builtAt = new Date().toISOString();
  let outDir = '';
  let root = '';

  return {
    name: 'smn-build-stamp',
    configResolved(config) {
      outDir = config.build.outDir;
      root = config.root;
    },
    // Hash the emitted JS after the bundle is written, so the stamp covers the
    // code itself rather than its inputs.
    closeBundle() {
      let bundleHash = 'unknown';
      try {
        const assets = resolve(root, outDir, 'assets');
        const files = readdirSync(assets)
          .filter((f) => f.endsWith('.js'))
          .sort();
        const digest = createHash('sha256');
        for (const file of files) digest.update(readFileSync(resolve(assets, file)));
        bundleHash = digest.digest('hex').slice(0, 12);
      } catch {
        // Leave the placeholder; the commit still identifies the source.
      }
      console.log(`\n  build stamp: ${commit} · ${bundleHash} · ${builtAt}\n`);
    },
    transformIndexHtml(html) {
      return html.replace('__BUILD_COMMIT__', commit).replace('__BUILD_TIME__', builtAt);
    },
  };
}

export default defineConfig({
  plugins: [react(), buildStamp()],
  define: {
    __BUILD_COMMIT__: JSON.stringify(
      (() => {
        try {
          return execSync('git rev-parse --short HEAD', {
            stdio: ['ignore', 'pipe', 'ignore'],
          })
            .toString()
            .trim();
        } catch {
          return 'unknown';
        }
      })(),
    ),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // The dev server forwards the socket to the relay so the browser sees one
      // origin and cookies/CSP behave the same as in production.
      '/ws': { target: 'ws://127.0.0.1:8787', ws: true },
      '/api': { target: 'http://127.0.0.1:8787' },
    },
  },
  build: {
    outDir: 'dist',
    target: 'es2022',
    sourcemap: false,
  },
});
