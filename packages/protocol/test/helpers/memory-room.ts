/**
 * An in-memory stand-in for the server, used by protocol tests and by the
 * session tests that need several members.
 *
 * It mirrors the real registry's contract exactly — epoch bump on join and on
 * leave, blind relay, no message history — so a session that works here works
 * against the real relay. It also lets a test inject the roster a member sees,
 * which is how the "server lies about the roster" cases are written.
 */
import { MAX_MEMBERS, type PublicMember, type Roster } from '@smn/protocol';

export interface BusMember {
  id: string;
  name: string;
  ek: string;
  dh: string;
}

export class MemoryRoom {
  readonly id: string;
  epoch = 1;
  members: BusMember[] = [];
  private nextId = 0;

  constructor(id = 'ROOM2345') {
    this.id = id;
  }

  add(name: string, ek: string, dh: string): BusMember {
    if (this.members.length >= MAX_MEMBERS) throw new Error('room full');
    const member: BusMember = { id: `m${(this.nextId += 1).toString().padStart(2, '0')}`, name, ek, dh };
    this.members.push(member);
    this.epoch += 1;
    return member;
  }

  remove(id: string): void {
    const before = this.members.length;
    this.members = this.members.filter((m) => m.id !== id);
    if (this.members.length !== before) this.epoch += 1;
  }

  roster(): Roster {
    const members: PublicMember[] = this.members.map((m) => ({
      id: m.id,
      name: m.name,
      ek: m.ek,
      dh: m.dh,
    }));
    return { epoch: this.epoch, members };
  }
}

/** Queued delivery so tests can control ordering, drop, and replay. */
export class MemoryBus {
  private inbox = new Map<string, Array<{ from: string; body: string }>>();

  register(memberId: string): void {
    if (!this.inbox.has(memberId)) this.inbox.set(memberId, []);
  }

  send(from: string, to: string | null, body: string, members: BusMember[]): void {
    for (const m of members) {
      if (to !== null && m.id !== to) continue;
      if (m.id === from) continue;
      const q = this.inbox.get(m.id);
      if (q) q.push({ from, body });
    }
  }

  drain(memberId: string): Array<{ from: string; body: string }> {
    const q = this.inbox.get(memberId) ?? [];
    this.inbox.set(memberId, []);
    return q;
  }

  pending(memberId: string): number {
    return this.inbox.get(memberId)?.length ?? 0;
  }
}
