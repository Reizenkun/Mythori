import type { ProgramImports, VcNeed } from '../types/stage.ts';

/** How the names of the Visual C++ libraries begin; Windows itself brings none of them. */
export const VC_LIBRARY_PREFIXES = [
  'vcruntime',
  'msvcp',
  'concrt',
  'vcomp',
  'vccorlib',
  'vcamp',
] as const;

function vcImportsOf(file: ProgramImports): string[] {
  return file.imports.filter((name) =>
    VC_LIBRARY_PREFIXES.some((prefix) => name.startsWith(prefix)),
  );
}

/** Whether the first linker is newer: the major number decides, then the minor. */
export function isNewerLinker(
  left: ProgramImports['linker'],
  right: ProgramImports['linker'],
): boolean {
  if (left[0] !== right[0]) {
    return left[0] > right[0];
  }
  return left[1] > right[1];
}

/**
 * Which Visual C++ libraries the files need, those the libraries need of each other included.
 * The keys of `libraries` are their names in lower case.
 */
export function vcLibrariesNeeded(
  files: readonly ProgramImports[],
  libraries: ReadonlyMap<string, ProgramImports>,
): VcNeed {
  const needed = new Set<string>();
  let newestLinker: VcNeed['newestLinker'] = null;
  for (const file of files) {
    const names = vcImportsOf(file);
    if (names.length === 0) {
      continue;
    }
    if (newestLinker === null || isNewerLinker(file.linker, newestLinker)) {
      newestLinker = file.linker;
    }
    for (const name of names) {
      needed.add(name);
    }
  }
  const missing: string[] = [];
  // The walk also reaches the names added on its way, each once.
  for (const name of needed) {
    const library = libraries.get(name);
    if (library === undefined) {
      missing.push(name);
      continue;
    }
    for (const imported of vcImportsOf(library)) {
      needed.add(imported);
    }
  }
  return { names: [...needed].sort(), missing: missing.sort(), newestLinker };
}
