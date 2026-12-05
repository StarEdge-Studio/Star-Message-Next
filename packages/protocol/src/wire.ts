/**
 * Wire format shared by the server and the browser.
 *
 * The server only understands routing: it reads `type`, and for `relay` it reads
 * `to`. Everything inside `body` is an opaque base64url envelope it never parses
 * — that is the whole point of a blind relay. The one thing the server does
 * understand is public key material, because it has to assemble the roster; it
 * could lie about that, which is exactly what the safety code detects.
 */

export const PROTOCOL_VERSION = 1;

/** Hard cap from the product decision (rooms are small and short-lived). */
export const MAX_MEMBERS = 10;

/** Sliding idle TTL: refreshed only by real activity, never by heartbeats. */
export const TTL_MS = 60 * 60 * 1000;

/** How often the TTL sweeper runs. One global timer, not one per room. */
export const SWEEP_INTERVAL_MS = 60 * 1000;

/** Refreshing on every keystroke would defeat the throttle; 60 s is plenty. */
export const TTL_REFRESH_THROTTLE_MS = 60 * 1000;

/** Room code alphabet: no vowels (cannot spell words) and no 0/1/O/I (cannot misread). */
export const ROOM_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const ROOM_CODE_LENGTH = 8;

/** One member's public material. Public keys only — safe for the server to hold. */
export interface PublicMember {
  /** Server-assigned 16-hex-char id. */
  id: string;
  /** Self-chosen display name, not security-relevant. */
  name: string;
  /** Hybrid KEM encapsulation key, base64url, 1216 bytes. */
  ek: string;
  /** X25519 identity key, base64url, 32 bytes. */
  dh: string;
}

export interface Roster {
  epoch: number;
  members: PublicMember[];
}

/* ---------------------------------------------------------------- client → server */

export interface ClientCreate {
  type: 'create';
  name: string;
  ek: string;
  dh: string;
}

export interface ClientJoin {
  type: 'join';
  roomId: string;
  name: string;
  ek: string;
  dh: string;
}

/** Blind relay. `to === null` broadcasts to every member except the sender. */
export interface ClientRelay {
  type: 'relay';
  to: string | null;
  /** Opaque encrypted envelope, base64url. Never parsed by the server. */
  body: string;
}

export interface ClientLeave {
  type: 'leave';
}

export type ClientMessage = ClientCreate | ClientJoin | ClientRelay | ClientLeave;

/* ---------------------------------------------------------------- server → client */

export interface ServerWelcome {
  type: 'welcome';
  roomId: string;
  /** This connection's own member id. */
  selfId: string;
  roster: Roster;
  ttlMs: number;
  expiresAt: number;
}

export interface ServerRoster {
  type: 'roster';
  roster: Roster;
  /** Why the epoch moved, so the UI can explain itself. */
  reason: 'join' | 'leave' | 'expire';
  selfId: string;
  expiresAt: number;
}

export interface ServerRelay {
  type: 'relayed';
  from: string;
  body: string;
  ts: number;
}

export interface ServerError {
  type: 'error';
  code:
    | 'bad_message'
    | 'room_not_found'
    | 'room_full'
    | 'rate_limited'
    | 'relay_rejected'
    | 'internal';
  message: string;
}

/** A room died while we were in it (TTL expiry). */
export interface ServerClosed {
  type: 'closed';
  reason: 'ttl' | 'empty';
}

export type ServerMessage = ServerWelcome | ServerRoster | ServerRelay | ServerError | ServerClosed;

/* ---------------------------------------------------------------- payloads */

/**
 * Payloads the clients exchange through the relay. The server sees only the
 * surrounding base64 blob.
 */
export type Envelope =
  /** PQXDH handshake, initiator → responder. `ct` is the hybrid KEM ciphertext. */
  | { t: 'pair-init'; ct: string; x: string }
  /** Handshake reply: the responder's ratchet advertisement. */
  | { t: 'pair-resp'; dh: string; kem: string }
  /** A pairwise-ratchet ciphertext; its plaintext is a `PairPayload`. */
  | { t: 'pr'; m: WireRatchetMessage }
  /** A group message on the sender's epoch chain. */
  | { t: 'msg'; epoch: number; m: WireSenderKeyMessage }
  /** Presence, no cryptographic meaning. */
  | { t: 'typing'; on: boolean }
  /** Peer is leaving; lets the rest rotate immediately instead of waiting. */
  | { t: 'bye' };

/** Plaintext carried inside a pairwise ratchet message. */
export type PairPayload =
  /** Sender-key distribution for one epoch. */
  | { t: 'skdm'; epoch: number; seed: string }
  /** Handshake confirmation: proves both sides derived the same root. */
  | { t: 'confirm'; epoch: number };

export interface WireRatchetHeader {
  dh: string;
  kemPk?: string;
  kemCt?: string;
  pn: number;
  n: number;
}

export interface WireRatchetMessage {
  h: WireRatchetHeader;
  nonce: string;
  ct: string;
}

export interface WireSenderKeyMessage {
  n: number;
  nonce: string;
  ct: string;
}
