/**
 * Fixed, prefix-free domain-separation labels.
 *
 * Every label is exactly 8 ASCII bytes. A fixed width makes the set trivially
 * prefix-free, which is the property draft-irtf-cfrg-hybrid-kems section 6.5.1
 * asks for when several KDF invocations share one primitive.
 *
 * Never reuse a label for a different purpose, and never shorten one.
 */
export const LABEL = {
  /** Hybrid KEM combiner label (the `Label` argument of the UG framework). */
  hybridKem: 'SMNUG768',
  /** PQXDH-style initial agreement. */
  pqxdh: 'SMNX3DH1',
  /** Double-ratchet root key advance. */
  ratchetRoot: 'SMNRATCH',
  /** Double-ratchet chain key advance. */
  ratchetChain: 'SMNCHAIN',
  /** Double-ratchet message key expansion. */
  ratchetMsg: 'SMNMSGKY',
  /** Sender-key seed distribution. */
  senderKeyDist: 'SMNSKEYD',
  /** Sender-key message key expansion. */
  senderKeyMsg: 'SMNSKMSG',
  /** One-time sending chain seed for a new epoch. */
  senderKeyChain: 'SMNSKCHN',
  /** Roster hash (binds membership into every secret). */
  roster: 'SMNROSTR',
  /** Identity fingerprint. */
  identity: 'SMNIDENT',
  /** Safety code derivation. */
  safety: 'SMNSAFTY',
  /** AEAD associated-data prefix. */
  aead: 'SMNAEAD1',
} as const;

export type LabelKey = keyof typeof LABEL;

export function labelBytes(key: LabelKey): Uint8Array {
  const s = LABEL[key];
  const out = new Uint8Array(8);
  for (let i = 0; i < 8; i++) out[i] = s.charCodeAt(i);
  return out;
}
