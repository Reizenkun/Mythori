import { afterEach, expect, test, vi } from 'vitest';
import { buildApp } from '../src/app.ts';
import { listenLoopback } from '../src/listen.ts';
import type { ListeningServer, LocalAddress } from '../src/types/launch.ts';

const LOCAL: LocalAddress = {
  token: 'e'.repeat(64),
  windowOrigin: 'http://tauri.localhost',
  port: 0,
};

let server: ListeningServer | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  await server?.close();
  server = undefined;
});

test('listening leaves the signals that end the process to Node', async () => {
  // The server's own handlers are left out whenever TEST or CI is set, and the test runner sets
  // TEST, so both go for this test as they are absent when the shell starts the backend.
  vi.stubEnv('TEST', undefined);
  vi.stubEnv('CI', undefined);
  const sigintListeners = process.listenerCount('SIGINT');
  const sigtermListeners = process.listenerCount('SIGTERM');
  server = await listenLoopback(buildApp({ ...LOCAL }));
  expect(process.listenerCount('SIGINT')).toBe(sigintListeners);
  expect(process.listenerCount('SIGTERM')).toBe(sigtermListeners);
});

test('listens on the loopback address only', async () => {
  // A connection to 127.0.0.1 also opens on a server bound to every address, so the socket's own
  // address is what shows the binding.
  server = await listenLoopback(buildApp({ ...LOCAL }));
  expect(server.address).toBe('127.0.0.1');
});
