/**
 * Room registry: the entire server-side model.
 *
 * The server is a blind relay with a directory. It stores public keys (which it
 * must, to build a roster), it counts members, it enforces the size cap, and it
 * keeps one clock per room. It never sees a plaintext, a shared secret, or a
 * sender chain seed — those travel inside the `relay` body it does not parse.
 *
 * The one power it has, and the reason the safety code exists, is that it could
 * hand different members different rosters. That is detected out of band rather
 * than prevented here.
 */
import { createHash, randomBytes } from 'node:crypto';

import {
  MAX_MEMBERS,
  TTL_MS,

  type PublicMember,
  type Roster,
} from '@smn/protocol';

export interface RoomMember {
  id: string;
  name: string;
  ek: string;
  dh: string;
  /** WebSocket handle, owned by the transport layer. */
  socket: RoomSocket;
}

/** The minimal socket surface the registry needs. Keeps it testable without a network. */
export interface RoomSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface Room {
  id: string;
  epoch: number;
  members: Map<string, RoomMember>;
  createdAt: number;
  /** Sliding idle deadline. Never extended by heartbeats. */
  expiresAt: number;
  /** When `expiresAt` was last pushed forward, for throttling. */
  lastRefreshAt: number;
}

export type RoomEvent =
  | { kind: 'roster'; room: Room; reason: 'join' | 'leave' | 'expire' }
  | { kind: 'closed'; room: Room; reason: 'ttl' | 'empty' }
  | { kind: 'relayed'; room: Room; from: string; to: string | null; body: string };

export interface RegistryOptions {
  ttlMs?: number;
  now?: () => number;
  /** Called whenever room state changes so the transport can fan out. */
  onEvent?: (event: RoomEvent) => void;
}

/** Room codes avoid ambiguous characters: no 0/O, no 1/I, and no vowels. */
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const CODE_LENGTH = 8;

function newRoomCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let out = '';
  for (const b of bytes) out += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return out;
}

function newMemberId(): string {
  return randomBytes(8).toString('hex');
}

function publicMember(m: RoomMember): PublicMember {
  return { id: m.id, name: m.name, ek: m.ek, dh: m.dh };
}

export class RoomRegistry {
  private rooms = new Map<string, Room>();
  private ttlMs: number;
  private now: () => number;
  private onEvent: (event: RoomEvent) => void;

  constructor(options: RegistryOptions = {}) {
    this.ttlMs = options.ttlMs ?? TTL_MS;
    this.now = options.now ?? Date.now;
    this.onEvent = options.onEvent ?? (() => {});
  }

  get size(): number {
    return this.rooms.size;
  }

  list(): Room[] {
    return [...this.rooms.values()];
  }

  get(roomId: string): Room | undefined {
    return this.rooms.get(roomId);
  }

  /**
   * Create a room with the caller as its first member.
   *
   * Retries on the (astronomically unlikely) code collision rather than trusting
   * randomness blindly.
   */
  create(
    socket: RoomSocket,
    name: string,
    ek: string,
    dh: string,
  ): { room: Room; self: RoomMember } | { error: 'collision' } {
    let id = newRoomCode();
    let guard = 0;
    while (this.rooms.has(id)) {
      if (++guard > 16) return { error: 'collision' };
      id = newRoomCode();
    }

    const t = this.now();
    const member: RoomMember = { id: newMemberId(), name, ek, dh, socket };
    const room: Room = {
      id,
      epoch: 1,
      members: new Map([[member.id, member]]),
      createdAt: t,
      expiresAt: t + this.ttlMs,
      lastRefreshAt: t,
    };
    this.rooms.set(id, room);
    return { room, self: member };
  }

  /**
   * Join an existing room. Every join bumps the epoch, which is what forces all
   * sender chains to rotate — the joiner then structurally cannot open anything
   * sent before it arrived, because those chains were discarded.
   */
  join(
    roomId: string,
    socket: RoomSocket,
    name: string,
    ek: string,
    dh: string,
  ): { room: Room; self: RoomMember } | { error: 'not_found' | 'full' } {
    const room = this.rooms.get(roomId);
    if (!room) return { error: 'not_found' };
    if (room.members.size >= MAX_MEMBERS) return { error: 'full' };

    const t = this.now();
    const member: RoomMember = { id: newMemberId(), name, ek, dh, socket };
    room.members.set(member.id, member);
    room.epoch += 1;
    room.expiresAt = t + this.ttlMs;
    room.lastRefreshAt = t;

    this.onEvent({ kind: 'roster', room, reason: 'join' });
    return { room, self: member };
  }

  /**
   * Remove a member. A departure bumps the epoch too: the remaining members must
   * rotate so the leaver cannot read what comes next.
   */
  leave(roomId: string, memberId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    if (!room.members.delete(memberId)) return;

    if (room.members.size === 0) {
      this.rooms.delete(roomId);
      this.onEvent({ kind: 'closed', room, reason: 'empty' });
      return;
    }

    room.epoch += 1;
    this.onEvent({ kind: 'roster', room, reason: 'leave' });
  }

  /** A relayed envelope, forwarded verbatim. The body is never inspected. */
  relay(roomId: string, from: string, to: string | null, body: string): boolean {
    const room = this.rooms.get(roomId);
    if (!room || !room.members.has(from)) return false;
    if (to !== null && !room.members.has(to)) return false;
    this.onEvent({ kind: 'relayed', room, from, to, body });
    return true;
  }

  /**
   * Extend the idle deadline, throttled.
   *
   * Only real activity (a sent message, a handshake) should call this. Heartbeats
   * deliberately do not: a tab left open in the background must not keep a
   * one-off room alive forever.
   */
  touch(roomId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    const t = this.now();
    if (t - room.lastRefreshAt < 60_000) return;
    room.lastRefreshAt = t;
    room.expiresAt = t + this.ttlMs;
  }

  /**
   * One sweep over every room.
   *
   * A single global timer calling this is deliberately chosen over one
   * `setTimeout` per room: with hundreds of rooms the per-timer GC cost is an
   * order of magnitude worse, and timers do not survive a restart while a sweep
   * over persisted state does.
   */
  sweep(): number {
    const t = this.now();
    let expired = 0;
    for (const [id, room] of this.rooms) {
      if (t < room.expiresAt) continue;
      expired += 1;
      this.rooms.delete(id);
      this.onEvent({ kind: 'closed', room, reason: 'ttl' });
    }
    return expired;
  }

  roster(room: Room): Roster {
    return { epoch: room.epoch, members: [...room.members.values()].map(publicMember) };
  }

  /** Diagnostics only: never logs keys or envelopes. */
  stats(): { rooms: number; members: number } {
    let members = 0;
    for (const r of this.rooms.values()) members += r.members.size;
    return { rooms: this.rooms.size, members };
  }
}

/** Deterministic short id, used for log correlation without leaking the code. */
export function roomTag(roomId: string): string {
  return createHash('sha256').update(roomId).digest('hex').slice(0, 8);
}
