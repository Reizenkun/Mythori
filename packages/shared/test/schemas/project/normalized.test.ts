import { describe, expect, test } from 'vitest';
import {
  adapterManifest,
  extraction,
  toJsonSchemas,
} from '../../../src/schemas/project/normalized.ts';

describe('adapter contract', () => {
  test('exports JSON Schemas the coding agent can read', () => {
    const schemas = toJsonSchemas();
    expect(Object.keys(schemas)).toEqual([
      'adapter.schema.json',
      'extracted.schema.json',
      'translations.schema.json',
    ]);
    const extracted = schemas['extracted.schema.json'] as { properties: Record<string, unknown> };
    expect(Object.keys(extracted.properties)).toEqual(['scenes', 'graph', 'characters']);
  });

  test('fills defaults so minimal adapters stay valid', () => {
    const parsed = extraction.parse({
      scenes: [
        {
          key: 's1',
          lines: [
            {
              locator: 's1:1:0',
              kind: 'narration',
              speakerId: null,
              speakerDisplay: null,
              source: 'あ',
            },
          ],
        },
      ],
      graph: { status: 'unknown', entry: null },
    });
    expect(parsed.scenes[0]?.lines[0]).toMatchObject({
      voice: null,
      cmdSig: '',
      mergeableWithNext: false,
      canBlank: false,
    });
    expect(parsed.graph.edges).toEqual([]);
  });

  test('shows the agent the commands an adapter without them gets', () => {
    const adapter = toJsonSchemas()['adapter.schema.json'] as unknown as {
      properties: { commands: { default: unknown } };
    };
    const filled = adapterManifest.shape.commands.parse(undefined);
    expect(adapter.properties.commands.default).toEqual(filled);
    expect(adapterManifest.shape.commands.parse({})).toEqual(filled);
  });

  // An adapter stored before the field was removed may still declare `variables`.
  test('takes an adapter stored with variables as one without them, and shows the agent no such field', () => {
    const manifest = {
      engine: 'kag',
      scriptsDir: 'unpacked',
      encoding: { source: 'cp932', target: 'cp932' },
      windows: {},
      merge: { supported: false, tailStrategy: null },
    };
    const stored = adapterManifest.parse({
      ...manifest,
      variables: [{ pattern: '<player>' }, { pattern: '<value\\s+\\d+>' }],
    });
    expect(stored).toEqual(adapterManifest.parse(manifest));
    expect('variables' in stored).toBe(false);
    const adapter = toJsonSchemas()['adapter.schema.json'] as {
      properties: Record<string, unknown>;
    };
    expect(adapter.properties.variables).toBeUndefined();
  });

  test('rejects a scene list that is empty', () => {
    expect(
      extraction.safeParse({ scenes: [], graph: { status: 'unknown', entry: null } }).success,
    ).toBe(false);
  });

  test('takes a tunnel only of single letters to code points that exist', () => {
    const manifest = (tunnel: Record<string, number>) => ({
      engine: 'kag',
      scriptsDir: 'unpacked',
      encoding: { source: 'cp932', target: 'cp932', tunnel },
      windows: {},
      merge: { supported: false, tailStrategy: null },
    });
    const takes = (tunnel: Record<string, number>) =>
      adapterManifest.safeParse(manifest(tunnel)).success;
    expect(takes({ я: 0xe000, '«': 0x80, 𠀋: 0x10ffff })).toBe(true);
    expect(takes({ я: -1 })).toBe(false);
    expect(takes({ я: 0x110000 })).toBe(false);
    expect(takes({ ab: 0xe000 })).toBe(false);
    expect(takes({ '': 0xe000 })).toBe(false);
  });
});
