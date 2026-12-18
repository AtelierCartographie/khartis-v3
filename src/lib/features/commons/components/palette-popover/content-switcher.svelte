<script lang="ts">
  interface Props {
    items: string[];
    ariaLabel?: string;
    activeIndex?: number;
    onchange?: (index: number) => void;
    /** Long labels wrap onto two lines instead of being cut. */
    wrapLabels?: boolean;
  }

  let {
    items,
    ariaLabel,
    activeIndex = 0,
    onchange,
    wrapLabels = false
  }: Props = $props();
</script>

<div
  class="content-switcher"
  class:wrap-labels={wrapLabels}
  role="group"
  aria-label={ariaLabel}
>
  {#each items as item, i (i)}
    <button
      type="button"
      class="switcher-item"
      class:active={activeIndex === i}
      aria-pressed={activeIndex === i}
      onclick={() => onchange?.(i)}
    >
      <span class="switcher-label">{item}</span>
    </button>
    {#if i < items.length - 1 && activeIndex !== i && activeIndex !== i + 1}
      <div class="switcher-divider"></div>
    {/if}
  {/each}
</div>

<style lang="scss">
  .content-switcher {
    display: flex;
    align-items: stretch;
    width: 100%;
    border: 1px solid #cac5c4;
    border-radius: 4px;
    overflow: hidden;
  }

  // Each item starts from its label and shares the spare room: a longer
  // label is not cut while the others have room to give.
  .switcher-item {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: flex-start;
    min-height: var(--kh-size-sm);
    padding: 0 var(--kh-pad-panel);
    font-family: 'IBM Plex Sans', sans-serif;
    font-size: var(--kh-font-body);
    font-weight: 400;
    line-height: var(--kh-line-body);
    letter-spacing: 0.16px;
    background: transparent;
    border: none;
    color: var(--cds-text-secondary, #525252);
    cursor: pointer;
    transition:
      background-color 0.15s ease,
      color 0.15s ease;

    &:hover:not(.active) {
      background: var(--cds-layer-hover, #e8e8e8);
    }

    &.active {
      background: #cac5c4;
      color: #161616;
    }
  }

  .switcher-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: left;
  }

  .wrap-labels .switcher-item {
    padding-block: var(--cds-spacing-03);
  }

  .wrap-labels .switcher-label {
    white-space: normal;
    text-overflow: clip;
  }

  .switcher-divider {
    width: 1px;
    align-self: stretch;
    background: var(--cds-border-inverse, #cac5c4);
  }
</style>
