import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { vi } from 'vitest';

/**
 * Puts a desktop shell in place for a test that runs in node: the page sees the desktop program,
 * and each command gets what `answer` returns for it and its arguments ({} for a call with none).
 * The shell rejects with Promise.reject(value).
 */
export function fakeShell(answer: (command: string, args: unknown) => unknown): void {
  // The mocks write to window, which node does not have.
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('isTauri', true);
  mockIPC((command, args) => answer(command, args));
}

/** Takes away the shell that fakeShell put in place. */
export function removeFakeShell(): void {
  clearMocks();
  vi.unstubAllGlobals();
}
