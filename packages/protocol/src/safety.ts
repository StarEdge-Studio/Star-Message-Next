/**
 * Human-verifiable safety code.
 *
 * Two renderings of the same 256-bit digest, because they are used in different
 * situations:
 *
 *   words   8 BIP39 words = 88 bits. Spoken over a phone, compared by eye.
 *   digits  12 groups of 5 decimal digits = 60 digits. Screenshot / OCR / read aloud.
 *
 * 88 bits is deliberately less than the full digest: the code only has to be
 * infeasible to *grind*, and a shorter code that people actually compare beats a
 * longer one they skip. An attacker who wants to swap a member in has to find a
 * roster whose code collides with the one people already verified — at 88 bits
 * that is out of reach, and at 60 digits likewise.
 *
 * The wordlist is pluggable so other languages can be added, but English is the
 * default and the only one shipped compiled in. Note that switching the wordlist
 * does *not* change the digest — only how it is displayed — so two users on
 * different wordlists can still compare the digit form.
 */
import { entropyToMnemonic } from '@scure/bip39';
import { wordlist as englishWordlist } from '@scure/bip39/wordlists/english.js';

export type WordlistId = 'english';

export interface SafetyCode {
  /** 8 words, space separated. */
  words: string;
  /** 12 groups of 5 digits, space separated. */
  digits: string;
}

const WORDLISTS: Record<WordlistId, string[]> = {
  english: englishWordlist,
};

export const DEFAULT_WORDLIST: WordlistId = 'english';

export const SAFETY_WORD_COUNT = 8;
export const SAFETY_DIGIT_GROUPS = 12;
export const SAFETY_DIGITS_PER_GROUP = 5;

/**
 * 8 BIP39 words from the first 16 bytes of the digest.
 *
 * BIP39 does not accept 88 bits of entropy (it must be a multiple of 32), so we
 * feed it the standard 128-bit path: 12 words carrying 132 bits = 128 entropy +
 * 4 checksum. The first 8 words then encode bits 0..87, i.e. 88 bits of entropy,
 * and we keep only those. Using the library's own encoding rather than slicing
 * bits by hand means the words are real BIP39 words from the real wordlist.
 */
export function safetyWords(digest: Uint8Array, wordlistId: WordlistId = DEFAULT_WORDLIST): string {
  const list = WORDLISTS[wordlistId];
  if (!list) throw new Error(`safety: unknown wordlist ${wordlistId}`);
  const entropy = digest.slice(0, 16);
  const mnemonic = entropyToMnemonic(entropy, list);
  return mnemonic.split(' ').slice(0, SAFETY_WORD_COUNT).join(' ');
}

/**
 * 12 groups of 5 decimal digits from the first 24 bytes of the digest.
 *
 * Each group is `u32be(digest[i*4 .. i*4+4]) mod 100000`, zero-padded, which
 * needs 12 * 4 = 48 bytes... but we only have 32. So: derive 48 bytes by
 * expanding the digest through HKDF first, so the groups are independent of the
 * words (no shared-bit correlation between the two renderings).
 */
export function safetyDigits(
  digest: Uint8Array,
  expand: (ikm: Uint8Array, n: number) => Uint8Array,
): string {
  const material = expand(digest, SAFETY_DIGIT_GROUPS * 4);
  const groups: string[] = [];
  const view = new DataView(material.buffer, material.byteOffset, material.byteLength);
  for (let i = 0; i < SAFETY_DIGIT_GROUPS; i++) {
    // Read unsigned: `<<` would produce a signed int32 and could go negative.
    const v = view.getUint32(i * 4, false);
    groups.push(String(v % 100000).padStart(SAFETY_DIGITS_PER_GROUP, '0'));
  }
  return groups.join(' ');
}

export function formatSafetyCode(code: SafetyCode): string {
  return `${code.words}\n${code.digits}`;
}
