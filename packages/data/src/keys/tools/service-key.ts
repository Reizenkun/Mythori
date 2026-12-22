import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { EncryptedServiceKey, KeyUnreadableReason, MasterKey } from '../types/keys.ts';

const CIPHER_ALGORITHM = 'aes-256-gcm';
// GCM's own vector length; a fresh one for every encryption, so one key never encrypts the same way twice.
const VECTOR_BYTES = 12;
// Pinned on decrypt as well: a shorter tag would be accepted otherwise and is easier to forge.
const TAG_BYTES = 16;
// Names the layout, so a later one can be told from this one.
const CIPHER_PREFIX = 'v1:';
const HINT_CHARACTERS = 4;
// A shorter key would show too much of itself in its hint.
const SHORTEST_HINTED_KEY_CHARACTERS = 8;

const MESSAGES: Record<KeyUnreadableReason, string> = {
  unknown_format: 'the stored service key is not in a known form',
  not_authentic:
    'the stored service key was encrypted with another master key, or was changed after it was stored',
  not_sendable:
    'the stored service key holds a character a request header cannot carry; enter the key again',
};

/** A stored service key that cannot be read back. Its message never holds the key or the stored text. */
export class KeyUnreadableError extends Error {
  readonly reason: KeyUnreadableReason;

  constructor(reason: KeyUnreadableReason, options?: ErrorOptions) {
    super(MESSAGES[reason], options);
    this.name = 'KeyUnreadableError';
    this.reason = reason;
  }
}

/** Encrypts the service key with the master key: `v1:` and the base64 of vector, ciphertext and tag. */
export function encryptServiceKey(masterKey: MasterKey, serviceKey: string): EncryptedServiceKey {
  const vector = randomBytes(VECTOR_BYTES);
  const cipher = createCipheriv(CIPHER_ALGORITHM, masterKey, vector, { authTagLength: TAG_BYTES });
  const ciphertext = Buffer.concat([cipher.update(serviceKey, 'utf8'), cipher.final()]);
  const stored = Buffer.concat([vector, ciphertext, cipher.getAuthTag()]);
  return { cipher: `${CIPHER_PREFIX}${stored.toString('base64')}`, hint: hintOf(serviceKey) };
}

/** The service key a stored text holds, read with the master key it was encrypted with. */
export function decryptServiceKey(masterKey: MasterKey, cipher: string): string {
  const stored = storedBytesOf(cipher);
  const vector = stored.subarray(0, VECTOR_BYTES);
  const ciphertext = stored.subarray(VECTOR_BYTES, stored.length - TAG_BYTES);
  const tag = stored.subarray(stored.length - TAG_BYTES);
  try {
    const decipher = createDecipheriv(CIPHER_ALGORITHM, masterKey, vector, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAuthTag(tag);
    const serviceKey = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return serviceKey.toString('utf8');
  } catch (error) {
    throw new KeyUnreadableError('not_authentic', { cause: error });
  }
}

function storedBytesOf(cipher: string): Buffer {
  if (!cipher.startsWith(CIPHER_PREFIX)) {
    throw new KeyUnreadableError('unknown_format');
  }
  const base64 = cipher.slice(CIPHER_PREFIX.length);
  const stored = Buffer.from(base64, 'base64');
  // Node's decoder skips characters it cannot read, takes the URL-safe alphabet, does without
  // padding and ignores unused bits, so only the text written back shows that the stored text is
  // exactly what encryptServiceKey writes.
  const isWholeText = stored.toString('base64') === base64;
  if (!isWholeText) {
    throw new KeyUnreadableError('unknown_format');
  }
  if (stored.length < VECTOR_BYTES + TAG_BYTES) {
    throw new KeyUnreadableError('unknown_format');
  }
  return stored;
}

// Counted in code points, so a character outside the basic plane is never cut in half.
function hintOf(serviceKey: string): string {
  const characters = Array.from(serviceKey);
  if (characters.length < SHORTEST_HINTED_KEY_CHARACTERS) {
    return '';
  }
  return characters.slice(-HINT_CHARACTERS).join('');
}
