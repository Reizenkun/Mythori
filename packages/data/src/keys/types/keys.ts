import type { KeyObject } from 'node:crypto';

/** The key every model service's key is encrypted with. Node keeps its bytes and never prints them. */
export type MasterKey = KeyObject;

/** A service key as it is stored: its encrypted text, and its last characters to tell it apart. */
export interface EncryptedServiceKey {
  cipher: string;
  /** The key's last characters, or empty for a key too short to show any of it. */
  hint: string;
}

/**
 * Why a stored service key could not be read back: it is in no form this part writes, or it
 * was encrypted with another master key or changed after it was stored. Those two cannot be
 * told apart. Or it was read, and holds a character a request header cannot carry unchanged.
 */
export type KeyUnreadableReason = 'unknown_format' | 'not_authentic' | 'not_sendable';
