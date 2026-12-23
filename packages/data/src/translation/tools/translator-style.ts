import { writingOf } from '@mythori/shared/writing/index.ts';

// The translator's style rules, after the style guide of an earlier
// program: the full meaning first, then natural modern prose
// in each character's own voice, with jokes and made-up words carried over by
// their effect. Russian gets its own conventions on top, and a Japanese
// original into Russian its names' spelling and suffixes.

/** The languages as the prompt names the target ("Russian"), and both as tags. */
interface StyleLanguages {
  targetLang: string;
  sourceTag: string;
  targetTag: string;
}

export function translatorStyle(languages: StyleLanguages): string[] {
  const lang = languages.targetLang;
  const rules = [
    'Language and style:',
    `- Write modern, clear, natural ${lang}. Lines must sound the way real people of that age and character talk.`,
    '- No archaic, rare, ornate or bookish words just to sound literary, no bureaucratese, artificial solemnity or literal calques: when an ordinary word conveys the meaning exactly, use it. Archaic or solemn words only where that is a feature of the source, the character or a joke.',
    '- Modern does not mean slang: keep ordinary narration free of youth slang, memes and rudeness the source does not have.',
    "- Keep each character's own voice: rude, polite, childish, reserved or emotional speech stays so. Do not flatten everyone into one style, and do not add speech traits the source does not have.",
    'Meaning and context:',
    '- Translate the full meaning of every line: negations, conditions, doubt, degree of certainty, cause and effect, emotional shade. Drop no details; add no events, motives or explanations of your own.',
    '- Do not turn a guess into a fact or reveal what the reader or the characters do not know yet.',
    'Jokes, idioms and sounds:',
    `- Render idioms with natural ${lang} expressions of the same meaning and tone.`,
    '- In a joke keep the mechanism of the humour, the facts and the images; adapt the wording when a literal translation would make the joke incomprehensible. Do not replace it with a joke of your own.',
    `- A word, nickname or abbreviation a character makes up becomes one in ${lang}, made up the same way, with the same effect. Never leave a transliteration a reader of ${lang} cannot understand: transliterate only names of people and places and established proper nouns.`,
    `- Render interjections and sound reactions the way ${lang} speakers would; do not transliterate them mechanically or reduce every reaction to one word.`,
    '- Keep deliberate repetition, hesitation, things left unsaid and speech habits. Do not vary words or forms of address just to avoid repetition.',
    'Names and forms of address:',
    '- The glossary and the character list take priority over your own spelling and synonyms. Use names, terms and forms of address consistently, declined as the language requires.',
    '- Do not add forms of address that are not in the source.',
  ];
  if (writingOf(languages.targetTag).language !== 'ru') return rules;
  rules.push(
    'Russian conventions:',
    '- Always write ё where Russian has it: «ещё», «всё», «её», «пришёл».',
  );
  if (writingOf(languages.sourceTag).language === 'ja') {
    rules.push(
      '- New Japanese names follow the Polivanov system unless the glossary spells them otherwise.',
      '- Keep name suffixes with a hyphen unless the glossary says otherwise: -сан, -кун, -тян, -сама, -сэмпай.',
    );
  }
  rules.push(
    "- Choose «ты» or «вы» from the character notes and the pair's earlier lines; change it only when the relationship or the tone of the scene changes.",
  );
  return rules;
}
