import type { PlaceOrigin } from '@mythori/shared/types/projects.ts';
import type { EarlierLine, EarlierRows } from '../types/earlier.ts';
import { cut, EarlierRefusal } from './refusal.ts';
import { isObject, isTextList, otherForm, storedObject } from './stored-json.ts';

const NAME_CHARACTERS = 60;

interface Window {
  name: string;
  kinds: string[];
  /** Null for a window that shows every line of its kinds that no pattern takes. */
  pattern: RegExp | null;
  /** The window as the adapter wrote it. */
  written: unknown;
}

interface MappedPlace {
  name: string;
  origin: PlaceOrigin;
  window: unknown;
}

interface PlacesOfLines {
  places: MappedPlace[];
  /** The name of each line's place, in the order of the lines. */
  placeOfLine: string[];
  counts: {
    placesFromWindows: number;
    placesFromLineKind: number;
    linesWithoutWindow: number;
    windowsWithoutLines: number;
  };
}

/** Every window of the adapter becomes a place, and so does a kind of line no window shows. */
export function placesOf(rows: EarlierRows): PlacesOfLines {
  const windows = windowsOf(rows);
  const used = new Set<string>();
  const names = new Set(windows.map((window) => window.name));
  const placeOfKind = new Map<string, string>();
  let linesWithoutWindow = 0;
  const placeOfLine = rows.lines.map((line) => {
    const window = windowOf(windows, line);
    if (window !== undefined) {
      used.add(window.name);
      return window.name;
    }
    linesWithoutWindow += 1;
    const name = placeOfKind.get(line.kind) ?? freeName(line.kind, names);
    placeOfKind.set(line.kind, name);
    return name;
  });
  const fromWindows = windows.map(
    ({ name, written }): MappedPlace => ({ name, origin: 'adapter', window: written }),
  );
  const fromKinds = [...placeOfKind.values()].map(
    (name): MappedPlace => ({ name, origin: 'line_kind', window: null }),
  );
  return {
    places: [...fromWindows, ...fromKinds],
    placeOfLine,
    counts: {
      placesFromWindows: windows.length,
      placesFromLineKind: placeOfKind.size,
      linesWithoutWindow,
      windowsWithoutLines: windows.length - used.size,
    },
  };
}

/**
 * The window the earlier generation showed a line in: the first of the line's kind whose pattern
 * takes the line's position, else the first of that kind without a pattern.
 */
function windowOf(windows: readonly Window[], line: EarlierLine): Window | undefined {
  const ofKind = windows.filter((window) => window.kinds.includes(line.kind));
  const placed = ofKind.find((window) => isTakenBy(window, line.locator));
  return placed ?? ofKind.find((window) => window.pattern === null);
}

// An expression may compile and still be too large for the engine, which says so at its first use.
function isTakenBy({ name, pattern }: Window, locator: string): boolean {
  try {
    return pattern?.test(locator) === true;
  } catch {
    throw badPattern(name, 'fails when it is used');
  }
}

// A window may bear the name of a kind it does not show, and two places of one name are one.
function freeName(kind: string, taken: ReadonlySet<string>): string {
  let name = kind;
  while (taken.has(name)) {
    name = `kind: ${name}`;
  }
  return name;
}

function windowsOf({ project, adapterManifest }: EarlierRows): Window[] {
  if (adapterManifest === null) {
    return [];
  }
  const stored = {
    table: 'app_adapter_versions',
    column: 'manifest',
    id: `of the project ${project?.id}`,
  };
  const { windows } = storedObject(adapterManifest, stored);
  if (!isObject(windows)) {
    throw otherForm(stored);
  }
  return Object.entries(windows).map(([name, written]) => {
    if (!isObject(written) || !isTextList(written.kinds)) {
      throw otherForm(stored);
    }
    const { kinds, match } = written;
    if (match !== undefined && typeof match !== 'string') {
      throw otherForm(stored);
    }
    return { name, kinds, pattern: match === undefined ? null : patternOf(name, match), written };
  });
}

function patternOf(name: string, match: string): RegExp {
  try {
    return new RegExp(match);
  } catch {
    throw badPattern(name, 'is no regular expression');
  }
}

// The engine's own message quotes the pattern, which is not passed on.
function badPattern(window: string, fault: string): EarlierRefusal {
  return new EarlierRefusal(
    'bad_window_pattern',
    `the window ${cut(window, NAME_CHARACTERS)} of the adapter names its lines by a pattern that ${fault}: correct it in the adapter`,
  );
}
