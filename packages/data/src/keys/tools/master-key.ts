import { createSecretKey, randomBytes } from 'node:crypto';
import type { MasterKey } from '../types/keys.ts';

// AES-256 takes a key of 32 bytes.
const MASTER_KEY_BYTES = 32;

/** The master key written as 64 hexadecimal characters, in either case, with nothing around them. */
export function masterKeyFromText(text: string): MasterKey {
  const bytes = Buffer.from(text, 'hex');
  // Node stops decoding at the first character that is not hexadecimal and drops an odd last
  // one, so only the bytes written back show that the whole text was read.
  const isWholeText = bytes.toString('hex') === text.toLowerCase();
  if (bytes.length !== MASTER_KEY_BYTES || !isWholeText) {
    throw new Error(
      `a master key is written as exactly ${MASTER_KEY_BYTES * 2} hexadecimal characters, with nothing before or after them`,
    );
  }
  return createSecretKey(bytes);
}

/** A new master key from the system's random source. */
export function randomMasterKey(): MasterKey {
  return createSecretKey(randomBytes(MASTER_KEY_BYTES));
}
