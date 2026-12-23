import { describe, expect, test } from 'vitest';
import { names, namesOf, termsIn } from '../../tools/name-matching.ts';

describe('the characters a line names', () => {
  test('a name counts as a whole word in a script with spaces, anywhere in one without', () => {
    expect(names('Did you see Ann?', 'Ann')).toBe(true);
    expect(names("That's Ann's house.", 'Ann')).toBe(true);
    expect(names('JoAnn is late.', 'Ann')).toBe(false);
    expect(names('Anna of Annfield.', 'Ann')).toBe(false);
    expect(names('葵は笑った。', '葵')).toBe(true);
    expect(names('Good morning, <player>!', '<player>')).toBe(true);
  });

  test('a mark that names nobody is no name of a character', () => {
    expect(namesOf({ source: 'Night Watch', aliases: ['???'] })).toEqual(['Night Watch']);
    expect(namesOf({ source: 'Unknown', aliases: ['？？？'] })).toEqual(['Unknown']);
  });

  test('in a script without spaces, a name inside another character’s longer name does not name its own', () => {
    expect(names('ミナトが来た。', 'ミナ', ['ミナト'])).toBe(false);
    expect(names('ミナとミナト', 'ミナ', ['ミナト'])).toBe(true);
    expect(names('ミナとミナト', 'ミナト', ['ミナ'])).toBe(true);
  });

  test('nor does one inside the longest of several longer names that begin alike', () => {
    expect(names('ミナミ', 'ミ', ['ミナ', 'ミナミ'])).toBe(false);
  });
});

describe('the terms a line names, as its prompt gets them', () => {
  const named = (text: string, sources: string[], others?: string[]) =>
    termsIn(
      text,
      sources.map((source) => ({ source })),
      others,
    ).map((term) => term.source);
  const namesTerm = (text: string, source: string) => named(text, [source]).length > 0;

  test('one term at a time by the same rule', () => {
    expect(namesTerm('Lantern Oil', 'lantern oil')).toBe(true);
    expect(namesTerm('Tell me more.', 'ore')).toBe(false);
    expect(namesTerm('Press tab.', 'Tab')).toBe(false);
  });

  test('a term is whole words: no word that only holds it', () => {
    expect(named("You're kidding, right? Tell me more.", ['kid', 'ore'])).toEqual([]);
    expect(named('Hey, kid. Got any ore?', ['kid', 'ore'])).toEqual(['kid', 'ore']);
  });

  test('a term of several words in any case; one word keeps its case', () => {
    expect(named('Lantern Oil', ['lantern oil'])).toEqual(['lantern oil']);
    expect(named('Hand Over Ferry Ticket', ['ferry ticket'])).toEqual(['ferry ticket']);
    expect(named('Press tab to pass.', ['Tab', 'Pass'])).toEqual([]);
  });

  test('a last word of four letters or more with an ending is the term, a shorter one is not', () => {
    expect(named('Two ferry tickets and some crops.', ['ferry ticket', 'crop'])).toEqual([
      'ferry ticket',
      'crop',
    ]);
    expect(named('I feel at the table, the kids...', ['fee', 'tab', 'kid'])).toEqual([]);
    expect(named('The cropland.', ['crop'])).toEqual([]);
  });

  test('a mark written apart from its letter is of the word: a term is not found inside it', () => {
    const composed = 'Protégé wanted';
    expect(namesTerm(composed, 'Prote')).toBe(false);
    expect(namesTerm(composed.normalize('NFD'), 'Prote')).toBe(false);
    expect(namesTerm(composed.normalize('NFD'), 'Protégé'.normalize('NFD'))).toBe(true);
  });

  // A letter outside the BMP is two UTF-16 units, neither of them a letter alone.
  test('a letter written as two units is of the word too, before the term or after it', () => {
    expect(namesTerm('𝐀kid', 'kid')).toBe(false);
    expect(namesTerm('kid𝐀', 'kid')).toBe(false);
    expect(namesTerm('crop𝐀𝐀𝐀', 'crop')).toBe(false);
    expect(namesTerm('𝐀 kid', 'kid')).toBe(true);
    expect(namesTerm('crops 𝐀', 'crop')).toBe(true);
  });

  test('in a script without spaces, anywhere', () => {
    expect(named('朝の港に、小さな船が着いた。', ['港', '船'])).toEqual(['港', '船']);
    expect(named('시장에 갔다.', ['시장'])).toEqual(['시장']);
  });

  describe('in a script without spaces, a term inside a longer name or term', () => {
    test('is not named by a longer term, unless it stands alone too', () => {
      expect(named('灯台へ行く。', ['灯', '灯台'])).toEqual(['灯台']);
      expect(named('灯台の灯が消えた。', ['灯', '灯台'])).toEqual(['灯', '灯台']);
    });

    test('is not named by a longer name', () => {
      expect(named('星野が来た。', ['星'], ['星野'])).toEqual([]);
      expect(named('星野が星を見た。', ['星'], ['星野'])).toEqual(['星']);
    });

    test('is named where the name or the other term is no longer than it', () => {
      expect(named('星が来た。', ['星'], ['星'])).toEqual(['星']);
      expect(named('星が来た。', ['星', '星'])).toEqual(['星', '星']);
    });

    test('is not named by the longest of several longer terms that begin alike', () => {
      expect(named('月見月の夜。', ['月', '月見', '月見月'])).toEqual(['月見月']);
    });

    test('is not named when either is written with spaces around it', () => {
      expect(named('灯台へ行く。', [' 灯 ', '灯台'])).toEqual(['灯台']);
      expect(named('灯台へ行く。', ['灯', ' 灯台 '])).toEqual([' 灯台 ']);
      expect(named('灯台へ行く。', ['灯'], [' 灯台 '])).toEqual([]);
    });

    test('of several words is told from the longer one in any letter case', () => {
      expect(named('s級 結界を張る。', ['S級 結界'])).toEqual(['S級 結界']);
      expect(named('S級 結界石を拾う。', ['S級 結界', 's級 結界石'])).toEqual(['s級 結界石']);
    });
  });

  test('in a script with spaces, a longer name or term takes none from a shorter one', () => {
    const both = ['Oil', 'Lantern Oil'];
    expect(named('Lantern Oil here', both, ['Lantern Oil'])).toEqual(both);
    expect(named("You're kidding.", ['kid'], ['kidding'])).toEqual([]);
  });
});
