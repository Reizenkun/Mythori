function canSignal(target: number): boolean {
  try {
    process.kill(target, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') {
      return false;
    }
    // The target exists but belongs to someone this process may not signal.
    if (code === 'EPERM') {
      return true;
    }
    throw error;
  }
}

/** Whether a process with this id exists. */
export function isProcessAlive(processId: number): boolean {
  return canSignal(processId);
}

/**
 * Whether a process group still has a member; not for Windows, which has no process groups.
 * Measured: a group counts as alive while any member is in it, a dead one that Node has not
 * collected yet too.
 */
export function isGroupAlive(groupId: number): boolean {
  return canSignal(-groupId);
}
