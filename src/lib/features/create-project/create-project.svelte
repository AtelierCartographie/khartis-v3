<script lang="ts">
  import {
    createProjectActions,
    createProjectState
  } from '$lib/features/commons/stores/create-project.store.svelte';
  import { m } from '$lib/paraglide/messages';
  import { DOC_LINK } from '$lib/features/commons/constants/doc-links.constants';
  import { motionDuration } from '$lib/features/commons/utils/step-transition.svelte';
  import { cubicIn, cubicOut } from 'svelte/easing';
  import { fade, fly, type TransitionConfig } from 'svelte/transition';
  import {
    ComposedModal,
    Link,
    Loading,
    ModalBody,
    ModalHeader
  } from 'carbon-components-svelte';
  import {
    Categories,
    CopyFile,
    FetchUpload,
    Launch
  } from 'carbon-icons-svelte';
  import CreateNewProject from './components/create-new-project.svelte';
  import OpenProject from './components/open-project.svelte';
  import ProjectName from './components/project-name.svelte';
  import ProjectTab from './components/project-tab.svelte';
  import TryWithExample from './components/try-with-example.svelte';
  import { KEY } from '../commons/constants/dom.constants';
  import Button from '$lib/features/commons/components/carbon/button.svelte';
  import { projectStore } from '$lib/features/commons/stores/project.store.svelte';
  import { buildLastProjectRestoreFallbackUrl } from '$lib/features/commons/utils/pwa-reset';

  function linkDialogToTitle(node: HTMLElement) {
    const dialog = node.querySelector<HTMLElement>('[role="dialog"]');
    const title = node.querySelector<HTMLElement>('.bx--modal-header__heading');
    if (dialog && title) {
      const id = 'create-project-dialog-title';
      title.id = id;
      dialog.setAttribute('aria-labelledby', id);
    }
  }

  interface Props {
    open?: boolean;
    onClose?: () => void;
  }

  const { open = false, onClose }: Props = $props();

  const TAB_COUNT = 3;
  const CREATE_PROJECT_TABPANEL_ID = 'create-project-tabpanel';
  const CREATE_PROJECT_TAB_IDS = {
    1: 'create-project-tab-new',
    2: 'create-project-tab-open',
    3: 'create-project-tab-example'
  } as const;

  const PANE_SHIFT = 24;

  let tabRefs = $state<HTMLElement[]>([]);
  let paneShift = $state(PANE_SHIFT);
  let resetToken = $state(0);
  let wasOpen = $state(false);
  const activeProjectTabId = $derived(
    CREATE_PROJECT_TAB_IDS[createProjectState.selectedTab]
  );

  $effect(() => {
    if (open && !wasOpen) {
      resetToken += 1;
    }

    wasOpen = open;
  });

  function handleClose(): void {
    onClose?.();
  }

  // While a project opens, the modal stays: the user can only stop it.
  function handleModalClose(event: CustomEvent): void {
    if (createProjectState.isOpeningProject) {
      event.preventDefault();
      return;
    }
    handleClose();
  }

  const STOP_OPENING_DELAY_MS = 8_000;
  let canStopOpening = $state(false);

  $effect(() => {
    if (!createProjectState.isOpeningProject) {
      canStopOpening = false;
      return;
    }
    const timeoutId = setTimeout(() => {
      canStopOpening = true;
    }, STOP_OPENING_DELAY_MS);
    return () => clearTimeout(timeoutId);
  });

  // Opening may hang in the data engine, so stopping reloads Khartis without
  // restoring that project, back on this modal.
  function stopOpeningProject(): void {
    window.location.replace(
      buildLastProjectRestoreFallbackUrl(
        window.location.href,
        projectStore.currentProject?.id
      )
    );
  }

  function selectTile(index: number) {
    paneShift =
      index < createProjectState.selectedTab ? -PANE_SHIFT : PANE_SHIFT;
    createProjectActions.selectTab(index as 1 | 2 | 3);
  }

  function handleTabKeydown(e: KeyboardEvent, currentTab: number) {
    let newTab = currentTab;

    if (e.key === KEY.ARROW_RIGHT || e.key === KEY.ARROW_DOWN) {
      e.preventDefault();
      newTab = currentTab === TAB_COUNT ? 1 : currentTab + 1;
    } else if (e.key === KEY.ARROW_LEFT || e.key === KEY.ARROW_UP) {
      e.preventDefault();
      newTab = currentTab === 1 ? TAB_COUNT : currentTab - 1;
    } else if (e.key === KEY.HOME) {
      e.preventDefault();
      newTab = 1;
    } else if (e.key === KEY.END) {
      e.preventDefault();
      newTab = TAB_COUNT;
    }

    if (newTab !== currentTab) {
      selectTile(newTab);
      const tabElement = tabRefs[newTab - 1]?.querySelector('[role="tab"]');
      (tabElement as HTMLElement)?.focus();
    }
  }

  // The modal mounts and unmounts already open, so Carbon's own transition
  // never runs: it shows at once and only fades out on close.
  function concealModal(_node: HTMLElement): TransitionConfig {
    return {
      duration: motionDuration(160),
      easing: cubicIn,
      css: (t) => `opacity: ${t};`
    };
  }
</script>

<div
  out:concealModal|global
  id="khartis-create-project"
  data-testid="create-project-modal"
  use:linkDialogToTitle
>
  <ComposedModal
    preventCloseOnClickOutside
    open={open}
    on:close={handleModalClose}
  >
    <ModalHeader title={m.create_project_welcome()} iconDescription={m.close()}>
      <div class="mb-3"></div>
      <p class="text-grey">
        {m.create_project_welcome_description()}
        <Link href={DOC_LINK.KHARTIS_HOME} target="_blank" icon={Launch}>
          {m.create_project_welcome_learn_more()}
        </Link>
      </p>
    </ModalHeader>

    <ModalBody class="fixed-modal-body">
      <article class="project-selector-wrapper relative">
        <div
          role="tablist"
          class="project-type-selector"
          aria-label={m.create_project_type_selector()}
        >
          <div class="tab-wrapper" bind:this={tabRefs[0]}>
            <ProjectTab
              id={CREATE_PROJECT_TAB_IDS[1]}
              ariaControls={CREATE_PROJECT_TABPANEL_ID}
              selected={createProjectState.selectedTab === 1}
              onclick={() => selectTile(1)}
              onkeydown={(e) => handleTabKeydown(e, 1)}
              tabIndex={createProjectState.selectedTab === 1 ? 0 : -1}
              title={m.create_project_new_project()}
              data-testid="tab-create-new"
            >
              {#snippet icon()}
                <FetchUpload size={24} />
              {/snippet}
            </ProjectTab>
          </div>

          <div class="tab-wrapper" bind:this={tabRefs[1]}>
            <ProjectTab
              id={CREATE_PROJECT_TAB_IDS[2]}
              ariaControls={CREATE_PROJECT_TABPANEL_ID}
              selected={createProjectState.selectedTab === 2}
              onclick={() => selectTile(2)}
              onkeydown={(e) => handleTabKeydown(e, 2)}
              tabIndex={createProjectState.selectedTab === 2 ? 0 : -1}
              title={m.create_project_open_project()}
              data-testid="tab-open-project"
            >
              {#snippet icon()}
                <CopyFile size={24} />
              {/snippet}
            </ProjectTab>
          </div>

          <div class="tab-wrapper" bind:this={tabRefs[2]}>
            <ProjectTab
              id={CREATE_PROJECT_TAB_IDS[3]}
              ariaControls={CREATE_PROJECT_TABPANEL_ID}
              selected={createProjectState.selectedTab === 3}
              onclick={() => selectTile(3)}
              onkeydown={(e) => handleTabKeydown(e, 3)}
              tabIndex={createProjectState.selectedTab === 3 ? 0 : -1}
              title={m.create_project_try_example()}
              data-testid="tab-try-example"
            >
              {#snippet icon()}
                <Categories size={24} />
              {/snippet}
            </ProjectTab>
          </div>
        </div>

        <div
          id={CREATE_PROJECT_TABPANEL_ID}
          class="tab-content"
          data-testid="tab-content"
          role="tabpanel"
          aria-labelledby={activeProjectTabId}
        >
          {#key createProjectState.selectedTab}
            <div
              class="tab-pane"
              in:fly={{
                x: paneShift,
                duration: motionDuration(220),
                delay: motionDuration(90),
                easing: cubicOut
              }}
              out:fly={{
                x: -paneShift,
                duration: motionDuration(90),
                easing: cubicIn
              }}
            >
              {#if createProjectState.selectedTab === 1}
                <CreateNewProject isModal showTitle resetToken={resetToken} />
              {:else if createProjectState.selectedTab === 2}
                <OpenProject onClose={handleClose} />
              {:else if createProjectState.selectedTab === 3}
                <TryWithExample onClose={handleClose} />
              {/if}
            </div>
          {/key}
        </div>

        {#if createProjectState.isOpeningProject}
          <div class="opening-overlay" role="status">
            <div class="opening-status">
              <Loading withOverlay={false} small />
              <span>{m.create_project_opening_project()}</span>
            </div>
            {#if canStopOpening}
              <Button
                kind="tertiary"
                size="small"
                on:click={stopOpeningProject}
              >
                {m.create_project_stop_opening()}
              </Button>
            {/if}
          </div>
        {/if}

        {#if createProjectState.selectedTab === 1}
          <div
            in:fade={{
              duration: motionDuration(220),
              delay: motionDuration(90)
            }}
            out:fade={{ duration: motionDuration(90) }}
          >
            <ProjectName onClose={handleClose} />
          </div>
        {/if}
      </article>
    </ModalBody>
  </ComposedModal>
</div>

<style lang="scss">
  #khartis-create-project :global(.bx--modal-header .bx--link) {
    font-size: 0.875rem;
    line-height: inherit;
    color: inherit;
  }

  /* Fading lowers the wrapper's opacity, which makes it a stacking context:
     it must sit above the app itself, or the dialog fades behind the header
     and the panels and only shows once opaque. */
  #khartis-create-project {
    position: fixed;
    inset: 0;
    z-index: 9000;
  }

  /* Closing removes Carbon's is-visible class, which hides the dialog at
     once; the wrapper's fade carries the exit instead. */
  #khartis-create-project :global(.bx--modal) {
    opacity: 1;
    visibility: inherit;
    transition: none;
  }

  #khartis-create-project :global(.bx--modal-container) {
    transform: none;
    transition: none;
  }

  /* Carbon's transform made the container the close button's anchor. Where
     Carbon makes the container static instead of fixed, it anchors it again,
     or the button lands in the corner of the screen. */
  @media (min-width: 42rem) {
    #khartis-create-project :global(.bx--modal-container) {
      position: relative;
    }
  }

  @media (min-width: 1024px) {
    #khartis-create-project :global(.bx--modal-container) {
      width: 90vw;
      max-width: 700px;
      height: auto;
      max-height: calc(100dvh - 2rem);
      background: var(--cds-background);
    }

    /* Carbon gives modal content the white field token for its grey
       dialog; on this white one, fields take the grey token. */
    #khartis-create-project :global(.bx--modal-content) {
      --cds-field: var(--cds-field-01);
      --cds-field-hover: var(--cds-field-hover-01);
    }

    /* The body keeps the height « Ouvrir un projet » needs with several
       saved projects, whatever card is selected, within the space the
       header leaves; the selected card scrolls inside it. */
    #khartis-create-project :global(.fixed-modal-body) {
      display: flex;
      flex-direction: column;
      height: min(46rem, calc(100dvh - 9rem));
      min-height: 0;
      overflow: hidden;
      padding: var(--cds-spacing-05);
    }
  }

  /* The full-screen dialog gives the body what the header leaves, whatever
     the header's height once its text wraps on a narrow screen. */
  @media (max-width: 1023px) {
    #khartis-create-project :global(.fixed-modal-body) {
      min-height: 0;
      overflow-y: auto;
      padding: var(--cds-spacing-04);
    }
  }

  #khartis-create-project :global(.fixed-modal-body) {
    margin-bottom: 0;
  }

  .project-selector-wrapper {
    display: flex;
    flex-direction: column;
    gap: var(--kh-gap-group);
    flex: 1 1 auto;
    min-height: 0;
  }

  .project-type-selector {
    margin-top: var(--cds-spacing-02);
    display: flex;
    flex-direction: row;
    gap: var(--cds-spacing-05);
    width: 100%;
    flex-shrink: 0;
  }

  .tab-wrapper {
    flex: 1;
  }

  /* The leaving and arriving panes share one cell while they swap. */
  .tab-content {
    display: grid;
    grid-auto-rows: auto;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: clip;
    padding-right: var(--cds-spacing-03);
    scrollbar-width: thin;
    scrollbar-color: var(--cds-border-subtle) transparent;

    &::-webkit-scrollbar {
      width: 6px;
    }

    &::-webkit-scrollbar-track {
      background: transparent;
    }

    &::-webkit-scrollbar-thumb {
      background-color: var(--cds-border-subtle);
      border-radius: 3px;

      &:hover {
        background-color: var(--cds-border-strong);
      }
    }
  }

  .tab-pane {
    grid-area: 1 / 1;
    min-width: 0;
  }

  /* Delayed so that a small project opens without a flash. */
  .opening-overlay {
    position: absolute;
    inset: 0;
    z-index: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--cds-spacing-05);
    background: color-mix(in srgb, var(--cds-background) 85%, transparent);
    color: var(--cds-text-primary);
    animation: opening-fade-in 200ms 150ms both;
  }

  .opening-status {
    display: flex;
    align-items: center;
    gap: var(--cds-spacing-03);
  }

  @keyframes opening-fade-in {
    from {
      opacity: 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .opening-overlay {
      animation-duration: 0ms;
    }
  }

  #khartis-create-project :global(.bx--tile) {
    flex: 1;
  }

  #khartis-create-project :global(.tab-title) {
    font-size: var(--cds-body-compact-01-font-size, 0.875rem);
    line-height: var(--cds-body-compact-01-line-height, 1.28572);
  }

  @media (max-width: 768px) {
    .project-type-selector {
      flex-direction: column;
      gap: var(--cds-spacing-03);
    }
  }
</style>
