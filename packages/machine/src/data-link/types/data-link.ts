import type { HelloRefusal, MachineHello } from '@mythori/shared/types/machine-link.ts';

export interface DataAddress {
  /** Scheme, host and port only, such as http://127.0.0.1:4100. */
  baseUrl: string;
  /** The launch token data checks on every request. */
  token: string;
}

/** How the machine stands to data while it follows it. */
export type LinkState =
  /** data took the hello, and the first event of this connection was read. */
  | { status: 'linked' }
  /** The link broke, for this reason; another try follows after a rest. */
  | { status: 'waiting'; reason: string; attempt: number }
  /** data does not take this machine; the following has ended. */
  | { status: 'refused'; reason: HelloRefusal };

export interface FollowSetup {
  address: DataAddress;
  hello: MachineHello;
  onState: (state: LinkState) => void;
}

export interface DataFollower {
  /** Ends the following: no state is told after it. A second call does nothing. */
  stop(): void;
}
