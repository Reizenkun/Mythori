import { expect, test } from 'vitest';
import { leftText } from '../../src/tools/report.ts';

type Told = Parameters<typeof leftText>[0];

const NOTHING_LEFT: Told['counts']['notCarried'] = {
  jobs: 0,
  proposals: 0,
  runEvents: 0,
  stepSettings: 0,
  builtLines: 0,
  sceneRoutes: 0,
  memoryEntries: 0,
  mergedLines: 0,
  mergeGroups: 0,
  measuredWindows: 0,
  addressForms: 0,
  addressFormsByHuman: 0,
  styleGuides: 0,
  linesOutOfDate: 0,
  linesNeedingAttention: 0,
};

const WHOLE: Told['mapped'] = {
  approvedWithModelMark: 0,
  modelAfterHuman: 0,
  edgesWithLineGone: 0,
  modelUnknown: 0,
  jobGone: 0,
  undoneToUnknown: 0,
  entryScene: 'named',
};

const ALWAYS_LEFT = [
  'The model services and their keys stay in the file: enter them anew in Mythori.',
  'The conversations with the assistant stay in the file too.',
];

test('a project with nothing left is told so of what was counted alone', () => {
  const told = leftText({ counts: { notCarried: NOTHING_LEFT }, mapped: WHOLE });
  expect(told.split('\n')).toEqual([
    'Of what is counted here, left in the file: nothing.',
    'Of what is counted here, not whole in the file: nothing.',
    ...ALWAYS_LEFT,
  ]);
});

test("what a human decided and the import does not carry is named, and his lines that count as a model's", () => {
  const notCarried = {
    ...NOTHING_LEFT,
    addressForms: 1200,
    addressFormsByHuman: 7,
    styleGuides: 1,
    linesOutOfDate: 5,
    linesNeedingAttention: 4,
  };
  const mapped = { ...WHOLE, approvedWithModelMark: 3, modelAfterHuman: 2 };
  expect(leftText({ counts: { notCarried }, mapped }).split('\n')).toEqual([
    "Lines a human approved and a model changed last: 3. The approval is not carried: such a line counts as a model's.",
    "Lines a human or his request changed once and a model changed last: 2. Such a line counts as a model's too.",
    'Of what is counted here, left in the file: forms of address 1,200, of them set by a human 7, style guides for the translator 1, lines marked as out of date for another reason than a changed original 5, lines marked for a human to look at 4.',
    'Of what is counted here, not whole in the file: nothing.',
    ...ALWAYS_LEFT,
  ]);
});
