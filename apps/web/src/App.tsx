import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';

import type { ChatMessage } from '@smn/protocol';

import { useRoom } from './useRoom.js';
import type { RelayView } from './relay.js';

export function App(): ReactElement {
  const room = useRoom();

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          Star Message <small>一次性加密对话</small>
        </div>
        <div className="spacer" />
        {room.roomId ? (
          <>
            <RoomCode code={room.roomId} />
            <button className="ghost" onClick={room.leave} title="离开房间">
              离开
            </button>
          </>
        ) : null}
      </header>

      {room.screen === 'landing' || room.screen === 'joining' ? (
        <Landing
          busy={room.screen === 'joining'}
          error={room.error}
          conn={room.conn}
          relay={room.relay}
          onCreate={room.create}
          onJoin={room.join}
          onDismissError={room.dismissError}
        />
      ) : null}

      {room.screen === 'room' ? (
        <Room room={room} />
      ) : null}

      {room.screen === 'ended' ? <Ended onRestart={room.leave} /> : null}
    </div>
  );
}

/* ---------------------------------------------------------------- landing */

function Landing(props: {
  busy: boolean;
  error: string | null;
  conn: string;
  relay: RelayView;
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
    <main className="landing">
      <div className="card">
        <h1>{mode === 'create' ? '开一个房间' : '加入房间'}</h1>
        <p className="lead">
          消息在浏览器里加密，服务器只负责转发它看不懂的密文。房间在一小时无活动后自动消失。
        </p>

        <RelayNotice relay={props.relay} />

        <div className="tabs" role="tablist">
          <button
            className={mode === 'create' ? 'active' : ''}
            onClick={() => setMode('create')}
            disabled={props.busy}
          >
            新建
          </button>
          <button
            className={mode === 'join' ? 'active' : ''}
            onClick={() => setMode('join')}
            disabled={props.busy}
          >
            加入
          </button>
        </div>

        <div className="field">
          <label htmlFor="name">你的名字</label>
          <input
            id="name"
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
            <label htmlFor="code">房间码</label>
            <input
              id="code"
              value={code}
              maxLength={16}
              placeholder="八位房间码"
              autoComplete="off"
              spellCheck={false}
              className="mono"
              style={{ letterSpacing: '0.16em', textTransform: 'uppercase' }}
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit();
              }}
            />
          </div>
        ) : null}

        <div className="row">
          <button className="primary" onClick={submit} disabled={!canSubmit} style={{ flex: 1 }}>
            {props.busy ? '连接中…' : mode === 'create' ? '创建房间' : '进入房间'}
          </button>
        </div>

        {props.error ? (
          <div className="error" onClick={props.onDismissError}>
            {props.error}
          </div>
        ) : null}

        <p className="hint">
          不需要账号。刷新页面会重新入房并生成新身份，因此刷新后你看不到刷新前的消息——这是设计的一部分。
        </p>
        <div className="footer-note">
          页面代码构建自
          <span className="build-stamp" title={`构建于 ${__BUILD_TIME__}`}>
            {' '}
            {__BUILD_COMMIT__}
          </span>
          ｜中继 <span className="mono">{props.relay.host}</span>
        </div>
      </div>
    </main>
  );
}

/* ---------------------------------------------------------------- relay */

/**
 * Which relay this page is using.
 *
 * Normally it is the address the build was made for, and saying so is enough. An
 * override is different in kind: it arrived inside the link, it can point at
 * somebody else's server, and the URL bar may not show it. So it becomes a
 * visible, dismissable-by-pressing-nothing warning rather than a footnote — and
 * it stays on screen while it is in effect, in the room too.
 */
function RelayNotice({ relay }: { relay: RelayView }): ReactElement | null {
  if (relay.overridden) {
    return (
      <div className="relay-notice warn">
        <strong>这台中继是链接指定的，不是本页默认的。</strong>
        <span>
          {relay.host}。房间码和消息都只经过它；它读不到内容，但仍能看到谁在何时发了多大的包。不确定来源就换一个链接。
        </span>
      </div>
    );
  }

  if (relay.rejected !== null) {
    return (
      <div className="relay-notice">
        <span>链接里的中继地址无效，已忽略：{relay.rejected}。正在使用 {relay.host}。</span>
      </div>
    );
  }

  return null;
}

/* ---------------------------------------------------------------- room */

type RoomModel = ReturnType<typeof useRoom>;

function Room({ room }: { room: RoomModel }): ReactElement {
  const blocked = room.sessionState === 'handshaking' || room.safetyChanged;
  const placeholder =
    room.sessionState === 'handshaking'
      ? '正在建立密钥…'
      : room.safetyChanged
        ? '请先与其他人重新核对安全码…'
        : null;

  return (
    <>
      <SafetyPanel room={room} />
      <RelayNotice relay={room.relay} />
      {room.conn === 'reconnecting' ? (
        <div className="banner">连接断开，正在重连…</div>
      ) : null}
      {room.sessionState === 'handshaking' && room.roster && room.roster.members.length > 1 ? (
        <div className="banner">正在与成员建立密钥（{room.peers.filter((p) => p.seeded).length}/{room.peers.length}）…</div>
      ) : null}
      {room.safetyChanged ? (
        <div className="banner blocking">
          成员名单已变化，安全码已更新。请与其他人重新核对后再发言。
        </div>
      ) : null}

      <MemberStrip room={room} />
      <MessageLog room={room} />
      <div className="typing">{typingLabel(room)}</div>
      <Composer room={room} disabled={blocked} blockedReason={placeholder} />
      <div className="footer-note">
        服务器看不到消息内容，只能看到谁在何时发了多大的包。
        <span className="build-stamp" title={`构建于 ${__BUILD_TIME__}`}>
          {' '}
          · {__BUILD_COMMIT__}
        </span>
      </div>
    </>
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
    <button className="roomcode" onClick={copy} title="复制房间码">
      {copied ? '已复制' : code}
    </button>
  );
}

function SafetyPanel({ room }: { room: RoomModel }): ReactElement | null {
  if (!room.safety) return null;

  const confirmed = room.safetyConfirmed && room.sessionState === 'ready';
  const single = (room.roster?.members.length ?? 1) <= 1;

  return (
    <section className={`safety${room.safetyChanged ? ' changed' : ''}`}>
      <div className="safety-head">
        <span className="safety-title">安全码 · 第 {room.roster?.epoch ?? 0} 代</span>
        {single ? (
          <span className="pill">等待其他人</span>
        ) : room.safetyChanged ? (
          <span className="pill warn">待重新核对</span>
        ) : confirmed ? (
          <span className="pill ok">已核对</span>
        ) : (
          <span className="pill">待核对</span>
        )}      </div>

      <div className="safety-words">{room.safety.words}</div>
      <div className="safety-digits">{room.safety.digits}</div>

      {!single ? (
        <div className="safety-actions">
          <button className="ghost" onClick={room.confirmSafety}>
            我已与其他成员核对一致
          </button>
          <span className="hint" style={{ marginTop: 0 }}>
            念出上面八个词，确认双方看到的一样
          </span>
        </div>
      ) : null}
    </section>
  );
}

function MemberStrip({ room }: { room: RoomModel }): ReactElement {
  return (
    <div className="members">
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
          <div className="epoch-divider" key={`e${m.epoch}`}>
            第 {m.epoch} 代密钥
          </div>,
        );
      }
      out.push(<Bubble key={m.id} msg={m} />);
    }
    return out;
  }, [room.messages]);

  return (
    <div className="log" ref={ref}>
      {room.messages.length === 0 ? (
        <div style={{ margin: 'auto', color: 'var(--text-faint)', fontSize: 13 }}>
          还没有消息。核对安全码之后开始吧。
        </div>
      ) : (
        rows
      )}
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
    <div className={`msg${msg.self ? ' self' : ''}`}>
      <div className="msg-meta">
        {msg.self ? '你' : msg.senderName} · {time}
      </div>
      <div className="msg-body">{msg.text}</div>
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

  return (
    <div className="composer">
      <textarea
        ref={ref}
        value={text}
        rows={1}
        placeholder={
          blockedReason ?? '输入消息，Enter 发送，Shift+Enter 换行'
        }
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
      <button className="primary" onClick={submit} disabled={disabled || !text.trim()}>
        发送
      </button>
    </div>
  );
}

/* ---------------------------------------------------------------- ended */

function Ended({ onRestart }: { onRestart: () => void }): ReactElement {
  return (
    <main className="landing">
      <div className="card">
        <h1>房间已结束</h1>
        <p className="lead">
          房间因为长时间无活动已经销毁，或者你主动离开了。服务器上没有留下任何消息副本，所以没有可以恢复的东西。
        </p>
        <button className="primary" onClick={onRestart} style={{ width: '100%' }}>
          回到开始
        </button>
      </div>
    </main>
  );
}
