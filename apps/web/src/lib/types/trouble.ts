import type { ApiAnswer } from './api.ts';

/** Why a call gave the page nothing to show: the backend's refusal or a failure, as request() gave it. */
export type Trouble = Exclude<ApiAnswer<never>, { status: 'ok' }>;
