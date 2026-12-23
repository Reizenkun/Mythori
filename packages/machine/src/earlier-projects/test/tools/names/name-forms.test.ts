import { describe, expect, test } from 'vitest';
import { bareName, holdsName, isFormOf, renameIn } from '../../../tools/names/name-forms.ts';

// Names as translations decline them, with invented texts, and the same rule in
// languages of other endings and of none.

describe('a name in another case is the same name', () => {
  test('Russian declines a name: the forms are the card’s name', () => {
    expect(holdsName('Ужин, который мы разделили с Мариной.', 'Марина')).toBe(true);
    expect(holdsName('Велосипед Марины', 'Марина')).toBe(true);
    expect(holdsName('дерево Косимы', 'Косима')).toBe(true);
    expect(holdsName('Так это место называет Юма.', 'Юма')).toBe(true);
    expect(holdsName('дом Юмы', 'Юма')).toBe(true);
    expect(holdsName('У тебя дело к Сазанке?', 'Сазанка')).toBe(true);
  });

  test('a name of several words holds in each of them, and a note in brackets is not part of it', () => {
    expect(holdsName('лавка Синего мельника', 'Синий мельник')).toBe(true);
    expect(holdsName('Я знаю мать той девочки.', 'Мать девочки')).toBe(true);
    expect(holdsName('Встреча с Аякой.', 'Аяка (Аоки Аяка)')).toBe(true);
    expect(bareName('Сатору (Аоки Сатору)')).toBe('Сатору');
  });

  test('other languages with capitals: an ending added or put in place of the last letter', () => {
    expect(holdsName('Dom Kosimie', 'Kosima')).toBe(true);
    expect(holdsName('Kais Haus', 'Kai')).toBe(true);
    expect(holdsName('Annoin sen Kosimalle.', 'Kosima')).toBe(true);
    expect(holdsName('Η Κοσίμα ήρθε.', 'Κοσίμα')).toBe(true);
    // In capitals, a word's last Σ is «σ» in its text when a letter follows the apostrophe, «ς» in the word alone.
    expect(holdsName("ΑΣ'Α", 'Ας')).toBe(true);
  });

  test('in a script without capitals the name is a part of the text, with the particles that join it', () => {
    expect(holdsName('澪は笑った。', '澪')).toBe(true);
    expect(holdsName('지우는 웃었다.', '지우')).toBe(true);
    expect(holdsName('وجاء سامي أخيرا', 'سامي')).toBe(true);
    expect(holdsName('悠は笑った。', '澪')).toBe(false);
  });
});

describe('another name is not a form of the card’s', () => {
  test('two names a card and a glossary gave one character', () => {
    expect(holdsName('Ужин, который мы разделили с Мариной.', 'Карина')).toBe(false);
    expect(holdsName('родители Эй', 'Ай')).toBe(false);
    expect(holdsName('Ай пришла.', 'Эй')).toBe(false);
    expect(holdsName('Меч Шигеру', 'Сигеру')).toBe(false);
    expect(holdsName('рамен по-мариновски', 'Карина')).toBe(false);
  });

  test('a word that only begins like a name is none: a name keeps its capital, and a short one is only itself', () => {
    expect(holdsName('Коробка шоколадных конфет.', 'Конта')).toBe(false);
    expect(holdsName('Целый ящик наград.', 'Наги')).toBe(false);
    expect(holdsName('Тарелка жареного риса.', 'Рин')).toBe(false);
    expect(holdsName('Большой айсберг', 'Ай')).toBe(false);
    expect(isFormOf('Эйлер', 'Эй')).toBe(false);
    expect(isFormOf('Лис', 'Ли')).toBe(false);
  });

  test('another character’s name is theirs, though it begins like this one', () => {
    const cards = ['Аки', 'Акира', 'Харука', 'Харуми', 'リン', 'リンコ'];
    const others = (name: string) => cards.filter((card) => card !== name);
    expect(holdsName('Акира пришла.', 'Аки', others('Аки'))).toBe(false);
    expect(holdsName('дом Акиры', 'Аки', others('Аки'))).toBe(false);
    expect(holdsName('Аки пришла.', 'Акира', others('Акира'))).toBe(false);
    expect(holdsName('Аки и Акира', 'Аки', others('Аки'))).toBe(true);
    expect(holdsName('с Харукой', 'Харуми', others('Харуми'))).toBe(false);
    expect(holdsName('с Харукой', 'Харука', others('Харука'))).toBe(true);
    expect(holdsName('リンコは笑った。', 'リン', others('リン'))).toBe(false);
    expect(holdsName('リンとリンコ', 'リン', others('リン'))).toBe(true);
    expect(renameIn('Акира пришла к Аки.', 'Аки', 'Акио', others('Аки'))).toBe(
      'Акира пришла к Акио.',
    );
    expect(renameIn('リンとリンコ', 'リン', 'ミオ', others('リン'))).toBe('ミオとリンコ');
  });

  test('a short name puts at most two letters in place of its last one', () => {
    expect(isFormOf('Рисую', 'Рин')).toBe(false);
    expect(holdsName('Кокэси', 'Коки')).toBe(false);
    expect(holdsName('Наглая девчонка.', 'Наги')).toBe(false);
    expect(holdsName('Пойдёшь с Юмой?', 'Юма')).toBe(true);
    expect(holdsName('Голос Рэи.', 'Рэа')).toBe(true);
  });
});

describe('a name written anew in a text, form for form', () => {
  test('each form of the old name becomes the same form of the new one', () => {
    expect(renameIn('госпожа Марина', 'Марина', 'Карина')).toBe('госпожа Карина');
    expect(renameIn('Ужин, который мы разделили с Мариной.', 'Марина', 'Карина')).toBe(
      'Ужин, который мы разделили с Кариной.',
    );
    expect(renameIn('Меч Шигеру', 'Шигеру', 'Сигеру')).toBe('Меч Сигеру');
    expect(renameIn('МАРИНА!', 'Марина', 'Карина')).toBe('КАРИНА!');
  });

  test('a word made from the name changes with it; a short name changes only where it stands alone', () => {
    expect(renameIn('рамен по-мариновски', 'Марина', 'Карина')).toBe('рамен по-кариновски');
    expect(renameIn('родители Эй', 'Эй', 'Ай')).toBe('родители Ай');
    expect(renameIn('Ai is Эй in the glossary.', 'Эй', 'Ай')).toBe('Ai is Ай in the glossary.');
    expect(renameIn('Эйлер у Эй', 'Эй', 'Ай')).toBe('Эйлер у Ай');
  });

  test('a word that only begins like the old name stays', () => {
    expect(renameIn('Рис и Рин', 'Рин', 'Рон')).toBe('Рис и Рон');
    expect(renameIn('жареного риса для Рина', 'Рин', 'Рон')).toBe('жареного риса для Рона');
  });

  test('a small word that shares four letters with the name is no word made from it', () => {
    expect(renameIn('маринованный огурец и марионетка Марии', 'Мария', 'Марья')).toBe(
      'маринованный огурец и марионетка Марьи',
    );
    expect(renameIn('команда Комаки', 'Комаки', 'Томаки')).toBe('команда Томаки');
  });

  test('a form the new name cannot take stays, and says so', () => {
    const text = renameIn('дерево Косимы', 'Косима', 'Косимо');
    expect(text).toBe('дерево Косимы');
    expect(holdsName(text, 'Косима')).toBe(true);
  });

  test('in a script without capitals the name is replaced where it stands', () => {
    expect(renameIn('澪の駅', '澪', 'ミオ')).toBe('ミオの駅');
  });

  test('a new name that is the old one with letters more leaves the words that are it already', () => {
    expect(renameIn('дом Минамико и Минами', 'Минами', 'Минамико')).toBe('дом Минамико и Минамико');
    expect(renameIn('Акио ждёт Аки', 'Аки', 'Акио')).toBe('Акио ждёт Акио');
    expect(renameIn('リンコとリン', 'リン', 'リンコ')).toBe('リンコとリンコ');
    expect(
      renameIn('Синий мельник Ато и Синий мельник', 'Синий мельник', 'Синий мельник Ато'),
    ).toBe('Синий мельник Ато и Синий мельник Ато');
    expect(renameIn('синий мельник Ато', 'Синий мельник', 'Синий мельник Ато')).toBe(
      'синий мельник Ато',
    );
  });
});
