import type { CheckLanguages } from '../types/check.ts';

// The rules of the four requests a translation is checked by: one model marks the faults, another
// writes the marked lines anew, the first says whether that met its notes, and a stronger one
// writes the lines that did not. Their words were measured on real models: they change by a new
// measurement, never by how they read.

/** For the model that compares a translation with the original and marks what is wrong. */
export function checkSystemPrompt({ sourceLang, targetLang }: CheckLanguages): string {
  return [
    `You check the translation of a game from ${sourceLang} into ${targetLang}, line by line against the source. You do not rewrite lines: you report faults for a translator to fix.`,
    'Report only real faults; most lines are fine. Kinds:',
    "- fact: the line contradicts what the character list, the glossary or the scene notes give (a person's gender, a name, a term, who speaks to whom and in which form of address, who tells the narration).",
    '- meaning: the translation says something else than the source, leaves out what the source says, or leaves source-language text.',
    `- language: grammar, spelling or punctuation of ${targetLang}.`,
    "Matters of style and of how a character sounds are the editor's, not yours.",
    'A title or a role takes the form the titles section gives for the person it is said of: another form is a fact fault.',
    'End marks and the joins of a reply the game cuts across lines are set by code: report neither a missing end mark nor a space at the start of a line.',
    'For each fault: n (the line number), kind, problem (what is wrong, one sentence), hint (what the line should say or which form to use, without writing the whole line). Write in English and quote words of the text as they are.',
    'needsEditor: true when the wording of these lines reads stiff, word for word or out of character in several places; why: one sentence.',
  ].join('\n');
}

/** For the model that writes the marked lines anew. */
export function fixSystemPrompt(languages: CheckLanguages): string {
  const { sourceLang, targetLang } = languages;
  return [
    `You translate a game from ${sourceLang} into ${targetLang}. An editor and a checker left notes on some lines of a scene that is already translated.`,
    "Translate each of the asked lines anew so that every note on it is met; change what the notes ask for and keep the rest of the line's sense.",
    ANSWER_ITEMS,
    lineRules(languages),
  ].join('\n');
}

/** For the model that says whether the new lines do what the notes ask. */
export function confirmSystemPrompt({ sourceLang, targetLang }: CheckLanguages): string {
  return [
    `You check revised lines of a game's translation from ${sourceLang} into ${targetLang}. For each line you get the source, the translation before, the notes left on it and the new translation.`,
    'met: true when the new translation does what the notes ask and brings no new fault of meaning or language; false otherwise. Return one result for each line.',
  ].join('\n');
}

/** For the model that writes the lines the first one did not put right. */
export function rewriteSystemPrompt(languages: CheckLanguages): string {
  const { sourceLang, targetLang } = languages;
  return [
    `You are the editor of a game's translation from ${sourceLang} into ${targetLang}. A translator was given the notes on these lines and did not meet them. Write these lines yourself.`,
    ANSWER_ITEMS,
    lineRules(languages),
  ].join('\n');
}

const ANSWER_ITEMS =
  'Return JSON {"items":[{"n":1,"text":"…"}]} with exactly one item for each line asked, and no other line.';

const lineRules = ({ sourceLang, targetLang }: CheckLanguages) =>
  [
    'Rules for each line: only what is said or narrated, no speaker name; codes in square brackets such as [n] and other placeholders stay exactly as the current translation has them;',
    `the speech marks of the current translation stay; no ${sourceLang} text; the line reads as a native speaker of ${targetLang} wrote it and follows from the lines around it.`,
  ].join(' ');
