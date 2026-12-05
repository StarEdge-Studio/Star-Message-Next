/**
 * `smn1kem1`: hybrid PQ/T KEM, UG framework of draft-irtf-cfrg-hybrid-kems-06.
 *
 *   PQ component        ML-KEM-768          (FIPS 203)
 *   Traditional comp.   X25519              (nominal group)
 *   Framework           UG                  (universal combiner, no C2PRI assumption)
 *   Combiner            HKDF-SHA256 over ss_PQ || ss_T || ct_PQ || ct_T || ek_PQ || ek_T || label
 *   PRG                 SHAKE256(seed, 96)
 *   Label               8-byte ASCII "SMNUG768"
 *
 * Why UG and not CG (X-Wing): CG deliberately omits the PQ ciphertext and public
 * key from the combiner, so its binding rests on ML-KEM satisfying C2PRI. ML-KEM
 * is known not to satisfy MAL-BIND-K-CT / MAL-BIND-K-PK (eprint 2024/523), and
 * CG's own analysis (6.4.2.5) merely inherits whatever binding the PQ KEM has.
 * UG hashes everything, so LEAK-BIND-K-CT and LEAK-BIND-K-PK reduce to KDF
 * collision resistance. The cost is hashing 2336 extra bytes once per handshake,
 * which is nothing at our scale.
 *
 * Sizes (KEM_H.Nek = 1184 + 32, Nct = 1088 + 32, Nseed = max(64, 32), Nss = 32).
 */
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { shake256 } from '@noble/hashes/sha3.js';

import { bytesEqual, concat } from './bytes.js';
import { labelBytes } from './labels.js';

const PQ = ml_kem768;

/** ML-KEM-768 public key bytes. */
const N_PQ_EK = 1184;
/** ML-KEM-768 ciphertext bytes. */
const N_PQ_CT = 1088;
/** ML-KEM-768 seed bytes. */
const N_PQ_SEED = 64;
/** ML-KEM-768 shared secret bytes. */
const N_PQ_SS = 32;

/** X25519 group element / scalar bytes. */
const N_T = 32;

const PRG_OUT = N_PQ_SEED + N_T; // 96

export const KEM_ID = 'smn1kem1' as const;

export const KEM_LENGTHS = {
  /** Nseed == Ndk: the secret key is the seed, per the draft's requirement. */
  seed: N_PQ_SEED,
  secretKey: N_PQ_SEED,
  publicKey: N_PQ_EK + N_T, // 1216
  cipherText: N_PQ_CT + N_T, // 1120
  sharedSecret: N_PQ_SS, // 32
} as const;

export interface HybridKeyPair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

export interface HybridEncapsulation {
  cipherText: Uint8Array;
  sharedSecret: Uint8Array;
}

export interface HybridKem {
  readonly id: typeof KEM_ID;
  readonly lengths: typeof KEM_LENGTHS;
  /** Deterministic when a seed is supplied; random otherwise. */
  keygen(seed?: Uint8Array): HybridKeyPair;
  encapsulate(publicKey: Uint8Array, randomness?: Uint8Array): HybridEncapsulation;
  decapsulate(secretKey: Uint8Array, cipherText: Uint8Array): Uint8Array;
  /** Recompute the encapsulation key from a secret key (no secret leak). */
  getPublicKey(secretKey: Uint8Array): Uint8Array;
}

/**
 * Section 5.1.1 `expandDecapsKeyG`.
 *
 * The per-component secrets come out of one seed, which is what keeps the
 * secret key a single fixed-size value and makes the pairwise key pairs
 * unexportable as independent keys (no cross-protocol reuse).
 */
function expandDecapsKeyG(seed: Uint8Array): {
  ekPQ: Uint8Array;
  ekT: Uint8Array;
  dkPQ: Uint8Array;
  dkT: Uint8Array;
} {
  if (seed.length !== KEM_LENGTHS.seed) {
    throw new RangeError(`hybrid kem: seed must be ${KEM_LENGTHS.seed} bytes`);
  }
  const full = shake256(seed, { dkLen: PRG_OUT });
  const seedPQ = full.slice(0, N_PQ_SEED);
  const seedT = full.slice(N_PQ_SEED, PRG_OUT);

  const pq = PQ.keygen(seedPQ);
  // X25519 clamps the scalar internally, so seedT is used as-is.
  const ekT = x25519.getPublicKey(seedT);

  return { ekPQ: pq.publicKey, ekT, dkPQ: pq.secretKey, dkT: seedT };
}

/**
 * Section 5.1.3 `UniversalCombiner`.
 *
 * IKM carries the label last, exactly as the draft's `concat(...)` shows; every
 * preceding field is fixed-length, so the concatenation is injective. HKDF's
 * own parameters are spelled out here because the draft requires that.
 */
function universalCombiner(
  ssPQ: Uint8Array,
  ssT: Uint8Array,
  ctPQ: Uint8Array,
  ctT: Uint8Array,
  ekPQ: Uint8Array,
  ekT: Uint8Array,
): Uint8Array {
  const label = labelBytes('hybridKem');
  const ikm = concat(ssPQ, ssT, ctPQ, ctT, ekPQ, ekT, label);
  return hkdf(sha256, ikm, new Uint8Array(0), label, KEM_LENGTHS.sharedSecret);
}

function splitEk(ek: Uint8Array): { ekPQ: Uint8Array; ekT: Uint8Array } {
  if (ek.length !== KEM_LENGTHS.publicKey) {
    throw new RangeError(`hybrid kem: public key must be ${KEM_LENGTHS.publicKey} bytes`);
  }
  return { ekPQ: ek.subarray(0, N_PQ_EK), ekT: ek.subarray(N_PQ_EK) };
}

function splitCt(ct: Uint8Array): { ctPQ: Uint8Array; ctT: Uint8Array } {
  if (ct.length !== KEM_LENGTHS.cipherText) {
    throw new RangeError(`hybrid kem: ciphertext must be ${KEM_LENGTHS.cipherText} bytes`);
  }
  return { ctPQ: ct.subarray(0, N_PQ_CT), ctT: ct.subarray(N_PQ_CT) };
}

export const hybridKem: HybridKem = {
  id: KEM_ID,
  lengths: KEM_LENGTHS,

  keygen(seed?: Uint8Array): HybridKeyPair {
    const s =
      seed ??
      (() => {
        const fresh = new Uint8Array(KEM_LENGTHS.seed);
        crypto.getRandomValues(fresh);
        return fresh;
      })();
    const { ekPQ, ekT } = expandDecapsKeyG(s);
    return { publicKey: concat(ekPQ, ekT), secretKey: s.slice() };
  },

  getPublicKey(secretKey: Uint8Array): Uint8Array {
    const { ekPQ, ekT } = expandDecapsKeyG(secretKey);
    return concat(ekPQ, ekT);
  },

  /** Section 5.1.1 `prepareEncapsG`. */
  encapsulate(publicKey: Uint8Array, randomness?: Uint8Array): HybridEncapsulation {
    const { ekPQ, ekT } = splitEk(publicKey);

    const pq = PQ.encapsulate(ekPQ, randomness ? randomness.slice(0, 32) : undefined);

    const skE = new Uint8Array(N_T);
    if (randomness && randomness.length >= 32 + N_T) {
      skE.set(randomness.subarray(32, 32 + N_T));
    } else {
      crypto.getRandomValues(skE);
    }

    const ctT = x25519.getPublicKey(skE);
    // Rejects low-order peer elements; a subgroup attack would otherwise yield a
    // predictable ss_T.
    const ssT = x25519.getSharedSecret(skE, ekT);

    const ssH = universalCombiner(pq.sharedSecret, ssT, pq.cipherText, ctT, ekPQ, ekT);

    // The ephemeral scalar is single-use; drop it from the heap.
    skE.fill(0);

    return { cipherText: concat(pq.cipherText, ctT), sharedSecret: ssH };
  },

  /** Section 5.1.1 `prepareDecapsG`. */
  decapsulate(secretKey: Uint8Array, cipherText: Uint8Array): Uint8Array {
    const { ctPQ, ctT } = splitCt(cipherText);
    const { ekPQ, ekT, dkPQ, dkT } = expandDecapsKeyG(secretKey);

    const ssPQ = PQ.decapsulate(ctPQ, dkPQ);
    const ssT = x25519.getSharedSecret(dkT, ctT);

    return universalCombiner(ssPQ, ssT, ctPQ, ctT, ekPQ, ekT);
  },
};

/**
 * Constant-time check that two encapsulation keys match. Used where a party has
 * to prove it derived the same hybrid key pair (e.g. roster attestation).
 */
export function publicKeysEqual(a: Uint8Array, b: Uint8Array): boolean {
  return bytesEqual(a, b);
}
