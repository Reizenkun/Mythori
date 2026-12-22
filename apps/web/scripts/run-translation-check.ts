// The translation check as a program: the first step of the build. It has no condition on how it
// was started: import.meta.main is undefined before Node 24.2, and a check behind it would end
// with success there without having checked anything.
import { LANGUAGES, translationFaults } from './check-translations.ts';

const { faults, texts } = translationFaults();
for (const fault of faults) {
  console.error(fault);
}
if (faults.length === 0) {
  console.log(`${texts} texts in ${LANGUAGES.length} languages`);
} else {
  process.exitCode = 1;
}
