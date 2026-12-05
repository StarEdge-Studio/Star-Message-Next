/**
 * PQXDH-style pairwise agreement.
 *
 * Replaces Signal's X3DH with a hybrid one, because an X3DH that is only
 * X25519 does not help: an adversary recording traffic today can recover that
 * DH later with a quantum computer and then walk the whole ratchet. The
 * post-quantum secret has to enter at the same point the classical one does.
 *
 * The agreement mixes four independent secrets:
 *
 *   ss_kem   hybrid KEM encapsulated to the responder's identity key
 *            (already carries one ML-KEM-768 secret and one X25519 DH)
 *   dh_ee    ephemeral X25519  × responder identity X25519   (forward secrecy)
 *   dh_ss    initiator identity × responder identity          (authentication)
 *   rosterHash as the HKDF salt
 *
 * The salt is the load-bearing part. It binds the derived key to *the whole
 * member list*, so if a malicious server gives two members different rosters,
 * their secrets differ and the handshake fails loudly instead of silently
 * pairing the wrong people.
 */
import {
  LABEL,
  concat,
  dhPublicKey,
  dhShared,
  hybridKem,
  kdf,
  lp,
  randomBytes,
  wipe,
} from '@smn/crypto';

export interface IdentitySecrets {
  /** Hybrid KEM secret key (32-byte seed). */
  kemSecretKey: Uint8Array;
  /** Hybrid KEM encapsulation key (1216 bytes). */
  kemPublicKey: Uint8Array;
  /** X25519 identity secret. */
  dhSecretKey: Uint8Array;
  /** X25519 identity public. */
  dhPublicKey: Uint8Array;
}

export function generateIdentity(): IdentitySecrets {
  const kem = hybridKem.keygen();
  const dhSk = randomBytes(32);
  return {
    kemSecretKey: kem.secretKey,
    kemPublicKey: kem.publicKey,
    dhSecretKey: dhSk,
    dhPublicKey: dhPublicKey(dhSk),
  };
}

export interface InitiatorHandshake {
  /** Base64url KEM ciphertext, 1120 bytes. */
  kemCipherText: Uint8Array;
  /** Ephemeral X25519 public key. */
  ephemeralPublicKey: Uint8Array;
  /** The pairwise root secret. Destroy after the ratchet consumes it. */
  sharedSecret: Uint8Array;
}

/**
 * Initiator side. `responderKemPk` / `responderDhPk` come from the roster, which
 * is exactly the material a malicious server could lie about — hence the
 * safety code, which is the out-of-band check on it.
 */
export function pqxdhInitiate(
  self: IdentitySecrets,
  responderKemPk: Uint8Array,
  responderDhPk: Uint8Array,
  rosterSalt: Uint8Array,
): InitiatorHandshake {
  const { cipherText, sharedSecret: ssKem } = hybridKem.encapsulate(responderKemPk);

  const ephSk = randomBytes(32);
  const ephPk = dhPublicKey(ephSk);

  const dhEe = dhShared(ephSk, responderDhPk);
  const dhSs = dhShared(self.dhSecretKey, responderDhPk);

  const ikm = concat(lp(ssKem), lp(dhEe), lp(dhSs));
  const sharedSecret = kdf(ikm, rosterSalt, 'pqxdh', 32);

  wipe(ephSk, ssKem, dhEe, dhSs);

  return {
    kemCipherText: cipherText,
    ephemeralPublicKey: ephPk,
    sharedSecret,
  };
}

/**
 * Responder side: recomputes the same secret from the ciphertext plus its own
 * identity keys. If either roster differed, `rosterSalt` differs and the result
 * is a different key — the handshake then fails when the first AEAD tag does not
 * verify, which is the loud failure we want.
 */
export function pqxdhRespond(
  self: IdentitySecrets,
  initiatorDhPk: Uint8Array,
  kemCipherText: Uint8Array,
  ephemeralPublicKey: Uint8Array,
  rosterSalt: Uint8Array,
): Uint8Array {
  const ssKem = hybridKem.decapsulate(self.kemSecretKey, kemCipherText);
  const dhEe = dhShared(self.dhSecretKey, ephemeralPublicKey);
  const dhSs = dhShared(self.dhSecretKey, initiatorDhPk);

  const ikm = concat(lp(ssKem), lp(dhEe), lp(dhSs));
  const sharedSecret = kdf(ikm, rosterSalt, 'pqxdh', 32);

  wipe(ssKem, dhEe, dhSs);
  return sharedSecret;
}
