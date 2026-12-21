import { t } from 'yapyak';

// The translation tool does not read a test/ folder, so this t is never rewritten: a real module
// is in the same state after a use of t the tool does not understand.
export function unrewrittenText(): string {
  return t('A text no tool rewrites');
}
