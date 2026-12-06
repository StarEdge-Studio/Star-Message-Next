/**
 * Compile-time constants injected by `vite.config.ts`.
 *
 * `__BUILD_COMMIT__` is the git SHA the bundle was built from; the footer shows
 * it so a user can compare what they are running against a published commit.
 */
declare const __BUILD_COMMIT__: string;
declare const __BUILD_TIME__: string;

/**
 * Relay address baked in at build time; `''` means "same origin as the page".
 * See `relay.ts` for how `?relay=` overrides it.
 */
declare const __RELAY_URL__: string;
