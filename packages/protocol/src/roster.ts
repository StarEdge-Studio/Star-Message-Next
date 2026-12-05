/**
 * Roster hashing, identity fingerprints, and the safety code.
 *
 * The safety code is the only mechanism in this design that can detect a server
 * actively lying about who is in the room. Everything else assumes the roster
 * the server hands out is honest; the roster hash makes that assumption
 * *checkable* by the humans in the room.
 */
import { LABEL, concat, lp, sha256Bytes, u32be, utf8 } from '@smn/crypto';

import { b64uDecode, b64uEncode } from './b64.js';
import type { PublicMember, Roster } from './wire.js';

function labelBytes(label: string): Uint8Array {
  const out = new Uint8Array(label.length);
  for (let i = 0; i < label.length; i++) out[i] = label.charCodeAt(i);
  return out;
}

/**
 * `sha256("SMNROSTR" || u32(epoch) || for each member sorted by id: lp(id) || lp(ek) || lp(dh))`
 *
 * Sorting by id (not by arrival) means the hash is independent of the order the
 * server happened to enumerate members in, so a reconnecting client computes the
 * same value. The hash is not a substitute for verifying identities — it only
 * binds *the set as a whole*, which is what makes the KDF salt meaningful.
 */
export function rosterDigest(epoch: number, members: PublicMember[]): Uint8Array {
  const sorted = [...members].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const parts: Uint8Array[] = [labelBytes(LABEL.roster), u32be(epoch)];
  for (const m of sorted) {
    parts.push(lp(utf8(m.id)), lp(b64uDecode(m.ek)), lp(b64uDecode(m.dh)));
  }
  return sha256Bytes(concat(...parts));
}

export function rosterHash(epoch: number, members: PublicMember[]): string {
  return b64uEncode(rosterDigest(epoch, members));
}

/** Convenience for callers that want the hash without touching bytes. */
export function rosterHashFor(epoch: number, members: PublicMember[]): string {
  return rosterHash(epoch, members);
}

/**
 * Per-identity fingerprint: `sha256("SMNIDENT" || lp(id) || lp(ek) || lp(dh))[0..16]`.
 *
 * Truncated to 16 bytes because a human has to compare it; 128 bits is still far
 * beyond anything collidable.
 */
export function identityFingerprint(m: PublicMember): string {
  const digest = sha256Bytes(
    concat(
      labelBytes(LABEL.identity),
      lp(utf8(m.id)),
      lp(b64uDecode(m.ek)),
      lp(b64uDecode(m.dh)),
    ),
  );
  return b64uEncode(digest.subarray(0, 16));
}

/**
 * Safety code material: `sha256("SMNSAFTY" || lp(roomId) || u32(epoch) || rosterDigest)`.
 *
 * Including the epoch means the code changes whenever the roster changes, which
 * is intentional: a member joining or leaving is exactly when a server has the
 * opportunity to swap somebody in, so that is when we demand re-verification.
 */
export function safetyDigest(roomId: string, roster: Roster): Uint8Array {
  return sha256Bytes(
    concat(
      labelBytes(LABEL.safety),
      lp(utf8(roomId)),
      u32be(roster.epoch),
      rosterDigest(roster.epoch, roster.members),
    ),
  );
}
