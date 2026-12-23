import type { AnyElysia } from 'elysia';
import type { LocalData } from '../../../src/location/types/location.ts';
import type { ListeningServer } from '../../../src/types/launch.ts';

/**
 * The backend's parts put together as its entry does, by a copy of those lines: the holder of the
 * local data, whose opener starts the queue's loop on the database with the kinds of the entry and
 * those the journey gives it, the app of buildApp, the listener. What the entry starts beside them
 * is not here: its watch of process faults, its own lines, its orderly stop, the user machine's link
 * to data, and any part it starts later that has no route. The orderly stop waits for its line on
 * standard input (whenStopAsked), closes the listener, stops the queue's loop and closes the
 * database, each under a limit (runStop); all of them write to the journal. The journey closes the
 * server and then the data by hand instead; the close of the data stops the loop before it closes
 * the database. The link (followData) journals its changes, and a break's line may hold data's own
 * text: those lines are not searched for a service's key.
 */
export interface RealProgram {
  base: string;
  app: AnyElysia;
  server: ListeningServer;
  data: LocalData;
  /** What the backend, the data folder's holder and PostgreSQL wrote through the journal function. */
  journal: string[];
  /** The fenced folder inside the temporary one; it holds everything the program writes. */
  root: string;
}

export interface OutputCapture {
  text(): string;
  restore(): void;
}
