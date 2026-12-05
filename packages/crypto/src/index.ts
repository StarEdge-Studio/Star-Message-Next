/**
 * Public surface of the crypto layer.
 *
 * The `CryptoBackend` interface exists so the implementation can be swapped
 * later (e.g. to `crypto.subtle` once ML-KEM is widely shipped) without touching
 * the protocol. Note that the browser's native `MLKEM768-X25519` is X-Wing, a
 * *different* hybrid construction, so switching backends also means bumping
 * `kemId` and the wire version — it is not a drop-in.
 */
export { hybridKem, KEM_ID, KEM_LENGTHS, publicKeysEqual } from './kem.js';
export type { HybridKem, HybridKeyPair, HybridEncapsulation } from './kem.js';

export { dhKeygen, dhPublicKey, dhShared, DH_LENGTHS } from './dh.js';
export type { DhKeyPair } from './dh.js';

export {
  kdf,
  hkdfExtract,
  hmacSha256,
  sha256Bytes,
  aeadSeal,
  aeadOpen,
  randomBytes,
  requireLength,
  AEAD_NONCE_BYTES,
  AEAD_TAG_BYTES,
  KEY_BYTES,
} from './symmetric.js';

export { LABEL, labelBytes } from './labels.js';
export type { LabelKey } from './labels.js';

export {
  utf8,
  concat,
  lp,
  bytesEqual,
  u32be,
  u64be,
  toHex,
  fromHex,
  wipe,
  asciiBytes,
} from './bytes.js';

import { hybridKem } from './kem.js';
import {
  aeadOpen,
  aeadSeal,
  kdf,
  randomBytes,
  sha256Bytes,
  hmacSha256,
  hkdfExtract,
} from './symmetric.js';

export interface CryptoBackend {
  readonly kemId: string;
  kem: typeof hybridKem;
  kdf: typeof kdf;
  hkdfExtract: typeof hkdfExtract;
  hmacSha256: typeof hmacSha256;
  sha256: typeof sha256Bytes;
  aeadSeal: typeof aeadSeal;
  aeadOpen: typeof aeadOpen;
  randomBytes: typeof randomBytes;
}

/** The only backend shipped today: pure-TS, synchronous, no `crypto.subtle`. */
export const nobleBackend: CryptoBackend = {
  kemId: hybridKem.id,
  kem: hybridKem,
  kdf,
  hkdfExtract,
  hmacSha256,
  sha256: sha256Bytes,
  aeadSeal,
  aeadOpen,
  randomBytes,
};
