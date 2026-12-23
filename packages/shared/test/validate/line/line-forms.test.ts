import { expect, test } from 'vitest';
import type { ChunkLine } from '../../../src/types/validate/chunk.ts';
import { validateLine } from '../../../src/validate/line.ts';

const line = (source: string, n = 1): ChunkLine => ({ n, source, kind: 'dialogue' });
const EN_RU = { target: 'ru', source: 'en' };

// One game held 20 such lines, for a player the game gives no gender.
test('a word in two forms goes back in any language; brackets of any other kind do not', () => {
  const codes = (text: string, target = 'ru') =>
    validateLine(
      { n: 1, source: 'I lent Komaki a brass whistle for the day.', kind: 'system' },
      text,
      { target, source: 'en' },
    ).map((i) => i.code);
  for (const text of [
    'Я дал(а) Комаки латунный свисток на сегодня.',
    'Уважаемый(ая) <player>, свисток нужно вернуть сегодня.',
    'Вчера ты вышла и принёс(ла) для неё свисток.',
  ]) {
    expect(codes(text)).toContain('line.both_forms');
  }
  for (const text of [
    'Я дал Комаки латунный свисток на сегодня.',
    'Я дала Комаки латунный свисток на сегодня.',
    'Я дал Комаки свисток (а) из латуни на сегодня.',
    'Свисток для Комаки (на сегодня) уже у меня в руках.',
  ]) {
    expect(codes(text)).not.toContain('line.both_forms');
  }
  // Any language that writes them this way, not only the one they were seen in.
  expect(codes('Estoy cansado(a) de buscar el silbato por toda la casa.', 'es')).toContain(
    'line.both_forms',
  );
  expect(codes("Je suis content(e) de ce sifflet pour aujourd'hui même.", 'fr')).toContain(
    'line.both_forms',
  );
  expect(codes('Eine Pfeife für die Lehrer(in) von heute, bitte sehr.', 'de')).toContain(
    'line.both_forms',
  );
  expect(codes('Zrobił(a) dzisiaj wszystko, co trzeba było zrobić z gwizdkiem.', 'pl')).toContain(
    'line.both_forms',
  );
  // Readings in brackets and capitals are ordinary text; a source that writes it so is the game's own.
  expect(codes('東京(とうきょう)へ行く前に笛を小巻に渡した。', 'ja')).not.toContain(
    'line.both_forms',
  );
  expect(codes('Звук (макс.) на сегодня у свистка Комаки вот такой.')).not.toContain(
    'line.both_forms',
  );
  expect(codes('Свисток HP(MAX) на сегодня у Комаки уже есть.')).not.toContain('line.both_forms');
  expect(
    validateLine(
      { n: 1, source: 'Take the item(s) with you.', kind: 'system' },
      'Tome el objeto(s) y llévelo consigo.',
      { target: 'es', source: 'en' },
    ).map((i) => i.code),
  ).not.toContain('line.both_forms');
  // After a slash, as a model wrote the first Polish lines it was asked for without a gender («wypełniłeś/aś»).
  for (const [text, target] of [
    ['Dokładnie wypełniłeś/aś dzisiaj formularz lotu!', 'pl'],
    ['Dzisiaj wypełniłeś/wypełniłaś cały formularz.', 'pl'],
    ['Estoy cansado/a de buscar el silbato.', 'es'],
  ] as const) {
    expect([text, codes(text, target)]).toEqual([text, ['line.both_forms']]);
  }
  const ownSlash = {
    n: 1,
    source: 'Six kites (and/or paper boats) folded up.',
    kind: 'system' as const,
  };
  expect(
    validateLine(ownSlash, 'Sechs Drachen (und/od. Papierboote) gefaltet und/od.', {
      target: 'de',
      source: 'en',
    }).map((i) => i.code),
  ).not.toContain('line.both_forms');
  expect(codes('Скорость ветра сегодня 5 км/ч, свисток у Комаки.')).not.toContain(
    'line.both_forms',
  );
});

// Six of that game's quest log lines wrote the other form whole: the short bracket let them through.
test('a word in two forms goes back also when the bracket repeats the word whole', () => {
  const issues = (text: string) =>
    validateLine(
      { n: 1, source: 'She asked me to hold the ladder by the wall.', kind: 'system' },
      text,
      { target: 'ru', source: 'en' },
    ).filter((i) => i.code === 'line.both_forms');
  expect(issues('Она просит, чтобы я помог(помогла) ей с лестницей у стены.')).toEqual([
    { n: 1, code: 'line.both_forms', detail: 'write one form, not both: помог(помогла)' },
  ]);
  expect(issues('Нашёл(нашла) синий зонт с белыми полосами.').map((i) => i.detail)).toEqual([
    'write one form, not both: Нашёл(нашла)',
  ]);
  // A bracket that does not start as the word does, or stands apart, is ordinary text.
  expect(issues('Она просит, чтобы я помог ей (с лестницей) у стены.')).toEqual([]);
  expect(issues('Она просит, чтобы я помог(лестница) ей у стены сегодня.')).toEqual([]);
});

// One game printed «Akira'у»: the translation glued a case ending onto the token the game fills with the player's name.
test('a token with an ending glued on goes back, in the translation’s own letters only', () => {
  const issues = (source: string, text: string, target = 'ru') =>
    validateLine(line(source), text, { target, source: 'en' }).filter(
      (i) => i.code === 'line.placeholder_ending',
    );
  const source = 'never any good at folding maps, and, oh, <player>';
  expect(issues(source, "складываю карты, и, ой, <player>'у")).toEqual([
    {
      n: 1,
      code: 'line.placeholder_ending',
      detail: "<player>'у: build the sentence so the word the game fills in needs no ending",
    },
  ]);
  expect(issues('Lap ⟦1⟧ of the race.', 'Круг ⟦1⟧-й гонки.').map((i) => i.detail)).toEqual([
    '⟦1⟧-й: build the sentence so the word the game fills in needs no ending',
  ]);
  expect(issues(source, 'складываю карты, и, ой, <player> как раз их искал')).toEqual([]);
  // English «'s» fits any name; a source that glues the same ending is the game's own.
  expect(issues("That's <player>'s kite.", "C'est le cerf-volant de <player>.", 'fr')).toEqual([]);
  expect(issues('「<player>の凧」', "<player>'s kite", 'en')).toEqual([]);
  expect(issues("Это змей <player>'а.", "Это змей <player>'а.")).toEqual([]);
});

// One model wrote ⟦player⟧ for a game's <player> in 3 lines of 289 that hold a token: the name never shows, and only the build stopped on it.
test('a mark of the app the line was not given goes back', () => {
  const issue = (text: string) =>
    validateLine(line('<player>. Never expected snow on market day.'), text, {
      target: 'ru',
      source: 'en',
    }).filter((i) => i.code === 'line.placeholder_invented');
  expect(issue('⟦player⟧. Вот уж не ждали снега в базарный день.')).toEqual([
    {
      n: 1,
      code: 'line.placeholder_invented',
      detail: "⟦player⟧: write the line's tokens as its source does",
    },
  ]);
  expect(issue('<player>. Вот уж не ждали снега в базарный день.')).toEqual([]);
  // A source that holds the mark itself is the game's own text.
  expect(
    validateLine(
      line('⟦note⟧ Never expected snow on market day.'),
      '⟦note⟧ Не ждали снега в базарный день.',
      { target: 'ru', source: 'en' },
    ).map((i) => i.code),
  ).not.toContain('line.placeholder_invented');
});

// One game's card named a character «Эй» and its glossary «Ай»: 228 of 266 lines came out «Ай».
test('a form the glossary forbids goes back in any of its forms, with what to write instead', () => {
  const forbidden = (
    source: string,
    text: string,
    rules: { source: string; target: string; form: string }[],
  ) =>
    validateLine({ n: 1, source, kind: 'dialogue', forbidden: rules }, text, EN_RU).filter(
      (i) => i.code === 'line.forbidden_form',
    );
  const ai = [{ source: 'Ai', target: 'Эй', form: 'Ай' }];
  expect(forbidden('W-We can still dance, Ai...', 'М-мы ещё потанцуем, Ай...', ai)).toEqual([
    { n: 1, code: 'line.forbidden_form', detail: 'write Ai as "Эй", not "Ай"' },
  ]);
  expect(forbidden('W-We can still dance, Ai...', 'М-мы ещё потанцуем, Эй...', ai)).toEqual([]);
  expect(forbidden('Ai sketched the iceberg.', 'Эй нарисовала айсберг.', ai)).toEqual([]);
  const marina = [{ source: 'Marina', target: 'Карина', form: 'Марина' }];
  expect(
    forbidden(
      "I've been saving the postcards for Ms. Marina, since they",
      'Берегу эти открытки для госпожи Марины, ведь они',
      marina,
    ),
  ).toHaveLength(1);
  // A word of the term's own, not a name, in any of its forms; and a form the original itself writes is the game's.
  expect(
    forbidden('The station is small.', 'Это маленький вокзал.', [
      { source: 'station', target: 'станция', form: 'вокзал' },
    ]),
  ).toHaveLength(1);
  expect(
    forbidden('Meet me at the station.', 'Встретимся на вокзале.', [
      { source: 'station', target: 'станция', form: 'вокзал' },
    ]),
  ).toHaveLength(1);
  expect(
    forbidden('Tokyo is big.', 'Tokyo большой.', [
      { source: 'Tokyo', target: 'Токио', form: 'Tokyo' },
    ]),
  ).toEqual([]);
});

test('another character’s name is no form the glossary forbids, though it begins with it', () => {
  const rin = [{ source: 'Rin', target: 'Рин', form: 'Лин', others: ['Рин', 'Линда'] }];
  const codes = (text: string) =>
    validateLine(
      { n: 1, source: 'Rin and Linda came.', kind: 'dialogue', forbidden: rin },
      text,
      EN_RU,
    ).map((i) => i.code);
  expect(codes('Рин и Линда пришли.')).not.toContain('line.forbidden_form');
  expect(codes('Лин и Линда пришли.')).toContain('line.forbidden_form');
});
