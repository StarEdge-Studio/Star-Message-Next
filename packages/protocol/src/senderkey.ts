/**
 * Sender Key: one ciphertext per group message.
 *
 * Pairwise-encrypting every message to all 9 others would mean 45 pairwise
 * sessions and 10× the traffic. Instead each member owns a sending chain per
 * epoch; its seed is distributed once over the pairwise channels, and after that
 * every message is encrypted once with a key advanced along that chain.
 *
 * Forward secrecy inside an epoch comes from the chain itself: each message key
 * is derived from the chain key and the chain key is replaced immediately, so
 * recovering a message key later does not recover earlier ones.
 *
 * What this does *not* give is post-compromise security inside an epoch — a
 * sender chain has no DH step, exactly as in Signal's sender keys. That gap is
 * bounded here by rotating every sender chain on any roster change, plus a
 * periodic rotation cap, rather than being left open for the room's lifetime.
 */
import { aeadOpen, aeadSeal, concat, kdf, randomBytes, toHex, wipe } from '@smn/crypto';

/** Rotate a sending chain after this many messages, even with a stable roster. */
export const SENDER_KEY_ROTATE_AFTER = 100;

export interface SenderKeyMessage {
  /** Chain iteration this ciphertext belongs to. */
  n: number;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
}

interface SenderChain {
  seed: Uint8Array;
  n: number;
  messageKeys: Uint8Array;
}

/**
 * A member's own sending chain for one epoch. Seeds are random: they are not
 * derived from anything, because they are delivered by pairwise encryption and
 * nothing else needs to reproduce them.
 */
export class SenderChainState {
  private seed: Uint8Array;
  private n = 0;
  private mk: Uint8Array;
  /** Set when the chain has reached its rotation cap; the caller must redistribute. */
  private exhausted = false;

  constructor(seed?: Uint8Array) {
    this.seed = seed ? seed.slice() : randomBytes(32);
    this.mk = kdf(this.seed, new Uint8Array(0), 'senderKeyChain', 32);
  }

  /** The seed to hand to peers over the pairwise channel. */
  distributionSeed(): Uint8Array {
    return this.seed.slice();
  }

  get index(): number {
    return this.n;
  }

  get needsRotation(): boolean {
    return this.exhausted;
  }

  seal(plaintext: Uint8Array, ad: Uint8Array): SenderKeyMessage {
    if (this.exhausted) throw new Error('sender chain: exhausted, rotate before sending');
    const nonce = randomBytes(24);
    const ciphertext = aeadSeal(this.mk, nonce, plaintext, concat(ad, u32(this.n)));
    const msg: SenderKeyMessage = { n: this.n, nonce, ciphertext };

    const next = kdf(this.mk, new Uint8Array(0), 'senderKeyMsg', 32);
    wipe(this.mk);
    this.mk = next;
    this.n += 1;
    if (this.n >= SENDER_KEY_ROTATE_AFTER) this.exhausted = true;
    return msg;
  }
}

/**
 * A peer's sending chain as seen by everyone else. Out-of-order delivery is
 * normal (a relay can reorder), so keys for skipped indices are retained up to
 * the same window the pairwise ratchet uses.
 */
export class ReceivingChain {
  private seed: Uint8Array;
  private nextIndex = 0;
  private current: Uint8Array;
  private cached: Array<{ n: number; mk: Uint8Array }> = [];

  constructor(seed: Uint8Array) {
    this.seed = seed.slice();
    this.current = kdf(this.seed, new Uint8Array(0), 'senderKeyChain', 32);
  }

  open(msg: SenderKeyMessage, ad: Uint8Array): Uint8Array {
    const fullAd = concat(ad, u32(msg.n));

    const hit = this.cached.findIndex((c) => c.n === msg.n);
    if (hit >= 0) {
      const entry = this.cached.splice(hit, 1)[0] as { n: number; mk: Uint8Array };
      try {
        return aeadOpen(entry.mk, msg.nonce, msg.ciphertext, fullAd);
      } finally {
        wipe(entry.mk);
      }
    }

    if (msg.n < this.nextIndex) {
      throw new Error(`sender chain: stale index ${msg.n} (have ${this.nextIndex})`);
    }
    if (msg.n - this.nextIndex > 64) {
      throw new Error(`sender chain: gap of ${msg.n - this.nextIndex} exceeds window`);
    }

    while (this.nextIndex < msg.n) {
      const skipped = kdf(this.current, new Uint8Array(0), 'senderKeyMsg', 32);
      this.cached.push({ n: this.nextIndex, mk: skipped });
      this.current = kdf(this.current, new Uint8Array(0), 'senderKeyChain', 32);
      this.nextIndex += 1;
    }

    const plaintext = aeadOpen(this.current, msg.nonce, msg.ciphertext, fullAd);
    this.current = kdf(this.current, new Uint8Array(0), 'senderKeyChain', 32);
    this.nextIndex += 1;
    return plaintext;
  }
}

function u32(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, false);
  return b;
}

/** Sender id → receiving chain, scoped to one epoch. */
export class SenderKeyBook {
  private chains = new Map<string, ReceivingChain>();

  install(senderId: string, seed: Uint8Array): void {
    this.chains.set(senderId, new ReceivingChain(seed));
  }

  has(senderId: string): boolean {
    return this.chains.has(senderId);
  }

  get pending(): string[] {
    return [...this.chains.keys()];
  }

  open(senderId: string, msg: SenderKeyMessage, ad: Uint8Array): Uint8Array {
    const chain = this.chains.get(senderId);
    if (!chain) throw new Error(`sender chain: no chain for ${senderId}`);
    return chain.open(msg, ad);
  }
}

/** Fingerprint of a sender seed, for logs that must not leak the seed. */
export function seedId(seed: Uint8Array): string {
  return toHex(kdf(seed, new Uint8Array(0), 'senderKeyDist', 8));
}
