import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { Readable } from 'node:stream';
import { describe, expect, test } from 'vitest';
import { isProcessAlive, killTree } from '../../tools/kill-tree.ts';

// Starts a child of its own, prints the child's process id and waits.
const PARENT_SCRIPT = [
  "const { spawn } = require('node:child_process');",
  "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
  'console.log(child.pid);',
  'setInterval(() => {}, 1000);',
].join('\n');

function firstLine(stream: Readable): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      text += chunk;
      const end = text.indexOf('\n');
      if (end !== -1) {
        resolve(text.slice(0, end).trim());
      }
    });
    stream.on('end', () => {
      reject(new Error(`the output ended before its first line: ${text}`));
    });
  });
}

describe('killTree', () => {
  test('ends a process and the child it started, and only them', async () => {
    const parent = spawn(process.execPath, ['-e', PARENT_SCRIPT], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const childId = Number(await firstLine(parent.stdout));
    const parentId = parent.pid;
    if (parentId === undefined) {
      throw new Error('the parent process did not start');
    }
    expect(isProcessAlive(parentId)).toBe(true);
    expect(isProcessAlive(childId)).toBe(true);

    await killTree(parentId);
    expect(isProcessAlive(parentId)).toBe(false);
    expect(isProcessAlive(childId)).toBe(false);
    expect(isProcessAlive(process.pid)).toBe(true);
  });

  test('takes a process that has already ended as killed', async () => {
    const ended = spawn(process.execPath, ['-e', 'process.exit(0)'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    await once(ended, 'exit');
    const endedId = ended.pid;
    if (endedId === undefined) {
      throw new Error('the process did not start');
    }
    await expect(killTree(endedId)).resolves.toBeUndefined();
  });
});
