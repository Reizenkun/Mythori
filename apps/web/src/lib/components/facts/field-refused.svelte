<script lang="ts">
  import { refusedFieldText } from '../../tools/fact-edits/index.ts';

  interface Props {
    field: string;
  }

  let { field }: Props = $props();
</script>

<p role="alert" data-probe="field-refused" data-value={field}>{refusedFieldText(field)}</p>
