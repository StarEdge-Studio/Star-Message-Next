/**
 * Relay address resolution.
 *
 * The interesting cases are all about what a link is allowed to do to the page:
 * an address that arrives inside a URL must be able to point somewhere else, but
 * it must not be able to point somewhere unusable or sneak past the UI without
 * being reported.
 */
import { describe, expect, it } from 'vitest';

import { chooseRelay, relayHost, relayView, type RelayContext } from './relay.js';

function ctx(over: Partial<RelayContext> = {}): RelayContext {
  return {
    compiled: '',
    search: '',
    pageProtocol: 'https:',
    pageHost: 'star.example',
    ...over,
  };
}

describe('chooseRelay', () => {
  it('defaults to same origin with no build-time address', () => {
    const choice = chooseRelay(ctx());
    expect(choice.url).toBe('wss://star.example/ws');
    expect(choice.source).toBe('page');
    expect(choice.rejected).toBeNull();
  });

  it('uses a build-time address over the page origin', () => {
    const choice = chooseRelay(ctx({ compiled: 'wss://relay.example' }));
    expect(choice.url).toBe('wss://relay.example/ws');
    expect(choice.source).toBe('compiled');
  });

  it('lets ?relay= win, and reports it as an override', () => {
    const choice = chooseRelay(ctx({ compiled: 'wss://relay.example', search: '?relay=wss://mine.example:9443' }));
    expect(choice.url).toBe('wss://mine.example:9443/ws');
    expect(choice.source).toBe('override');
    expect(relayView(choice).overridden).toBe(true);
  });

  it('accepts a bare host and assumes TLS', () => {
    expect(chooseRelay(ctx({ search: '?relay=mine.example' })).url).toBe('wss://mine.example/ws');
  });

  it('keeps a plain ws:// for loopback, where dev relays have no certificate', () => {
    expect(chooseRelay(ctx({ pageProtocol: 'http:', search: '?relay=127.0.0.1:8787' })).url).toBe(
      'ws://127.0.0.1:8787/ws',
    );
  });

  it('keeps an explicit path instead of appending /ws', () => {
    expect(chooseRelay(ctx({ search: '?relay=wss://mine.example/socket' })).url).toBe(
      'wss://mine.example/socket',
    );
  });

  it.each(['javascript:alert(1)', 'http://mine.example', 'data:text/html,x'])(
    'refuses a non-websocket scheme: %s',
    (value) => {
      const choice = chooseRelay(ctx({ search: `?relay=${encodeURIComponent(value)}` }));
      expect(choice.source).toBe('page');
      expect(choice.rejected?.reason).toBe('只支持 ws:// 或 wss://');
    },
  );

  it('refuses to take credentials in the address', () => {
    const choice = chooseRelay(ctx({ search: '?relay=wss://user:pass@mine.example' }));
    expect(choice.rejected?.reason).toBe('地址里不能带账号密码');
  });

  it('refuses ws:// from an https page, which the browser would block anyway', () => {
    const choice = chooseRelay(ctx({ search: '?relay=ws://mine.example' }));
    expect(choice.source).toBe('page');
    expect(choice.rejected?.reason).toBe('HTTPS 页面连不了不加密的 ws://');
  });

  it('falls back rather than dying on a malformed address', () => {
    const choice = chooseRelay(ctx({ search: '?relay=:::://' }));
    expect(choice.url).toBe('wss://star.example/ws');
    expect(choice.rejected).not.toBeNull();
  });

  it('ignores an empty ?relay=', () => {
    const choice = chooseRelay(ctx({ search: '?relay=' }));
    expect(choice.source).toBe('page');
    expect(choice.rejected).toBeNull();
  });

  it('reports a bad build-time address instead of silently using it', () => {
    const choice = chooseRelay(ctx({ compiled: 'https://relay.example' }));
    expect(choice.url).toBe('wss://star.example/ws');
    expect(choice.rejected?.value).toBe('https://relay.example');
  });

  it('hides the fragment, which never reaches a server', () => {
    expect(chooseRelay(ctx({ search: '?relay=wss://mine.example/ws#x' })).url).toBe(
      'wss://mine.example/ws',
    );
  });
});

describe('relayView', () => {
  it('renders the host for display and no warning for the built-in address', () => {
    const view = relayView(chooseRelay(ctx({ compiled: 'wss://relay.example' })));
    expect(view.host).toBe('relay.example');
    expect(view.overridden).toBe(false);
    expect(view.rejected).toBeNull();
  });

  it('summarises a rejection with its reason', () => {
    const view = relayView(chooseRelay(ctx({ search: '?relay=javascript:alert(1)' })));
    expect(view.rejected).toBe('javascript:alert(1)（只支持 ws:// 或 wss://）');
  });

  it('never throws on a host it cannot parse', () => {
    expect(relayHost('not a url')).toBe('not a url');
  });
});
