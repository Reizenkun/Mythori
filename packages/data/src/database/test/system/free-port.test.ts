import { createServer } from 'node:net';
import { describe, expect, test } from 'vitest';
import { findFreePort } from '../../system/free-port.ts';

function listenOnce(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const listener = createServer();
    listener.on('error', reject);
    listener.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
      listener.close(() => {
        resolve();
      });
    });
  });
}

describe('findFreePort', () => {
  test('gives a port that can be listened on at 127.0.0.1', async () => {
    const port = await findFreePort();
    expect(port).toBeGreaterThan(0);
    await expect(listenOnce(port)).resolves.toBeUndefined();
  });
});
