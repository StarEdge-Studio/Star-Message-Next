/**
 * X25519 Diffie-Hellman, wrapped so the protocol never imports `@noble/curves`
 * directly and so the low-order-point rejection is a guarantee rather than a
 * library detail we hope stays.
 */
import { x25519 } from '@noble/curves/ed25519.js';

import { wipe } from './bytes.js';

export interface DhKeyPair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

export const DH_LENGTHS = { publicKey: 32, secretKey: 32 } as const;

export function dhKeygen(seed?: Uint8Array): DhKeyPair {
  if (seed) {
    if (seed.length !== DH_LENGTHS.secretKey) {
      throw new RangeError('dh key: seed must be 32 bytes');
    }
    // noble clamps internally; the buffer is copied so the caller keeps ownership.
    const sk = seed.slice();
    return { publicKey: x25519.getPublicKey(sk), secretKey: sk };
  }
  const sk = new Uint8Array(DH_LENGTHS.secretKey);
  crypto.getRandomValues(sk);
  return { publicKey: x25519.getPublicKey(sk), secretKey: sk };
}

export function dhPublicKey(secretKey: Uint8Array): Uint8Array {
  return x25519.getPublicKey(secretKey);
}

/**
 * `getSharedSecret` throws on a low-order public key (all-zero result), which is
 * what we want: a peer that sends a small-subgroup element would otherwise pin
 * the shared secret to a known value.
 */
export function dhShared(secretKey: Uint8Array, publicKey: Uint8Array): Uint8Array {
  try {
    return x25519.getSharedSecret(secretKey, publicKey);
  } catch (err) {
    throw new Error(
      `dh: rejected peer public key (${err instanceof Error ? err.message : String(err)})`,
    );
  }
}

export function dhWipe(kp: DhKeyPair): void {
  wipe(kp.secretKey);
}
