/**
 * The relay server: Fastify + a WebSocket endpoint, plus static hosting of the
 * built web app.
 *
 * Responsibility split, deliberately narrow:
 *
 *   validates    shape of client frames, nothing about their contents
 *   routes       blind, verbatim, `to` or broadcast
 *   tracks       public keys, member count, epoch, idle deadline
 *   never        parses an envelope, sees a key, or stores a message
 *
 * There is no message history anywhere. A message that is not delivered to a
 * live socket is not delivered at all — which is also why the server cannot be
 * subpoenaed for one.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import fastifyWebsocket from '@fastify/websocket';
import Fastify from 'fastify';

import {
  MAX_MEMBERS,
  SWEEP_INTERVAL_MS,
  TTL_MS,
  TTL_REFRESH_THROTTLE_MS,
  type ServerMessage,
} from '@smn/protocol';

import { RoomRegistry, roomTag, type Room, type RoomMember, type RoomSocket } from './registry.js';
import { clientFrameSchema, type ClientFrame } from './schema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/* ------------------------------------------------------------ connection state */

interface Conn extends RoomSocket {
  id: string;
  roomId: string | null;
  memberId: string | null;
  /** Token bucket for relay frames: 40 burst, 20/s refill. */
  tokens: number;
  lastRefill: number;
}

interface ServerOptions {
  port?: number;
  host?: string;
  /** Serve the built SPA from this directory when it exists. */
  staticDir?: string;
  ttlMs?: number;
  logger?: boolean;
}

export interface RunningServer {
  app: ReturnType<typeof Fastify>;
  registry: RoomRegistry;
  url: string;
  port: number;
  close(): Promise<void>;
}

const RELAY_BURST = 40;
const RELAY_RATE_PER_SEC = 20;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

export async function startServer(options: ServerOptions = {}): Promise<RunningServer> {
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 256 * 1024,
    disableRequestLogging: true,
  });
  await app.register(fastifyWebsocket, {
    options: { maxPayload: 128 * 1024 },
  });

  const connections = new Map<string, Conn>();

  const registry = new RoomRegistry({
    ttlMs: options.ttlMs ?? TTL_MS,
    onEvent: (event) => {
      switch (event.kind) {
        case 'roster':
          broadcastRoster(event.room, event.reason);
          break;
        case 'relayed':
          forward(event.room, event.from, event.to, event.body);
          break;
        case 'closed':
          closeRoom(event.room, event.reason);
          break;
      }
    },
  });

  function send(conn: Conn, msg: ServerMessage): void {
    conn.send(JSON.stringify(msg));
  }

  function broadcastRoster(room: Room, reason: 'join' | 'leave' | 'expire'): void {
    const roster = registry.roster(room);
    for (const m of room.members.values()) {
      const conn = connections.get(m.id);
      if (!conn) continue;
      send(conn, {
        type: 'roster',
        roster,
        reason,
        selfId: m.id,
        expiresAt: room.expiresAt,
      });
    }
  }

  function forward(room: Room, from: string, to: string | null, body: string): void {
    const ts = Date.now();
    const frame = JSON.stringify({ type: 'relayed', from, body, ts } satisfies ServerMessage);
    if (to === null) {
      for (const m of room.members.values()) {
        if (m.id === from) continue;
        m.socket.send(frame);
      }
      return;
    }
    room.members.get(to)?.socket.send(frame);
  }

  function closeRoom(room: Room, reason: 'ttl' | 'empty'): void {
    for (const m of room.members.values()) {
      const conn = connections.get(m.id);
      if (!conn) continue;
      send(conn, { type: 'closed', reason });
      conn.roomId = null;
      conn.memberId = null;
      try {
        conn.close(1000, reason);
      } catch {
        // The socket may already be gone; nothing to do.
      }
      connections.delete(m.id);
    }
  }

  function takeToken(conn: Conn): boolean {
    const now = Date.now();
    const elapsed = (now - conn.lastRefill) / 1000;
    conn.lastRefill = now;
    conn.tokens = Math.min(RELAY_BURST, conn.tokens + elapsed * RELAY_RATE_PER_SEC);
    if (conn.tokens < 1) return false;
    conn.tokens -= 1;
    return true;
  }

  app.get('/healthz', async () => {
    const s = registry.stats();
    return { ok: true, rooms: s.rooms, members: s.members };
  });

  app.get('/api/limits', async () => ({
    maxMembers: MAX_MEMBERS,
    ttlMs: options.ttlMs ?? TTL_MS,
    sweepIntervalMs: SWEEP_INTERVAL_MS,
    refreshThrottleMs: TTL_REFRESH_THROTTLE_MS,
  }));

  app.get('/ws', { websocket: true }, (socket) => {
    const raw = socket as unknown as { send: (d: string) => void; close: (c?: number, r?: string) => void; on: (e: string, f: (...a: unknown[]) => void) => void };

    const conn: Conn = {
      id: randomUUID(),
      roomId: null,
      memberId: null,
      tokens: RELAY_BURST,
      lastRefill: Date.now(),
      send: (data: string) => {
        try {
          if (data !== '') raw.send(data);
        } catch {
          // Ignore writes to a socket that has already closed.
        }
      },
      close: (code?: number, reason?: string) => {
        try {
          raw.close(code, reason);
        } catch {
          // Same.
        }
      },
    };

    raw.on('message', (data: unknown) => {
      void handleFrame(conn, data);
    });

    raw.on('close', () => {
      detach(conn);
    });

    raw.on('error', () => {
      detach(conn);
    });
  });

  async function handleFrame(conn: Conn, data: unknown): Promise<void> {
    const text =
      typeof data === 'string'
        ? data
        : data instanceof Uint8Array
          ? new TextDecoder().decode(data)
          : null;
    if (text === null) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      send(conn, { type: 'error', code: 'bad_message', message: 'frame is not JSON' });
      return;
    }

    const result = clientFrameSchema.safeParse(parsed);
    if (!result.success) {
      send(conn, { type: 'error', code: 'bad_message', message: 'frame failed validation' });
      return;
    }

    const frame: ClientFrame = result.data;

    try {
      switch (frame.type) {
        case 'create': {
          if (conn.roomId) {
            send(conn, { type: 'error', code: 'bad_message', message: 'already in a room' });
            return;
          }
          const created = registry.create(conn, frame.name, frame.ek, frame.dh);
          if ('error' in created) {
            send(conn, { type: 'error', code: 'internal', message: 'could not allocate a room' });
            return;
          }
          attach(conn, created.room, created.self);
          break;
        }
        case 'join': {
          if (conn.roomId) {
            send(conn, { type: 'error', code: 'bad_message', message: 'already in a room' });
            return;
          }
          const joined = registry.join(frame.roomId, conn, frame.name, frame.ek, frame.dh);
          if ('error' in joined) {
            send(conn, {
              type: 'error',
              code: joined.error === 'full' ? 'room_full' : 'room_not_found',
              message: joined.error === 'full' ? 'room is full' : 'room not found',
            });
            return;
          }
          attach(conn, joined.room, joined.self);
          break;
        }
        case 'relay': {
          if (!conn.roomId || !conn.memberId) {
            send(conn, { type: 'error', code: 'relay_rejected', message: 'not in a room' });
            return;
          }
          if (!takeToken(conn)) {
            send(conn, { type: 'error', code: 'rate_limited', message: 'slow down' });
            return;
          }
          const ok = registry.relay(conn.roomId, conn.memberId, frame.to, frame.body);
          if (!ok) {
            send(conn, { type: 'error', code: 'relay_rejected', message: 'unknown recipient' });
            return;
          }
          registry.touch(conn.roomId);
          break;
        }
        case 'leave': {
          detach(conn);
          break;
        }
      }
    } catch (err) {
      app.log.error({ err }, 'frame handling failed');
      send(conn, { type: 'error', code: 'internal', message: 'internal error' });
    }
  }

  function attach(conn: Conn, room: Room, self: RoomMember): void {
    conn.roomId = room.id;
    conn.memberId = self.id;
    connections.set(self.id, conn);

    send(conn, {
      type: 'welcome',
      roomId: room.id,
      selfId: self.id,
      roster: registry.roster(room),
      ttlMs: options.ttlMs ?? TTL_MS,
      expiresAt: room.expiresAt,
    });

    // A `create` leaves the room with one member, and the creator needs the
    // roster event too so its own state machine advances; `join` already
    // broadcast from inside the registry.
    if (room.members.size === 1) {
      const roster = registry.roster(room);
      send(conn, {
        type: 'roster',
        roster,
        reason: 'join',
        selfId: self.id,
        expiresAt: room.expiresAt,
      });
    }
  }

  function detach(conn: Conn): void {
    const roomId = conn.roomId;
    const memberId = conn.memberId;
    conn.roomId = null;
    conn.memberId = null;
    if (!roomId || !memberId) return;
    connections.delete(memberId);
    registry.leave(roomId, memberId);
  }

  /* ------------------------------------------------------------ static hosting */

  const staticDir = options.staticDir;
  if (staticDir && existsSync(staticDir)) {
    app.get('/', async (_req, reply) => serveStatic(staticDir, 'index.html', reply));
    app.get('/*', async (req, reply) => {
      const url = (req.raw.url ?? '/').split('?')[0] ?? '/';
      const rel = url.replace(/^\/+/, '');
      const candidate = path.join(staticDir, rel);
      // Path traversal guard: the resolved path must stay under staticDir.
      if (!path.resolve(candidate).startsWith(path.resolve(staticDir))) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      const withIndex = rel === '' || rel.endsWith('/') ? path.join(rel, 'index.html') : rel;
      return serveStatic(staticDir, withIndex, reply);
    });
  }

  /* ------------------------------------------------------------ sweeper */

  const sweeper = setInterval(() => {
    registry.sweep();
  }, SWEEP_INTERVAL_MS);
  sweeper.unref();

  const port = options.port ?? Number(process.env.PORT ?? 8787);
  const host = options.host ?? '0.0.0.0';
  await app.listen({ port, host });

  const address = app.server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;

  return {
    app,
    registry,
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    async close() {
      clearInterval(sweeper);
      for (const conn of connections.values()) {
        try {
          conn.close(1001, 'server shutdown');
        } catch {
          // ignore
        }
      }
      connections.clear();
      await app.close();
    },
  };
}

async function serveStatic(
  root: string,
  rel: string,
  reply: { type: (t: string) => { send: (b: unknown) => unknown }; code: (n: number) => { send: (b: unknown) => unknown } },
): Promise<unknown> {
  const file = path.join(root, rel);
  const resolved = path.resolve(file);
  if (!resolved.startsWith(path.resolve(root))) {
    return reply.code(403).send({ error: 'forbidden' });
  }
  try {
    const body = await readFile(resolved);
    const ext = path.extname(resolved).toLowerCase();
    return reply.type(MIME[ext] ?? 'application/octet-stream').send(body);
  } catch {
    // SPA fallback: unknown paths get the app shell.
    try {
      const body = await readFile(path.join(root, 'index.html'));
      return reply.type(MIME['.html'] ?? 'text/html').send(body);
    } catch {
      return reply.code(404).send({ error: 'not found' });
    }
  }
}

export { roomTag };
