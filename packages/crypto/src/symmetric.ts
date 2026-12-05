/**
 * Symmetric primitives behind a single interface.
 *
 * Everything the protocol needs is synchronous, so the ratchet stays a plain
 * function and nothing in the hot path is `await`ed. That is the main reason we
 * do not route through `crypto.subtle`: its only real advantage here — keeping
 * private keys outside the JS heap — buys nothing for identities that live for
 * one room and die with the tab, while it would make the whole ratchet async and
 * leave Safari without ChaCha20-Poly1305.
 *
 * XChaCha20-Poly1305 is chosen over AES-GCM because its 24-byte nonce can be
 * generated randomly per message with no reuse anxiety, whereas a 12-byte random
 * nonce has a real collision bound at our message counts.
 */
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hmac } from '@noble/hashes/hmac.js';

import { concat } from './bytes.js';
import { labelBytes, type LabelKey } from './labels.js';

export const AEAD_NONCE_BYTES = 24;
export const AEAD_TAG_BYTES = 16;
export const KEY_BYTES = 32;

/** HKDF-SHA256 with an explicit label => a fixed, prefix-free `info`. */
export function kdf(
  ikm: Uint8Array,
  salt: Uint8Array,
  label: LabelKey,
  length: number = KEY_BYTES,
): Uint8Array {
  return hkdf(sha256, ikm, salt, labelBytes(label), length);
}

export function hkdfExtract(salt: Uint8Array, ikm: Uint8Array): Uint8Array {
  return hmac(sha256, salt, ikm);
}

export function hmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array {
  return hmac(sha256, key, data);
}

export function sha256Bytes(data: Uint8Array): Uint8Array {
  return sha256(data);
}

/**
 * Authenticated encryption. The associated data is prefixed with the AEAD label
 * so a ciphertext produced for one context cannot be replayed into another even
 * when the caller's own ad is empty.
 */
export function aeadSeal(
  key: Uint8Array,
  nonce: Uint8Array,
  plaintext: Uint8Array,
  ad: Uint8Array,
): Uint8Array {
  requireLength(key, KEY_BYTES, 'aead key');
  requireLength(nonce, AEAD_NONCE_BYTES, 'aead nonce');
  const fullAd = concat(labelBytes('aead'), ad);
  return xchacha20poly1305(key, nonce, fullAd).encrypt(plaintext);
}

export function aeadOpen(
  key: Uint8Array,
  nonce: Uint8Array,
  ciphertext: Uint8Array,
  ad: Uint8Array,
): Uint8Array {
  requireLength(key, KEY_BYTES, 'aead key');
  requireLength(nonce, AEAD_NONCE_BYTES, 'aead nonce');
  const fullAd = concat(labelBytes('aead'), ad);
  return xchacha20poly1305(key, nonce, fullAd).decrypt(ciphertext);
}

export function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

export function requireLength(b: Uint8Array, expected: number, what: string): void {
  if (b.length !== expected) {
    throw new RangeError(`${what}: expected ${expected} bytes, got ${b.length}`);
  }
}
