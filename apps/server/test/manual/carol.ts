/**
 * A third participant, driven from Node against the same server the browsers
 * use. Run with `pnpm tsx apps/server/test/manual/carol.ts <ROOMCODE>`.
 *
 * It proves what two browser tabs cannot show on their own: a late joiner lands
 * in a new epoch and cannot read anything sent before it arrived, because the
 * sender chains it never received were rotated away.
 */
import { b64uEncode, generateIdentity, RoomSession } from '@smn/protocol';

const URL = process.env.WS_URL ?? 'ws://127.0.0.1:8787/ws';
const roomId = process.argv[2];
const name = process.argv[3] ?? 'Carol';

if (!roomId) {
  console.error('usage: tsx carol.ts <ROOMCODE> [name]');
  process.exit(2);
}

const identity = generateIdentity();
const socket = new WebSocket(URL);
const seen: string[] = [];
let session: RoomSession | null = null;

socket.addEventListener('open', () => {
  socket.send(
    JSON.stringify({
      type: 'join',
      roomId,
      name,
      ek: b64uEncode(identity.kemPublicKey),
      dh: b64uEncode(identity.dhPublicKey),
    }),
  );
});

socket.addEventListener('message', (event: MessageEvent) => {
  const msg = JSON.parse(String(event.data)) as Record<string, any>;

  if (msg['type'] === 'welcome') {
    session = new RoomSession({ roomId: String(msg['roomId']), selfId: String(msg['selfId']), selfName: name }, identity);
    session.on('send', (to, body) => socket.send(JSON.stringify({ type: 'relay', to, body })));
    session.on('message', (m) => seen.push(m.text));
    session.on('error', (e) => console.error(`[${name}] error:`, e.message));
    session.on('state', (state) => {
      if (state !== 'ready' || !session) return;
      const roster = session.currentRoster!;
      console.log(`[${name}] ready at epoch ${roster.epoch}`);
      console.log(`[${name}] members: ${roster.members.map((m) => m.name).join(', ')}`);
      console.log(`[${name}] safety: ${session.safetyCode().words}`);
      console.log(`[${name}] history visible on arrival: ${JSON.stringify(seen)}`);

      setTimeout(() => session?.send(`我是 ${name}，刚进来`), 300);
      setTimeout(() => {
        console.log(`[${name}] history after everyone talked: ${JSON.stringify(seen)}`);
        socket.close();
        process.exit(0);
      }, 3500);
    });
    session.acceptRoster(msg['roster'], 'join');
    return;
  }

  if (msg['type'] === 'roster') return void session?.acceptRoster(msg['roster'], msg['reason']);
  if (msg['type'] === 'relayed') return void session?.receive(String(msg['from']), String(msg['body']));
  if (msg['type'] === 'error') {
    console.error(`[${name}] server refused:`, msg['code'], msg['message']);
    process.exit(1);
  }
});

socket.addEventListener('error', () => {
  console.error(`[${name}] socket error`);
  process.exit(1);
});

setTimeout(() => {
  console.error(`[${name}] timed out`);
  process.exit(1);
}, 20_000);
