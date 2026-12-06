/**
 * Wiring between the transport and the session.
 *
 * The one ordering subtlety: the server assigns our member id in `welcome`, and
 * the session needs that id for its associated data. So the identity is created
 * first (it is what we advertise), the socket says hello, and only when the
 * welcome arrives is the session constructed with that identity and id.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  b64uEncode,
  RoomSession,
  type ChatMessage,
  type PeerState,
  type Roster,
  type SafetyCode,
  type SessionState,
} from '@smn/protocol';
import { generateIdentity, type IdentitySecrets } from '@smn/protocol';

import { RelayTransport, type ConnState } from './transport.js';
import { RELAY_VIEW, type RelayView } from './relay.js';

export type Screen = 'landing' | 'joining' | 'room' | 'ended';

/**
 * How long "create" or "join" may sit on "connecting…" before we admit the
 * relay is not answering. The transport retries forever by design, so this is
 * the only thing that turns a dead relay into a message instead of a hang.
 */
const CONNECT_TIMEOUT_MS = 10_000;

export interface RoomView {
  screen: Screen;
  conn: ConnState;
  sessionState: SessionState;
  roomId: string | null;
  selfId: string | null;
  roster: Roster | null;
  peers: PeerState[];
  messages: ChatMessage[];
  safety: SafetyCode | null;
  expiresAt: number | null;
  /** The safety code changed and has not been re-confirmed by this user. */
  safetyChanged: boolean;
  /** This user pressed "I compared it" for the current epoch's code. */
  safetyConfirmed: boolean;
  typingPeers: string[];
  error: string | null;
  /** Which relay this page is talking to, and whether that was overridden. */
  relay: RelayView;
  create(name: string): void;
  join(roomId: string, name: string): void;
  send(text: string): void;
  notifyTyping(): void;
  confirmSafety(): void;
  leave(): void;
  dismissError(): void;
}

export function useRoom(): RoomView {
  const [screen, setScreen] = useState<Screen>('landing');
  const [conn, setConn] = useState<ConnState>('closed');
  const [sessionState, setSessionState] = useState<SessionState>('idle');
  const [roomId, setRoomId] = useState<string | null>(null);
  const [selfId, setSelfId] = useState<string | null>(null);
  const [roster, setRoster] = useState<Roster | null>(null);
  const [peers, setPeers] = useState<PeerState[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [safety, setSafety] = useState<SafetyCode | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [safetyChanged, setSafetyChanged] = useState(false);
  const [safetyConfirmed, setSafetyConfirmed] = useState(false);
  const [typingPeers, setTypingPeers] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const transportRef = useRef<RelayTransport | null>(null);
  const connectDeadlineRef = useRef<number | null>(null);
  const sessionRef = useRef<RoomSession | null>(null);
  const identityRef = useRef<IdentitySecrets | null>(null);
  const confirmedRef = useRef<string | null>(null);
  const previousEpochRef = useRef<number | null>(null);
  const typingTimers = useRef(new Map<string, number>());
  const unsubscribers = useRef<Array<() => void>>([]);

  const clearConnectDeadline = useCallback((): void => {
    if (connectDeadlineRef.current !== null) {
      window.clearTimeout(connectDeadlineRef.current);
      connectDeadlineRef.current = null;
    }
  }, []);

  /**
   * The transport retries with backoff and never gives up, which is right for a
   * blip and wrong for a relay that simply is not there. Without this, pressing
   * "create" against an unreachable relay leaves the button on "connecting…"
   * forever — no error, no way back. The screenshot that caught this was a
   * GitHub Pages deploy with no `RELAY_URL` configured, which is exactly the
   * case the README promises will "fail loudly".
   */
  const armConnectDeadline = useCallback(
    (relayHost: string): void => {
      clearConnectDeadline();
      connectDeadlineRef.current = window.setTimeout(() => {
        connectDeadlineRef.current = null;
        // Stop the transport too: it would otherwise keep retrying in the
        // background while the user is back on the landing screen.
        transportRef.current?.destroy();
        transportRef.current = null;
        identityRef.current = null;
        setError(
          `连不上中继 ${relayHost}（${CONNECT_TIMEOUT_MS / 1000} 秒内没有回应）。它可能没在运行，或者这个地址不对。`,
        );
        setScreen('landing');
      }, CONNECT_TIMEOUT_MS);
    },
    [clearConnectDeadline],
  );

  const cleanup = useCallback((): void => {
    for (const off of unsubscribers.current) off();
    unsubscribers.current = [];
    for (const t of typingTimers.current.values()) window.clearTimeout(t);
    typingTimers.current.clear();
    clearConnectDeadline();
    sessionRef.current?.close('empty');
    sessionRef.current = null;
    transportRef.current?.destroy();
    transportRef.current = null;
    identityRef.current = null;
    previousEpochRef.current = null;
  }, [clearConnectDeadline]);

  useEffect(() => cleanup, [cleanup]);

  /* ------------------------------------------------------------ session wiring */

  const attachSession = useCallback(
    (identity: IdentitySecrets, id: string, name: string, rid: string): RoomSession => {
      const session = new RoomSession({ roomId: rid, selfId: id, selfName: name }, identity);

      unsubscribers.current.push(
        session.on('send', (to, body) => transportRef.current?.relay(to, body)),
        session.on('state', (s) => setSessionState(s)),
        session.on('roster', (r) => setRoster(r)),
        session.on('peers', (p) => setPeers(p)),
        session.on('message', (m) => setMessages((prev) => [...prev, m])),
        session.on('error', (e) => setError(e.message)),
        session.on('typing', (peerId, on) => {
          setTypingPeers((prev) => {
            const next = new Set(prev);
            if (on) next.add(peerId);
            else next.delete(peerId);
            return [...next];
          });
          const timers = typingTimers.current;
          const existing = timers.get(peerId);
          if (existing !== undefined) window.clearTimeout(existing);
          if (on) {
            // Self-clearing: a typing indicator must not stick when the peer
            // closes its tab mid-keystroke.
            timers.set(
              peerId,
              window.setTimeout(() => {
                setTypingPeers((prev) => prev.filter((p) => p !== peerId));
                timers.delete(peerId);
              }, 4000),
            );
          }
        }),
        session.on('closed', () => setScreen('ended')),
        session.on('safetyCode', (code, epoch) => {
          setSafety(code);
          // A code we have not confirmed yet, at an epoch we did not start in,
          // blocks sending until a human says they compared it. The very first
          // code of a fresh join is not "changed" — there is nothing to compare
          // it against yet — but it still starts unconfirmed.
          //
          // Compare *epochs*, not words: one epoch emits its code more than once
          // (welcome, then the roster frame that follows it), and identical
          // words arriving twice is not a roster change.
          const key = `${rid}:${epoch}`;
          if (confirmedRef.current !== key) {
            setSafetyConfirmed(false);
            if (previousEpochRef.current !== null) {
              setSafetyChanged(previousEpochRef.current !== epoch);
            }
          }
          previousEpochRef.current = epoch;
        }),
      );

      sessionRef.current = session;
      return session;
    },
    [],
  );

  /* ------------------------------------------------------------ transport wiring */

  const makeTransport = useCallback(
    (identity: IdentitySecrets, name: string): RelayTransport => {
      const transport = new RelayTransport({
        onWelcome: (rid, id, r, exp) => {
          clearConnectDeadline();
          setRoomId(rid);
          setSelfId(id);
          setRoster(r);
          setExpiresAt(exp);
          setScreen('room');
          const session = attachSession(identity, id, name, rid);
          session.acceptRoster(r, 'join');
        },
        onRoster: (r, reason, exp) => {
          setExpiresAt(exp);
          sessionRef.current?.acceptRoster(r, reason);
        },
        onRelay: (from, body) => {
          sessionRef.current?.receive(from, body);
        },
        onError: (code, message) => {
          // The relay answered, so it is reachable — the deadline has done its job.
          clearConnectDeadline();
          setError(`${code}: ${message}`);
          if (code === 'room_not_found' || code === 'room_full') {
            setScreen('landing');
          }
        },
        onState: (s) => {
          setConn(s);
          if (s === 'expired') setScreen('ended');
        },
      });
      transportRef.current = transport;
      return transport;
    },
    [attachSession, clearConnectDeadline],
  );

  /* ------------------------------------------------------------ actions */

  const create = useCallback(
    (name: string): void => {
      cleanup();
      setError(null);
      setScreen('joining');
      setMessages([]);
      setSafety(null);
      setSafetyChanged(false);
      confirmedRef.current = null;

      const identity = generateIdentity();
      identityRef.current = identity;
      const transport = makeTransport(identity, name);
      armConnectDeadline(RELAY_VIEW.host);
      transport.create(name, b64uEncode(identity.kemPublicKey), b64uEncode(identity.dhPublicKey));
    },
    [armConnectDeadline, cleanup, makeTransport],
  );

  const join = useCallback(
    (room: string, name: string): void => {
      cleanup();
      setError(null);
      setScreen('joining');
      setMessages([]);
      setSafety(null);
      setSafetyChanged(false);
      confirmedRef.current = null;

      const identity = generateIdentity();
      identityRef.current = identity;
      const transport = makeTransport(identity, name);
      armConnectDeadline(RELAY_VIEW.host);
      transport.join(
        room.trim().toUpperCase(),
        name,
        b64uEncode(identity.kemPublicKey),
        b64uEncode(identity.dhPublicKey),
      );
    },
    [armConnectDeadline, cleanup, makeTransport],
  );

  const send = useCallback((text: string): void => {
    const trimmed = text.trim();
    if (!trimmed) return;
    try {
      sessionRef.current?.send(trimmed);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const notifyTyping = useCallback((): void => {
    sessionRef.current?.sendTyping(true);
  }, []);

  const confirmSafety = useCallback((): void => {
    const epoch = sessionRef.current?.currentRoster?.epoch;
    const rid = roomId;
    if (epoch === undefined || rid === null) return;
    confirmedRef.current = `${rid}:${epoch}`;
    setSafetyChanged(false);
    setSafetyConfirmed(true);
  }, [roomId]);

  const leave = useCallback((): void => {
    transportRef.current?.leave();
    cleanup();
    setScreen('ended');
  }, [cleanup]);

  const dismissError = useCallback((): void => setError(null), []);

  /* ------------------------------------------------------------ browser hazards */

  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent): void => {
      // Restored from the back/forward cache: the socket is dead but the UI is
      // not, so reconnect rather than showing a room that can never speak.
      if (event.persisted && transportRef.current) transportRef.current.reconnectNow();
    };
    const onHide = (): void => {
      transportRef.current?.leave();
    };
    const onOnline = (): void => {
      if (transportRef.current) transportRef.current.reconnectNow();
    };

    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('online', onOnline);
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('pagehide', onHide);
    };
  }, []);

  return {
    screen,
    conn,
    sessionState,
    roomId,
    selfId,
    roster,
    peers,
    messages,
    safety,
    expiresAt,
    safetyChanged,
    safetyConfirmed,
    typingPeers,
    error,
    relay: RELAY_VIEW,
    create,
    join,
    send,
    notifyTyping,
    confirmSafety,
    leave,
    dismissError,
  };
}
