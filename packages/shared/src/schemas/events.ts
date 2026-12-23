import { z } from 'zod';
import { modelField } from './model-choices.ts';
import { runReport, runState } from './runs.ts';

/** The one channel of the jobs, runs and roles of a workspace. */
export const WORK_CHANNEL = 'work';

/** The channel of the lines of a workspace's projects. */
export const LINES_CHANNEL = 'lines';

const rowId = z.number().int().positive();

export const jobIdentity = z.object({ id: rowId, kind: z.string(), scope: z.string() });

// A stored event is written to the events table before it is sent, so a client that reconnects
// is sent what it missed. A fleeting one reaches only the clients listening at that moment, and
// has no id. A stored one comes without an id too when its commit brought no success: it may be
// stored or not. So a client rereads its snapshot on any event with no id, whatever its kind.
export const eventKinds = {
  'job.started': { isStored: false, payload: jobIdentity },
  'job.progress': { isStored: false, payload: jobIdentity },
  'job.ended': { isStored: false, payload: jobIdentity },
  'job.failed': {
    isStored: true,
    payload: z.object({
      id: rowId,
      kind: z.string(),
      scope: z.string(),
      code: z.string(),
      isFinal: z.boolean(),
    }),
  },
  'job.split': {
    isStored: true,
    payload: z.object({ id: rowId, halves: z.tuple([rowId, rowId]) }),
  },
  'run.state': { isStored: true, payload: z.object({ runId: rowId, state: runState }) },
  'run.report': { isStored: true, payload: z.object({ runId: rowId, report: runReport }) },
  // The two events of a role say only that its hold changed. A save of the role's settings and a
  // check of its service that passes remove a hold beside the calls that write one, so the two can
  // come in either order: a client reads the run's snapshot again and takes the hold from there,
  // never from the event.
  'role.hold': { isStored: true, payload: z.object({ field: modelField, reason: z.string() }) },
  'role.released': { isStored: true, payload: z.object({ field: modelField }) },
  // The translation of some lines of the scene changed: a job wrote a part of the scene, or a human
  // saved a line. It does not say which, so a page that shows the scene reads its lines again.
  'lines.changed': {
    isStored: false,
    payload: z.object({ projectId: z.string(), sceneId: z.string(), language: z.string() }),
  },
} as const;

/**
 * An event as the stream sends it; `createdAt` is in ms. `id` is null for a fleeting one and for
 * one that may be stored or not: a client rereads its snapshot on both.
 */
export const streamEvent = z.object({
  id: rowId.nullable(),
  channel: z.string(),
  type: z.string(),
  payload: z.unknown(),
  createdAt: z.number(),
});

// expired: the client's last event was already removed; unknown: the id is past the newest
// event or the table is empty, so it came from another database; unreadable: not an id.
export const eventsResetReason = z.enum(['expired', 'unknown', 'unreadable']);

export const eventsReset = z.object({ reason: eventsResetReason });

export const pingData = z.number();

// The database keeps no null character in a text and refuses a query that holds one.
const channelText = z.string().refine((text) => !text.includes('\u0000'), 'holds a null character');

// The server's query reader hands a comma list, an encoded comma and a repeated key over as a list.
export const eventsQuery = z.object({
  channels: z.union([channelText, z.array(channelText)]).optional(),
});
