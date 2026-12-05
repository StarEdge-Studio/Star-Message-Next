/**
 * Composition root for the protocol package.
 */
export { RoomSession } from './session.js';
export type {
  SessionEvents,
  SessionOptions,
  SessionState,
  ChatMessage,
  PeerState,
} from './session.js';

export { DoubleRatchet, MAX_SKIP } from './ratchet.js';
export type { RatchetMessage, RatchetHeader } from './ratchet.js';

export {
  SenderChainState,
  ReceivingChain,
  SenderKeyBook,
  SENDER_KEY_ROTATE_AFTER,
  seedId,
} from './senderkey.js';
export type { SenderKeyMessage } from './senderkey.js';

export { generateIdentity, pqxdhInitiate, pqxdhRespond } from './pqxdh.js';
export type { IdentitySecrets, InitiatorHandshake } from './pqxdh.js';

export {
  rosterDigest,
  rosterHash,
  identityFingerprint,
  safetyDigest,
  rosterHashFor,
} from './roster.js';

export { safetyWords, safetyDigits, formatSafetyCode, DEFAULT_WORDLIST } from './safety.js';
export type { SafetyCode, WordlistId } from './safety.js';

export { b64uDecode, b64uEncode } from './b64.js';

export * from './wire.js';
