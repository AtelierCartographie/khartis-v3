<script lang="ts">
  import { Button } from 'carbon-components-svelte';
  import {
    formatValue,
    isSingularCount
  } from '$lib/features/commons/utils/format.utils';
  import { labelLayoutStore } from '$lib/features/map';
  import * as m from '$lib/paraglide/messages';

  interface Props {
    vizId: string;
  }

  const { vizId }: Props = $props();

  const count = $derived(labelLayoutStore.getRemovedCount(vizId));
</script>

{#if count > 0}
  <div class="removed-labels" aria-live="polite">
    <p class="kh-help">
      {(isSingularCount(count)
        ? m.removed_labels_summary_one
        : m.removed_labels_summary)({ count: formatValue(count) })}
    </p>
    <Button
      kind="ghost"
      size="small"
      on:click={() => labelLayoutStore.restoreRemovedLabels(vizId)}
    >
      {m.removed_labels_restore()}
    </Button>
  </div>
{/if}

<style>
  .removed-labels {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--cds-spacing-03);
  }
</style>
