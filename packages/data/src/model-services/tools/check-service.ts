import { MODEL_ID_MAX_CHARACTERS } from '@mythori/shared/schemas/model-choices.ts';
import type { ServiceCheckFailure } from '@mythori/shared/types/model-services.ts';
import type { MasterKey } from '../../keys/index.ts';
import { KeyUnreadableError } from '../../keys/index.ts';
import type { ModelInfo, ProviderConfig } from '../../model-layer/index.ts';
import {
  classifyThrown,
  confirmKey,
  isRedirectStatus,
  listModels,
  ModelListError,
} from '../../model-layer/index.ts';
import type { CheckOutcome, ServiceRow } from '../types/model-services.ts';
import { providerConfigOf } from './provider-config.ts';

/**
 * One deadline for the whole check, the key request and every request of the list included: the
 * user waits on it.
 */
export const CHECK_TIMEOUT_MS = 20_000;
/**
 * How many arrays and objects a model's value may nest. The walk below and the JSON writer that
 * stores the list in jsonb are both recursive, and overflowed the stack at about 4,600 levels; no
 * real list nests near this bound.
 */
export const MODEL_NESTING_MAX_DEPTH = 32;
// Enough of a failed answer's body to tell an account with no money from another failure.
const FAILED_BODY_CHARACTERS = 2000;
const BILLING_DETAIL_PREFIX = 'billing:';
const BAD_REQUEST_STATUS = 400;
// Google answers a wrong or expired key with 400, as it answers a bad argument: only the body
// tells them apart, by the reason in its details or, in an answer without them, by its message.
const KEY_REFUSAL_WORDS = /API_KEY_INVALID|API key not valid/;
const NULL_CHARACTER = '\u0000';

interface FailedResponse {
  status: number;
  /** The start of the answer's words; empty for a redirect, whose body is not read. */
  body: string;
}

interface WatchedFetch {
  fetch: typeof fetch;
  /** The last answer that was not ok, while no ok one has come after it. */
  lastFailure(): FailedResponse | null;
}

/**
 * The fetch the check lists with: every request ends at the deadline, and a failed answer is kept.
 * A redirect is told by its status alone, so its body is let go unread: one that broke off or did
 * not end made the service look unreachable.
 */
function watchFetch(fetchImpl: typeof fetch, deadline: AbortSignal): WatchedFetch {
  let lastFailure: FailedResponse | null = null;
  const watched: typeof fetch = async (input, init) => {
    const callerSignal = init?.signal ?? null;
    const signal = callerSignal === null ? deadline : AbortSignal.any([deadline, callerSignal]);
    const response = await fetchImpl(input, { ...init, signal });
    if (response.ok) {
      lastFailure = null;
      return response;
    }
    if (isRedirectStatus(response.status)) {
      lastFailure = { status: response.status, body: '' };
      // Not waited for, and a body that broke off refuses it: the answer is known either way.
      response.body?.cancel().catch(() => {});
      return response;
    }
    const body = await response.clone().text();
    lastFailure = { status: response.status, body: body.slice(0, FAILED_BODY_CHARACTERS) };
    return response;
  };
  return { fetch: watched, lastFailure: () => lastFailure };
}

function failed(failure: ServiceCheckFailure): CheckOutcome {
  return { status: 'error', failure };
}

/**
 * A text PostgreSQL cannot keep as it is. A null character it stores nowhere. A lone half of a
 * surrogate pair, as a text cut in the middle of an emoji leaves it, has no UTF-8 form: jsonb
 * refuses it, and a text column gets U+FFFD in its place, so a stored id would differ silently.
 */
function isUnstorableText(text: string): boolean {
  return text.includes(NULL_CHARACTER) || !text.isWellFormed();
}

/**
 * Whether the value holds a text PostgreSQL cannot keep, or nests deeper than the bound. The
 * depth is that of the array or object the value is: a model's own fields lie at depth 1.
 */
function holdsUnstorableValue(value: unknown, depth: number): boolean {
  if (typeof value === 'string') {
    return isUnstorableText(value);
  }
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (depth > MODEL_NESTING_MAX_DEPTH) {
    return true;
  }
  const inner = depth + 1;
  if (Array.isArray(value)) {
    return value.some((item) => holdsUnstorableValue(item, inner));
  }
  // jsonb keeps a property's name as it keeps its value.
  const properties = Object.entries(value);
  return properties.some(
    ([name, field]) => isUnstorableText(name) || holdsUnstorableValue(field, inner),
  );
}

function isStorable(model: ModelInfo): boolean {
  const isIdTooLong = model.id.length > MODEL_ID_MAX_CHARACTERS;
  return !isIdTooLong && !holdsUnstorableValue(model, 0);
}

function listOutcome(models: ModelInfo[]): CheckOutcome {
  const isListStorable = models.every(isStorable);
  if (!isListStorable) {
    return failed('bad_response');
  }
  return { status: 'ok', models };
}

function isBilling(failure: FailedResponse): boolean {
  const classified = classifyThrown({ statusCode: failure.status, responseBody: failure.body });
  return classified.detail.startsWith(BILLING_DETAIL_PREFIX);
}

function isKeyRefusal(failure: FailedResponse): boolean {
  const isRefusedStatus = failure.status === 401 || failure.status === 403;
  if (isRefusedStatus) {
    return true;
  }
  return failure.status === BAD_REQUEST_STATUS && KEY_REFUSAL_WORDS.test(failure.body);
}

/**
 * Why the list failed. The deadline goes first: a body it cut short reads as a bad answer. A
 * redirect is told by its status alone. Of any other failed answer the body goes before the
 * status: a service may refuse with 403 or 429 for want of money.
 */
function failureOf(
  error: unknown,
  hasDeadlineFired: boolean,
  lastFailure: FailedResponse | null,
): CheckOutcome {
  const isListError = error instanceof ModelListError;
  if (!isListError) {
    throw error;
  }
  if (hasDeadlineFired || error.code === 'provider.unreachable') {
    return failed('unreachable');
  }
  if (lastFailure !== null && isRedirectStatus(lastFailure.status)) {
    return failed('redirected');
  }
  if (lastFailure !== null && isBilling(lastFailure)) {
    return failed('billing');
  }
  const isKeyRefused = lastFailure !== null && isKeyRefusal(lastFailure);
  if (isKeyRefused || error.code === 'provider.auth') {
    return failed('key_rejected');
  }
  return failed('bad_response');
}

/**
 * Fetches the service's list of models with its key, within one deadline; a service whose list
 * is public is first asked about the key itself. A key that cannot be read sends no request. A
 * list the database could not store is a bad answer. An error that is not the list's own is
 * thrown on.
 */
export async function checkService(
  service: ServiceRow,
  masterKey: MasterKey,
  fetchImpl: typeof fetch,
): Promise<CheckOutcome> {
  let provider: ProviderConfig;
  try {
    provider = providerConfigOf(service, masterKey);
  } catch (error) {
    if (error instanceof KeyUnreadableError) {
      return failed('key_unreadable');
    }
    throw error;
  }
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), CHECK_TIMEOUT_MS);
  const watched = watchFetch(fetchImpl, deadline.signal);
  try {
    // A key the service refuses ends the check before the list: the last good list stays.
    await confirmKey(provider, watched.fetch);
    const models = await listModels(provider, watched.fetch);
    return listOutcome(models);
  } catch (error) {
    return failureOf(error, deadline.signal.aborted, watched.lastFailure());
  } finally {
    clearTimeout(timer);
  }
}
