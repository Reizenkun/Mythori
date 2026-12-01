import type { KeyObject } from 'node:crypto';

/** The key every model service's key is encrypted with. Node keeps its bytes and never prints them. */
export type MasterKey = KeyObject;
