import { describe, expect, test } from 'vitest';
import { channelsOf } from '../../tools/channels.ts';

describe('channelsOf', () => {
  test.each([
    { name: 'nothing', value: undefined, channels: null },
    { name: 'an empty string', value: '', channels: null },
    { name: 'one channel', value: 'work', channels: ['work'] },
    { name: 'a comma list', value: 'work,project-1', channels: ['work', 'project-1'] },
    {
      name: 'a comma list with empty items',
      value: 'work,,project-1,',
      channels: ['work', 'project-1'],
    },
    { name: 'a comma alone', value: ',', channels: null },
    { name: 'a list', value: ['a', 'b'], channels: ['a', 'b'] },
    {
      name: 'a list with empty items',
      value: ['work', '', 'project-1', ''],
      channels: ['work', 'project-1'],
    },
    { name: 'a list of empty items', value: ['', ''], channels: null },
    { name: 'a list whose item holds a comma', value: ['a,b', 'c'], channels: ['a', 'b', 'c'] },
    { name: 'a name with a space', value: 'a b', channels: ['a b'] },
  ])('reads $name', ({ value, channels }) => {
    expect(channelsOf(value)).toEqual(channels);
  });
});
