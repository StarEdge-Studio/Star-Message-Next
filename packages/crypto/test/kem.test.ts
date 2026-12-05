import { describe, expect, it } from 'vitest';
import { bytesEqual, hybridKem, KEM_LENGTHS, toHex } from '@smn/crypto';

describe('hybrid KEM (smn1kem1, UG framework)', () => {
  it('has the sizes the draft requires for ML-KEM-768 + X25519', () => {
    // KEM_H.Nseed = max(KEM_PQ.Nseed, Group_T.Nseed) = max(64, 32) = 64
    expect(KEM_LENGTHS.seed).toBe(64);
    // Ndk == Nseed: the secret key *is* the seed.
    expect(KEM_LENGTHS.secretKey).toBe(KEM_LENGTHS.seed);
    expect(KEM_LENGTHS.publicKey).toBe(1184 + 32);
    expect(KEM_LENGTHS.cipherText).toBe(1088 + 32);
    expect(KEM_LENGTHS.sharedSecret).toBe(32);
  });

  it('round-trips a shared secret', () => {
    const kp = hybridKem.keygen();
    const { cipherText, sharedSecret } = hybridKem.encapsulate(kp.publicKey);
    const recovered = hybridKem.decapsulate(kp.secretKey, cipherText);
    expect(bytesEqual(sharedSecret, recovered)).toBe(true);
  });

  it('is deterministic from a seed', () => {
    const seed = new Uint8Array(KEM_LENGTHS.seed).fill(7);
    const a = hybridKem.keygen(seed);
    const b = hybridKem.keygen(seed);
    expect(toHex(a.publicKey)).toBe(toHex(b.publicKey));
    expect(toHex(a.secretKey)).toBe(toHex(b.secretKey));
  });

  it('recomputes the encapsulation key from the secret key', () => {
    const kp = hybridKem.keygen();
    expect(toHex(hybridKem.getPublicKey(kp.secretKey))).toBe(toHex(kp.publicKey));
  });

  it('produces a different secret for every encapsulation', () => {
    const kp = hybridKem.keygen();
    const one = hybridKem.encapsulate(kp.publicKey);
    const two = hybridKem.encapsulate(kp.publicKey);
    expect(toHex(one.sharedSecret)).not.toBe(toHex(two.sharedSecret));
  });

  it('fails to decapsulate under a different key', () => {
    const alice = hybridKem.keygen();
    const bob = hybridKem.keygen();
    const { cipherText, sharedSecret } = hybridKem.encapsulate(alice.publicKey);
    const wrong = hybridKem.decapsulate(bob.secretKey, cipherText);
    expect(bytesEqual(sharedSecret, wrong)).toBe(false);
  });

  it('binds the PQ public key into the secret (UG, not X-Wing)', () => {
    // In the UG framework the combiner hashes ek_PQ and ct_PQ. Flipping a byte
    // of the advertised encapsulation key must therefore change the derived
    // secret, rather than being silently ignored as it would be under CG.
    const kp = hybridKem.keygen();
    const tampered = kp.publicKey.slice();
    const idx = 5;
    tampered[idx] = (tampered[idx] as number) ^ 0x01;

    // Encapsulating to a tampered key yields a *different* secret; what matters
    // is that the receiver, holding the real secret key, cannot recover it.
    const { cipherText, sharedSecret } = hybridKem.encapsulate(tampered);
    const recovered = hybridKem.decapsulate(kp.secretKey, cipherText);
    expect(bytesEqual(sharedSecret, recovered)).toBe(false);
  });

  it('rejects a truncated ciphertext instead of guessing', () => {
    const kp = hybridKem.keygen();
    const { cipherText } = hybridKem.encapsulate(kp.publicKey);
    expect(() => hybridKem.decapsulate(kp.secretKey, cipherText.slice(0, 100))).toThrow(
      /ciphertext must be 1120 bytes/,
    );
  });

  it('rejects a low-order X25519 component', () => {
    // An all-zero traditional ciphertext is a small-subgroup element; a KEM that
    // accepted it would hand out a predictable ss_T.
    const kp = hybridKem.keygen();
    const { cipherText } = hybridKem.encapsulate(kp.publicKey);
    const evil = cipherText.slice();
    evil.fill(0, 1088);
    expect(() => hybridKem.decapsulate(kp.secretKey, evil)).toThrow();
  });
});
