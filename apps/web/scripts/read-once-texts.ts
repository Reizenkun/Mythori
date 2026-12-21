import { parse } from 'svelte/compiler';

interface SyntaxNode {
  type: string;
  start: number;
  end: number;
  [property: string]: unknown;
}

const FUNCTIONS = ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'];

/** The call sites of a component that run once, when it is made. */
export function readOnceFaults(
  fileId: string,
  source: string,
  sites: readonly { offset: number; line: number }[],
): string[] {
  let script: unknown;
  try {
    script = parse(source, { modern: true, filename: fileId }).instance?.content;
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    return [`${fileId} cannot be read as a component: ${cause}`];
  }
  const faults: string[] = [];
  for (const { offset, line } of sites) {
    if (offset < 0 || offset >= source.length) {
      faults.push(
        `${fileId}:${line} lies outside the file as it was read: the file changed during the check`,
      );
      continue;
    }
    // Outside the instance script stand the markup, which is read again at each change, and the
    // module script, which the tool's own check covers.
    if (isNodeAt(script, offset) && !isReadAgain(script, offset)) {
      faults.push(`${fileId}:${line} reads its text once, so it keeps its language after a switch`);
    }
  }
  return faults;
}

// Walks from a node down to the call at the offset and stops at the first place that runs again.
function isReadAgain(node: SyntaxNode, offset: number): boolean {
  if (FUNCTIONS.includes(node.type) || isCallOf(node, '$derived')) {
    return true;
  }
  // Svelte reads the default of a prop again whenever the prop has no value of its own.
  const isPropsDefault =
    node.type === 'VariableDeclarator' &&
    isCallOf(node.init, '$props') &&
    isNodeAt(node.id, offset);
  if (isPropsDefault) {
    return true;
  }
  const child = Object.values(node)
    .flat()
    .find((value) => isNodeAt(value, offset));
  return child !== undefined && isReadAgain(child, offset);
}

function isCallOf(value: unknown, rune: string): boolean {
  if (!isNode(value) || value.type !== 'CallExpression') {
    return false;
  }
  const { callee } = value;
  return isNode(callee) && callee.type === 'Identifier' && callee.name === rune;
}

function isNodeAt(value: unknown, offset: number): value is SyntaxNode {
  return isNode(value) && value.start <= offset && offset < value.end;
}

function isNode(value: unknown): value is SyntaxNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof value.type === 'string' &&
    'start' in value &&
    typeof value.start === 'number'
  );
}
