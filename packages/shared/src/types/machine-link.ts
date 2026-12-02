import type { z } from 'zod';
import type { helloAnswer, helloRefusal, machineHello } from '../contract/machine-link.ts';

export interface MachineEvent {
  type: 'ping';
  at: number;
}

export type MachineHello = z.infer<typeof machineHello>;

export type HelloRefusal = z.infer<typeof helloRefusal>;

export type HelloAnswer = z.infer<typeof helloAnswer>;
