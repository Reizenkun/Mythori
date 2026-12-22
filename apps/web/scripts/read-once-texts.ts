import { parse } from 'svelte/compiler';

interface SyntaxNode {
  type: string;
  start: number;
  end: number;
  [property: string]: unknown;
}

const FUNCTIONS = ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'];

/**
 * The call sites of a component that run once: in its script when the component is made, in a
 * declaration tag of the markup when the tag's block is made.
 */
export function readOnceFaults(
  fileId: string,
  source: string,
  sites: readonly { offset: number; line: number }[],
): string[] {
  let runOnce: SyntaxNode[];
  try {
    const { instance, fragment } = parse(source, { modern: true, filename: fileId });
    runOnce = [instance?.content, ...declarationTags(fragment)].filter(isNode);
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
    // Outside these places stand the markup's expressions, which Svelte reads again at each change
    // ({@const} too), and the module script, which the tool's own check covers. A declaration tag
    // runs once each time its block is made, like the script.
    const place = runOnce.find((node) => isNodeAt(node, offset));
    if (place !== undefined && !isReadAgain(place, offset)) {
      faults.push(`${fileId}:${line} reads its text once, so it keeps its language after a switch`);
    }
  }
  return faults;
}

// The {const …} and {let …} tags of the markup. A Fragment has no place in the file, so the walk
// goes through any object.
function declarationTags(value: unknown): SyntaxNode[] {
  if (Array.isArray(value)) {
    return value.flatMap(declarationTags);
  }
  if (typeof value !== 'object' || value === null) {
    return [];
  }
  if (isNode(value) && value.type === 'DeclarationTag') {
    return [value];
  }
  return Object.values(value).flatMap(declarationTags);
}

// Walks from a node down to the call at the offset and stops at the first place that runs again.
function isReadAgain(node: SyntaxNode, offset: number): boolean {
  if (FUNCTIONS.includes(node.type) || isCallOf(node, '$derived')) {
    return true;
  }
  // Svelte reads the default of a prop, or of a destructured $derived, again.
  const isPropsOrDerivedDefault =
    node.type === 'VariableDeclarator' &&
    (isCallOf(node.init, '$props') || isCallOf(node.init, '$derived')) &&
    isNodeAt(node.id, offset);
  if (isPropsOrDerivedDefault) {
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
