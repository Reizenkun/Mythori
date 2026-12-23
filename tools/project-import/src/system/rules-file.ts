import { readFile } from 'node:fs/promises';
import { reasonOf } from '@mythori/data/errors/index.ts';
import { rulesByPlace } from '@mythori/shared/schemas/project/projects.ts';
import type { RulesByPlace } from '@mythori/shared/types/projects.ts';

type RulesRead =
  | { kind: 'read'; rules: RulesByPlace }
  /** With what is wrong, and where in the file. */
  | { kind: 'refused'; reason: string };

/** Reads the rules of a project's places, each under the place's name, from a file of JSON. */
export async function readRulesFile(path: string): Promise<RulesRead> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    return refused(`The file of rules ${path} could not be read: ${reasonOf(error)}`);
  }
  let given: unknown;
  try {
    // The decoder drops the byte-order mark some editors begin a file with.
    given = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (error) {
    return refused(`The file of rules ${path} is not JSON in UTF-8: ${reasonOf(error)}`);
  }
  const parsed = rulesByPlace.safeParse(given);
  if (parsed.success) {
    return { kind: 'read', rules: parsed.data };
  }
  const faults = parsed.error.issues.map((issue) => {
    const place = issue.path.length === 0 ? 'the whole file' : issue.path.join('.');
    return `   ${place}: ${issue.message}`;
  });
  return refused([`The file of rules ${path} is not in its form:`, ...faults].join('\n'));
}

function refused(reason: string): RulesRead {
  return { kind: 'refused', reason };
}
