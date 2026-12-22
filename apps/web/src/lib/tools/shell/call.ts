import { invoke, isTauri } from '@tauri-apps/api/core';
import type { ShellAnswer, ShellFailure } from '../../types/shell.ts';

const MS_PER_SECOND = 1000;

// The shell rejects with { code, detail }; any other rejection comes from the call itself.
const CALL_FAILED = 'call_failed';
const NO_ANSWER = 'no_answer';

/** True when the page runs inside the desktop program. */
export function hasShell(): boolean {
  return isTauri();
}

/**
 * Calls one command of the shell and never throws. Without the desktop program the call is not
 * made; a call with no answer within the limit fails as no_answer, and a later answer is dropped.
 */
export async function callShell(
  command: string,
  limitMs: number,
  args?: Record<string, unknown>,
): Promise<ShellAnswer<unknown>> {
  if (!hasShell()) {
    return { status: 'needs_program' };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<ShellAnswer<unknown>>((resolve) => {
    timer = setTimeout(() => {
      const detail = `the shell gave no answer to ${command} within ${limitMs / MS_PER_SECOND} s`;
      resolve({ status: 'failed', failure: { code: NO_ANSWER, detail } });
    }, limitMs);
  });
  try {
    return await Promise.race([answerOf(command, args), limit]);
  } finally {
    clearTimeout(timer);
  }
}

async function answerOf(
  command: string,
  args: Record<string, unknown> | undefined,
): Promise<ShellAnswer<unknown>> {
  try {
    return { status: 'done', value: await invoke(command, args) };
  } catch (reason) {
    return { status: 'failed', failure: failureOf(reason) };
  }
}

function failureOf(reason: unknown): ShellFailure {
  if (isShellFailure(reason)) {
    return { code: reason.code, detail: reason.detail };
  }
  if (typeof reason === 'string') {
    return { code: CALL_FAILED, detail: reason };
  }
  if (reason instanceof Error) {
    return { code: CALL_FAILED, detail: reason.message };
  }
  return { code: CALL_FAILED, detail: '' };
}

/** Whether the value is a failure as the shell writes it: a text code and a text detail. */
export function isShellFailure(reason: unknown): reason is ShellFailure {
  if (typeof reason !== 'object' || reason === null) {
    return false;
  }
  const hasCode = 'code' in reason && typeof reason.code === 'string';
  const hasDetail = 'detail' in reason && typeof reason.detail === 'string';
  return hasCode && hasDetail;
}
