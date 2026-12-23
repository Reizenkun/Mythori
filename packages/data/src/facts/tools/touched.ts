import type { FactKind } from '@mythori/shared/types/project/facts.ts';
import { names, namesOf, termsIn } from '../../name-matching/index.ts';
import type { AddressView, AppliedChange, FactWrite, FormField } from '../types/facts.ts';
import type { ChangedFact, Touch, TouchLine } from '../types/touched.ts';

type FieldOf<Fact extends FactKind> = keyof Extract<FactWrite, { fact: Fact }>['set'];
/** Each form of a term is a field of its own in a change. */
type TermField = Exclude<FieldOf<'term'>, 'forms'> | FormField;

type Change = Pick<AppliedChange, 'before' | 'after' | 'humanBefore'>;

/** Which lines the change of the fact touches, by each field it is of. */
export function touchesOf(change: Change, changed: ChangedFact): Touch[] {
  const { before, after } = change;
  const fields = Object.keys(after);
  // A value that stood already and is only the human's since tells a request nothing new.
  const isNew = (field: string) => after[field] !== (before?.[field] ?? null);
  switch (changed.fact) {
    case 'character': {
      const { card, others } = changed;
      const { source: designation } = card;
      const says: Touch = { by: 'speaker', designation };
      const otherNames = others.flatMap((other) => namesOf(other));
      const named: Touch = { by: 'names', designation, ownNames: namesOf(card), otherNames };
      const touches = (fields as FieldOf<'character'>[]).flatMap((field) => {
        switch (field) {
          case 'gender':
          case 'name':
            return isNew(field) ? [says, named] : [];
          case 'note': {
            const { isNewToAll, isNewAsHumans } = noteChange(change, isNotBlank);
            return [...(isNewToAll ? [says] : []), ...(isNewAsHumans ? [named] : [])];
          }
          // How a character speaks shows in no line that only names it.
          case 'manner':
            return isNew(field) ? [says] : [];
          // No request tells them.
          case 'isRole':
          case 'description':
            return [];
          default:
            return field satisfies never;
        }
      });
      return [...new Set(touches)];
    }
    case 'term':
      return (fields as TermField[]).flatMap((field) => {
        const holds: Touch = { by: 'term', source: changed.source };
        switch (field) {
          case 'target':
            return isNew(field) ? [holds] : [];
          case 'note':
            return noteChange(change, isNotEmpty).isNewAsHumans ? [holds] : [];
          // No request tells them.
          case 'termKind':
          case 'bearers':
          case 'forms.male':
          case 'forms.female':
          case 'forms.other':
            return [];
          default:
            return field satisfies never;
        }
      });
    case 'address':
      return (fields as FieldOf<'address'>[]).flatMap((field) => {
        switch (field) {
          case 'form':
            return isNew(field) ? [spokenBy(changed.voice)] : [];
          default:
            return field satisfies never;
        }
      });
    // No request tells who narrates.
    case 'narrator':
      return [];
    default:
      return changed satisfies never;
  }
}

/**
 * Whether the note tells something else since the change. A note is told to a line the character
 * says whoever wrote it (`isNewToAll`), and to a line that only names the character, or holds the
 * term, only when a human set it (`isNewAsHumans`), as he has by the change. One that says nothing,
 * by the rule of its kind of fact, is none.
 */
function noteChange(
  { before, after, humanBefore }: Change,
  saysSomething: (note: string) => boolean,
) {
  const told = (note: unknown) => (typeof note === 'string' && saysSomething(note) ? note : null);
  const [old, present] = [told(before?.note), told(after.note)];
  const oldOfHuman = humanBefore.includes('note') ? old : null;
  return { isNewToAll: old !== present, isNewAsHumans: oldOfHuman !== present };
}

/** What makes a card's note one in a request: a blank part is left out there. */
const isNotBlank = (note: string) => note.trim() !== '';
/** What makes a term's note one: a request writes any that has a character. */
const isNotEmpty = (note: string) => note !== '';

function spokenBy(voice: AddressView['voice']): Touch {
  return 'speakerId' in voice
    ? { by: 'speaker', designation: voice.sourceName }
    : { by: 'unspoken', lineKind: voice.lineKind };
}

/**
 * Whether the line says or names a changed fact itself, by one of the touches. A line that only
 * stands beside such a one is not touched, though the request for it may have held the fact too.
 */
export function isTouched(line: TouchLine, touches: readonly Touch[]): boolean {
  return touches.some((touch) => isTouchedBy(line, touch));
}

function isTouchedBy(line: TouchLine, touch: Touch): boolean {
  switch (touch.by) {
    case 'speaker':
      return line.speaker === touch.designation;
    case 'names':
      return (
        line.speaker !== touch.designation &&
        touch.ownNames.some((name) => names(line.source, name, touch.otherNames))
      );
    case 'term':
      return [line.source, line.speakerDisplay ?? ''].some(
        (text) => termsIn(text, [touch]).length > 0,
      );
    case 'unspoken':
      return line.speakerState === 'none' && line.kind === touch.lineKind;
  }
}
