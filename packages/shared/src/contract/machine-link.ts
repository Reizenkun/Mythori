// What the data module and the machine module agree on. The machine starts every conversation:
// it calls these paths on data, and data answers on the stream the machine opened.

export const MACHINE_HELLO_PATH = '/machine/hello';
export const MACHINE_EVENTS_PATH = '/machine/events';
export const MACHINE_PING_EVENT = 'ping';
// The stream pings this often, so that the machine can tell a quiet connection from a lost one.
export const MACHINE_PING_MS = 15_000;
