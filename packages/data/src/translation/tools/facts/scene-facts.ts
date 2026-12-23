import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';
import type { PromptFacts, RequestLine, SceneFacts } from '../../types/translation.ts';
import { namesIn } from '../names-in.ts';
import { characterTargets, speakerName, unspokenVoices } from '../scene-request.ts';
import { characterRow, section, termRow } from '../translator-prompt.ts';

/**
 * What a request that is not the translator's tells of the game's facts: the sections the
 * translator is given for the same lines, word for word, so that a line is judged by what it was
 * translated by.
 */
export function sceneFacts(
  lines: readonly RequestLine[],
  names: readonly PromptName[],
  unspoken: PromptFacts['unspoken'],
): SceneFacts {
  const { characters, glossary } = namesIn(names, lines);
  const voices = [...characters, ...unspokenVoices(lines, unspoken)];
  const sections = [
    section('# Characters', voices.map(characterRow)),
    section('# Glossary', glossary.map(termRow)),
  ];
  const targets = characterTargets(names);
  return {
    sections: sections.filter(Boolean),
    speakerOf: new Map(lines.map((line) => [line.id, speakerName(line, targets)])),
  };
}
