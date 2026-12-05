import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { runProgram } from '@mythori/system/processes/index.ts';
import { describe, expect, test } from 'vitest';
import { manifestPath, UTF8_MANIFEST_TEXT } from '../../system/utf8-manifests.ts';
import { postgresPrograms } from '../../tools/postgres-programs.ts';

describe('postgresPrograms', () => {
  test('gives three programs that run and name themselves PostgreSQL', async () => {
    const programs = await postgresPrograms();
    for (const program of [programs.initdb, programs.postgres, programs.pgCtl]) {
      expect(await runProgram(program, ['--version'])).toContain('PostgreSQL');
    }
  });

  test.runIf(process.platform === 'win32')(
    'gives on Windows existing full paths, each with the UTF-8 manifest beside it',
    async () => {
      const programs = await postgresPrograms();
      for (const program of [programs.initdb, programs.postgres, programs.pgCtl]) {
        expect(isAbsolute(program)).toBe(true);
        expect(existsSync(program)).toBe(true);
        expect(readFileSync(manifestPath(program), 'utf8')).toBe(UTF8_MANIFEST_TEXT);
      }
    },
  );

  test.runIf(process.platform !== 'win32')(
    'gives off Windows the bare names, found through PATH',
    async () => {
      expect(await postgresPrograms()).toEqual({
        initdb: 'initdb',
        postgres: 'postgres',
        pgCtl: 'pg_ctl',
      });
    },
  );
});
