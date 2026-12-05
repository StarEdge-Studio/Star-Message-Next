/**
 * Full-stack test: real Fastify server, real WebSockets, real sessions.
 *
 * The in-memory bus tests prove the protocol; this proves the wiring — that the
 * frame schema, the registry's epoch bumps, and the transport's ordering produce
 * the behaviour the product promises when a browser talks to the actual server.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { b64uEncode, RoomSession, type ChatMessage, type Roster } from '@smn/protocol';
import { generateIdentity } from '@smn/protocol';

import { startServer, type RunningServer } from '../src/app.js';

interface Client {
  name: string;
  session: RoomSession | null;
  socket: WebSocket;
  roomId: string | null;
  selfId: string | null;
  messages: ChatMessage[];
  safety: string | null;
  errors: string[];
  state: string;
  close(): void;
}

let server: RunningServer;

beforeAll(async () => {
  server = await startServer({ port: 0, host: '127.0.0.1' });
}, 30_000);

afterAll(async () => {
  await server.close();
});

function wsUrl(): string {
  return `${server.url.replace('http', 'ws')}/ws`;
}

/** Connect and drive one client, mirroring what `useRoom` does in the browser. */
async function connect(name: string, hello: (keys: { ek: string; dh: string }) => object): Promise<Client> {
  const identity = generateIdentity();
  const socket = new WebSocket(wsUrl());

  const client: Client = {
    name,
    session: null,
    socket,
    roomId: null,
    selfId: null,
    messages: [],
    safety: null,
    errors: [],
    state: 'idle',
    close() {
      try {
        socket.close();
      } catch {
        /* already gone */
      }
    },
  };

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('connect timeout')), 10_000);
    socket.onopen = (): void => {
      clearTimeout(timer);
      socket.send(JSON.stringify(hello({
        ek: b64uEncode(identity.kemPublicKey),
        dh: b64uEncode(identity.dhPublicKey),
      })));
      resolve();
    };
    socket.onerror = (): void => {
      clearTimeout(timer);
      reject(new Error('socket error'));
    };
  });

  socket.onmessage = (event): void => {
    const msg = JSON.parse(String(event.data)) as Record<string, unknown>;
    handle(client, identity, msg);
  };

  return client;
}

function handle(
  client: Client,
  identity: ReturnType<typeof generateIdentity>,
  msg: Record<string, unknown>,
): void {
  const type = msg['type'];
  if (type === 'welcome') {
    const roomId = String(msg['roomId']);
    const selfId = String(msg['selfId']);
    client.roomId = roomId;
    client.selfId = selfId;

    const session = new RoomSession(
      { roomId, selfId, selfName: client.name },
      identity,
    );
    session.on('send', (to, body) => {
      if (client.socket.readyState === WebSocket.OPEN) {
        client.socket.send(JSON.stringify({ type: 'relay', to, body }));
      }
    });
    session.on('message', (m) => client.messages.push(m));
    session.on('safetyCode', (code) => {
      client.safety = code.words;
    });
    session.on('state', (s) => {
      client.state = s;
    });
    session.on('error', (e) => client.errors.push(e.message));
    client.session = session;
    session.acceptRoster(msg['roster'] as Roster, 'join');
    return;
  }

  if (type === 'roster') {
    client.session?.acceptRoster(msg['roster'] as Roster, msg['reason'] as 'join');
    return;
  }

  if (type === 'relayed') {
    client.session?.receive(String(msg['from']), String(msg['body']));
    return;
  }

  if (type === 'error') {
    client.errors.push(`${String(msg['code'])}: ${String(msg['message'])}`);
    return;
  }
}

/** Poll until `predicate` holds, so tests never depend on a fixed sleep. */
async function waitFor(predicate: () => boolean, label: string, timeoutMs = 15_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${label}`);
}

describe('end-to-end over a real WebSocket', () => {
  it('two browsers join, verify, and exchange a message', async () => {
    const alice = await connect('alice', (k) => ({ type: 'create', name: 'alice', ...k }));
    await waitFor(() => alice.roomId !== null, 'alice welcome');

    const bob = await connect('bob', (k) => ({
      type: 'join',
      roomId: alice.roomId,
      name: 'bob',
      ...k,
    }));
    await waitFor(() => bob.roomId !== null, 'bob welcome');

    await waitFor(
      () => alice.state === 'ready' && bob.state === 'ready',
      `both ready (alice=${alice.state} bob=${bob.state})`,
    );

    expect(alice.safety).not.toBeNull();
    expect(alice.safety).toBe(bob.safety);

    alice.session!.send('你好，Bob');
    await waitFor(() => bob.messages.some((m) => m.text === '你好，Bob'), 'bob receives');

    bob.session!.send('收到');
    await waitFor(() => alice.messages.some((m) => m.text === '收到'), 'alice receives');

    expect(alice.errors).toEqual([]);
    expect(bob.errors).toEqual([]);

    alice.close();
    bob.close();
  }, 30_000);

  it('the epoch advances on join and a late joiner sees only new messages', async () => {
    const a = await connect('a', (k) => ({ type: 'create', name: 'a', ...k }));
    await waitFor(() => a.roomId !== null, 'a welcome');

    const b = await connect('b', (k) => ({ type: 'join', roomId: a.roomId, name: 'b', ...k }));
    await waitFor(() => b.roomId !== null, 'b welcome');
    await waitFor(() => a.state === 'ready' && b.state === 'ready', 'a+b ready');

    a.session!.send('只给 b 看');
    await waitFor(() => b.messages.some((m) => m.text === '只给 b 看'), 'b sees first');

    const epochBefore = a.session!.currentRoster!.epoch;

    const c = await connect('c', (k) => ({ type: 'join', roomId: a.roomId, name: 'c', ...k }));
    await waitFor(() => c.roomId !== null, 'c welcome');
    await waitFor(
      () => a.state === 'ready' && b.state === 'ready' && c.state === 'ready',
      'all three ready',
    );

    expect(a.session!.currentRoster!.epoch).toBe(epochBefore + 1);

    // Everyone agrees on the new safety code.
    expect(a.safety).toBe(c.safety);
    expect(b.safety).toBe(c.safety);
    expect(a.safety).not.toBe(null);

    a.session!.send('三个人都能看到');
    await waitFor(() => c.messages.some((m) => m.text === '三个人都能看到'), 'c receives');

    // The new member never got the pre-join message.
    expect(c.messages.map((m) => m.text)).not.toContain('只给 b 看');

    a.close();
    b.close();
    c.close();
  }, 40_000);

  it('rejects a room code that does not exist', async () => {
    const client = await connect('x', (k) => ({
      type: 'join',
      roomId: 'ZZZZZZZZ',
      name: 'x',
      ...k,
    }));
    await waitFor(() => client.errors.length > 0, 'error frame');
    expect(client.errors[0]).toContain('room_not_found');
    client.close();
  }, 20_000);

  it('enforces the member cap at the server, not in the client', async () => {
    const first = await connect('m0', (k) => ({ type: 'create', name: 'm0', ...k }));
    await waitFor(() => first.roomId !== null, 'first welcome');
    const roomId = first.roomId!;

    const others: Client[] = [];
    for (let i = 1; i < 10; i++) {
      const c = await connect(`m${i}`, (k) => ({ type: 'join', roomId, name: `m${i}`, ...k }));
      await waitFor(() => c.roomId !== null, `m${i} welcome`);
      others.push(c);
    }

    // The 11th is refused.
    const overflow = await connect('m10', (k) => ({ type: 'join', roomId, name: 'm10', ...k }));
    await waitFor(() => overflow.errors.length > 0, 'overflow rejected');
    expect(overflow.errors[0]).toContain('room_full');

    first.close();
    for (const c of others) c.close();
    overflow.close();
  }, 60_000);

  it('never stores message history: a reloaded client gets nothing', async () => {
    const a = await connect('a', (k) => ({ type: 'create', name: 'a', ...k }));
    await waitFor(() => a.roomId !== null, 'a welcome');
    const roomId = a.roomId!;

    const b = await connect('b', (k) => ({ type: 'join', roomId, name: 'b', ...k }));
    await waitFor(() => b.roomId !== null, 'b welcome');
    await waitFor(() => a.state === 'ready' && b.state === 'ready', 'ready');

    a.session!.send('这条消息不会留在服务器上');
    await waitFor(() => b.messages.length > 0, 'b got it');

    // A reconnecting client is a *new* member with a new identity, and it
    // receives no backlog because there is none.
    const again = await connect('b2', (k) => ({ type: 'join', roomId, name: 'b2', ...k }));
    await waitFor(() => again.roomId !== null, 'b2 welcome');

    expect(again.messages).toEqual([]);

    a.close();
    b.close();
    again.close();
  }, 40_000);
});
