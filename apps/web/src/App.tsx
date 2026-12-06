import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';

import type { ChatMessage } from '@smn/protocol';

import {
  BrandMark,
  IconCheck,
  IconCopy,
  IconFlame,
  IconLock,
  IconMoon,
  IconSend,
  IconSun,
} from './icons.js';
import { useRoom } from './useRoom.js';
import type { RelayView } from './relay.js';
import { applyThemeToDocument, detectInitialColorMode, type ColorMode } from './theme.js';

export function App(): ReactElement {
  const room = useRoom();
  const [colorMode, setColorMode] = useState<ColorMode>(detectInitialColorMode);

  useEffect(() => {
    applyThemeToDocument(colorMode);
  }, [colorMode]);

  const toggleColorMode = (): void => {
    setColorMode((m) => (m === 'dark' ? 'light' : 'dark'));
  };

  const inRoom = room.screen === 'room';

  return (
    <div className="backdrop">
      {inRoom ? (
        <Room
          room={room}
          colorMode={colorMode}
          onToggleColorMode={toggleColorMode}
        />
      ) : null}

      {room.screen === 'landing' || room.screen === 'joining' ? (
        <Landing
          busy={room.screen === 'joining'}
          error={room.error}
          relay={room.relay}
          colorMode={colorMode}
          onToggleColorMode={toggleColorMode}
          onCreate={room.create}
          onJoin={room.join}
          onDismissError={room.dismissError}
        />
      ) : null}

      {room.screen === 'ended' ? (
        <Ended colorMode={colorMode} onToggleColorMode={toggleColorMode} onRestart={room.leave} />
      ) : null}
    </div>
  );
}

/* ---------------------------------------------------------------- landing */

function ThemeToggle({
  mode,
  onToggle,
}: {
  mode: ColorMode;
  onToggle: () => void;
}): ReactElement {
  return (
    <div style={{ position: 'fixed', top: 16, right: 16, zIndex: 30 }}>
      <button
        type="button"
        className="icon-btn"
        onClick={onToggle}
        aria-label={mode === 'dark' ? '切换到浅色' : '切换到深色'}
      >
        {mode === 'dark' ? <IconSun /> : <IconMoon />}
      </button>
    </div>
  );
}

function Landing(props: {
  busy: boolean;
  error: string | null;
  relay: RelayView;
  colorMode: ColorMode;
  onToggleColorMode: () => void;
  onCreate: (name: string) => void;
  onJoin: (roomId: string, name: string) => void;
  onDismissError: () => void;
}): ReactElement {
  const [mode, setMode] = useState<'create' | 'join'>('create');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');

  const canSubmit =
    name.trim().length > 0 && (mode === 'create' || code.trim().length >= 4) && !props.busy;

  const submit = (): void => {
    if (!canSubmit) return;
    if (mode === 'create') props.onCreate(name.trim());
    else props.onJoin(code.trim(), name.trim());
  };

  return (
    <div className="center-shell">
      <ThemeToggle mode={props.colorMode} onToggle={props.onToggleColorMode} />

      <div className="center-card">
        <div className="emblem">
          <BrandMark size={54} />
        </div>

        <h1 className="display-title">{mode === 'create' ? '开一个房间' : '加入房间'}</h1>
        <p className="subtitle">
          消息在你的浏览器里加密，中继只转发它读不懂的密文。房间在一小时无活动后自动消失。
        </p>

        <RelayNotice relay={props.relay} />

        <div className="segmented" role="tablist" aria-label="新建或加入">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'create'}
            className={mode === 'create' ? 'active' : ''}
            onClick={() => setMode('create')}
            disabled={props.busy}
          >
            新建
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'join'}
            className={mode === 'join' ? 'active' : ''}
            onClick={() => setMode('join')}
            disabled={props.busy}
          >
            加入
          </button>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="name">
            你的名字
          </label>
          <input
            id="name"
            className="input"
            value={name}
            maxLength={24}
            placeholder="其他人会看到这个名字"
            autoComplete="off"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && mode === 'create') submit();
            }}
          />
        </div>

        {mode === 'join' ? (
          <div className="field">
            <label className="field-label" htmlFor="code">
              房间码
            </label>
            <input
              id="code"
              className="input mono"
              value={code}
              maxLength={16}
              placeholder="八位房间码"
              autoComplete="off"
              spellCheck={false}
              style={{ letterSpacing: '0.16em', textTransform: 'uppercase' }}
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit();
              }}
            />
          </div>
        ) : null}

        <button
          type="button"
          className="btn btn-primary btn-lg"
          style={{ width: '100%' }}
          onClick={submit}
          disabled={!canSubmit}
        >
          <IconLock />
          {props.busy ? '连接中…' : mode === 'create' ? '创建房间' : '进入房间'}
        </button>

        {props.error ? (
          <div className="subcard error" onClick={props.onDismissError} role="alert">
            {props.error}
          </div>
        ) : null}

        <div className="subcard">
          不需要账号，也没有验证码。刷新页面会重新入房并生成一个新身份，因此刷新后你看不到刷新前的消息——这是设计的一部分。
        </div>

        <div className="page-footer">
          页面代码构建自
          <span className="build-stamp" title={`构建于 ${__BUILD_TIME__}`}>
            {' '}
            {__BUILD_COMMIT__}
          </span>
          {'\u2002'}·{'\u2002'}中继 <span className="mono">{props.relay.host}</span>
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- relay */

/**
 * Which relay this page is using.
 *
 * Normally it is the address the build was made for, and saying so is enough. An
 * override is different in kind: it arrived inside the link, it can point at
 * somebody else's server, and the URL bar may not show it. So it becomes a
 * visible banner rather than a footnote — and it stays on screen while it is in
 * effect, in the room too.
 */
function RelayNotice({ relay }: { relay: RelayView }): ReactElement | null {
  if (relay.overridden) {
    return (
      <div className="subcard warn">
        <strong>这台中继是链接指定的，不是本页默认的。</strong>
        {relay.host}。房间码和消息都只经过它；它读不到内容，但仍能看到谁在何时发了多大的包。不确定来源就换一个链接。
      </div>
    );
  }

  if (relay.rejected !== null) {
    return (
      <div className="subcard">
        链接里的中继地址无效，已忽略：{relay.rejected}。正在使用 {relay.host}。
      </div>
    );
  }

  return null;
}

/* ---------------------------------------------------------------- room */

type RoomModel = ReturnType<typeof useRoom>;

function Room({
  room,
  colorMode,
  onToggleColorMode,
}: {
  room: RoomModel;
  colorMode: ColorMode;
  onToggleColorMode: () => void;
}): ReactElement {
  const blocked = room.sessionState === 'handshaking' || room.safetyChanged;
  const blockedReason =
    room.sessionState === 'handshaking'
      ? '正在建立密钥…'
      : room.safetyChanged
        ? '请先与其他人重新核对安全码…'
        : null;

  return (
    <div className="chat-app">
      <header className="chat-topbar">
        <div className="topbar-left">
          <BrandMark size={36} />
          <div className="topbar-title-group">
            <div className="topbar-title">星语</div>
            <div className="topbar-sub">
              <span className={`status-dot ${connTone(room)}`} />
              <span className="topbar-sub-text">{connLabel(room)}</span>
            </div>
          </div>
        </div>

        <div className="topbar-actions">
          <Countdown expiresAt={room.expiresAt} />
          <RoomCode code={room.roomId ?? ''} />
          <button
            type="button"
            className="icon-btn hide-xs"
            onClick={onToggleColorMode}
            aria-label="切换明暗主题"
          >
            {colorMode === 'dark' ? <IconSun /> : <IconMoon />}
          </button>
          <button type="button" className="btn btn-danger btn-sm" onClick={room.leave}>
            <IconFlame />
            <span className="hide-xs">离开</span>
          </button>
        </div>
      </header>

      <div className="chat-body">
        <main className="chat-main">
          <SafetyCard room={room} />

          {room.relay.overridden ? <RelayNotice relay={room.relay} /> : null}

          {room.conn === 'reconnecting' ? (
            <div className="banner">连接断开，正在重连…</div>
          ) : null}

          {room.sessionState === 'handshaking' &&
          room.roster &&
          room.roster.members.length > 1 ? (
            <div className="banner">
              正在与成员建立密钥（{room.peers.filter((p) => p.seeded).length}/
              {room.peers.length}）…
            </div>
          ) : null}

          {room.safetyChanged ? (
            <div className="banner blocking">
              成员名单已变化，安全码已更新。请与其他人重新核对后再发言。
            </div>
          ) : null}

          <MemberStrip room={room} />
          <MessageLog room={room} />
          <div className="typing-line">{typingLabel(room)}</div>
        </main>

        <Composer room={room} disabled={blocked} blockedReason={blockedReason} />

        <div className="chat-footer">
          中继看不到消息内容，只能看到谁在何时发了多大的包。 ·{' '}
          <span className="build-stamp" title={`构建于 ${__BUILD_TIME__}`}>
            {__BUILD_COMMIT__}
          </span>
        </div>
      </div>
    </div>
  );
}

function connTone(room: RoomModel): string {
  if (room.conn === 'expired' || room.conn === 'closed') return 'offline';
  if (room.sessionState === 'handshaking' || room.conn !== 'open') return 'waiting';
  return '';
}

function connLabel(room: RoomModel): string {
  const others = Math.max(0, (room.roster?.members.length ?? 1) - 1);
  if (room.conn === 'expired' || room.conn === 'closed') return '已断开';
  if (room.conn === 'reconnecting') return '正在重连…';
  if (room.sessionState === 'handshaking') {
    return `正在协商密钥 · ${room.peers.filter((p) => p.seeded).length}/${room.peers.length}`;
  }
  if (others === 0) return '等待其他人加入';
  return `${others} 人在线 · 端到端加密`;
}

/**
 * Time until the room is swept. It is a display of the *sliding* deadline the
 * server keeps pushing forward, so it can jump back up after a message — that is
 * the honest reading, not a countdown that lies.
 */
function Countdown({ expiresAt }: { expiresAt: number | null }): ReactElement | null {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 20_000);
    return () => window.clearInterval(t);
  }, []);

  if (expiresAt === null) return null;
  const left = Math.max(0, expiresAt - now);
  const mins = Math.floor(left / 60_000);
  const label = mins >= 60 ? `${Math.floor(mins / 60)}h${mins % 60}m` : `${mins}m`;

  return (
    <span className={`countdown-pill mono ${mins <= 10 ? 'warning' : ''}`} title="房间无活动多久后销毁">
      {label}
    </span>
  );
}

function RoomCode({ code }: { code: string }): ReactElement {
  const [copied, setCopied] = useState(false);
  const copy = (): void => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <button type="button" className="roomcode-chip" onClick={copy} title="复制房间码">
      {copied ? <IconCheck /> : <IconCopy />}
      {copied ? '已复制' : code}
    </button>
  );
}

function SafetyCard({ room }: { room: RoomModel }): ReactElement | null {
  if (!room.safety) return null;

  const confirmed = room.safetyConfirmed && room.sessionState === 'ready';
  const single = (room.roster?.members.length ?? 1) <= 1;

  return (
    <section className={`safety-card${room.safetyChanged ? ' changed' : ''}`}>
      <div className="safety-head">
        <span className="safety-title">安全码 · 第 {room.roster?.epoch ?? 0} 代</span>
        {single ? (
          <span className="pill pill-surface">等待其他人</span>
        ) : room.safetyChanged ? (
          <span className="pill pill-danger">待重新核对</span>
        ) : confirmed ? (
          <span className="pill pill-ok">已核对</span>
        ) : (
          <span className="pill pill-warn">待核对</span>
        )}
      </div>

      <div className="safety-words">{room.safety.words}</div>
      <div className="safety-digits">{room.safety.digits}</div>

      {!single ? (
        <div className="safety-actions">
          <button type="button" className="btn btn-surface btn-sm" onClick={room.confirmSafety}>
            <IconCheck />
            我已与其他成员核对一致
          </button>
          <span className="safety-hint">念出上面八个词，确认双方看到的一样</span>
        </div>
      ) : null}
    </section>
  );
}

function MemberStrip({ room }: { room: RoomModel }): ReactElement {
  return (
    <div className="partner-row">
      {room.peers.map((p) => (
        <span className="member" key={p.id} title={p.fingerprint}>
          <span className={`dot ${p.seeded ? 'ready' : 'pending'}`} />
          {p.name}
          {p.id === room.selfId ? '（你）' : ''}
        </span>
      ))}
    </div>
  );
}

function MessageLog({ room }: { room: RoomModel }): ReactElement {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [room.messages.length]);

  const rows = useMemo(() => {
    const out: ReactElement[] = [];
    let lastEpoch = -1;
    for (const m of room.messages) {
      if (m.epoch !== lastEpoch) {
        lastEpoch = m.epoch;
        out.push(
          <div className="msg-system" key={`e${m.epoch}`}>
            第 {m.epoch} 代密钥
          </div>,
        );
      }
      out.push(<Bubble key={m.id} msg={m} />);
    }
    return out;
  }, [room.messages]);

  return (
    <div className="messages-scroll" ref={ref}>
      <div className="messages-inner">
        {room.messages.length === 0 ? (
          <div className="empty-state">
            {room.sessionState === 'ready'
              ? '还没有消息。核对安全码之后开始吧。'
              : '正在建立加密信道…'}
          </div>
        ) : (
          rows
        )}
      </div>
    </div>
  );
}

function Bubble({ msg }: { msg: ChatMessage }): ReactElement {
  // Pin the locale: `[]` follows the browser's own, which turns a 24-hour
  // clock into "오전 01:51" on a machine set to Korean while the UI is Chinese.
  const time = new Date(msg.ts).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return (
    <div className={`msg-row ${msg.self ? 'self' : 'peer'}`}>
      <div className="msg-bubble">{msg.text}</div>
      <div className="msg-meta">
        <span>{msg.self ? '你' : msg.senderName}</span>
        <span>·</span>
        <span className="mono">{time}</span>
      </div>
    </div>
  );
}

function typingLabel(room: RoomModel): string {
  const names = room.typingPeers
    .map((id) => room.peers.find((p) => p.id === id)?.name)
    .filter((n): n is string => Boolean(n));
  if (names.length === 0) return '';
  if (names.length === 1) return `${names[0]} 正在输入…`;
  return `${names.slice(0, 2).join('、')} 正在输入…`;
}

function Composer({
  room,
  disabled,
  blockedReason,
}: {
  room: RoomModel;
  disabled: boolean;
  blockedReason: string | null;
}): ReactElement {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);

  const submit = (): void => {
    if (disabled || !text.trim()) return;
    room.send(text);
    setText('');
    ref.current?.focus();
  };

  // Grow with the content up to the CSS max-height, then scroll.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [text]);

  return (
    <div className="composer-wrap">
      <div className="composer-dock">
        <textarea
          ref={ref}
          className="composer-input"
          value={text}
          rows={1}
          placeholder={blockedReason ?? '输入消息，Enter 发送，Shift+Enter 换行'}
          disabled={disabled}
          onChange={(e) => {
            setText(e.target.value);
            room.notifyTyping();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <button
          type="button"
          className="send-fab"
          onClick={submit}
          disabled={disabled || !text.trim()}
          aria-label="发送"
        >
          <IconSend />
        </button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- ended */

function Ended({
  colorMode,
  onToggleColorMode,
  onRestart,
}: {
  colorMode: ColorMode;
  onToggleColorMode: () => void;
  onRestart: () => void;
}): ReactElement {
  return (
    <div className="center-shell">
      <ThemeToggle mode={colorMode} onToggle={onToggleColorMode} />
      <div className="center-card">
        <div className="emblem">
          <BrandMark size={54} />
        </div>
        <h1 className="display-title">房间已结束</h1>
        <p className="subtitle">
          房间因为长时间无活动已经销毁，或者你主动离开了。服务器上没有留下任何消息副本，所以没有可以恢复的东西。
        </p>
        <button type="button" className="btn btn-primary btn-lg" style={{ width: '100%' }} onClick={onRestart}>
          回到开始
        </button>
      </div>
    </div>
  );
}
