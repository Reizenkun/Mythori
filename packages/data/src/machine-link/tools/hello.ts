import type { HelloAnswer, MachineHello } from '@mythori/shared/types/machine-link.ts';

/** Whether a machine can work with this data: their contract numbers alone decide. */
export function judgeHello(hello: MachineHello, ownContract: number): HelloAnswer {
  if (hello.contract < ownContract) {
    return { compatible: false, reason: 'machine_older' };
  }
  if (hello.contract > ownContract) {
    return { compatible: false, reason: 'machine_newer' };
  }
  return { compatible: true };
}
