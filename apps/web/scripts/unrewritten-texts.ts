import { isAbsolute, relative } from 'node:path';
import { type Plugin, parseAst } from 'vite';

type Statement = ReturnType<typeof parseAst>['body'][number];
type ImportStatement = Extract<Statement, { type: 'ImportDeclaration' }>;

const LIBRARY = 'yapyak';
const TRANSLATE = 't';
// The extensions the translation tool reads.
const CHECKED_EXTENSION = /\.(?:svelte|[cm]?[jt]s|[jt]sx)$/;
// The development server asks for an edited module again as <file>?t=<time>.
const RELOAD_STAMP = /\?t=\d+$/;

const REMEDY = "Import t by name from 'yapyak' in the script that calls it, and only call it.";

/** What is wrong with a transformed module's imports from 'yapyak'. */
export function unrewrittenUses(code: string): string[] {
  let statements: Statement[];
  try {
    statements = parseAst(code).body;
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    return [`cannot be read after the rewrite: ${cause}`];
  }
  return statements.flatMap(faultsOf);
}

function faultsOf(statement: Statement): string[] {
  const isFromLibrary = 'source' in statement && statement.source?.value === LIBRARY;
  if (!isFromLibrary) {
    return [];
  }
  switch (statement.type) {
    case 'ImportDeclaration':
      return importFaults(statement);
    case 'ExportNamedDeclaration': {
      const passesTranslate = statement.specifiers.some(({ local }) => nameOf(local) === TRANSLATE);
      return passesTranslate ? ['passes t on to other files'] : [];
    }
    case 'ExportAllDeclaration':
      return ['passes the whole library on'];
    default:
      return [];
  }
}

// yapyak takes the import of t away once it has rewritten every call: one that is left stands for
// a use the tool did not understand.
function importFaults(statement: ImportStatement): string[] {
  const faults: string[] = [];
  for (const specifier of statement.specifiers) {
    if (specifier.type === 'ImportNamespaceSpecifier') {
      faults.push('imports the whole library');
    }
    if (specifier.type === 'ImportSpecifier' && nameOf(specifier.imported) === TRANSLATE) {
      faults.push('still imports t: a use of t was not rewritten');
    }
  }
  return faults;
}

// A name may be written as a string: import { "t" as translate }.
function nameOf(node: { type: string; name?: string; value?: unknown }): string | undefined {
  return node.type === 'Literal' ? String(node.value) : node.name;
}

/** The path of a checked module inside the source folder, with forward slashes; null for any other id. */
export function checkedPath(sourceFolder: string, id: string): string | null {
  const file = id.replace(RELOAD_STAMP, '');
  // A part of a component, such as its styles, has a query; a module without a file, a null character.
  const isFile = !file.includes('?') && !file.includes('\0');
  if (!isFile || !CHECKED_EXTENSION.test(file)) {
    return null;
  }
  const path = relative(sourceFolder, file);
  if (path === '' || path.startsWith('..') || isAbsolute(path)) {
    return null;
  }
  return path.replaceAll('\\', '/');
}

/** Refuses a module of the interface that still imports t after the translation tool's rewrite. */
export function refuseUnrewrittenTexts(sourceFolder: string): Plugin {
  return {
    name: 'mythori:unrewritten-texts',
    enforce: 'post',
    transform(code, id) {
      const path = checkedPath(sourceFolder, id);
      if (path === null) {
        return;
      }
      const faults = unrewrittenUses(code);
      if (faults.length > 0) {
        this.error(`${path}: ${faults.join('; ')}. ${REMEDY}`);
      }
    },
  };
}
