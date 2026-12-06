import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * Identify the source this bundle was built from.
 *
 * The footer shows this so "which code am I actually running" becomes something
 * a user can check against a published repository, instead of something they
 * have to take on faith. It is a tripwire, not a guarantee — a malicious server
 * can still serve a different bundle than the one it advertises — but it turns
 * a silent substitution into a visible mismatch.
 *
 * A dirty working tree is reported as `+dirty`: the bundle then does NOT
 * correspond to that commit alone, and showing a bare SHA would quietly lie.
 */
function sourceStamp(): string {
  try {
    const commit = execSync('git rev-parse --short HEAD', {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
    // Ignore untracked files: build output and stray scratch files should not
    // mark the tree dirty, only real uncommitted changes to tracked sources.
    const dirty = execSync('git status --porcelain --untracked-files=no', {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
    return dirty ? `${commit}+dirty` : commit;
  } catch {
    // Building from a tarball with no .git is fine; the bundle hash still works.
    return 'unknown';
  }
}

const COMMIT = sourceStamp();
const BUILT_AT = new Date().toISOString();

/**
 * The relay this bundle talks to, baked in at build time.
 *
 * Empty (the default) means "same origin", which is the single-server case: the
 * relay also serves these files. Setting it is what lets the page live on a
 * static host that knows nothing about the relay — the whole point being that
 * the machine serving the code is then a different party from the one relaying
 * the ciphertext.
 *
 * `?relay=` overrides it at runtime; see `apps/web/src/relay.ts`.
 */
const RELAY_URL = (process.env.RELAY_URL ?? process.env.VITE_RELAY_URL ?? '').trim();

function buildStamp(): Plugin {
  let outDir = '';
  let root = '';

  return {
    name: 'smn-build-stamp',
    configResolved(config) {
      outDir = config.build.outDir;
      root = config.root;
    },
    // Hash the emitted JS after it is written, so the stamp covers the code
    // itself rather than its inputs.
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
      console.log(`\n  build stamp: ${COMMIT} · ${bundleHash} · ${BUILT_AT}\n`);
    },
  };
}

export default defineConfig({
  plugins: [react(), buildStamp()],
  // Relative asset URLs. The page has no client-side routing, so this works
  // both at a domain root and under a project path like
  // `https://<user>.github.io/Star-Message-Next/`, which is what free static
  // hosts hand out. With the default absolute base, those URLs 404.
  base: './',
  define: {
    __BUILD_COMMIT__: JSON.stringify(COMMIT),
    __BUILD_TIME__: JSON.stringify(BUILT_AT),
    __RELAY_URL__: JSON.stringify(RELAY_URL),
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
