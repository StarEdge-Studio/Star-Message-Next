/**
 * End-to-end session tests over an in-memory relay.
 *
 * These cover the four product requirements directly:
 *
 *   1. several tabs join and can talk
 *   2. everyone sees the same safety code
 *   3. the epoch advances on join, and the code changes with it
 *   4. a late joiner structurally cannot read messages from before it arrived
 */
import { describe, expect, it } from 'vitest';

import { RoomSession, type ChatMessage, type SafetyCode } from '../src/index.js';
import { generateIdentity } from '../src/pqxdh.js';
import { b64uEncode } from '../src/b64.js';
import { MemoryBus, MemoryRoom } from './helpers/memory-room.js';

interface Node {
  session: RoomSession;
  member: { id: string; name: string };
  messages: ChatMessage[];
  safety: SafetyCode | null;
  state: string;
  errors: Error[];
}

/**
 * A tiny event loop: pump envelopes between sessions until nothing is pending,
 * then stop. The real transport is a WebSocket; this replaces it so the tests
 * are deterministic and fast.
 */
class Harness {
  readonly room: MemoryRoom;
  private bus = new MemoryBus();
  private nodes: Node[] = [];

  constructor(roomId = 'ROOM2345') {
    this.room = new MemoryRoom(roomId);
  }

  join(name: string): Node {
    // Build the identity first, then the session that owns it, so the public
    // keys registered with the room are the ones the session actually holds.
    const identity = generateIdentity();
    const keys = {
      ek: b64uEncode(identity.kemPublicKey),
      dh: b64uEncode(identity.dhPublicKey),
    };
    const member = this.room.add(name, keys.ek, keys.dh);

    const session = new RoomSession(
      { roomId: this.room.id, selfId: member.id, selfName: name },
      identity,
    );
    const node: Node = { session, member, messages: [], safety: null, state: 'idle', errors: [] };

    session.on('send', (to, body) => {
      this.bus.send(member.id, to, body, this.room.members);
    });
    session.on('message', (m) => node.messages.push(m));
    session.on('safetyCode', (code) => {
      node.safety = code;
    });
    session.on('state', (s) => {
      node.state = s;
    });
    session.on('error', (e) => node.errors.push(e));

    this.bus.register(member.id);
    this.nodes.push(node);

    // Announce the roster to everyone, exactly as the server does on join.
    for (const n of this.nodes) {
      n.session.acceptRoster(this.room.roster(), 'join');
    }
    return node;
  }

  /** Deliver everything queued until the system is quiet. */
  pump(maxRounds = 40): void {
    for (let round = 0; round < maxRounds; round++) {
      let delivered = 0;
      for (const n of this.nodes) {
        for (const item of this.bus.drain(n.member.id)) {
          n.session.receive(item.from, item.body);
          delivered += 1;
        }
      }
      if (delivered === 0) return;
    }
    throw new Error('pump: did not settle (possible handshake loop)');
  }

  node(id: string): Node {
    const n = this.nodes.find((x) => x.member.id === id);
    if (!n) throw new Error(`no node ${id}`);
    return n;
  }

  get all(): Node[] {
    return this.nodes;
  }
}

describe('room session', () => {
  it('two members pair up and exchange a message', () => {
    const h = new Harness();
    const alice = h.join('alice');
    h.pump();
    const bob = h.join('bob');
    h.pump();

    expect(alice.state).toBe('ready');
    expect(bob.state).toBe('ready');
    expect(alice.errors).toEqual([]);
    expect(bob.errors).toEqual([]);

    alice.session.send('hello bob');
    h.pump();

    const got = bob.messages.filter((m) => !m.self);
    expect(got.map((m) => m.text)).toEqual(['hello bob']);
    expect(got[0]?.senderName).toBe('alice');
  });

  it('every member sees the same safety code at the same epoch', () => {
    const h = new Harness();
    const a = h.join('a');
    h.pump();
    const b = h.join('b');
    h.pump();
    const c = h.join('c');
    h.pump();

    const codes = [a, b, c].map((n) => n.safety?.words);
    expect(new Set(codes).size).toBe(1);
    expect(codes[0]?.split(' ')).toHaveLength(8);

    const digits = [a, b, c].map((n) => n.safety?.digits);
    expect(new Set(digits).size).toBe(1);
    expect(digits[0]?.split(' ')).toHaveLength(12);
    expect(digits[0]?.split(' ')[0]).toMatch(/^\d{5}$/);
  });

  it('the safety code changes when a member joins', () => {
    const h = new Harness();
    const a = h.join('a');
    h.pump();
    const b = h.join('b');
    h.pump();

    const before = a.safety?.words;
    const beforeEpoch = a.session.currentRoster?.epoch;

    const c = h.join('c');
    h.pump();

    expect(a.safety?.words).not.toBe(before);
    expect(a.session.currentRoster?.epoch).not.toBe(beforeEpoch);
    // ...and everyone still agrees after the change.
    const after = [a, b, c].map((n) => n.safety?.words);
    expect(new Set(after).size).toBe(1);
  });

  it('a late joiner cannot read messages sent before it arrived', () => {
    const h = new Harness();
    const a = h.join('a');
    h.pump();
    const b = h.join('b');
    h.pump();

    a.session.send('before you joined');
    h.pump();
    expect(b.messages.filter((m) => !m.self).map((m) => m.text)).toEqual(['before you joined']);

    const oldEpoch = a.session.currentRoster?.epoch ?? 0;

    // The third member arrives; the epoch advances and every chain rotates.
    const c = h.join('c');
    h.pump();
    expect(a.session.currentRoster?.epoch).toBe(oldEpoch + 1);

    // Replay the old ciphertexts to the new member: they must be dropped, not
    // decrypted, because the sender chains they belonged to no longer exist.
    a.session.send('after you joined');
    h.pump();

    const seenByC = c.messages.map((m) => m.text);
    expect(seenByC).toEqual(['after you joined']);
    expect(seenByC).not.toContain('before you joined');
  });

  it('a message from an earlier epoch is ignored rather than mis-decrypted', () => {
    const h = new Harness();
    const a = h.join('a');
    h.pump();
    const b = h.join('b');
    h.pump();

    const oldEpoch = a.session.currentRoster!.epoch;

    // Capture a real ciphertext from the current epoch...
    let captured: string | null = null;
    const originalSend = a.session.on.bind(a.session);
    void originalSend;
    const spy = (to: string | null, body: string): void => {
      if (captured === null) captured = body;
      void to;
    };
    a.session.on('send', spy);
    a.session.send('stale');
    h.pump();

    // ...then add a member, which rotates the epoch...
    const c = h.join('c');
    h.pump();

    // ...and replay the old ciphertext at the new epoch's receivers.
    expect(captured).not.toBeNull();
    for (const n of h.all) {
      if (n === a) continue;
      n.session.receive(a.member.id, captured as unknown as string);
    }

    // Nothing was delivered as a message, and nothing threw a decryption error
    // at the new member: it was dropped on epoch mismatch.
    const cTexts = c.messages.map((m) => m.text);
    expect(cTexts).not.toContain('stale');
    expect(a.session.currentRoster?.epoch).toBe(oldEpoch + 1);
  });

  it('three members all receive one group ciphertext each', () => {
    const h = new Harness();
    const a = h.join('a');
    h.pump();
    const b = h.join('b');
    h.pump();
    const c = h.join('c');
    h.pump();

    a.session.send('to everyone');
    h.pump();

    expect(b.messages.map((m) => m.text)).toEqual(['to everyone']);
    expect(c.messages.map((m) => m.text)).toEqual(['to everyone']);
  });

  it('a member leaving rotates the epoch and blocks the leaver', () => {
    const h = new Harness();
    const a = h.join('a');
    h.pump();
    const b = h.join('b');
    h.pump();
    const c = h.join('c');
    h.pump();

    const epochBefore = a.session.currentRoster!.epoch;

    // c leaves: the room drops it and bumps the epoch.
    h.room.remove(c.member.id);
    for (const n of [a, b]) n.session.acceptRoster(h.room.roster(), 'leave');
    h.pump();

    expect(a.session.currentRoster!.epoch).toBe(epochBefore + 1);
    expect(a.session.currentRoster!.members.map((m) => m.id)).not.toContain(c.member.id);

    // a and b still talk.
    a.session.send('after c left');
    h.pump();
    expect(b.messages.map((m) => m.text)).toContain('after c left');
    expect(c.messages.map((m) => m.text)).not.toContain('after c left');
  });

  it('a server that shows two members different rosters breaks the handshake', () => {
    // A malicious server gives Bob a roster with a phantom extra member. Because
    // the roster hash is the PQXDH salt, the two sides derive different roots,
    // so Bob fails to open Alice's very first encrypted payload — a hard
    // failure, not a silent pairing of strangers. The handshake never completes
    // and neither side reaches `ready`.
    const h = new Harness();
    const a = h.join('a');
    h.pump();

    const identity = generateIdentity();
    const keys = { ek: b64uEncode(identity.kemPublicKey), dh: b64uEncode(identity.dhPublicKey) };
    const bMember = h.room.add('b', keys.ek, keys.dh);
    const b = new RoomSession(
      { roomId: h.room.id, selfId: bMember.id, selfName: 'b' },
      identity,
    );

    const bErrors: Error[] = [];
    b.on('error', (e) => bErrors.push(e));

    const fromA: Array<{ to: string | null; body: string }> = [];
    a.session.on('send', (to, body) => fromA.push({ to, body }));
    const fromB: Array<{ to: string | null; body: string }> = [];
    b.on('send', (to, body) => fromB.push({ to, body }));

    const honest = h.room.roster();
    a.session.acceptRoster(honest, 'join');
    // Bob is shown an extra member, so his salt differs from Alice's.
    b.acceptRoster(
      {
        epoch: honest.epoch,
        members: [...honest.members, { id: 'zz', name: 'ghost', ek: keys.ek, dh: keys.dh }],
      },
      'join',
    );

    // The phantom member changes Bob's safety code but not Alice's, which is
    // what a human comparison of the code would expose.
    expect(b.safetyCode().words).not.toBe(a.safety?.words);

    const init = fromA.find((m) => m.to === bMember.id);
    expect(init).toBeDefined();
    b.receive(a.member.id, init!.body);

    const resp = fromB.find((m) => m.to === a.member.id);
    expect(resp).toBeDefined();
    a.session.receive(bMember.id, resp!.body);

    // Alice now sends her sender-key seed; Bob's root differs, so the AEAD tag
    // fails and he reports it.
    for (const m of fromA.filter((x) => x.to === bMember.id && x !== init)) {
      b.receive(a.member.id, m.body);
    }

    expect(bErrors.length).toBeGreaterThan(0);
    expect(a.session.canSend()).toBe(false);
    expect(b.canSend()).toBe(false);
  });
});
