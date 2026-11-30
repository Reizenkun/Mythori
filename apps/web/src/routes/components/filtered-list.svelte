<script lang="ts">
  interface Props {
    names: string[];
  }

  let { names }: Props = $props();

  let filter = $state('');
  const shownNames = $derived(names.filter((name) => name.includes(filter)));
</script>

{#snippet row(name: string)}
  <li>{name}</li>
{/snippet}

<label>
  Filter
  <input bind:value={filter}>
</label>

<ul>
  {#each shownNames as name (name)}
    {@render row(name)}
  {/each}
</ul>
