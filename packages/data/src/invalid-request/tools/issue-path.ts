// The dotted path of an issue on the request part itself.
const ROOT_PATH = 'root';

/**
 * Whether Elysia read the issues with a Standard Schema, such as zod, whose paths it gives in the
 * dotted form; with TypeBox, its own validator, it gives JSON Pointers. These are the marks
 * Elysia's ValidationError itself checks to choose between the two readings.
 */
export function hasDottedPaths(validator: object): boolean {
  const isMarkedStandard = 'provider' in validator && validator.provider === 'standard';
  if (isMarkedStandard || isStandardSchema(validator)) {
    return true;
  }
  const schema: unknown = 'schema' in validator ? validator.schema : undefined;
  return isStandardSchema(schema);
}

/** A JSON Pointer in the dotted form: `/a/b/1` gives `a.b.1`, and the empty pointer `root`. */
export function dottedPathOf(pointer: string): string {
  // Each segment of a pointer begins with a slash, so the text before the first one is empty.
  const segments = pointer.split('/').slice(1);
  const names = segments.map((segment) => segment.replaceAll('~1', '/').replaceAll('~0', '~'));
  const dotted = names.join('.');
  if (dotted === '') {
    return ROOT_PATH;
  }
  return dotted;
}

// A Standard Schema may be a function as well as an object.
function isStandardSchema(value: unknown): boolean {
  const canHoldMark = (typeof value === 'object' && value !== null) || typeof value === 'function';
  return canHoldMark && '~standard' in value;
}
