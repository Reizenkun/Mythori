import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SCAFFOLD_WORD } from '@mythori/shared/scaffold.ts';
import { expect, test } from 'vitest';

test('Node runs the TypeScript entry through a workspace package without a build', () => {
  const entryPath = fileURLToPath(new URL('../src/scaffold.ts', import.meta.url));
  const result = spawnSync(process.execPath, [entryPath], { encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe(SCAFFOLD_WORD);
});
