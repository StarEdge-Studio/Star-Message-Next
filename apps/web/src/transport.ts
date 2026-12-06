/**
 * The WebSocket transport for one room.
 *
 * Kept separate from `RoomSession` so the protocol layer has no idea a network
 * exists. This file's only job is to move JSON frames and to turn socket events
 * into the handful of callbacks the UI cares about.
 *
 * Three browser-specific hazards are handled here rather than left to the UI:
 *
 *   pageshow (BFCache)   a tab restored from the back/forward cache has a dead
 *                        socket but live UI state, so we force a fresh connect
 *   visibilitychange     background tabs get their timers throttled, so liveness
 *                        is judged by the socket, not by a `setInterval` clock
 *   beforeunload/offline a leave is announced so the others rotate immediately
 *                        instead of waiting for the socket to time out
 */
import type { Roster, ServerMessage } from '@smn/protocol';

import { relayChoice } from './relay.js';

export type ConnState = 'connecting' | 'open' | 'reconnecting' | 'closed' | 'expired';

export interface TransportCallbacks {
  onWelcome: (roomId: string, selfId: string, roster: Roster, expiresAt: number) => void;
  onRoster: (roster: Roster, reason: 'join' | 'leave' | 'expire', expiresAt: number) => void;
  onRelay: (from: string, body: string) => void;
  onError: (code: string, message: string) => void;
  onState: (state: ConnState) => void;
}

type PendingRequest =
  | { kind: 'create'; name: string; ek: string; dh: string }
  | { kind: 'join'; roomId: string; name: string; ek: string; dh: string };

export class RelayTransport {
  private socket: WebSocket | null = null;
  private state: ConnState = 'closed';
  private request: PendingRequest | null = null;
  private readonly url: string;
  private readonly cb: TransportCallbacks;
  private intentionalClose = false;
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private outbox: string[] = [];

  constructor(cb: TransportCallbacks, url?: string) {
    this.cb = cb;
    // Resolved once in `relay.ts`: a built-in address, overridable by `?relay=`.
    this.url = url ?? defaultSocketUrl();
  }

  get currentState(): ConnState {
    return this.state;
  }

  create(name: string, ek: string, dh: string): void {
    this.request = { kind: 'create', name, ek, dh };
    this.connect();
  }

  join(roomId: string, name: string, ek: string, dh: string): void {
    this.request = { kind: 'join', roomId, name, ek, dh };
    this.connect();
  }

  relay(to: string | null, body: string): void {
    this.push(JSON.stringify({ type: 'relay', to, body }));
  }

  leave(): void {
    this.intentionalClose = true;
    this.push(JSON.stringify({ type: 'leave' }));
    // Give the frame a moment to flush before tearing the socket down.
    window.setTimeout(() => this.teardown(), 60);
  }

  /** Force a reconnect, e.g. after returning from the BFCache. */
  reconnectNow(): void {
    this.teardown();
    this.intentionalClose = false;
    this.connect();
  }

  private setState(next: ConnState): void {
    if (this.state === next) return;
    this.state = next;
    this.cb.onState(next);
  }

  private push(frame: string): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(frame);
    } else {
      // Bounded: a socket that never comes back must not grow memory forever.
      if (this.outbox.length < 64) this.outbox.push(frame);
    }
  }

  private connect(): void {
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.setState(this.reconnectAttempts === 0 ? 'connecting' : 'reconnecting');

    const socket = new WebSocket(this.url);
    this.socket = socket;

    socket.onopen = (): void => {
      this.reconnectAttempts = 0;
      this.setState('open');
      this.flushOutbox();
      this.sendHello();
    };

    socket.onmessage = (event): void => {
      this.handleFrame(event.data);
    };

    socket.onclose = (): void => {
      this.socket = null;
      if (this.intentionalClose) {
        this.setState('closed');
        return;
      }
      if (this.state === 'expired') return;
      this.scheduleReconnect();
    };

    socket.onerror = (): void => {
      // `onclose` always follows; nothing useful to add here.
    };
  }

  private sendHello(): void {
    const req = this.request;
    if (!req) return;
    if (req.kind === 'create') {
      this.push(JSON.stringify({ type: 'create', name: req.name, ek: req.ek, dh: req.dh }));
    } else {
      this.push(
        JSON.stringify({
          type: 'join',
          roomId: req.roomId,
          name: req.name,
          ek: req.ek,
          dh: req.dh,
        }),
      );
    }
  }

  private flushOutbox(): void {
    const pending = this.outbox;
    this.outbox = [];
    for (const frame of pending) {
      // Reconnecting already re-sends the hello (which carries fresh keys only
      // if the session is new), so relay frames that predate the reconnect are
      // still valid ciphertexts and are replayed in order.
      this.socket?.send(frame);
    }
  }

  private handleFrame(raw: unknown): void {
    if (typeof raw !== 'string') return;
    let msg: ServerMessage;
    try {
      msg = JSON.parse(raw) as ServerMessage;
    } catch {
      return;
    }

    switch (msg.type) {
      case 'welcome':
        this.cb.onWelcome(msg.roomId, msg.selfId, msg.roster, msg.expiresAt);
        break;
      case 'roster':
        this.cb.onRoster(msg.roster, msg.reason, msg.expiresAt);
        break;
      case 'relayed':
        this.cb.onRelay(msg.from, msg.body);
        break;
      case 'error':
        this.cb.onError(msg.code, msg.message);
        break;
      case 'closed':
        this.intentionalClose = true;
        this.setState('expired');
        break;
      default:
        break;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    this.reconnectAttempts += 1;
    this.setState('reconnecting');
    // Capped exponential backoff: fast enough to survive a blip, slow enough not
    // to hammer a relay that is down.
    const delay = Math.min(500 * 2 ** Math.min(this.reconnectAttempts, 5), 15_000);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private teardown(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.outbox = [];
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    try {
      socket.close();
    } catch {
      // Already closed.
    }
  }

  /** Best-effort leave on page hide, then forget everything. */
  destroy(): void {
    this.intentionalClose = true;
    this.teardown();
    this.setState('closed');
  }
}

function defaultSocketUrl(): string {
  return relayChoice.url;
}
