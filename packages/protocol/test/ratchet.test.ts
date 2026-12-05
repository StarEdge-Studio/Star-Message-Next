import { describe, expect, it } from 'vitest';
import { bytesEqual, hybridKem, randomBytes } from '@smn/crypto';

import {
  DoubleRatchet,
  generateIdentity,
  pqxdhInitiate,
  pqxdhRespond,
  type IdentitySecrets,
} from '../src/index.js';

const AD = new TextEncoder().encode('pair-ad');

function establish(alice: IdentitySecrets, bob: IdentitySecrets, salt: Uint8Array) {
  const hs = pqxdhInitiate(alice, bob.kemPublicKey, bob.dhPublicKey, salt);
  const bobSecret = pqxdhRespond(
    bob,
    alice.dhPublicKey,
    hs.kemCipherText,
    hs.ephemeralPublicKey,
    salt,
  );
  expect(bytesEqual(hs.sharedSecret, bobSecret)).toBe(true);

  const responder = DoubleRatchet.initResponder(bobSecret);
  const adv = responder.advertisement();
  const initiator = DoubleRatchet.initInitiator(hs.sharedSecret, adv.dh, adv.kem);
  return { initiator, responder };
}

describe('PQXDH initial agreement', () => {
  it('both sides derive the same root', () => {
    const alice = generateIdentity();
    const bob = generateIdentity();
    const salt = randomBytes(32);
    const hs = pqxdhInitiate(alice, bob.kemPublicKey, bob.dhPublicKey, salt);
    const s = pqxdhRespond(bob, alice.dhPublicKey, hs.kemCipherText, hs.ephemeralPublicKey, salt);
    expect(bytesEqual(hs.sharedSecret, s)).toBe(true);
  });

  it('derives a different root when the roster salt differs', () => {
    // This is the property that makes a lying server fail loudly: two members
    // shown different rosters get different salts, so they never agree.
    const alice = generateIdentity();
    const bob = generateIdentity();
    const hs = pqxdhInitiate(alice, bob.kemPublicKey, bob.dhPublicKey, randomBytes(32));
    const other = pqxdhRespond(
      bob,
      alice.dhPublicKey,
      hs.kemCipherText,
      hs.ephemeralPublicKey,
      randomBytes(32),
    );
    expect(bytesEqual(hs.sharedSecret, other)).toBe(false);
  });

  it('derives a different root when the responder identity key is substituted', () => {
    const alice = generateIdentity();
    const bob = generateIdentity();
    const mallory = generateIdentity();
    const salt = randomBytes(32);

    // The server hands Alice Mallory's key in Bob's roster slot.
    const hs = pqxdhInitiate(alice, mallory.kemPublicKey, mallory.dhPublicKey, salt);
    // Bob, holding his real keys, cannot reach the same secret.
    const bobSide = pqxdhRespond(
      bob,
      alice.dhPublicKey,
      hs.kemCipherText,
      hs.ephemeralPublicKey,
      salt,
    );
    expect(bytesEqual(hs.sharedSecret, bobSide)).toBe(false);
  });
});

describe('double ratchet', () => {
  it('carries messages in both directions', () => {
    const alice = generateIdentity();
    const bob = generateIdentity();
    const salt = randomBytes(32);
    const { initiator, responder } = establish(alice, bob, salt);

    const m1 = initiator.seal(new TextEncoder().encode('hello bob'), AD);
    const p1 = responder.open(m1, AD);
    expect(new TextDecoder().decode(p1)).toBe('hello bob');

    const m2 = responder.seal(new TextEncoder().encode('hello alice'), AD);
    const p2 = initiator.open(m2, AD);
    expect(new TextDecoder().decode(p2)).toBe('hello alice');

    const m3 = initiator.seal(new TextEncoder().encode('again'), AD);
    expect(new TextDecoder().decode(responder.open(m3, AD))).toBe('again');
  });

  it('every message gets a distinct key', () => {
    const alice = generateIdentity();
    const bob = generateIdentity();
    const { initiator, responder } = establish(alice, bob, randomBytes(32));

    const a = initiator.seal(new TextEncoder().encode('one'), AD);
    const b = initiator.seal(new TextEncoder().encode('two'), AD);
    expect(a.header.n).not.toBe(b.header.n);
    expect(new TextDecoder().decode(responder.open(a, AD))).toBe('one');
    expect(new TextDecoder().decode(responder.open(b, AD))).toBe('two');
  });

  it('cannot decrypt a message with a different associated data context', () => {
    const alice = generateIdentity();
    const bob = generateIdentity();
    const { initiator, responder } = establish(alice, bob, randomBytes(32));
    const m = initiator.seal(new TextEncoder().encode('secret'), AD);
    expect(() => responder.open(m, new TextEncoder().encode('other-ad'))).toThrow();
  });

  it('cannot replay the same message twice', () => {
    const alice = generateIdentity();
    const bob = generateIdentity();
    const { initiator, responder } = establish(alice, bob, randomBytes(32));
    const m = initiator.seal(new TextEncoder().encode('once'), AD);
    expect(new TextDecoder().decode(responder.open(m, AD))).toBe('once');
    expect(() => responder.open(m, AD)).toThrow(/stale/);
  });

  it('handles out-of-order delivery within the window', () => {
    const alice = generateIdentity();
    const bob = generateIdentity();
    const { initiator, responder } = establish(alice, bob, randomBytes(32));

    const texts = ['a', 'b', 'c', 'd'];
    const msgs = texts.map((t) => initiator.seal(new TextEncoder().encode(t), AD));

    // Deliver 3 and 1 first, then 0 and 2. Every one of these carries the chain
    // material, so the receiver can build the chain from whichever lands first.
    expect(new TextDecoder().decode(responder.open(msgs[3]!, AD))).toBe('d');
    expect(new TextDecoder().decode(responder.open(msgs[1]!, AD))).toBe('b');
    expect(new TextDecoder().decode(responder.open(msgs[0]!, AD))).toBe('a');
    expect(new TextDecoder().decode(responder.open(msgs[2]!, AD))).toBe('c');
  });

  it('refuses a gap larger than the skipped-key window', () => {
    const alice = generateIdentity();
    const bob = generateIdentity();
    const { initiator, responder } = establish(alice, bob, randomBytes(32));

    // Establish the chain first, so this is a skipped-message gap rather than a
    // missing chain establishment.
    const first = initiator.seal(new TextEncoder().encode('start'), AD);
    responder.open(first, AD);

    let last = first;
    for (let i = 1; i <= 80; i++) {
      last = initiator.seal(new TextEncoder().encode(String(i)), AD);
    }
    expect(() => responder.open(last, AD)).toThrow(/too many skipped messages/);
  });

  it('survives many turns, mixing directions', () => {
    const alice = generateIdentity();
    const bob = generateIdentity();
    const { initiator, responder } = establish(alice, bob, randomBytes(32));

    for (let turn = 0; turn < 6; turn++) {
      const msg = initiator.seal(new TextEncoder().encode(`a${turn}`), AD);
      expect(new TextDecoder().decode(responder.open(msg, AD))).toBe(`a${turn}`);
      const reply = responder.seal(new TextEncoder().encode(`b${turn}`), AD);
      expect(new TextDecoder().decode(initiator.open(reply, AD))).toBe(`b${turn}`);
    }
  });

  it('a tampered header is rejected, not silently misrouted', () => {
    const alice = generateIdentity();
    const bob = generateIdentity();
    const { initiator, responder } = establish(alice, bob, randomBytes(32));
    const m = initiator.seal(new TextEncoder().encode('payload'), AD);
    m.header.n = 7;
    expect(() => responder.open(m, AD)).toThrow();
  });

  it('uses ML-KEM on every ratchet step, so a new header carries PQ material', () => {
    const alice = generateIdentity();
    const bob = generateIdentity();
    const { initiator, responder } = establish(alice, bob, randomBytes(32));

    const first = initiator.seal(new TextEncoder().encode('x'), AD);
    // The initiator's first flight establishes its chain, so it advertises KEM material.
    expect(first.header.kemPk?.length).toBe(hybridKem.lengths.publicKey);
    expect(first.header.kemCt?.length).toBe(hybridKem.lengths.cipherText);
    responder.open(first, AD);

    // The responder's reply is a *new* ratchet key, so it too carries PQ material.
    const reply = responder.seal(new TextEncoder().encode('y'), AD);
    expect(reply.header.kemCt?.length).toBe(hybridKem.lengths.cipherText);
    initiator.open(reply, AD);

    // Within one chain, once the budget is spent, no KEM material is sent: the
    // steady-state header stays small.
    for (let i = 0; i < 8; i++) initiator.seal(new TextEncoder().encode(`w${i}`), AD);
    const steady = initiator.seal(new TextEncoder().encode('z'), AD);
    expect(steady.header.kemPk).toBeUndefined();
    expect(steady.header.kemCt).toBeUndefined();
  });
});
