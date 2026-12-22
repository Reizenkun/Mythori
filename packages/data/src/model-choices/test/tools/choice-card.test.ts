import { expect, test } from 'vitest';
import { fiveChoices } from '../../tools/choice-card.ts';
import type { ChoiceRow } from '../../types/model-choices.ts';

const WORKSPACE_ID = '0190a0f0-0000-7000-8000-000000000001';
const SERVICE_ID = '0190a0f0-0000-7000-8000-000000000002';
const EMPTY = { serviceId: null, modelId: null, params: {} };

function rowOf(field: ChoiceRow['field'], modelId: string, params = {}): ChoiceRow {
  const generation = 0;
  return { workspaceId: WORKSPACE_ID, field, serviceId: SERVICE_ID, modelId, params, generation };
}

test('with no rows, the five fields show empty, in their order', () => {
  expect(fiveChoices([])).toEqual([
    { field: 'junior', ...EMPTY },
    { field: 'middle', ...EMPTY },
    { field: 'strong', ...EMPTY },
    { field: 'uncensored', ...EMPTY },
    { field: 'extraction_agent', ...EMPTY },
  ]);
});

test('a field with a row shows its choice, the others show empty', () => {
  const params = { temperature: null, callsAtOnce: 2 };
  expect(fiveChoices([rowOf('strong', 'vendor/model-1', params)])).toEqual([
    { field: 'junior', ...EMPTY },
    { field: 'middle', ...EMPTY },
    { field: 'strong', serviceId: SERVICE_ID, modelId: 'vendor/model-1', params },
    { field: 'uncensored', ...EMPTY },
    { field: 'extraction_agent', ...EMPTY },
  ]);
});

test('the fields keep their own order, whatever the order of the rows', () => {
  const rows = [rowOf('extraction_agent', 'e'), rowOf('junior', 'j'), rowOf('uncensored', 'u')];
  const choices = fiveChoices(rows);
  expect(choices.map((choice) => choice.field)).toEqual([
    'junior',
    'middle',
    'strong',
    'uncensored',
    'extraction_agent',
  ]);
  expect(choices.map((choice) => choice.modelId)).toEqual(['j', null, null, 'u', 'e']);
});
