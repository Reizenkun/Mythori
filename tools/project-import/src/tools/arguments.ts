import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { TargetFolder, ToolRequest } from '../types/import.ts';

export const USAGE = `Usage: npm run import -w @mythori/project-import -- --from <file> --list
   or: npm run import -w @mythori/project-import -- --from <file> --project <id> [--project <id> ...]
         (--data-folder <folder> | --new-data-folder <path>) [--rules <file>]
   --rules: the engine's rules for each place where the one project shows text, as JSON.`;

const OPTIONS = {
  from: { type: 'string' },
  list: { type: 'boolean' },
  project: { type: 'string', multiple: true },
  'data-folder': { type: 'string' },
  'new-data-folder': { type: 'string' },
  rules: { type: 'string' },
} as const;

type Values = ReturnType<typeof valuesOf>;

/** An argument that is missing or wrong, told in a sentence. */
class WrongArgument extends Error {}

/** What the arguments ask for, or what is wrong with them. A relative path begins at the folder. */
export function readArguments(
  args: readonly string[],
  baseFolder: string,
): ToolRequest | { kind: 'wrong'; reason: string } {
  try {
    return requestOf(valuesOf(args), baseFolder);
  } catch (error) {
    // Node's own refusal of an unknown option is a TypeError with a sentence that names it.
    if (error instanceof WrongArgument || error instanceof TypeError) {
      return { kind: 'wrong', reason: error.message };
    }
    throw error;
  }
}

function valuesOf(args: readonly string[]) {
  return parseArgs({ args: [...args], options: OPTIONS, strict: true }).values;
}

function requestOf(values: Values, baseFolder: string): ToolRequest {
  const { from = '', list = false, project: projectIds = [] } = values;
  if (from === '') {
    throw new WrongArgument('Name the file of the earlier projects with --from.');
  }
  const file = resolve(baseFolder, from);
  const folder = folderOf(values, baseFolder);
  const rulesFile = rulesFileOf(values, baseFolder);
  if (list) {
    if (projectIds.length > 0 || folder !== null || rulesFile !== null) {
      throw new WrongArgument(
        '--list only shows the projects of the file: give it with --from alone.',
      );
    }
    return { kind: 'list', file };
  }
  if (projectIds.length === 0 || projectIds.includes('')) {
    throw new WrongArgument('Name each project to import with --project; --list shows their ids.');
  }
  if (folder === null) {
    throw new WrongArgument(
      "Name Mythori's data folder with --data-folder, or a folder to make with --new-data-folder.",
    );
  }
  if (rulesFile !== null && projectIds.length > 1) {
    throw new WrongArgument('Give --rules with one --project: the rules are those of one project.');
  }
  return { kind: 'import', file, projectIds, folder, rulesFile };
}

function rulesFileOf({ rules }: Values, baseFolder: string): string | null {
  if (rules === '') {
    throw new WrongArgument('The path of the file after --rules is empty.');
  }
  return rules === undefined ? null : resolve(baseFolder, rules);
}

function folderOf(values: Values, baseFolder: string): TargetFolder | null {
  const { 'data-folder': existing, 'new-data-folder': fresh } = values;
  if (existing !== undefined && fresh !== undefined) {
    throw new WrongArgument('Give --data-folder or --new-data-folder, not both.');
  }
  const path = existing ?? fresh;
  if (path === undefined) {
    return null;
  }
  if (path === '') {
    throw new WrongArgument('The path of the data folder is empty.');
  }
  return { kind: existing === undefined ? 'new' : 'existing', path: resolve(baseFolder, path) };
}
