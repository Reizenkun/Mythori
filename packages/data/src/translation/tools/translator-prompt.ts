import { writingOf } from '@mythori/shared/writing/index.ts';
import type {
  ChunkLine,
  ContextLine,
  ListedCharacter,
  ListedTerm,
  PromptLanguages,
  TranslatedLine,
  TranslatePromptInput,
} from '../types/translation.ts';
import { translatorStyle } from './translator-style.ts';

// The translator's prompt. Its words were measured on real models: they change by a new
// measurement, never by how they read. The rules, the same for every request of a project, are
// the system prompt, which a service can keep in its cache.

export function translatorSystemPrompt(input: PromptLanguages): string {
  const { outer, inner } = writingOf(input.targetTag).quotes;
  return [
    `You translate a game from ${input.sourceLang} into ${input.targetLang}.`,
    'Translate every numbered line of the chunk, and only those lines. Return JSON:',
    '{"items":[{"n":1,"text":"…"}, …]} with exactly one item per number, in order.',
    'Rules:',
    '- Keep one translation per number. Never move text between numbers, never merge or split numbers.',
    '- "text" is only what the character says or the narration. Never put the speaker\'s name or a "Name:" prefix into it.',
    `- If a line is wrapped in 「…」 or 『…』, wrap the translation in ${outer[0]}…${outer[1]} (nested quotes as ${inner[0]}…${inner[1]}).`,
    '- Do not insert line breaks; the game wraps text itself.',
    '- Keep placeholders such as ⟦1⟧ exactly as they are.',
    '- Never add notes, comments or explanations inside "text". Never leave source-language words.',
    '- If a sentence of the original is split across two numbers and the target language cannot be split the same way, still give each number its own part, and set "mergeWithNext": true on the first of them.',
    ...translatorStyle(input),
    input.styleGuide
      ? `Project style guide (takes priority over the rules above):\n${input.styleGuide}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** A section with nothing to list is left out. */
export function translatorUserPrompt(input: TranslatePromptInput): string {
  const { characters, glossary, previous, chunk, following } = input;
  const sections = [
    section('# Characters', characters.map(characterRow)),
    section('# Glossary', glossary.map(termRow)),
    section('# Already translated (context, do not repeat)', previous.map(translatedRow)),
    section('# Chunk to translate', chunk.map(chunkRow)),
    section('# What follows (context only, do not translate)', following.map(contextRow)),
  ];
  return sections.filter(Boolean).join('\n\n');
}

export const section = (heading: string, rows: string[]) =>
  rows.length > 0 ? [heading, ...rows].join('\n') : '';

export const characterRow = ({ source, target, note }: ListedCharacter) =>
  `- ${source}${target ? ` → ${target}` : ''}${note ? `: ${note}` : ''}`;

export const termRow = ({ source, target, note }: ListedTerm) =>
  `- ${source} → ${target}${note ? ` (${note})` : ''}`;

const chunkRow = (line: ChunkLine) => `${line.n}. [${line.kind}] ${contextRow(line)}`;

const translatedRow = (line: TranslatedLine) => `${contextRow(line)}\n  = ${line.translation}`;

const contextRow = ({ speaker, source }: ContextLine) => `${speakerLabel(speaker)}${source}`;

// The speaker sits in its own field so models do not copy it into the text.
const speakerLabel = (speaker: string | null) => (speaker ? `(speaker: ${speaker}) ` : '');
