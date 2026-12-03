import { describe, expect, test } from 'vitest';
import { judgeHello } from '../../tools/hello.ts';

const OWN_CONTRACT = 3;

function helloWith(contract: number) {
  return { programVersion: '0.4.0', system: 'windows-x64', contract };
}

describe('judgeHello', () => {
  test.each([
    { name: 'the same contract', contract: OWN_CONTRACT, answer: { compatible: true } },
    {
      name: 'a lower contract',
      contract: OWN_CONTRACT - 1,
      answer: { compatible: false, reason: 'machine_older' },
    },
    {
      name: 'a higher contract',
      contract: OWN_CONTRACT + 1,
      answer: { compatible: false, reason: 'machine_newer' },
    },
  ])('a machine of $name gets $answer', ({ contract, answer }) => {
    expect(judgeHello(helloWith(contract), OWN_CONTRACT)).toEqual(answer);
  });
});
