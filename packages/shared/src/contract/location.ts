import { z } from 'zod';

// What the window and the backend agree on about the data folder: until one is chosen and its
// database opens, the window asks for it, and every request that needs the database is refused
// with a code that says why.

export const LOCATION_PATH = '/api/location';

// Far longer than a data folder may be, so that a long path is refused by the check with its
// limit, not as an invalid request; it only keeps a hostile body small.
export const MAX_FOLDER_TEXT = 1000;

// Kept as written: a trim here would also take white space a folder's name may end in, such as an
// ideographic space. The window strips the ASCII white space a paste brings along.
export const locationChoice = z.object({
  folder: z.string().min(1).max(MAX_FOLDER_TEXT),
});

/**
 * Why a choice recorded earlier is not used: its folder is gone, or the record cannot be read.
 */
export const earlierChoice = z.discriminatedUnion('problem', [
  z.object({ problem: z.literal('folder_missing'), folder: z.string() }),
  z.object({ problem: z.literal('record_unreadable'), reason: z.string() }),
]);

/**
 * Where the data folder stands: `needed` until one is chosen, with the folder the program offers
 * and why an earlier choice is not used, if there is one; `opening` while its database opens;
 * `ready`; `failed` with the reason the database did not open, or its folder could not be looked at.
 */
export const locationAnswer = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('needed'),
    suggested: z.string(),
    earlier: earlierChoice.nullable(),
  }),
  z.object({ state: z.literal('opening'), folder: z.string() }),
  z.object({ state: z.literal('ready'), folder: z.string() }),
  z.object({ state: z.literal('failed'), folder: z.string(), reason: z.string() }),
]);

/** A request that needs the database, while no data folder is chosen. */
export const LOCATION_NEEDED = 'location.needed';
/** A request that needs the database, while the database of the chosen folder opens. */
export const DATABASE_OPENING = 'database.opening';
/** A request that needs the database, after the database of the chosen folder did not open. */
export const DATABASE_FAILED = 'database.failed';
/** A choice while none is asked: the database opens or runs, or another choice is being checked. */
export const LOCATION_NOT_ASKED = 'location.not_asked';
/** A choice that passed its check, but whose record could not be written. */
export const LOCATION_NOT_RECORDED = 'location.not_recorded';

/** Why the check refuses a chosen folder: one code for each of its refusals. */
export const FOLDER_REFUSALS = [
  'location.not_absolute',
  'location.bad_name',
  'location.too_long',
  'location.program_folder',
  'location.service_folder',
  'location.not_a_folder',
  'location.not_writable',
  'location.not_checked',
] as const;
