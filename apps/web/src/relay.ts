/**
 * Which relay this page talks to.
 *
 * The address is baked in at build time (`VITE_RELAY_URL`) so the normal case is
 * one fixed, checkable address: the page and the relay come from the same build,
 * and the footer's commit stamp describes both.
 *
 * `?relay=` still overrides it, because that is what makes self-hosting possible
 * without a rebuild — anyone can point a page at their own relay. It is a mixed
 * blessing: a link can carry its own relay and the person clicking it cannot see
 * the address in the URL bar. So the choice is recorded rather than hidden, and
 * the UI shows it for as long as it is in effect.
 *
 * Nothing here is a trust decision. A different relay cannot read anything (the
 * keys never leave the browser) and cannot forge the safety code without the
 * roster changing, which the members already compare out of band.
 */

declare const __RELAY_URL__: string;

/**
 * Empty means "same origin as the page" — the single-server deployment, where
 * the relay also serves the files.
 */
const COMPILED_RAW: string = typeof __RELAY_URL__ === 'string' ? __RELAY_URL__ : '';

/** Where the address came from, so the UI can say it out loud. */
export type RelaySource = 'compiled' | 'override' | 'page';

export interface RelayChoice {
  url: string;
  source: RelaySource;
  /** An address that was supplied but thrown away, with the reason why. */
  rejected: { value: string; reason: string } | null;
}

export interface RelayContext {
  /** The build-time value; `''` for same-origin. */
  compiled: string;
  /** `window.location.search`. */
  search: string;
  /** `window.location.protocol`. */
  pageProtocol: string;
  /** `window.location.host`. */
  pageHost: string;
}

type Parsed = { ok: true; url: string } | { ok: false; reason: string };

/**
 * Accept a relay address in the shapes a person actually types, and refuse the
 * ones that are either impossible or a way to smuggle something past the user.
 */
function parseRelayUrl(raw: string, pageProtocol: string): Parsed {
  let value = raw.trim();
  if (value === '') return { ok: false, reason: '地址为空' };

  // A bare host is the common shorthand. Assume TLS, except on loopback where a
  // development relay has no certificate to offer.
  if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    const local = /^(localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(value);
    value = `${local ? 'ws' : 'wss'}://${value}`;
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, reason: '不是合法的地址' };
  }

  // Scheme allowlist, not a denylist: `http:`, `javascript:`, `data:` and the
  // rest simply are not websocket addresses.
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    return { ok: false, reason: '只支持 ws:// 或 wss://' };
  }
  if (url.username !== '' || url.password !== '') {
    return { ok: false, reason: '地址里不能带账号密码' };
  }
  if (pageProtocol === 'https:' && url.protocol === 'ws:') {
    // The browser blocks this as mixed content before the socket is attempted,
    // so failing here with a reason beats a silent dead room.
    return { ok: false, reason: 'HTTPS 页面连不了不加密的 ws://' };
  }

  if (url.pathname === '' || url.pathname === '/') url.pathname = '/ws';
  // The fragment never reaches the server; carrying one would only mislead.
  url.hash = '';
  return { ok: true, url: url.toString() };
}

function sameOriginUrl(pageProtocol: string, pageHost: string): string {
  const proto = pageProtocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${pageHost}/ws`;
}

function readParam(search: string, name: string): string | null {
  const value = new URLSearchParams(search).get(name);
  return value === null || value.trim() === '' ? null : value;
}

export function chooseRelay(ctx: RelayContext): RelayChoice {
  const fallback = sameOriginUrl(ctx.pageProtocol, ctx.pageHost);

  const supplied = readParam(ctx.search, 'relay');
  if (supplied !== null) {
    const parsed = parseRelayUrl(supplied, ctx.pageProtocol);
    if (parsed.ok) return { url: parsed.url, source: 'override', rejected: null };
    // A link can only take the page to a bad address; it must not take the page
    // down. Fall through to the built-in one and say what was ignored.
    const relaxed = builtIn(ctx, fallback);
    return { url: relaxed.url, source: relaxed.source, rejected: { value: supplied, reason: parsed.reason } };
  }

  return builtIn(ctx, fallback);
}

function builtIn(ctx: RelayContext, fallback: string): RelayChoice {
  if (ctx.compiled.trim() === '') return { url: fallback, source: 'page', rejected: null };

  const parsed = parseRelayUrl(ctx.compiled, ctx.pageProtocol);
  // A bad compiled value is a build bug, not user input: still degrade to
  // same-origin rather than producing an address that cannot connect.
  if (!parsed.ok) return { url: fallback, source: 'page', rejected: { value: ctx.compiled, reason: parsed.reason } };

  return { url: parsed.url, source: 'compiled', rejected: null };
}

export function relayHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** What the UI needs to show; computed once per page load. */
export interface RelayView {
  url: string;
  host: string;
  overridden: boolean;
  /** Human-readable form of `rejected`, or `null`. */
  rejected: string | null;
}

export function relayView(choice: RelayChoice): RelayView {
  return {
    url: choice.url,
    host: relayHost(choice.url),
    overridden: choice.source === 'override',
    rejected: choice.rejected === null ? null : `${choice.rejected.value}（${choice.rejected.reason}）`,
  };
}

function currentContext(): RelayContext {
  // Guarded for the test runner and for any future non-DOM import.
  if (typeof window === 'undefined') {
    return { compiled: COMPILED_RAW, search: '', pageProtocol: 'https:', pageHost: 'localhost' };
  }
  return {
    compiled: COMPILED_RAW,
    search: window.location.search,
    pageProtocol: window.location.protocol,
    pageHost: window.location.host,
  };
}

/** Fixed for the lifetime of the page: the query string does not change without a reload. */
export const relayChoice: RelayChoice = chooseRelay(currentContext());
export const RELAY_VIEW: RelayView = relayView(relayChoice);
