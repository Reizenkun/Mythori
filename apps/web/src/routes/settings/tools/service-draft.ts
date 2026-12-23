import {
  needsAddress,
  serviceInput,
  serviceUpdate,
} from '@mythori/shared/schemas/model-services.ts';
import type {
  DraftFault,
  DraftReading,
  DraftText,
  KeyFault,
  KeyReading,
  ServiceCard,
} from '../types/services.ts';

// The order the form shows its fields in, so that the first fault told is the first one met.
const FAULTS_IN_ORDER: readonly DraftFault[] = [
  'name',
  'address',
  'key_missing',
  'key_form',
  'other',
];

function inOrder(faults: readonly DraftFault[]): DraftFault[] {
  return FAULTS_IN_ORDER.filter((fault) => faults.includes(fault));
}

function faultAt(part: PropertyKey | undefined): DraftFault {
  switch (part) {
    case 'name':
      return 'name';
    case 'baseUrl':
      return 'address';
    case 'apiKey':
      return 'key_form';
    default:
      return 'other';
  }
}

/** The faults the schema's issues stand for, each once, in the order of the form's fields. */
export function faultsOf(issues: readonly { path: readonly PropertyKey[] }[]): DraftFault[] {
  return inOrder(issues.map((issue) => faultAt(issue.path[0])));
}

// The schema takes a service without a key: a server of the user's own may ask for none. A named
// service always asks for one.
function isKeyMissing(text: DraftText): boolean {
  return text.key.trim() === '' && text.kind !== 'openai-compatible';
}

function withKeyMissing(faults: readonly DraftFault[]): DraftFault[] {
  return inOrder([...faults.filter((fault) => fault !== 'key_form'), 'key_missing']);
}

/** Reads what was typed for a new service: the draft to send, or everything that is wrong with it. */
export function readDraft(text: DraftText): DraftReading {
  const { kind, name, address, key } = text;
  const read = serviceInput.safeParse({
    name,
    kind,
    baseUrl: needsAddress(kind) ? address : null,
    apiKey: key.trim() === '' ? null : key,
  });
  const faults = read.success ? [] : faultsOf(read.error.issues);
  if (isKeyMissing(text)) {
    return { kind: 'faulty', faults: withKeyMissing(faults) };
  }
  return read.success ? { kind: 'ready', draft: read.data } : { kind: 'faulty', faults };
}

function keyFaultOf(issues: readonly { path: readonly PropertyKey[] }[]): KeyFault {
  return issues.some((issue) => issue.path[0] === 'apiKey') ? 'key_form' : 'other';
}

/**
 * Reads what was typed as a new key of the service: what to send, or what is wrong with it. The
 * stored address goes along, since the backend takes a key only with the address it is for.
 */
export function readKey(service: ServiceCard, key: string): KeyReading {
  if (key.trim() === '') {
    return { kind: 'faulty', fault: 'key_missing' };
  }
  const read = serviceUpdate.safeParse({ apiKey: key, baseUrl: service.baseUrl });
  if (!read.success) {
    return { kind: 'faulty', fault: keyFaultOf(read.error.issues) };
  }
  const { apiKey, baseUrl } = read.data;
  // An update may leave out both, by the schema's types: without one of them there is no new key
  // to send.
  if (typeof apiKey !== 'string' || baseUrl === undefined) {
    return { kind: 'faulty', fault: 'other' };
  }
  return { kind: 'ready', update: { apiKey, baseUrl } };
}
