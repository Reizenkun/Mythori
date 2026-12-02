import { z } from 'zod';

// What the data module and the machine module agree on. The machine starts every conversation:
// it calls these paths on data, and data answers on the stream the machine opened.

export const MACHINE_HELLO_PATH = '/machine/hello';
export const MACHINE_EVENTS_PATH = '/machine/events';
export const MACHINE_PING_EVENT = 'ping';
// The stream pings this often, so that the machine can tell a quiet connection from a lost one.
export const MACHINE_PING_MS = 15_000;

// The version of this agreement. It alone decides whether a machine and a data work together: the
// program's version and the system come with the hello so that they can be shown, not judged.
export const MACHINE_CONTRACT = 1;

const MAX_HELLO_TEXT = 64;

export const machineHello = z.object({
  programVersion: z.string().min(1).max(MAX_HELLO_TEXT),
  system: z.string().min(1).max(MAX_HELLO_TEXT),
  contract: z.number().int().positive(),
});

export const helloRefusal = z.enum(['machine_older', 'machine_newer']);

export const helloAnswer = z.discriminatedUnion('compatible', [
  z.object({ compatible: z.literal(true) }),
  z.object({ compatible: z.literal(false), reason: helloRefusal }),
]);
