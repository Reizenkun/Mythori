import type { SceneJob } from '@mythori/shared/types/project/projects-api.ts';
import { t } from 'yapyak';
import type { Translation, TranslationNote } from '../types/translation.ts';

type Progress = NonNullable<SceneJob['progress']>;

/** How many lines the job wrote. */
export function writtenText(written: number): string {
  return t('Translated: {written, plural, one {# line written} other {# lines written}}', {
    written,
  });
}

/** The line the job is at, of so many the scene has. */
export function progressText(progress: Progress | null, total: number): string {
  const next = Math.min((progress?.next ?? 0) + 1, total);
  return t('Translating: line {next} of {total}', { next, total });
}

/** How many lines were not written, a text for each reason that has any. */
export function missedTexts(progress: Progress): string[] {
  const { missed, refused, cutOff, unreadable, outdated, sourceLeft, requestMark } = progress;
  const withoutText = missed - refused - cutOff - unreadable - outdated - sourceLeft - requestMark;
  const texts: string[] = [];
  if (withoutText > 0) {
    texts.push(t('Not written, the model gave no text: {count}', { count: withoutText }));
  }
  if (refused > 0) {
    texts.push(t('Not written, the model refused these lines: {count}', { count: refused }));
  }
  if (cutOff > 0) {
    texts.push(t('Not written, the answer was cut off: {count}', { count: cutOff }));
  }
  if (unreadable > 0) {
    texts.push(t('Not written, the answer could not be read: {count}', { count: unreadable }));
  }
  if (outdated > 0) {
    texts.push(
      t('Not written, the line changed while it was being translated: {count}', {
        count: outdated,
      }),
    );
  }
  if (sourceLeft > 0) {
    texts.push(
      t('Not written, letters of the original were left in the text: {count}', {
        count: sourceLeft,
      }),
    );
  }
  if (requestMark > 0) {
    texts.push(
      t('Not written, a mark of the request was left in the text: {count}', {
        count: requestMark,
      }),
    );
  }
  return texts;
}

/** The numbers of the lines that were not written; null when there are none. */
export function missedAtText({ missed, missedAt }: Progress): string | null {
  if (missedAt.length === 0) {
    return null;
  }
  const numbers = missedAt.join(', ');
  return missed > missedAt.length
    ? t('The first lines not written: {numbers}', { numbers })
    : t('Lines not written: {numbers}', { numbers });
}

/**
 * That the model's service refused its reasoning setting, with the number of requests asked without
 * it; null when there were none.
 */
export function reasoningLeftOutText({ reasoningLeftOut: count }: Progress): string | null {
  return count > 0
    ? t('The model did not take its reasoning setting. Requests asked without it: {count}', {
        count,
      })
    : null;
}

/**
 * Where the translation stands, for the page's status region; null when there is nothing to tell
 * there. The line a job is at is not told there: it changes all the time, and would be read aloud
 * without end. Nor is a failure: it has an alert of its own.
 */
export function translationStatus({ state, isReading, sending }: Translation): string | null {
  if (sending !== null) {
    return t('Sending the command');
  }
  if (state.step !== 'shown') {
    const isWaited = state.step === 'loading' || isReading;
    return isWaited ? t('Reading the state of the translation') : null;
  }
  return state.job === null ? null : jobStatusText(state.job);
}

function jobStatusText({ status, progress }: SceneJob): string | null {
  switch (status) {
    case 'queued':
      return t('In the queue');
    case 'done':
      return writtenText(progress?.written ?? 0);
    case 'cancelled':
      return t('The translation was cancelled');
    case 'superseded':
      return t('The translation was stopped');
    case 'running':
    case 'failed':
      return null;
    default:
      return status satisfies never;
  }
}

/** What to tell of the last command. */
export function translationNoteText(note: TranslationNote): string {
  if (note.kind === 'in_progress') {
    return t('This scene is already being translated');
  }
  switch (note.command) {
    case 'translate':
      return t('The translation may not have started');
    case 'start_run':
      return t('The command may not have gone through');
    case 'cancel':
      return t('The translation may not have been cancelled');
    default:
      return note.command satisfies never;
  }
}
