/**
 * The room session: everything a browser tab runs.
 *
 * One instance per tab. It owns the temporary identity, the pairwise ratchets,
 * the sender chains, and the epoch state. It never touches the network itself —
 * it emits `send` events carrying an already-encrypted envelope, and the caller
 * hands them to the WebSocket — so the same class runs unchanged in a test with
 * an in-memory bus.
 *
 * Lifecycle for a member:
 *
 *   acceptRoster(welcome)
 *     ├─ for each peer with a higher id: send `pair-init` (deterministic
 *     │   tie-break, so exactly one side initiates each relationship)
 *     ├─ on `pair-init`: run PQXDH, reply `pair-resp`
 *     ├─ on either side once the ratchet exists: send our sender-chain seed
 *     │   for this epoch over the pairwise channel (`skdm`)
 *     └─ once every peer's seed is installed: the room is ready and we can send
 *
 * The roster hash is the KDF salt of every PQXDH, so a server that shows two
 * members different member lists makes them derive different roots and the
 * handshake fails at the first tag instead of silently pairing strangers.
 */
import { concat, kdf, lp, sha256Bytes, utf8, wipe } from '@smn/crypto';

import { b64uDecode, b64uEncode } from './b64.js';
import { generateIdentity, pqxdhInitiate, pqxdhRespond, type IdentitySecrets } from './pqxdh.js';
import { DoubleRatchet, type RatchetMessage } from './ratchet.js';
import { identityFingerprint, rosterDigest, safetyDigest } from './roster.js';
import {
  ReceivingChain,
  SENDER_KEY_ROTATE_AFTER,
  SenderChainState,
  type SenderKeyMessage,
} from './senderkey.js';
import { safetyDigits, safetyWords, type SafetyCode, type WordlistId } from './safety.js';
import type {
  Envelope,
  PairPayload,
  PublicMember,
  Roster,
  WireRatchetMessage,
  WireSenderKeyMessage,
} from './wire.js';

export type SessionState =
  /** Identity exists, not in a room. */
  | 'idle'
  /** In a room, doing pairwise handshakes / seed exchange. */
  | 'handshaking'
  /** Every peer's sender chain installed; sending works. */
  | 'ready'
  /** Left or the room expired. */
  | 'closed';

export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  ts: number;
  epoch: number;
  /** True for messages we sent. */
  self: boolean;
}

export interface PeerState {
  id: string;
  name: string;
  /** Pairwise ratchet established (key agreement succeeded). */
  paired: boolean;
  /** This peer's sender chain for the current epoch is installed. */
  seeded: boolean;
  fingerprint: string;
}

export interface SessionEvents {
  /** An encrypted envelope to relay. `to === null` means broadcast. */
  send: (to: string | null, body: string) => void;
  state: (state: SessionState) => void;
  roster: (roster: Roster, reason: 'join' | 'leave' | 'expire') => void;
  safetyCode: (code: SafetyCode, epoch: number) => void;
  peers: (peers: PeerState[]) => void;
  message: (msg: ChatMessage) => void;
  typing: (peerId: string, on: boolean) => void;
  error: (err: Error) => void;
  /** The room died; the caller should drop the socket. */
  closed: (reason: 'ttl' | 'empty') => void;
}

export interface SessionOptions {
  roomId: string;
  selfId: string;
  selfName: string;
  wordlist?: WordlistId;
}

function u32(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, false);
  return b;
}

/**
 * Associated data for a pairwise message. Both sides must build it identically,
 * so the ordering is fixed by the ids rather than by who is sending.
 */
function pairwiseAd(roomId: string, a: string, b: string): Uint8Array {
  const [lo, hi] = a < b ? [a, b] : [b, a];
  return concat(utf8('pair'), lp(utf8(roomId)), lp(utf8(lo)), lp(utf8(hi)));
}

/** Associated data for a group message: binds room, epoch, and sender. */
function groupAd(roomId: string, epoch: number, senderId: string): Uint8Array {
  return concat(utf8('group'), lp(utf8(roomId)), u32(epoch), lp(utf8(senderId)));
}

interface PairSession {
  ratchet: DoubleRatchet;
  /** We started the handshake, so we hold the pending initiator state. */
  initiated: boolean;
  paired: boolean;
  seeded: boolean;
  /**
   * The responder has no sending chain until the peer's first header arrives
   * (that header is what triggers its DH ratchet), so it defers sending its
   * sender-key seed until then.
   */
  awaitingFirstHeader: boolean;
}

interface PendingInitiation {
  sharedSecret: Uint8Array;
}

export class RoomSession {
  readonly options: SessionOptions;

  private identity: IdentitySecrets;
  private state: SessionState = 'idle';
  private roster: Roster | null = null;

  private pairs = new Map<string, PairSession>();
  private pendingInitiations = new Map<string, PendingInitiation>();
  private sendChain: SenderChainState;
  private receiving = new Map<string, ReceivingChain>();

  private handlers: Partial<SessionEvents> = {};
  private messageSeq = 0;
  private lastTypingSent = 0;

  constructor(options: SessionOptions, identity?: IdentitySecrets) {
    this.options = options;
    this.identity = identity ?? generateIdentity();
    this.sendChain = new SenderChainState();
  }

  /* ------------------------------------------------------------ subscriptions */

  on<K extends keyof SessionEvents>(event: K, handler: SessionEvents[K]): () => void {
    (this.handlers as Record<string, unknown>)[event] = handler;
    return () => {
      delete (this.handlers as Record<string, unknown>)[event];
    };
  }

  private emit<K extends keyof SessionEvents>(
    event: K,
    ...args: Parameters<SessionEvents[K]>
  ): void {
    const h = this.handlers[event] as ((...a: unknown[]) => void) | undefined;
    if (h) h(...args);
  }

  /* ------------------------------------------------------------ identity ads */

  /** Public identity material to register with the server. */
  publicKeys(): { ek: string; dh: string } {
    return {
      ek: b64uEncode(this.identity.kemPublicKey),
      dh: b64uEncode(this.identity.dhPublicKey),
    };
  }

  get currentState(): SessionState {
    return this.state;
  }

  get currentRoster(): Roster | null {
    return this.roster;
  }

  /* ------------------------------------------------------------ roster intake */

  /** Called for `welcome` and for every subsequent `roster` push. */
  acceptRoster(roster: Roster, reason: 'join' | 'leave' | 'expire' = 'join'): void {
    const previousEpoch = this.roster?.epoch ?? -1;
    const isFirst = this.roster === null;
    const epochChanged = roster.epoch !== previousEpoch;

    if (roster.epoch < previousEpoch) {
      this.fail(new Error(`roster: epoch went backwards (${previousEpoch} -> ${roster.epoch})`));
      return;
    }

    this.roster = roster;

    if (epochChanged) {
      // A new epoch invalidates every sender chain. Pairwise sessions survive,
      // so only the joiner has to run a fresh handshake; everyone already paired
      // just needs to redistribute the new seed.
      this.sendChain = new SenderChainState();
      this.receiving.clear();
      for (const p of this.pairs.values()) p.seeded = false;
    }

    this.emit('roster', roster, reason);
    this.emit('safetyCode', this.safetyCode(), roster.epoch);
    this.emitPeers();
    this.setState(isFirst || epochChanged ? 'handshaking' : this.state);

    this.beginHandshakes();
    if (epochChanged && !isFirst) {
      // Existing peers must receive the new epoch's chain seed right away,
      // otherwise they cannot open anything we send in the new epoch.
      for (const [peerId, pair] of this.pairs) {
        if (pair.paired) this.sendSenderKey(peerId);
      }
    }
    this.maybeFinishHandshake();
  }

  /* ------------------------------------------------------------ safety code */

  safetyCode(wordlist: WordlistId = this.options.wordlist ?? 'english'): SafetyCode {
    if (!this.roster) throw new Error('safety code: no roster yet');
    const digest = safetyDigest(this.options.roomId, this.roster);
    return {
      words: safetyWords(digest, wordlist),
      digits: safetyDigits(digest, (ikm, n) => kdf(ikm, new Uint8Array(0), 'safety', n)),
    };
  }

  /* ------------------------------------------------------------ handshakes */

  private peers(): PublicMember[] {
    return (this.roster?.members ?? []).filter((m) => m.id !== this.options.selfId);
  }

  /**
   * Deterministic tie-break: the lexicographically smaller id initiates. That
   * gives exactly one initiator per relationship with no negotiation round, and
   * it behaves the same for the joiner (who has no sessions) and for members
   * already present (who see a peer with no session).
   */
  private beginHandshakes(): void {
    if (!this.roster) return;
    const salt = rosterDigest(this.roster.epoch, this.roster.members);

    for (const peer of this.peers()) {
      if (this.pairs.has(peer.id)) continue;
      if (!(this.options.selfId < peer.id)) continue;

      const hs = pqxdhInitiate(this.identity, b64uDecode(peer.ek), b64uDecode(peer.dh), salt);
      this.pendingInitiations.set(peer.id, { sharedSecret: hs.sharedSecret });

      const env: Envelope = {
        t: 'pair-init',
        ct: b64uEncode(hs.kemCipherText),
        x: b64uEncode(hs.ephemeralPublicKey),
      };
      this.emit('send', peer.id, this.encode(env));
    }
  }

  private encode(env: Envelope): string {
    return b64uEncode(utf8(JSON.stringify(env)));
  }

  private decode(body: string): Envelope {
    return JSON.parse(new TextDecoder().decode(b64uDecode(body))) as Envelope;
  }

  /** Entry point for an envelope that arrived from the relay. */
  receive(from: string, body: string): void {
    let env: Envelope;
    try {
      env = this.decode(body);
    } catch {
      this.emit('error', new Error('relay: undecodable envelope'));
      return;
    }

    try {
      switch (env.t) {
        case 'pair-init':
          this.onPairInit(from, env);
          break;
        case 'pair-resp':
          this.onPairResp(from, env);
          break;
        case 'pr':
          this.onPairwise(from, env.m);
          break;
        case 'msg':
          this.onGroup(from, env);
          break;
        case 'typing':
          this.emit('typing', from, env.on);
          break;
        case 'bye':
          this.emit('typing', from, false);
          break;
        default:
          this.emit('error', new Error('relay: unknown envelope type'));
      }
    } catch (err) {
      this.emit('error', err instanceof Error ? err : new Error(String(err)));
    }
  }

  private onPairInit(from: string, env: Extract<Envelope, { t: 'pair-init' }>): void {
    const peer = this.findPeer(from);
    if (!peer) {
      this.emit('error', new Error(`handshake: unknown peer ${from}`));
      return;
    }
    const salt = rosterDigest(this.roster!.epoch, this.roster!.members);
    const sharedSecret = pqxdhRespond(
      this.identity,
      b64uDecode(peer.dh),
      b64uDecode(env.ct),
      b64uDecode(env.x),
      salt,
    );

    const ratchet = DoubleRatchet.initResponder(sharedSecret);
    const adv = ratchet.advertisement();
    // The responder cannot seal yet: its sending chain is created by the DH
    // ratchet, which the initiator's first header triggers. So it advertises and
    // then waits; its own sender-key seed goes out in `afterFirstHeader`.
    this.pairs.set(from, {
      ratchet,
      initiated: false,
      paired: true,
      seeded: false,
      awaitingFirstHeader: true,
    });
    wipe(sharedSecret);

    this.emit(
      'send',
      from,
      this.encode({ t: 'pair-resp', dh: b64uEncode(adv.dh), kem: b64uEncode(adv.kem) }),
    );

    this.emitPeers();
    this.maybeFinishHandshake();
  }

  private onPairResp(from: string, env: Extract<Envelope, { t: 'pair-resp' }>): void {
    const pending = this.pendingInitiations.get(from);
    if (!pending) {
      this.emit('error', new Error(`handshake: unexpected reply from ${from}`));
      return;
    }
    this.pendingInitiations.delete(from);

    const ratchet = DoubleRatchet.initInitiator(
      pending.sharedSecret,
      b64uDecode(env.dh),
      b64uDecode(env.kem),
    );
    wipe(pending.sharedSecret);
    this.pairs.set(from, {
      ratchet,
      initiated: true,
      paired: true,
      seeded: false,
      awaitingFirstHeader: false,
    });

    this.sendSenderKey(from);
    this.emitPeers();
    this.maybeFinishHandshake();
  }

  /**
   * Send this epoch's sender-chain seed over an established pairwise channel.
   *
   * A peer whose session has not yet produced a sending chain cannot be sealed
   * to: the responder only gains one when the initiator's first header arrives.
   * That path (`awaitingFirstHeader`) sends the seed itself once the chain
   * exists, so skipping here is correct rather than lossy — and it is what keeps
   * an epoch rotation that lands mid-handshake from throwing.
   */
  private sendSenderKey(peerId: string): void {
    const pair = this.pairs.get(peerId);
    if (!pair || !pair.paired || !this.roster) return;
    if (pair.awaitingFirstHeader) return;
    this.sealPairwise(peerId, {
      t: 'skdm',
      epoch: this.roster.epoch,
      seed: b64uEncode(this.sendChain.distributionSeed()),
    });
  }

  private sealPairwise(peerId: string, payload: PairPayload): void {
    const pair = this.pairs.get(peerId);
    if (!pair) throw new Error(`pairwise: no session with ${peerId}`);
    const ad = pairwiseAd(this.options.roomId, this.options.selfId, peerId);
    const msg = pair.ratchet.seal(utf8(JSON.stringify(payload)), ad);
    this.emit('send', peerId, this.encode({ t: 'pr', m: toWire(msg) }));
  }

  private onPairwise(from: string, wire: WireRatchetMessage): void {
    const pair = this.pairs.get(from);
    if (!pair) {
      this.emit('error', new Error(`pairwise: no session with ${from}`));
      return;
    }
    const ad = pairwiseAd(this.options.roomId, this.options.selfId, from);
    const plaintext = pair.ratchet.open(fromWire(wire), ad);

    // The first message on a responder's session is what creates its sending
    // chain, so this is the earliest point at which it can answer.
    if (pair.awaitingFirstHeader) {
      pair.awaitingFirstHeader = false;
      this.sendSenderKey(from);
    }

    const payload = JSON.parse(new TextDecoder().decode(plaintext)) as PairPayload;

    switch (payload.t) {
      case 'skdm': {
        const seed = b64uDecode(payload.seed);
        this.receiving.set(from, new ReceivingChain(seed));
        pair.seeded = true;
        wipe(seed);
        this.emitPeers();
        this.maybeFinishHandshake();
        break;
      }
      case 'confirm':
        break;
      default:
        this.emit('error', new Error('pairwise: unknown payload'));
    }
  }

  private onGroup(from: string, env: Extract<Envelope, { t: 'msg' }>): void {
    if (!this.roster) return;
    if (env.epoch !== this.roster.epoch) {
      // A message from an earlier epoch is structurally undecryptable here: we
      // rotated and dropped those chains. This is what makes "a new member
      // cannot read older messages" fall out of the design rather than needing
      // a policy.
      return;
    }
    const chain = this.receiving.get(from);
    if (!chain) {
      this.emit('error', new Error(`group: no sender chain for ${from}`));
      return;
    }
    const ad = groupAd(this.options.roomId, env.epoch, from);
    const plaintext = chain.open(fromWireSender(env.m), ad);
    const peer = this.findPeer(from);
    this.deliver(from, peer?.name ?? 'unknown', new TextDecoder().decode(plaintext), env.epoch);
  }

  /* ------------------------------------------------------------ sending */

  canSend(): boolean {
    return this.state === 'ready' && !this.sendChain.needsRotation;
  }

  send(text: string): void {
    if (!this.roster) throw new Error('send: not in a room');
    if (!this.canSend()) throw new Error('send: room is not ready (still handshaking)');

    const ad = groupAd(this.options.roomId, this.roster.epoch, this.options.selfId);
    const msg = this.sendChain.seal(utf8(text), ad);
    const env: Envelope = { t: 'msg', epoch: this.roster.epoch, m: toWireSender(msg) };
    this.emit('send', null, this.encode(env));
    this.deliver(this.options.selfId, this.options.selfName, text, this.roster.epoch, true);

    if (this.sendChain.needsRotation) this.rotateSendChain();
  }

  /**
   * Rotate our own sending chain at the message cap and redistribute the seed.
   * This is the only thing bounding the post-compromise window inside a stable
   * epoch, since a sender chain has no DH step.
   */
  private rotateSendChain(): void {
    if (this.sendChain.index < SENDER_KEY_ROTATE_AFTER) {
      // Not actually due; a caller asked too early.
      return;
    }
    this.sendChain = new SenderChainState();
    for (const [peerId, pair] of this.pairs) {
      if (pair.paired) this.sendSenderKey(peerId);
    }
  }

  sendTyping(on: boolean): void {
    if (!this.roster) return;
    const now = Date.now();
    if (on && now - this.lastTypingSent < 2000) return;
    this.lastTypingSent = now;
    this.emit('send', null, this.encode({ t: 'typing', on }));
  }

  /* ------------------------------------------------------------ lifecycle */

  leave(): void {
    if (this.roster) this.emit('send', null, this.encode({ t: 'bye' }));
    this.close('empty');
  }

  /** The room is gone (TTL). Wipe everything and stop. */
  close(reason: 'ttl' | 'empty'): void {
    this.wipeAll();
    this.setState('closed');
    this.emit('closed', reason);
  }

  private fail(err: Error): void {
    this.emit('error', err);
  }

  private wipeAll(): void {
    wipe(this.identity.kemSecretKey, this.identity.dhSecretKey);
    for (const p of this.pairs.values()) {
      // Dropping the reference is all we can do for the ratchet's internals.
      p.ratchet = undefined as unknown as DoubleRatchet;
    }
    this.pairs.clear();
    this.pendingInitiations.clear();
    this.receiving.clear();
    this.roster = null;
  }

  /* ------------------------------------------------------------ helpers */

  private setState(next: SessionState): void {
    if (this.state === next) return;
    this.state = next;
    this.emit('state', next);
  }

  private maybeFinishHandshake(): void {
    if (!this.roster) return;
    const peers = this.peers();
    if (peers.length === 0) {
      this.setState('ready');
      return;
    }
    const allSeeded = peers.every((p) => this.receiving.has(p.id));
    this.setState(allSeeded ? 'ready' : 'handshaking');
  }

  private findPeer(id: string): PublicMember | undefined {
    return this.roster?.members.find((m) => m.id === id);
  }

  private deliver(
    senderId: string,
    senderName: string,
    text: string,
    epoch: number,
    self = false,
  ): void {
    this.messageSeq += 1;
    this.emit('message', {
      id: `${epoch}-${senderId}-${this.messageSeq}`,
      senderId,
      senderName,
      text,
      ts: Date.now(),
      epoch,
      self,
    });
  }

  private emitPeers(): void {
    if (!this.roster) return;
    const out: PeerState[] = this.roster.members.map((m) => ({
      id: m.id,
      name: m.name,
      paired: m.id === this.options.selfId ? true : (this.pairs.get(m.id)?.paired ?? false),
      seeded: m.id === this.options.selfId ? true : this.receiving.has(m.id),
      fingerprint: identityFingerprint(m),
    }));
    this.emit('peers', out);
  }
}

/* ------------------------------------------------------------ wire conversion */

function toWire(m: RatchetMessage): WireRatchetMessage {
  return {
    h: {
      dh: b64uEncode(m.header.dh),
      ...(m.header.kemPk ? { kemPk: b64uEncode(m.header.kemPk) } : {}),
      ...(m.header.kemCt ? { kemCt: b64uEncode(m.header.kemCt) } : {}),
      pn: m.header.pn,
      n: m.header.n,
    },
    nonce: b64uEncode(m.nonce),
    ct: b64uEncode(m.ciphertext),
  };
}

function fromWire(w: WireRatchetMessage): RatchetMessage {
  return {
    header: {
      dh: b64uDecode(w.h.dh),
      ...(w.h.kemPk ? { kemPk: b64uDecode(w.h.kemPk) } : {}),
      ...(w.h.kemCt ? { kemCt: b64uDecode(w.h.kemCt) } : {}),
      pn: w.h.pn,
      n: w.h.n,
    },
    nonce: b64uDecode(w.nonce),
    ciphertext: b64uDecode(w.ct),
  };
}

function toWireSender(m: SenderKeyMessage): WireSenderKeyMessage {
  return { n: m.n, nonce: b64uEncode(m.nonce), ct: b64uEncode(m.ciphertext) };
}

function fromWireSender(w: WireSenderKeyMessage): SenderKeyMessage {
  return { n: w.n, nonce: b64uDecode(w.nonce), ciphertext: b64uDecode(w.ct) };
}

export { SENDER_KEY_ROTATE_AFTER, sha256Bytes as _sha256 };
