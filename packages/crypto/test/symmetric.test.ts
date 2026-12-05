import { describe, expect, it } from 'vitest';
import { aeadOpen, aeadSeal, bytesEqual, kdf, randomBytes, utf8 } from '@smn/crypto';

describe('symmetric layer', () => {
  it('round-trips AEAD with associated data', () => {
    const key = randomBytes(32);
    const nonce = randomBytes(24);
    const ad = utf8('room-1');
    const ct = aeadSeal(key, nonce, utf8('hello'), ad);
    expect(new TextDecoder().decode(aeadOpen(key, nonce, ct, ad))).toBe('hello');
  });

  it('rejects a modified ciphertext', () => {
    const key = randomBytes(32);
    const nonce = randomBytes(24);
    const ct = aeadSeal(key, nonce, utf8('hello'), utf8('ad'));
    const evil = ct.slice();
    evil[0] = (evil[0] as number) ^ 0xff;
    expect(() => aeadOpen(key, nonce, evil, utf8('ad'))).toThrow();
  });

  it('rejects mismatched associated data', () => {
    const key = randomBytes(32);
    const nonce = randomBytes(24);
    const ct = aeadSeal(key, nonce, utf8('hello'), utf8('ad-1'));
    expect(() => aeadOpen(key, nonce, ct, utf8('ad-2'))).toThrow();
  });

  it('separates labels: the same input under two labels differs', () => {
    const ikm = randomBytes(32);
    const a = kdf(ikm, new Uint8Array(0), 'ratchetRoot', 32);
    const b = kdf(ikm, new Uint8Array(0), 'ratchetChain', 32);
    expect(bytesEqual(a, b)).toBe(false);
  });

  it('rejects a wrong-size nonce rather than truncating', () => {
    expect(() => aeadSeal(randomBytes(32), randomBytes(12), utf8('x'), new Uint8Array(0))).toThrow(
      /aead nonce: expected 24 bytes/,
    );
  });
});
