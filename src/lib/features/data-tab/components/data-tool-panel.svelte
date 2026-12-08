<script lang="ts">
  import PanelHeader from '$lib/features/commons/components/panel-header.svelte';
  import { EVENT } from '$lib/features/commons/constants/dom.constants';
  import {
    createExclusiveContextualSurfaceId,
    engageExclusiveContextualSurface
  } from '$lib/features/commons/utils/contextual-surface-coordinator';
  import {
    floatingPanelIn,
    floatingPanelOut
  } from '$lib/features/commons/utils/floating-panel.svelte';
  import { globalState } from '$lib/features/commons/stores/global.svelte';
  import { scrollShadows } from '$lib/features/commons/utils/scroll-shadows';
  import {
    MAIN_TOOLBAR_ID,
    readToolbarPanelRight,
    resolveToolbarPanelWidth
  } from '$lib/features/commons/utils/toolbar-width.utils';
  import * as m from '$lib/paraglide/messages';
  import { onMount, untrack, type Snippet } from 'svelte';
  import { dataToolsStore } from '../stores/data-tools.store.svelte';

  interface Props {
    title: string;
    children: Snippet;
    /** For a tool whose work comes before the map makes sense. */
    wide?: boolean;
  }

  let { title, children, wide = false }: Props = $props();

  const contextualSurfaceId =
    createExclusiveContextualSurfaceId('data-tool-panel');

  function readPanelRight(): string {
    return readToolbarPanelRight(() =>
      resolveToolbarPanelWidth(globalState.toolbarState)
    );
  }

  let panelRight = $state(readPanelRight());

  function updatePanelPosition(): void {
    panelRight = readPanelRight();
  }

  $effect(() => {
    void globalState.toolbarState;
    updatePanelPosition();
  });

  // The panel closes its own tool only: when another tool replaces it, the
  // incoming panel engages while this one may still be leaving, and closing
  // the shared active tool would shut the new panel at once.
  const ownTool = untrack(() => dataToolsStore.activeTool);

  $effect(() =>
    engageExclusiveContextualSurface(contextualSurfaceId, () => {
      if (untrack(() => dataToolsStore.activeTool) === ownTool) {
        dataToolsStore.closeTool();
      }
    })
  );

  onMount(() => {
    updatePanelPosition();

    const toolbar = document.getElementById(MAIN_TOOLBAR_ID);
    const resizeObserver =
      toolbar && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            updatePanelPosition();
          })
        : null;

    if (toolbar && resizeObserver) {
      resizeObserver.observe(toolbar);
    }

    window.addEventListener(EVENT.RESIZE, updatePanelPosition);

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener(EVENT.RESIZE, updatePanelPosition);
    };
  });
</script>

<aside
  in:floatingPanelIn|global
  out:floatingPanelOut|global
  class="data-tool-panel"
  class:wide={wide}
  style:right={panelRight}
  style:--kh-data-tool-panel-right={panelRight}
>
  <PanelHeader
    title={title}
    closeLabel={m.data_tool_close()}
    onclose={() => dataToolsStore.closeTool()}
  />
  <div class="kh-scroll-area">
    <div class="panel-content" use:scrollShadows>
      {@render children()}
    </div>
  </div>
</aside>

<style>
  .data-tool-panel {
    position: fixed;
    right: 0;
    top: var(--kh-floating-window-center);
    transform: translateY(-50%);
    width: 280px;
    max-height: var(--kh-floating-window-max-height);
    background: var(--cds-layer-02);
    border: 1px solid var(--cds-border-subtle);
    z-index: var(--z-dropdown);
    display: flex;
    flex-direction: column;
    transition: right 0.2s ease-out;
    box-shadow:
      0 4px 16px rgba(0, 0, 0, 0.12),
      0 0 1px rgba(0, 0, 0, 0.15);
  }

  .data-tool-panel.wide {
    width: min(
      760px,
      calc(100vw - var(--kh-data-tool-panel-right, 0px) - 8rem)
    );
  }

  @media (max-width: 1023px) {
    .data-tool-panel,
    .data-tool-panel.wide {
      right: 0 !important;
      left: 0;
      top: auto;
      bottom: calc(60px + env(safe-area-inset-bottom, 0px));
      transform: none;
      width: 100vw;
      max-height: calc(
        100dvh - var(--cds-header-height, 48px) - 60px -
          env(safe-area-inset-bottom, 0px) - var(--cds-spacing-05)
      );
      z-index: calc(var(--z-mobile-toolbar) + 2);
      border-radius: 8px 8px 0 0;
      box-shadow: 0 -4px 12px rgba(0, 0, 0, 0.15);
    }
  }

  .panel-content {
    overflow-y: auto;
    padding: var(--cds-spacing-05);
  }
</style>
