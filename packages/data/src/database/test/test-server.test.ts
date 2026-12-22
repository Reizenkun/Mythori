import { killTree } from '@mythori/system/processes/index.ts';
import { afterAll, describe, expect, test } from 'vitest';
import type { TestServer } from '../types/test-server.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  removeTemporaryDataFoldersAfter,
} from './temporary-data-folder.ts';
import { failedStop, startTestServer } from './test-server.ts';

let testServer: TestServer | undefined;

afterAll(async () => {
  await removeTemporaryDataFoldersAfter(() =>
    testServer?.server.isRunning() ? testServer.stop() : undefined,
  );
}, DATABASE_TEST_TIMEOUT_MS);

describe('failedStop', () => {
  const stopError = new Error('the stop failed');

  test('adds what the server printed last to the reason', () => {
    const error = failedStop(stopError, 'a last line\n');
    expect(error.message).toBe('the stop failed; what the server printed last:\na last line\n');
    expect(error.cause).toBe(stopError);
  });

  test('says so when the server printed nothing', () => {
    expect(failedStop(stopError, '').message).toBe('the stop failed; the server printed nothing');
  });
});

test('a stop that fails holds what the server printed', {
  timeout: DATABASE_TEST_TIMEOUT_MS,
}, async () => {
  testServer = await startTestServer();
  const { server } = testServer;
  await killTree(server);
  await server.exited;
  const error = await testServer.stop().catch((thrown: unknown) => thrown);
  const printed = `had already exited; what the server printed last:\\n[^]*\\b${server.port}\\b`;
  expect(error).toMatchObject({
    message: expect.stringMatching(new RegExp(printed)),
    cause: { message: expect.stringMatching(/had already exited$/) },
  });
});
