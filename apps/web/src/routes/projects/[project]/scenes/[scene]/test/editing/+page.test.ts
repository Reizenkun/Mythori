// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../../../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../../../../../lib/test/languages/is-in-script.ts';
import { createDrafts } from '../../tools/drafts.svelte.ts';
import { backend, refusal } from '../fakes/backend.ts';
import { pass } from '../fakes/clock.ts';
import { linesChanged } from '../fakes/events.ts';
import { alertLines, button, press, probe, row, words } from '../fakes/on-screen.ts';
import { lineOf } from '../fakes/scene-lines.ts';
import { opened, show, takeAway } from '../fakes/scene-page.svelte.ts';

const CHANGED =
  'The line changed while you were editing. Its new text is shown above. Save again to replace it.';

function field(number: number): HTMLTextAreaElement | null {
  return row(number).querySelector('textarea');
}

function type(number: number, text: string): void {
  const found = field(number);
  if (found === null || found.readOnly) {
    throw new Error(`The line ${number} is not open for typing.`);
  }
  found.focus();
  found.value = text;
  found.dispatchEvent(new Event('input', { bubbles: true }));
}

function translation(number: number): string | null {
  return words(probe('line-translation', row(number)));
}

// The page of a scene with this many lines, where the user has typed into the second one.
async function typing(lineCount = 3) {
  const served = await opened(lineCount);
  await press('Edit', row(2));
  type(2, 'typed');
  await pass(0);
  return served;
}

beforeEach(() => {
  vi.useFakeTimers();
  setLocale('en');
  fakeShell(() => ({ port: 4100, token: '0123456789abcdef'.repeat(4) }));
});

afterEach(async () => {
  await takeAway();
  removeFakeShell();
  document.body.replaceChildren();
  localStorage.clear();
  vi.useRealTimers();
});

describe('"Edit"', () => {
  test("opens the line's translation, with the focus in it", async () => {
    await opened(3);

    await press('Edit', row(2));

    expect(field(2)?.value).toBe('text 2');
    expect(field(2)?.lang).toBe('pt-BR');
    expect(document.activeElement).toBe(field(2));
    expect(button('Edit', row(2))).toBeNull();
    expect(translation(2)).toBe('text 2');
  });

  test('is named after its line, and a closed line has none', async () => {
    const served = backend(2);
    served.lines[1] = lineOf(2, { isClosed: true });

    await show(served.sceneId);

    const ids = button('Edit', row(1))?.getAttribute('aria-labelledby')?.split(' ') ?? [];
    expect(ids.map((id) => words(document.getElementById(id)))).toEqual(['1', 'Edit']);
    expect(button('Edit', row(2))).toBeNull();
  });

  test('opens several lines, each with a text of its own', async () => {
    await typing();
    await press('Edit', row(3));

    type(3, 'typed too');
    await pass(0);

    expect(field(2)?.value).toBe('typed');
    expect(field(3)?.value).toBe('typed too');
  });
});

describe('what the user typed', () => {
  test('stays, with the place he types at, while the line changes under it', async () => {
    const served = await typing();
    const before = field(2);
    before?.setSelectionRange(2, 2);
    served.lines[1] = lineOf(2, {
      translation: { text: 'by a model', seq: 2, lastChangedBy: 'model' },
    });

    await served.send(linesChanged(served.sceneId));

    expect(translation(2)).toBe('by a model');
    expect(field(2)).toBe(before);
    expect(field(2)?.value).toBe('typed');
    expect(field(2)?.selectionStart).toBe(2);
    expect(document.activeElement).toBe(before);
  });

  test('stays when the lines could not be read again', async () => {
    const served = await typing();

    served.routes.lines = () => refusal(500, 'server.unexpected');
    await served.send(linesChanged(served.sceneId));

    expect(probe('reading-failure')).not.toBeNull();
    expect(field(2)?.value).toBe('typed');
  });

  test('waits while other lines are shown, and the page says where', async () => {
    await typing(450);
    expect(probe('open-elsewhere')).toBeNull();

    await press('Next lines');
    expect(words(probe('open-elsewhere'))).toBe('Open for editing on other lines: 2');
    await pass(1_000);
    await press('Previous lines');

    expect(field(2)?.value).toBe('typed');
    expect(probe('open-elsewhere')).toBeNull();
  });

  test('is there when the page of the scene is made anew', async () => {
    const { sceneId } = await typing();

    await takeAway();
    await show(sceneId);

    expect(field(2)?.value).toBe('typed');
  });

  test('is dropped at "Cancel", and the focus goes back to "Edit"', async () => {
    await typing();

    await press('Cancel', row(2));

    expect(field(2)).toBeNull();
    expect(document.activeElement).toBe(button('Edit', row(2)));
    await press('Edit', row(2));
    expect(field(2)?.value).toBe('text 2');
  });
});

describe('a text typed before the program was closed', () => {
  // The backend of a scene, where the user had typed into this line and saved nothing.
  function typedBefore(number: number) {
    const served = backend(450);
    const drafts = createDrafts(served.sceneId);
    drafts.open(lineOf(number), 'pt-BR');
    drafts.edit(lineOf(number).id, 'typed');
    return served;
  }

  test('is in its line again, and nothing is sent', async () => {
    const served = typedBefore(2);

    await show(served.sceneId);
    await pass(1_000);

    expect(field(2)?.value).toBe('typed');
    expect(translation(2)).toBe('text 2');
    expect(served.calls.filter(({ method }) => method !== 'GET')).toHaveLength(0);
  });

  test('is told of when its line is not among those shown', async () => {
    const served = typedBefore(201);

    await show(served.sceneId);

    expect(words(probe('open-elsewhere'))).toBe('Open for editing on other lines: 201');
  });

  test('meets a line that has changed since: both are shown, and the second save replaces', async () => {
    const served = typedBefore(2);
    served.lines[1] = lineOf(2, {
      translation: { text: 'by another', seq: 5, lastChangedBy: 'human' },
    });
    await show(served.sceneId);
    await pass(1_000);

    await press('Save', row(2));
    await pass(1_000);
    expect(alertLines('editor-note')).toEqual([CHANGED]);
    expect(translation(2)).toBe('by another');
    expect(field(2)?.value).toBe('typed');
    expect(served.lines[1]?.translation?.text).toBe('by another');

    await press('Save', row(2));
    expect(served.lines[1]?.translation).toEqual({ text: 'typed', seq: 6, lastChangedBy: 'human' });
    expect(createDrafts(served.sceneId).byLine).toEqual({});
  });
});

describe('"Save"', () => {
  test('writes the text: the line shows it as changed by a human', async () => {
    const served = await typing();
    const answer = Promise.withResolvers<Response>();
    served.routes.save = async (call) => {
      const written = await served.ownSave(call);
      await answer.promise;
      return written;
    };

    await press('Save', row(2));
    expect(words(probe('editor-status'))).toBe('Saving');
    expect(field(2)?.readOnly).toBe(true);
    expect(button('Save', row(2))?.getAttribute('aria-disabled')).toBe('true');
    answer.resolve(Response.json({}));
    await pass(0);

    expect(translation(2)).toBe('typed');
    expect(words(probe('line-changed-by', row(2)))).toBe('Changed by a human');
    expect(field(2)).toBeNull();
    expect(document.activeElement).toBe(button('Edit', row(2)));
    expect(served.lines[1]?.translation?.text).toBe('typed');
  });

  test('of a line that changed meanwhile keeps the text, and the second one replaces the new', async () => {
    const served = await typing();
    served.lines[1] = lineOf(2, {
      translation: { text: 'by another', seq: 5, lastChangedBy: 'human' },
    });

    await press('Save', row(2));
    await pass(1_000);

    expect(alertLines('editor-note')).toEqual([CHANGED]);
    expect(translation(2)).toBe('by another');
    expect(field(2)?.value).toBe('typed');
    expect(served.lines[1]?.translation?.text).toBe('by another');

    await press('Save', row(2));
    expect(field(2)).toBeNull();
    expect(translation(2)).toBe('typed');
    expect(served.lines[1]?.translation).toEqual({ text: 'typed', seq: 6, lastChangedBy: 'human' });
  });

  test('of an empty text sends nothing and says so', async () => {
    const served = await typing();
    type(2, ' ');

    await press('Save', row(2));

    expect(alertLines('editor-note')).toEqual(['The text is empty']);
    expect(served.calls.filter(({ method }) => method === 'PUT')).toHaveLength(0);
    expect(field(2)?.value).toBe(' ');
  });

  test.each([
    { code: 'line.closed', told: ['This line is closed and takes no translation'] },
    {
      code: 'line.busy',
      told: ['Another change of this line is being written. Try again.'],
    },
    {
      code: 'server.unexpected',
      told: ['The text was not saved', 'The data service ran into an error'],
    },
  ])('refused with $code says why, and the text stays', async ({ code, told }) => {
    const served = await typing();
    served.routes.save = () => refusal(409, code);

    await press('Save', row(2));
    await pass(1_000);

    expect(alertLines('editor-note')).toEqual(told);
    expect(field(2)?.value).toBe('typed');
    expect(field(2)?.readOnly).toBe(false);
  });

  test('that got no answer says that nobody knows, and the text stays', async () => {
    const served = await typing();
    served.routes.save = () => Promise.reject(new TypeError('fetch failed'));

    await press('Save', row(2));

    expect(alertLines('editor-note')).toEqual([
      'The text may not have been saved',
      'No connection to the data service',
    ]);
    expect(field(2)?.value).toBe('typed');
    expect(document.activeElement).toBe(button('Save', row(2)));
  });
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every text of the editing is of its script',
  async (language) => {
    setLocale(language);
    const served = await opened(450);
    const edit = row(2).querySelector('button');
    const texts = [words(edit)];
    edit?.focus();
    edit?.click();
    await pass(0);
    const editor = probe('line-editor');
    const [save, cancel] = editor?.querySelectorAll('button') ?? [];
    texts.push(words(editor?.querySelector('label') ?? null), words(save ?? null));
    texts.push(words(cancel ?? null));
    const note = async (answer: () => Response): Promise<void> => {
      served.routes.save = answer;
      save?.click();
      await pass(1_000);
      texts.push(alertLines('editor-note')[0] ?? null);
    };
    const conflicts = ['line.closed', 'line.busy', 'line.changed', 'line.original_changed'];
    for (const code of [...conflicts, 'server.unexpected']) {
      await note(() => refusal(409, code));
    }
    await note(() => Response.json({}));
    served.lines[1] = lineOf(2, {
      sourceRevision: 2,
      translation: { text: 'by another', seq: 2, lastChangedBy: 'human' },
    });
    served.routes.save = () => refusal(409, 'line.changed');
    await note(() => refusal(409, 'line.changed'));
    await note(() => refusal(409, 'line.original_changed'));
    type(2, '');
    await note(() => refusal(500, 'server.unexpected'));
    type(2, 'typed');
    served.routes.save = () => new Promise(() => {});
    save?.click();
    await pass(0);
    texts.push(words(probe('editor-status')));
    probe('pager')?.querySelectorAll('button')[1]?.click();
    await pass(1_000);
    texts.push(words(probe('open-elsewhere')));

    expect(new Set(texts).size).toBe(15);
    for (const text of texts) {
      expect(isInScript(language, text ?? '')).toBe(true);
    }
  },
);
