import type { AnyElysia } from 'elysia';
import type { LocalData } from '../../../src/location/types/location.ts';
import type { ListeningServer } from '../../../src/types/launch.ts';

/** The backend as its entry assembles it, in this process and over a temporary folder. */
export interface RealProgram {
  base: string;
  app: AnyElysia;
  server: ListeningServer;
  data: LocalData;
  /** What the backend, its data folder and PostgreSQL wrote to the journal, piece by piece. */
  journal: string[];
  /** The temporary folder that holds everything the program writes. */
  root: string;
}

export interface OutputCapture {
  text(): string;
  restore(): void;
}
