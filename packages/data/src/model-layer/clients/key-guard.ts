/**
 * A fetch for a service whose key is `apiKey`: every request goes with redirect 'manual', so a
 * redirect comes back as the answer. fetch follows one to any site, and leaves behind only the
 * headers it knows to be secret, such as `authorization`: a key in `x-api-key` or `x-goog-api-key`
 * would go to an address its giver never named. Without a key it is `fetchImpl` itself, undefined
 * included.
 */
export function keyGuardedFetch(
  fetchImpl: typeof fetch | undefined,
  apiKey: string | null | undefined,
): typeof fetch | undefined {
  if (!apiKey) return fetchImpl;
  // The global fetch is read at the request, as the SDKs read it.
  return (input, init) => (fetchImpl ?? globalThis.fetch)(input, { ...init, redirect: 'manual' });
}
