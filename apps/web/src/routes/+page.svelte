<script lang="ts">
  import { z } from 'zod';
  import PageLinks from '../lib/components/page-links.svelte';
  import { request } from '../lib/tools/api/index.ts';
  import { hasShell } from '../lib/tools/shell/index.ts';
  import type { ApiAnswer } from '../lib/types/api.ts';

  // A probe of the clients until the first real screen: it shows codes, the same in every
  // language, which a check of the window reads by their data-probe names.
  const HEALTH_ANSWER = z.object({ status: z.string() });

  type Health = z.infer<typeof HEALTH_ANSWER>;

  const shell = hasShell() ? 'present' : 'absent';
  const health = request({ method: 'GET', path: '/api/health', answer: HEALTH_ANSWER });

  function backendCode(answer: ApiAnswer<Health>): string {
    if (answer.status === 'ok') {
      return answer.value.status;
    }
    if (answer.status === 'refused') {
      return `refused ${answer.refusal.code}`;
    }
    const { failure } = answer;
    if (failure.kind === 'no_backend') {
      return `${failure.kind} ${failure.failure.code}`;
    }
    if (failure.kind === 'unreadable') {
      return `${failure.kind} ${failure.httpStatus}`;
    }
    if (failure.kind === 'invalid_call') {
      return `${failure.kind} ${failure.part}`;
    }
    return failure.kind;
  }
</script>

<!-- A page's title stays when the page goes, so this one sets its own too. -->
<svelte:head><title>Mythori</title></svelte:head>

<main>
  <PageLinks current="work" />
  <dl>
    <dt>shell</dt>
    <dd data-probe="shell">{shell}</dd>
    <dt>backend</dt>
    {#await health}
      <dd data-probe="backend">waiting</dd>
    {:then answer}
      <dd data-probe="backend">{backendCode(answer)}</dd>
    {/await}
  </dl>
</main>
