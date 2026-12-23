import { createHash, type Hash } from 'node:crypto';
import type { FactsBundle } from '@mythori/shared/types/project/facts-bundle.ts';
import type { LinesBundle } from '@mythori/shared/types/project-bundle.ts';

/**
 * The SHA-256 of a bundle, in hexadecimal: of its JSON without white space, the keys of every
 * object in the order of their UTF-16 code units. It is stored with the import and compared with
 * the digest of a later bundle, so another way of computing would make every imported project look
 * changed. It takes a bundle as its schema gave it back, because the schema rewrites a language's
 * tag.
 */
export function bundleDigest(bundle: LinesBundle | FactsBundle): string {
  const hash = createHash('sha256');
  hash.update('{');
  for (const [index, [name, part]] of sortedFields(bundle).entries()) {
    const separator = index === 0 ? '' : ',';
    hash.update(`${separator}${JSON.stringify(name)}:`);
    addPart(hash, part);
  }
  hash.update('}');
  return hash.digest('hex');
}

// A list goes in item by item: the whole JSON of a large project can be longer than a string may be.
function addPart(hash: Hash, part: unknown): void {
  if (!Array.isArray(part)) {
    hash.update(canonicalJson(part));
    return;
  }
  hash.update('[');
  for (const [index, item] of part.entries()) {
    const separator = index === 0 ? '' : ',';
    hash.update(`${separator}${canonicalJson(item)}`);
  }
  hash.update(']');
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (typeof value !== 'object' || value === null) {
    return JSON.stringify(value);
  }
  const fields = sortedFields(value).map(
    ([name, field]) => `${JSON.stringify(name)}:${canonicalJson(field)}`,
  );
  return `{${fields.join(',')}}`;
}

/** The fields of an object in the order of their names; one set to undefined is left out, as JSON does. */
function sortedFields(value: object): Array<[string, unknown]> {
  const fields: Array<[string, unknown]> = Object.entries(value);
  const present = fields.filter(([, field]) => field !== undefined);
  return present.sort(([one], [other]) => (one < other ? -1 : 1));
}
