/**
 * Double ratchet, with a post-quantum step on every DH rotation.
 *
 * The classical double ratchet alone is not enough for our threat model. An
 * adversary who records the session today and decrypts it after building a
 * quantum computer walks the whole chain: each ratchet step is one X25519
 * agreement, and every one of them falls. Adding ML-KEM only to the *initial*
 * handshake (PQXDH) would protect that handshake and nothing after it.
 *
 * So each ratchet step mixes two secrets:
 *
 *   dh_out    X25519(new own ratchet key, peer ratchet key)
 *   ss_kem    ML-KEM-768 secret from a fresh encapsulation to the peer's
 *             ratchet KEM key
 *
 * and the header carries the encapsulation so the peer can decapsulate. This is
 * the same shape as Signal's SPQR work: a future quantum adversary cannot replay
 * the DH chain because every step also needs an ML-KEM decapsulation.
 *
 * Cost: a "new ratchet key" header carries a 1216-byte public key plus a
 * 1120-byte ciphertext, once per turn. The pairwise channel only carries
 * sender-key distribution and control traffic, so this is a few kilobytes per
 * epoch rather than per message. A message from an already established chain
 * advances only the chain key, exactly like Signal.
 */
import {
  aeadOpen,
  aeadSeal,
  concat,
  dhKeygen,
  dhShared,
  hybridKem,
  kdf,
  lp,
  randomBytes,
  toHex,
  wipe,
} from '@smn/crypto';

/** Out-of-order tolerance. Signal uses 1000; our channel is short and ordered. */
export const MAX_SKIP = 64;

export interface RatchetHeader {
  /** Sender's current ratchet DH public key. */
  dh: Uint8Array;
  /** Sender's ratchet KEM public key; sent only alongside a new `dh`. */
  kemPk?: Uint8Array;
  /** KEM ciphertext to the receiver's current ratchet KEM key; sent with `kemPk`. */
  kemCt?: Uint8Array;
  /** Number of messages in the sender's previous sending chain. */
  pn: number;
  /** Index of this message in the current sending chain. */
  n: number;
}

export interface RatchetMessage {
  header: RatchetHeader;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
}

interface SkippedKey {
  dhHex: string;
  n: number;
  messageKey: Uint8Array;
}

function u32(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, false);
  return b;
}

/**
 * Everything the header says, as associated data. The header must be
 * authenticated: an attacker able to flip `n` or swap the ratchet key would
 * otherwise steer the receiver into the wrong chain.
 */
function headerAd(header: RatchetHeader): Uint8Array {
  return concat(
    header.dh,
    header.kemPk ?? new Uint8Array(0),
    header.kemCt ?? new Uint8Array(0),
    u32(header.pn),
    u32(header.n),
  );
}

function rootStep(
  rk: Uint8Array,
  dhOut: Uint8Array,
  ssKem: Uint8Array,
): { rk: Uint8Array; ck: Uint8Array } {
  const out = kdf(concat(lp(dhOut), lp(ssKem)), rk, 'ratchetRoot', 64);
  return { rk: out.slice(0, 32), ck: out.slice(32, 64) };
}

function chainStep(ck: Uint8Array): { next: Uint8Array; messageKey: Uint8Array } {
  const messageKey = kdf(ck, new Uint8Array(0), 'ratchetMsg', 32);
  const next = kdf(ck, new Uint8Array(0), 'ratchetChain', 32);
  return { next, messageKey };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= (a[i] as number) ^ (b[i] as number);
  return d === 0;
}

interface KeyPair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

export class DoubleRatchet {
  private rk: Uint8Array;
  private dhSelf: KeyPair;
  private dhPeerPub: Uint8Array | null = null;

  private kemSelf: KeyPair;
  private kemPeerPub: Uint8Array | null = null;

  /** KEM ciphertext to attach to sealed messages (re-sent until the peer replies). */
  private pendingKemCt: Uint8Array | null = null;
  /**
   * How many messages of the current sending chain still carry the KEM
   * material.
   *
   * It has to survive reordering: the receiver needs the material from whichever
   * message of the chain arrives first, not necessarily the first one sent. So
   * every message of a fresh chain repeats it, up to a small bound. The pairwise
   * channel only carries sender-key distribution and a handshake confirmation —
   * a few messages per epoch — so a budget of 8 covers the practical reorder
   * window and then steady-state messages carry a plain header again.
   */
  private kemRepeatBudget = 0;

  /** Messages of one chain that repeat the KEM material. */
  private static readonly KEM_REPEAT = 8;

  private ckSend: Uint8Array | null = null;
  private ckRecv: Uint8Array | null = null;

  private nSend = 0;
  private nRecv = 0;
  private pn = 0;

  private skipped: SkippedKey[] = [];

  private constructor(rk: Uint8Array, dh: KeyPair, kem: KeyPair) {
    this.rk = rk;
    this.dhSelf = dh;
    this.kemSelf = kem;
  }

  /**
   * Initiator side. `peerDh` / `peerKem` are the responder's advertised ratchet
   * keys, so the initiator derives a sending chain up front and can send without
   * waiting for a round trip.
   */
  static initInitiator(sharedSecret: Uint8Array, peerDh: Uint8Array, peerKem: Uint8Array): DoubleRatchet {
    const dh = dhKeygen();
    const kem = hybridKem.keygen();
    const self = new DoubleRatchet(sharedSecret.slice(), dh, kem);
    self.dhPeerPub = peerDh;
    self.kemPeerPub = peerKem;

    const { cipherText, sharedSecret: ssKem } = hybridKem.encapsulate(peerKem);
    const step = rootStep(self.rk, dhShared(dh.secretKey, peerDh), ssKem);
    wipe(self.rk, ssKem);
    self.rk = step.rk;
    self.ckSend = step.ck;
    self.pendingKemCt = cipherText;
    self.kemRepeatBudget = DoubleRatchet.KEM_REPEAT;
    return self;
  }

  /** Responder side: keeps its ratchet pairs private until the peer's header arrives. */
  static initResponder(sharedSecret: Uint8Array): DoubleRatchet {
    return new DoubleRatchet(sharedSecret.slice(), dhKeygen(), hybridKem.keygen());
  }

  /** Public ratchet material the peer needs in order to start a sending chain. */
  advertisement(): { dh: Uint8Array; kem: Uint8Array } {
    return { dh: this.dhSelf.publicKey, kem: this.kemSelf.publicKey };
  }

  seal(plaintext: Uint8Array, adContext: Uint8Array): RatchetMessage {
    if (!this.ckSend) throw new Error('ratchet: no sending chain yet (peer has not answered)');
    const step = chainStep(this.ckSend);
    this.ckSend = step.next;

    const header: RatchetHeader = { dh: this.dhSelf.publicKey, pn: this.pn, n: this.nSend };
    if (this.pendingKemCt && this.kemRepeatBudget > 0) {
      header.kemPk = this.kemSelf.publicKey;
      header.kemCt = this.pendingKemCt;
      this.kemRepeatBudget -= 1;
    }
    this.nSend += 1;

    const nonce = randomBytes(24);
    const ciphertext = aeadSeal(step.messageKey, nonce, plaintext, concat(adContext, headerAd(header)));
    wipe(step.messageKey);
    return { header, nonce, ciphertext };
  }

  open(msg: RatchetMessage, adContext: Uint8Array): Uint8Array {
    const { header } = msg;
    const fullAd = concat(adContext, headerAd(header));

    const skippedHit = this.takeSkipped(header, msg, fullAd);
    if (skippedHit !== null) return skippedHit;

    const isNewRatchetKey = !this.dhPeerPub || !sameBytes(header.dh, this.dhPeerPub);
    if (isNewRatchetKey) this.dhRatchet(header);

    if (header.n < this.nRecv) {
      throw new Error(`ratchet: stale message n=${header.n} (already at ${this.nRecv})`);
    }
    if (!this.ckRecv) throw new Error('ratchet: no receiving chain');

    this.skipMessageKeys(header.n);
    const step = chainStep(this.ckRecv);
    this.ckRecv = step.next;
    this.nRecv += 1;

    const plaintext = aeadOpen(step.messageKey, msg.nonce, msg.ciphertext, fullAd);
    wipe(step.messageKey);
    return plaintext;
  }

  private dhRatchet(header: RatchetHeader): void {
    if (!header.kemPk || !header.kemCt) {
      throw new Error('ratchet: new ratchet key without KEM material');
    }

    this.pn = this.nSend;
    this.nSend = 0;
    this.nRecv = 0;

    // Receiving chain: the peer encapsulated to the ratchet KEM key we hold now.
    const ssRecv = hybridKem.decapsulate(this.kemSelf.secretKey, header.kemCt);
    const recvStep = rootStep(this.rk, dhShared(this.dhSelf.secretKey, header.dh), ssRecv);
    wipe(this.rk, ssRecv);
    this.rk = recvStep.rk;
    this.ckRecv = recvStep.ck;
    this.dhPeerPub = header.dh;
    this.kemPeerPub = header.kemPk;

    // Sending chain: fresh own pair, encapsulated to the peer's new ratchet key.
    const newDh = dhKeygen();
    const newKem = hybridKem.keygen();
    wipe(this.dhSelf.secretKey, this.kemSelf.secretKey);
    this.dhSelf = newDh;
    this.kemSelf = newKem;

    const { cipherText, sharedSecret: ssSend } = hybridKem.encapsulate(header.kemPk);
    const sendStep = rootStep(this.rk, dhShared(newDh.secretKey, header.dh), ssSend);
    wipe(this.rk, ssSend);
    this.rk = sendStep.rk;
    this.ckSend = sendStep.ck;
    this.pendingKemCt = cipherText;
    this.kemRepeatBudget = DoubleRatchet.KEM_REPEAT;
  }

  private skipMessageKeys(until: number): void {
    if (!this.ckRecv) return;
    if (until - this.nRecv > MAX_SKIP) {
      throw new Error(`ratchet: too many skipped messages (${until - this.nRecv} > ${MAX_SKIP})`);
    }
    const dhHex = toHex(this.dhPeerPub ?? new Uint8Array(0));
    while (this.nRecv < until) {
      const step = chainStep(this.ckRecv);
      this.ckRecv = step.next;
      this.skipped.push({ dhHex, n: this.nRecv, messageKey: step.messageKey });
      this.nRecv += 1;
    }
    if (this.skipped.length > MAX_SKIP) {
      const drop = this.skipped.splice(0, this.skipped.length - MAX_SKIP);
      for (const d of drop) wipe(d.messageKey);
    }
  }

  private takeSkipped(header: RatchetHeader, msg: RatchetMessage, fullAd: Uint8Array): Uint8Array | null {
    const dhHex = toHex(header.dh);
    const i = this.skipped.findIndex((s) => s.dhHex === dhHex && s.n === header.n);
    if (i < 0) return null;
    const entry = this.skipped.splice(i, 1)[0] as SkippedKey;
    try {
      return aeadOpen(entry.messageKey, msg.nonce, msg.ciphertext, fullAd);
    } finally {
      wipe(entry.messageKey);
    }
  }
}
