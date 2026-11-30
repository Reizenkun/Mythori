<script lang="ts">
  import FilteredList from './components/filtered-list.svelte';

  const packageNames = ['shared', 'data', 'machine', 'backend', 'web'];
</script>

<!-- A sample of real Svelte syntax for the linter and the type check. It goes when the first real page is built. -->
<FilteredList names={packageNames} />
