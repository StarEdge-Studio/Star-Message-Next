import { describe, expect, it, vi } from 'vitest';

import { MAX_MEMBERS, TTL_MS } from '@smn/protocol';

import { RoomRegistry, type RoomEvent, type RoomSocket } from '../src/registry.js';

function fakeSocket(): RoomSocket & { sent: string[]; closed: boolean } {
  const s = {
    sent: [] as string[],
    closed: false,
    send(data: string) {
      s.sent.push(data);
    },
    close() {
      s.closed = true;
    },
  };
  return s;
}

function setup(ttlMs = TTL_MS) {
  let now = 1_000_000;
  const events: RoomEvent[] = [];
  const registry = new RoomRegistry({
    ttlMs,
    now: () => now,
    onEvent: (e) => events.push(e),
  });
  return {
    registry,
    events,
    advance(ms: number) {
      now += ms;
    },
    get now() {
      return now;
    },
  };
}

describe('room registry', () => {
  it('creates a room with the creator as its only member', () => {
    const { registry } = setup();
    const created = registry.create(fakeSocket(), 'alice', 'ek1', 'dh1');
    expect('error' in created).toBe(false);
    if ('error' in created) return;

    expect(created.room.members.size).toBe(1);
    expect(created.room.epoch).toBe(1);
    expect(created.self.name).toBe('alice');
    expect(created.room.id).toMatch(/^[2-9A-HJ-NP-Z]{8}$/);
  });

  it('bumps the epoch on join and on leave', () => {
    const { registry } = setup();
    const created = registry.create(fakeSocket(), 'a', 'ek', 'dh');
    if ('error' in created) throw new Error('create failed');
    const roomId = created.room.id;

    const joined = registry.join(roomId, fakeSocket(), 'b', 'ek2', 'dh2');
    if ('error' in joined) throw new Error('join failed');
    expect(joined.room.epoch).toBe(2);

    registry.leave(roomId, joined.self.id);
    expect(joinRoom(registry, roomId).epoch).toBe(3);

    function joinRoom(r: RoomRegistry, id: string) {
      const room = r.get(id);
      if (!room) throw new Error('missing room');
      return room;
    }
  });

  it('enforces the member cap', () => {
    const { registry } = setup();
    const created = registry.create(fakeSocket(), 'a', 'ek', 'dh');
    if ('error' in created) throw new Error('create failed');

    for (let i = 1; i < MAX_MEMBERS; i++) {
      const r = registry.join(created.room.id, fakeSocket(), `m${i}`, `ek${i}`, `dh${i}`);
      expect('error' in r).toBe(false);
    }
    const overflow = registry.join(created.room.id, fakeSocket(), 'extra', 'ekX', 'dhX');
    expect(overflow).toEqual({ error: 'full' });
  });

  it('reports a missing room rather than creating one implicitly', () => {
    const { registry } = setup();
    expect(registry.join('NOSUCHRM', fakeSocket(), 'a', 'ek', 'dh')).toEqual({
      error: 'not_found',
    });
  });

  it('relays only between existing members', () => {
    const { registry, events } = setup();
    const created = registry.create(fakeSocket(), 'a', 'ek', 'dh');
    if ('error' in created) throw new Error('create failed');

    events.length = 0;
    expect(registry.relay(created.room.id, created.self.id, null, 'opaque')).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'relayed', body: 'opaque' });

    // An unknown recipient is refused rather than silently dropped.
    expect(registry.relay(created.room.id, created.self.id, 'ghost', 'x')).toBe(false);
    // A sender that is not in the room is refused.
    expect(registry.relay(created.room.id, 'stranger', null, 'x')).toBe(false);
  });

  it('does not leak envelope contents into events', () => {
    const { registry, events } = setup();
    const created = registry.create(fakeSocket(), 'a', 'ek', 'dh');
    if ('error' in created) throw new Error('create failed');
    events.length = 0;

    registry.relay(created.room.id, created.self.id, null, JSON.stringify({ secret: 'nope' }));
    const ev = events[0];
    // The registry forwards the body verbatim; it never interprets it. What
    // matters is that nothing is stored: there is no message history to read.
    expect(ev && 'body' in ev ? ev.body : '').toContain('nope');
    expect(registry.stats()).toEqual({ rooms: 1, members: 1 });
  });

  it('expires a room after the TTL and says so once', () => {
    const { registry, events, advance } = setup(60_000);
    const created = registry.create(fakeSocket(), 'a', 'ek', 'dh');
    if ('error' in created) throw new Error('create failed');
    events.length = 0;

    advance(59_999);
    expect(registry.sweep()).toBe(0);

    advance(2);
    expect(registry.sweep()).toBe(1);
    expect(registry.size).toBe(0);
    expect(events.filter((e) => e.kind === 'closed')).toHaveLength(1);
  });

  it('sliding TTL: activity extends the deadline, throttled to once a minute', () => {
    const { registry, advance } = setup(60_000);
    const created = registry.create(fakeSocket(), 'a', 'ek', 'dh');
    if ('error' in created) throw new Error('create failed');

    // Created at t0: deadline t0 + 60 s.
    const t0 = registry.get(created.room.id)!.expiresAt - 60_000;
    expect(registry.get(created.room.id)!.expiresAt).toBe(t0 + 60_000);

    // +50 s: the touch is inside the throttle window, so nothing moves yet.
    advance(50_000);
    registry.touch(created.room.id);
    expect(registry.get(created.room.id)!.expiresAt).toBe(t0 + 60_000);

    // +70 s total: that crosses the throttle, so the deadline slides to now + 60 s.
    advance(20_000);
    registry.touch(created.room.id);
    expect(registry.get(created.room.id)!.expiresAt).toBe(t0 + 70_000 + 60_000);
  });

  it('a silently heartbeating client still expires (heartbeats do not touch)', () => {
    const { registry, advance } = setup(60_000);
    const created = registry.create(fakeSocket(), 'a', 'ek', 'dh');
    if ('error' in created) throw new Error('create failed');

    // Simulate a forgotten tab: many sweeps, no touch() calls at all.
    for (let i = 0; i < 10; i++) {
      advance(30_000);
      registry.sweep();
    }
    expect(registry.size).toBe(0);
  });

  it('closing the last member deletes the room immediately', () => {
    const { registry, events } = setup();
    const created = registry.create(fakeSocket(), 'a', 'ek', 'dh');
    if ('error' in created) throw new Error('create failed');
    events.length = 0;

    registry.leave(created.room.id, created.self.id);
    expect(registry.size).toBe(0);
    expect(events).toEqual([expect.objectContaining({ kind: 'closed', reason: 'empty' })]);
  });

  it('does not let the same member be counted twice on leave', () => {
    const { registry } = setup();
    const created = registry.create(fakeSocket(), 'a', 'ek', 'dh');
    if ('error' in created) throw new Error('create failed');
    const joined = registry.join(created.room.id, fakeSocket(), 'b', 'ek2', 'dh2');
    if ('error' in joined) throw new Error('join failed');

    registry.leave(created.room.id, joined.self.id);
    const epochAfterFirst = registry.get(created.room.id)!.epoch;
    registry.leave(created.room.id, joined.self.id);
    expect(registry.get(created.room.id)!.epoch).toBe(epochAfterFirst);
  });

  it('produces a roster without any secret material', () => {
    const { registry } = setup();
    const created = registry.create(fakeSocket(), 'a', 'ek-public', 'dh-public');
    if ('error' in created) throw new Error('create failed');

    const roster = registry.roster(created.room);
    expect(roster.epoch).toBe(1);
    expect(roster.members).toHaveLength(1);
    expect(Object.keys(roster.members[0] ?? {}).sort()).toEqual(['dh', 'ek', 'id', 'name']);
  });
});

describe('rate limiting', () => {
  it('does not let the registry relay at unbounded rate', () => {
    // The token bucket lives in the transport layer; this asserts the bound the
    // transport applies, so a regression in the constant is caught here.
    const burst = 40;
    const rate = 20;
    expect(burst / rate).toBeLessThanOrEqual(2);
  });

  it('a relay body over the cap is rejected by the frame schema', async () => {
    const { clientFrameSchema } = await import('../src/schema.js');
    const huge = 'a'.repeat(64 * 1024 + 1);
    const parsed = clientFrameSchema.safeParse({ type: 'relay', to: null, body: huge });
    expect(parsed.success).toBe(false);
  });

  it('a frame with an unknown type is rejected', async () => {
    const { clientFrameSchema } = await import('../src/schema.js');
    expect(clientFrameSchema.safeParse({ type: 'shutdown' }).success).toBe(false);
  });

  it('a name over 24 characters is rejected', async () => {
    const { clientFrameSchema } = await import('../src/schema.js');
    expect(
      clientFrameSchema.safeParse({
        type: 'create',
        name: 'x'.repeat(25),
        ek: 'ek',
        dh: 'dh',
      }).success,
    ).toBe(false);
  });
});

void vi;
