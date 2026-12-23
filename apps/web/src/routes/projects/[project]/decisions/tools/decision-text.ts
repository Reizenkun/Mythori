import { FACTS_CHANGED } from '@mythori/shared/contract/decisions-api.ts';
import { FACTS_BUSY } from '@mythori/shared/contract/facts-api.ts';
import type { DecisionsAnswer } from '@mythori/shared/types/project/decisions-api.ts';
import { t } from 'yapyak';
import { languageName } from '../../../../../lib/tools/languages/index.ts';
import type { Trouble } from '../../../../../lib/types/trouble.ts';
import type { DecisionGroup, Decisions } from '../types/decisions.ts';

/** What the page tells of its readings and of the check, each on a line of its own. */
export function statusTexts(decisions: Decisions): string[] {
  const { state, isReading, isChecking, lastCheck } = decisions;
  if (isChecking) {
    return [t('Checking the facts')];
  }
  if (state.step !== 'shown') {
    return isReading ? [t('Reading the decisions')] : [];
  }
  const { factsVersion, checkedVersion, groups } = state.answer;
  if (factsVersion === 0) {
    return [t('This project has no facts yet')];
  }
  if (checkedVersion === null) {
    return [t('The facts have not been checked yet')];
  }
  if (checkedVersion !== factsVersion) {
    return changedTexts(state.answer, decisions.isOwnChange);
  }
  const texts: string[] = [];
  if (lastCheck !== null) {
    texts.push(t('The facts are checked. New questions: {count}', { count: lastCheck.opened }));
  }
  if (groups.length === 0) {
    texts.push(t('Nothing is missing in the facts'));
  }
  return texts;
}

// That nothing is missing is not known then: the changed facts were not checked.
function changedTexts({ groups }: DecisionsAnswer, isOwnChange: boolean): string[] {
  const changed = isOwnChange
    ? t('Your answers are saved. Check again to see if they raise new questions.')
    : t('The facts changed after the last check.');
  return groups.length === 0
    ? [changed, t('No questions are left from the last check.')]
    : [changed];
}

/** Why a check gave nothing: the first line, and whether the trouble's own text follows it. */
export function checkFailureText(trouble: Trouble): { text: string; isWhole: boolean } {
  if (trouble.status === 'failed') {
    return { text: t('The facts may not have been checked'), isWhole: false };
  }
  switch (trouble.refusal.code) {
    case FACTS_CHANGED:
      return {
        text: t('The facts or the languages changed during the check. Check again.'),
        isWhole: true,
      };
    case FACTS_BUSY:
      return {
        text: t('Another change of the facts is being written. Check again.'),
        isWhole: true,
      };
    default:
      return { text: t('The facts were not checked'), isWhole: false };
  }
}

/** What the decisions of a group ask, in the language of the translation the question is of. */
export function questionText(question: DecisionGroup['question'], language: string): string {
  switch (question) {
    case 'speaker_card':
      return t('Speakers who are not among the characters');
    case 'character_gender':
      return t('Characters whose gender is not known');
    case 'character_name':
      return t('Characters without a name in the translation ({language})', {
        language: languageName(language),
      });
    case 'term_bearer':
      return t('Words for people that are said of nobody yet');
    case 'term_form':
      return t('Words for people without a form for the gender they are said of ({language})', {
        language: languageName(language),
      });
    case 'scene_narrator':
      return t('Scenes whose narrator is not known');
    // One the page has no words for yet is still listed and counted.
    default:
      return t('Other questions');
  }
}
