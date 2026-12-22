import { describe, expect, test } from 'vitest';
import { readOnceFaults } from '../../../../scripts/read-once-texts.ts';

const FILE = 'src/x.svelte';

// The import stands on line 2, so the script given starts on line 3.
function component(script: string, markup = ''): string {
  return `<script lang="ts">\n  import { t } from 'yapyak';\n${script}\n</script>\n${markup}\n`;
}

// The texts of these components are single capital letters. The tool gives the place of a text's
// opening quote.
function sitesOf(source: string): { offset: number; line: number }[] {
  return [...source.matchAll(/'[A-Z]'/g)].map(({ index }) => ({
    offset: index,
    line: source.slice(0, index).split('\n').length,
  }));
}

function faultsAt(lines: number[]): string[] {
  return lines.map(
    (line) => `${FILE}:${line} reads its text once, so it keeps its language after a switch`,
  );
}

const MIXED = component(
  ["  const text = $derived(t('A'));", "  const ONE = t('B');", '', "  const TWO = t('C');"].join(
    '\n',
  ),
  "<p>{t('D')}{text}{ONE}{TWO}</p>",
);

describe('a text read once, when the component or its block is made', () => {
  test.each([
    { name: 'a constant', source: component("const LABEL = t('A');"), lines: [3] },
    { name: 'a state', source: component("let label = $state(t('A'));"), lines: [3] },
    {
      name: 'a variable declared beside the props',
      source: component("let { label } = $props(), other = t('A');"),
      lines: [3],
    },
    {
      name: 'an assignment in a block',
      source: component("let label = '';\nif (label === '') {\n  label = t('A');\n}"),
      lines: [5],
    },
    {
      name: 'a property of an object, but not a function beside it',
      source: component("const o = {\n  label: t('A'),\n  later: () => t('B'),\n};"),
      lines: [4],
    },
    {
      name: 'a text for one context',
      source: component("const l = t.as('button', 'A');"),
      lines: [3],
    },
    {
      name: 'a class field, but not its method or getter',
      source: component(
        "class Holder {\n  label = t('A');\n  method() { return t('B'); }\n  get text() { return t('C'); }\n}",
      ),
      lines: [4],
    },
    {
      name: 'a script without lang',
      source: "<script>\n  const LABEL = t('A');\n</script>\n",
      lines: [2],
    },
    { name: 'two of four places', source: MIXED, lines: [4, 6] },
    {
      name: 'a place after signs of several bytes',
      source: component(
        "// Привет, 안녕하세요… 🎮🎉\nconst ONE = t('A');",
        "<p>🎮 {t('B')} {ONE}</p>",
      ),
      lines: [4],
    },
    { name: 'a file with CRLF', source: MIXED.replaceAll('\n', '\r\n'), lines: [4, 6] },
    {
      name: 'a constant declared in a block',
      source: "{#if true}\n  {const label = t('A')}\n  {label}\n{/if}\n",
      lines: [2],
    },
    {
      name: 'a state declared in a block',
      source: "{#if true}\n  {let label = $state(t('A'))}\n  {label}\n{/if}\n",
      lines: [2],
    },
    {
      name: 'a constant declared at the top of the markup',
      source: "{const label = t('A')}\n<p>{label}</p>\n",
      lines: [1],
    },
    {
      name: 'a constant declared in an element of a snippet',
      source:
        "{#snippet row()}<div><p>\n  {const label = t('A')}\n  {label}\n</p></div>{/snippet}\n",
      lines: [2],
    },
    {
      name: 'one of three declarations of a block',
      source:
        "{#if true}\n  {const a = $derived(t('A'))}\n  {const b = () => t('B')}\n  {const c = t('C')}\n  {a}{b()}{c}\n{/if}\n",
      lines: [4],
    },
    {
      name: 'a constant of the script and one of a block, but not the markup beside them',
      source: component(
        "const ONE = t('A');",
        "{#if true}\n  {const two = t('B')}\n  {t('C')}\n{/if}",
      ),
      lines: [3, 6],
    },
  ])('$name', ({ source, lines }) => {
    expect(readOnceFaults(FILE, source, sitesOf(source))).toEqual(faultsAt(lines));
  });
});

describe('a text read again after a switch', () => {
  test.each([
    { name: 'the default of a prop', source: component("let { label = t('A') } = $props();") },
    {
      name: 'the default of a bindable prop',
      source: component("let { label = $bindable(t('A')) } = $props();"),
    },
    {
      name: 'the default of a typed prop',
      source: component(
        "let { label = t('A'), other }: { label?: string; other: number } = $props();",
      ),
    },
    { name: 'a derived value', source: component("const text = $derived(t('A'));") },
    {
      name: 'the default of a destructured derived value',
      source: component(
        "let row: { label?: string } = $state({});\nconst { label = t('A') } = $derived(row);",
      ),
    },
    { name: 'a derived function', source: component("const text = $derived.by(() => t('A'));") },
    {
      name: 'a function',
      source: component("function label(): string {\n  return t('A');\n}"),
    },
    {
      name: 'an effect',
      source: component("$effect(() => {\n  document.title = t('A');\n});"),
    },
    {
      name: 'the markup',
      source: component(
        '',
        "{t('A')}\n{#snippet row()}<li>{t('B')}</li>{/snippet}\n{#if true}{@const text = t('C')}{text}{/if}",
      ),
    },
    {
      name: 'a module script, which the tool checks itself',
      source: "<script module>\n  const LABEL = t('A');\n</script>\n",
    },
    { name: 'a component without a script', source: "<p>{t('A')}</p>\n" },
  ])('$name', ({ source }) => {
    const sites = sitesOf(source);

    expect(sites.length).toBeGreaterThan(0);
    expect(readOnceFaults(FILE, source, sites)).toEqual([]);
  });
});

test('a place outside the file is named: the file is not the one the tool read', () => {
  const sites = [
    { offset: 9999, line: 70 },
    { offset: -1, line: 1 },
  ];

  expect(readOnceFaults(FILE, component("const LABEL = t('A');"), sites)).toEqual([
    `${FILE}:70 lies outside the file as it was read: the file changed during the check`,
    `${FILE}:1 lies outside the file as it was read: the file changed during the check`,
  ]);
});

test('a component that does not parse is one fault with its cause', () => {
  const faults = readOnceFaults(FILE, '<script lang="ts">const = ;</script>', [
    { offset: 0, line: 1 },
  ]);

  expect(faults).toEqual([
    expect.stringMatching(/^src\/x\.svelte cannot be read as a component: ./),
  ]);
});
