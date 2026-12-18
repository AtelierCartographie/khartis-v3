<script lang="ts">
  import Button from '$lib/features/commons/components/carbon/button.svelte';
  import IconButton from '$lib/features/commons/components/carbon/icon-button.svelte';
  import { dataTabActions as persistedDataTabActions } from '$lib/features/commons/stores/data-tab.store.svelte';
  import { datasetsStore } from '$lib/features/commons/stores/datasets.store.svelte';
  import {
    globalActions,
    globalState
  } from '$lib/features/commons/stores/global.svelte';
  import { projectStore } from '$lib/features/commons/stores/project.store.svelte';
  import { findDatasetAttachment } from '$lib/features/commons/utils/dataset-attachment.utils';
  import { dataOrchestratorService } from '$lib/features/commons/services/data-orchestrator.service.svelte';
  import { ButtonKind } from '$lib/features/commons/types/enums';
  import {
    ToolbarState,
    ToolbarStep
  } from '$lib/features/commons/types/global';
  import {
    showError,
    showSuccess
  } from '$lib/features/commons/utils/notification.utils.svelte';
  import { LogCategory, logger } from '$lib/features/commons/utils/logger';
  import { portal } from '$lib/features/commons/utils/portal';
  import * as m from '$lib/paraglide/messages';
  import { Modal, Tag, TextInput } from 'carbon-components-svelte';
  import {
    Add,
    Checkmark,
    ChevronLeft,
    ChevronRight,
    Copy,
    DataTable,
    Edit,
    Link,
    Map as MapIcon,
    OverflowMenuVertical,
    TrashCan
  } from 'carbon-icons-svelte';
  import clsx from 'clsx';
  import { tick } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import AddDataModal from './add-data-modal.svelte';
  import { dataTabStore } from '$lib/features/data-tab/stores/data-tab.store.svelte';
  import { dataToolsStore } from '$lib/features/data-tab/stores/data-tools.store.svelte';
  import { KEY } from '$lib/features/commons/constants/dom.constants';
  import { UI_CONSTANTS } from '$lib/features/commons/constants/visualization.constants';
  import {
    type CarbonValueEvent,
    readCarbonStringValue
  } from '$lib/features/commons/utils/carbon-events.utils';
  import { visualizationStore } from '$lib/features/commons/stores/visualization.store.svelte';
  import {
    applyEmptyVisualizationPreset,
    resolveBlankVisualizationType
  } from '$lib/features/visualization-tab';
  import { useToolbarTabMenu } from '../hooks/use-toolbar-tab-menu.svelte';

  const isVizStep = $derived(
    globalState.selectedStep === ToolbarStep.Visualizations
  );

  let tabsScroller: HTMLDivElement | null = $state(null);

  const datasetsBySourceFile = $derived.by(() => {
    const map = new SvelteMap<
      string,
      { id: string; name: string; isSelected: boolean }[]
    >();
    for (const dataset of datasetsStore.datasets) {
      const sourceFileId = dataset.sourceFileId;
      if (!map.has(sourceFileId)) {
        map.set(sourceFileId, []);
      }
      map.get(sourceFileId)!.push({
        id: dataset.id,
        name: dataset.name,
        isSelected: datasetsStore.selectedDataset?.id === dataset.id
      });
    }
    return map;
  });

  function getDatasetCountForTab(sourceFileId: string): number {
    return datasetsBySourceFile.get(sourceFileId)?.length ?? 0;
  }

  function getDatasetsForTab(
    sourceFileId: string
  ): { id: string; name: string; isSelected: boolean }[] {
    return datasetsBySourceFile.get(sourceFileId) ?? [];
  }

  function getSelectedDatasetForTab(
    sourceFileId: string
  ): { id: string; name: string } | undefined {
    const datasets = getDatasetsForTab(sourceFileId);
    return datasets.find((d) => d.isSelected) ?? datasets[0];
  }

  function getTabAttachment(sourceFileId: string) {
    return findDatasetAttachment(
      projectStore.currentProject?.data?.sourceFiles,
      {
        sourceFileId
      }
    );
  }

  function isGeographicTab(sourceFileId: string): boolean {
    const datasetId = getSelectedDatasetForTab(sourceFileId)?.id;
    return Boolean(
      datasetsStore.datasets.find((dataset) => dataset.id === datasetId)
        ?.geometry
    );
  }

  function getDatasetSourceFileId(datasetId: string): string | undefined {
    return datasetsStore.datasets.find((dataset) => dataset.id === datasetId)
      ?.sourceFileId;
  }

  function resetPersistedDataTabForDatasetChange(
    previousSourceFileId: string | undefined,
    nextSourceFileId: string | undefined
  ): void {
    if (!nextSourceFileId || previousSourceFileId === nextSourceFileId) {
      return;
    }

    persistedDataTabActions.reset({ notify: true });
  }

  function resetDataTabStores() {
    dataTabStore.reset();
    dataToolsStore.reset();
  }

  function handleSelectDataset(datasetId: string, event: Event) {
    event.stopPropagation();
    const previousDatasetId = datasetsStore.selectedDatasetId;
    const previousSourceFileId = previousDatasetId
      ? getDatasetSourceFileId(previousDatasetId)
      : undefined;
    const nextSourceFileId = getDatasetSourceFileId(datasetId);
    datasetsStore.selectDataset(datasetId);
    if (previousDatasetId !== datasetId) {
      resetPersistedDataTabForDatasetChange(
        previousSourceFileId,
        nextSourceFileId
      );
      resetDataTabStores();
    }
    tabMenu.close();
  }

  /** The name of the tab already selected turns into a text field. */
  function isTabLabelClick(event: MouseEvent): boolean {
    return (
      event.target instanceof Element && !!event.target.closest('.tab-label')
    );
  }

  function handleTabClick(
    event: MouseEvent,
    sourceFileId: string,
    label: string,
    isCurrentlySelected: boolean
  ) {
    if (isCurrentlySelected) {
      if (isTabLabelClick(event)) startEditingTab(sourceFileId, label);
      return;
    }
    resetDataTabStores();
    globalActions.selectDataButton(sourceFileId, {
      notifyDataTabReset: true
    });
  }

  let datasetToDelete = $state<{ id: string; name: string } | null>(null);
  let isDeleteDatasetConfirmOpen = $state(false);
  let editingDatasetId = $state<string | null>(null);
  let editedDatasetName = $state('');

  function startEditingDataset(datasetId: string, name: string, event: Event) {
    event.stopPropagation();
    editingDatasetId = datasetId;
    editedDatasetName = name;
  }

  async function saveDatasetRename() {
    if (!editingDatasetId || !editedDatasetName.trim()) {
      cancelDatasetEditing();
      return;
    }

    const datasetId = editingDatasetId;
    const nextName = editedDatasetName.trim();

    try {
      const success = await datasetsStore.renameDataset(datasetId, nextName);
      if (!success) {
        return;
      }

      showSuccess(
        m.success_dataset_renamed_title(),
        m.success_dataset_renamed_message({ name: nextName })
      );
      cancelDatasetEditing();
    } catch (error) {
      showError(
        m.error_save_project_title(),
        error instanceof Error ? error.message : m.error_save_project_title(),
        error
      );
    }
  }

  function cancelDatasetEditing() {
    editingDatasetId = null;
    editedDatasetName = '';
  }

  function handleDatasetEditKeyPress(event: KeyboardEvent) {
    if (event.key === KEY.ENTER) {
      event.preventDefault();
      saveDatasetRename();
    } else if (event.key === KEY.ESCAPE) {
      event.preventDefault();
      cancelDatasetEditing();
    }
  }

  function handleDeleteDataset(datasetId: string, name: string, event: Event) {
    event.stopPropagation();
    tabMenu.close();
    datasetToDelete = { id: datasetId, name };
    isDeleteDatasetConfirmOpen = true;
  }

  async function confirmDeleteDataset() {
    try {
      if (datasetToDelete) {
        const success = await datasetsStore.deleteDataset(datasetToDelete.id);
        if (success) {
          showSuccess(
            m.success_dataset_deleted_title(),
            m.success_dataset_deleted_message({ name: datasetToDelete.name })
          );
        } else {
          showError(m.error_delete_dataset_title(), m.error_generic_message());
        }
      }
    } catch (error) {
      logger.error(
        'Failed to delete dataset from toolbar tabs',
        LogCategory.DATA,
        error
      );
      showError(m.error_delete_dataset_title(), m.error_generic_message());
    } finally {
      isDeleteDatasetConfirmOpen = false;
      datasetToDelete = null;
    }
  }

  function cancelDeleteDataset() {
    isDeleteDatasetConfirmOpen = false;
    datasetToDelete = null;
  }

  let lastSourceFilesCount = 0;

  let editingTabId = $state<string | null>(null);
  let editedName = $state('');
  let nameInputRef = $state<HTMLInputElement | null>(null);
  let tabRefs = new SvelteMap<string, HTMLDivElement>();
  const tabMenu = useToolbarTabMenu();
  const registerMenuButton = tabMenu.registerMenuButton;

  function registerTab(node: HTMLDivElement, id: string) {
    tabRefs.set(id, node);

    return {
      destroy() {
        tabRefs.delete(id);
      }
    };
  }

  function startEditingTab(tabId: string, currentName: string) {
    const fileInfo = getFileInfo(currentName);
    editedName = fileInfo.name;
    editingTabId = tabId;
  }

  async function saveTabRename() {
    if (!editingTabId || !editedName.trim()) {
      cancelTabEditing();
      return;
    }

    const currentTab = globalState.dataButtons.find(
      (b) => b.id === editingTabId
    );
    if (currentTab) {
      const fileInfo = getFileInfo(currentTab.label);
      const newFullName = fileInfo.extension
        ? `${editedName.trim()}.${fileInfo.extension.toLowerCase()}`
        : editedName.trim();
      const tabDatasets = getDatasetsForTab(editingTabId);
      if (tabDatasets.length === 1) {
        await datasetsStore.renameDataset(tabDatasets[0].id, newFullName);
      } else {
        await projectStore.renameFile(editingTabId, newFullName);
      }
    }
    editingTabId = null;
    editedName = '';
  }

  function cancelTabEditing() {
    editingTabId = null;
    editedName = '';
  }

  function handleTabKeyPress(event: KeyboardEvent) {
    if (event.key === KEY.ENTER) {
      event.preventDefault();
      saveTabRename();
    } else if (event.key === KEY.ESCAPE) {
      event.preventDefault();
      cancelTabEditing();
    }
  }

  function handleTabBlur() {
    if (editedName.trim()) {
      saveTabRename();
    } else {
      cancelTabEditing();
    }
  }

  async function handleDuplicateTab(tabId: string, event: Event) {
    event.stopPropagation();
    tabMenu.close();

    const dataset = datasetsStore.datasets.find(
      (d) => d.sourceFileId === tabId
    );
    if (!dataset) {
      showError(
        m.error_dataset_not_found_title(),
        m.error_dataset_not_found_message()
      );
      return;
    }

    try {
      const newDatasetId = await datasetsStore.duplicateDataset(dataset.id);
      if (newDatasetId) {
        const newDataset = datasetsStore.datasets.find(
          (d) => d.id === newDatasetId
        );
        if (newDataset?.sourceFileId) {
          globalActions.selectDataButton(newDataset.sourceFileId, {
            notifyDataTabReset: true
          });
          await tick();
          await dataOrchestratorService.restoreSelectedDataTabState();
        } else {
          datasetsStore.selectDataset(newDatasetId);
        }
        showSuccess(
          m.success_dataset_duplicated_title(),
          m.success_dataset_duplicated_message({
            name: newDataset?.name ?? dataset.name
          })
        );
      }
    } catch (error) {
      showError(
        m.error_duplicate_dataset_title(),
        error instanceof Error ? error.message : m.error_generic_message()
      );
    }
  }

  function handleRenameFromMenu(tabId: string, label: string, event: Event) {
    event.stopPropagation();
    tabMenu.close();
    startEditingTab(tabId, label);
  }

  function handleDeleteFromMenu(
    fileId: string,
    fileName: string,
    event: Event
  ) {
    event.stopPropagation();
    tabMenu.close();
    fileToDelete = { id: fileId, name: fileName };
    isDeleteConfirmOpen = true;
  }

  $effect(() => {
    if (tabMenu.openTabId) {
      document.addEventListener('click', tabMenu.handleClickOutside);
      return () =>
        document.removeEventListener('click', tabMenu.handleClickOutside);
    }
  });

  $effect(() => {
    if (editingTabId && nameInputRef) {
      nameInputRef.focus();
      nameInputRef.select();
    }
  });

  $effect(() => {
    const sourceFiles = projectStore.currentProject?.data?.sourceFiles || [];

    if (sourceFiles.length !== lastSourceFilesCount) {
      lastSourceFilesCount = sourceFiles.length;
      globalActions.ensureTabSelected();
    }
  });

  const selectedTabId = $derived(
    isVizStep
      ? visualizationStore.selectedVisualization?.id
      : globalState.dataButtons.find((b) => b.isSelected)?.id
  );

  function revealSelectedTab(behavior: ScrollBehavior): void {
    if (!selectedTabId) return;
    tabRefs.get(selectedTabId)?.scrollIntoView({
      behavior,
      block: 'nearest',
      inline: 'nearest'
    });
  }

  $effect(() => {
    void selectedTabId;
    void tabRefs.size;
    revealSelectedTab('smooth');
  });

  // The scrollbar is hidden, so overflowing tabs get explicit arrows:
  // otherwise only a wheel gesture reaches them.
  let canScrollLeft = $state(false);
  let canScrollRight = $state(false);

  function updateScrollState(): void {
    if (!tabsScroller) return;
    const { scrollLeft, scrollWidth, clientWidth } = tabsScroller;
    canScrollLeft = scrollLeft > 1;
    canScrollRight = scrollLeft + clientWidth < scrollWidth - 1;
  }

  // Resizes include the arrows appearing, which narrows the strip after the
  // selected tab was revealed.
  function handleScrollerResize(): void {
    revealSelectedTab('auto');
    updateScrollState();
  }

  function scrollTabs(direction: -1 | 1): void {
    tabsScroller?.scrollBy({
      left: direction * tabsScroller.clientWidth * 0.8,
      behavior: 'smooth'
    });
  }

  $effect(() => {
    const scroller = tabsScroller;
    if (!scroller) return;
    const observer = new ResizeObserver(handleScrollerResize);
    observer.observe(scroller);
    const mutationObserver = new MutationObserver(updateScrollState);
    mutationObserver.observe(scroller, { childList: true });
    updateScrollState();
    return () => {
      observer.disconnect();
      mutationObserver.disconnect();
    };
  });

  const onWheel = (e: WheelEvent) => {
    if (!tabsScroller) return;
    const dx = Math.abs(e.deltaX);
    const dy = Math.abs(e.deltaY);
    if (dy >= dx) {
      tabsScroller.scrollLeft += e.deltaY;
      e.preventDefault();
      e.stopPropagation();
    }
  };

  let isAddDataModalOpen = $state(false);
  let isDeleteConfirmOpen = $state(false);
  let fileToDelete = $state<{ id: string; name: string } | null>(null);

  interface VizTab {
    id: string;
    label: string;
    isSelected: boolean;
  }

  const vizTabs = $derived.by((): VizTab[] => {
    const vizs = visualizationStore.visualizations.filter((viz) => !viz.facet);
    return vizs.map((viz, idx) => ({
      id: viz.id,
      label: viz.name || m.viz_tab_label({ number: idx + 1 }),
      isSelected: visualizationStore.selectedVisualization?.id === viz.id
    }));
  });

  let editingVizId = $state<string | null>(null);
  let editedVizName = $state('');
  let vizNameInputRef = $state<HTMLInputElement | null>(null);

  $effect(() => {
    if (editingVizId && vizNameInputRef) {
      vizNameInputRef.focus();
      vizNameInputRef.select();
    }
  });

  function handleVizTabClick(event: MouseEvent, vizTab: VizTab) {
    if (vizTab.isSelected) {
      if (isTabLabelClick(event)) startEditingViz(vizTab.id, vizTab.label);
      return;
    }
    visualizationStore.selectVisualization(vizTab.id);
  }

  function startEditingViz(vizId: string, label: string) {
    editingVizId = vizId;
    editedVizName = label;
  }
  let vizToDelete = $state<{ id: string; name: string } | null>(null);
  let isVizDeleteConfirmOpen = $state(false);

  function handleVizRenameFromMenu(vizId: string, label: string, event: Event) {
    event.stopPropagation();
    tabMenu.close();
    startEditingViz(vizId, label);
  }

  function saveVizRename() {
    const trimmed = editedVizName.trim();
    if (editingVizId && trimmed) {
      visualizationStore.renameVisualization(editingVizId, trimmed);
    }
    editingVizId = null;
    tabMenu.close();
  }

  function handleVizRenameKeydown(event: KeyboardEvent) {
    if (event.key === KEY.ENTER) {
      event.preventDefault();
      saveVizRename();
    } else if (event.key === KEY.ESCAPE) {
      event.preventDefault();
      editingVizId = null;
    }
  }

  function handleDatasetNameInput(event: CarbonValueEvent) {
    editedDatasetName = readCarbonStringValue(event, editedDatasetName);
  }

  function handleDuplicateViz(vizId: string, event: Event) {
    event.stopPropagation();
    tabMenu.close();
    visualizationStore.duplicateVisualization(vizId);
  }

  function handleVizDeleteFromMenu(
    vizId: string,
    vizName: string,
    event: Event
  ) {
    event.stopPropagation();
    tabMenu.close();
    vizToDelete = { id: vizId, name: vizName };
    isVizDeleteConfirmOpen = true;
  }

  function confirmVizDelete() {
    try {
      if (vizToDelete) {
        visualizationStore.removeVisualization(vizToDelete.id);
      }
    } catch (error) {
      logger.error(
        'Failed to delete visualization from toolbar tabs',
        LogCategory.VISUALIZATION,
        error
      );
      showError(
        m.error_delete_visualization_title(),
        m.error_generic_message()
      );
    } finally {
      isVizDeleteConfirmOpen = false;
      vizToDelete = null;
    }
  }

  function cancelVizDelete() {
    isVizDeleteConfirmOpen = false;
    vizToDelete = null;
  }

  function handleAddVizTab() {
    const dataset = datasetsStore.selectedDataset;
    if (!dataset) return;
    const visualization = visualizationStore.createVisualization(
      resolveBlankVisualizationType(dataset),
      dataset.id
    );
    // Starts empty with a type the data can draw, and awaits a suggestion
    // like the first one: picking other data in the Visualizations step
    // moves this tab onto it.
    applyEmptyVisualizationPreset(visualization.id, dataset, {
      mode: 'auto-suggestion'
    });
  }

  const openAddDataModal = () => {
    isAddDataModalOpen = true;
  };

  const handleDeleteFile = async () => {
    try {
      if (fileToDelete && projectStore.currentProject) {
        await projectStore.removeFileFromProject(fileToDelete.id);
      }
    } catch (error) {
      logger.error(
        'Failed to remove file from toolbar tabs',
        LogCategory.PROJECT,
        error
      );
      showError(m.error_delete_file_title(), m.error_generic_message());
    } finally {
      isDeleteConfirmOpen = false;
      fileToDelete = null;
    }
  };

  const cancelDelete = () => {
    isDeleteConfirmOpen = false;
    fileToDelete = null;
  };

  const getFileInfo = (fileName: string) => {
    const lastDotIndex = fileName.lastIndexOf('.');
    const hasExtension =
      lastDotIndex > -1 && lastDotIndex < fileName.length - 1;

    const name = hasExtension ? fileName.slice(0, lastDotIndex) : fileName;
    const extension = hasExtension
      ? fileName.slice(lastDotIndex + 1).toUpperCase()
      : '';

    return { name, extension };
  };

  // Cut in the middle: files of one project often share a prefix and differ
  // by their end ("communes-2024" and "communes-2024-population").
  const truncateFileName = (
    name: string,
    maxLength: number = UI_CONSTANTS.TRUNCATE_FILE_NAME_MAX_LENGTH
  ): string => {
    if (name.length <= maxLength) return name;
    const ellipsis = m.toolbar_tab_ellipsis();
    const kept = maxLength - ellipsis.length;
    const head = Math.ceil(kept / 2);
    return name.slice(0, head) + ellipsis + name.slice(-(kept - head));
  };
</script>

<div
  class={clsx(
    'w-full flex items-center overflow-hidden',
    globalState.toolbarState === ToolbarState.Collapsed &&
      'toolbar-tabs-collapsed opacity-0'
  )}
>
  {#if canScrollLeft || canScrollRight}
    <IconButton
      kind="ghost"
      size="small"
      class="tabs-scroll-button"
      iconDescription={m.toolbar_tabs_scroll_left()}
      icon={ChevronLeft}
      disabled={!canScrollLeft}
      on:click={() => scrollTabs(-1)}
    />
  {/if}
  <div
    class="tabs-scroller scrollbar-hidden"
    bind:this={tabsScroller}
    onwheel={onWheel}
    onscroll={updateScrollState}
  >
    {#if isVizStep}
      {#each vizTabs as vizTab (vizTab.id)}
        <div
          class="tab-button-wrapper with-menu"
          class:selected={vizTab.isSelected}
          use:registerTab={vizTab.id}
        >
          <Button
            isSelected={vizTab.isSelected}
            kind={ButtonKind.Ghost}
            on:click={(event: MouseEvent) => handleVizTabClick(event, vizTab)}
            class="tab-button"
            title={vizTab.label}
            aria-label={vizTab.label}
          >
            <div class="tab-content">
              {#if editingVizId === vizTab.id}
                <input
                  type="text"
                  class="tab-name-input"
                  aria-label={m.viz_list_rename()}
                  bind:value={editedVizName}
                  bind:this={vizNameInputRef}
                  onkeydown={handleVizRenameKeydown}
                  onblur={saveVizRename}
                  onclick={(e: MouseEvent) => e.stopPropagation()}
                />
              {:else}
                <span class="tab-label">
                  {vizTab.label}
                </span>
              {/if}
            </div>
          </Button>
          <button
            type="button"
            class="tab-menu-button"
            use:registerMenuButton={vizTab.id}
            onclick={(e: MouseEvent) => tabMenu.toggle(vizTab.id, e)}
            aria-label={m.file_options()}
            title={m.file_options()}
            aria-haspopup="menu"
            aria-expanded={tabMenu.openTabId === vizTab.id}
          >
            <OverflowMenuVertical size={16} />
          </button>
          {#if tabMenu.openTabId === vizTab.id}
            <div
              class="tab-context-menu"
              style="top: {tabMenu.position.top}px; left: {tabMenu.position
                .left}px;"
              role="menu"
              aria-label={m.file_options()}
              tabindex="-1"
              onkeydown={tabMenu.handleKeydown}
            >
              <button
                type="button"
                class="tab-menu-item"
                onclick={(e: Event) =>
                  handleVizRenameFromMenu(vizTab.id, vizTab.label, e)}
                role="menuitem"
              >
                <Edit size={16} />
                {m.viz_list_rename()}
              </button>
              <button
                type="button"
                class="tab-menu-item"
                onclick={(e: Event) => handleDuplicateViz(vizTab.id, e)}
                role="menuitem"
              >
                <Copy size={16} />
                {m.viz_list_duplicate()}
              </button>
              <div class="tab-menu-divider"></div>
              <button
                type="button"
                class="tab-menu-item tab-menu-item-danger"
                onclick={(e: Event) =>
                  handleVizDeleteFromMenu(vizTab.id, vizTab.label, e)}
                role="menuitem"
              >
                <TrashCan size={16} />
                {m.viz_list_delete()}
              </button>
            </div>
          {/if}
        </div>
      {/each}

      {#if vizTabs.length === 0}
        <span class="no-files-text">{m.no_files_imported()}</span>
      {/if}
    {:else}
      {#each globalState.dataButtons as dataButton (dataButton.id)}
        {@const fileInfo = getFileInfo(dataButton.label)}
        {@const datasetCount = getDatasetCountForTab(dataButton.id)}
        {@const selectedDataset = getSelectedDatasetForTab(dataButton.id)}
        {@const displayName =
          datasetCount > 1 && selectedDataset
            ? selectedDataset.name
            : fileInfo.name}
        {@const isGeographic = isGeographicTab(dataButton.id)}
        {@const attachment = getTabAttachment(dataButton.id)}
        {@const kindLabel = isGeographic
          ? m.toolbar_tab_kind_geographic()
          : attachment
            ? m.toolbar_tab_kind_attached({ name: attachment.datasetName })
            : m.toolbar_tab_kind_tabular()}
        <div
          class="tab-button-wrapper with-menu"
          class:selected={dataButton.isSelected}
          use:registerTab={dataButton.id}
        >
          <Button
            isSelected={dataButton.isSelected}
            kind={ButtonKind.Ghost}
            on:click={(event: MouseEvent) =>
              handleTabClick(
                event,
                dataButton.id,
                dataButton.label,
                dataButton.isSelected
              )}
            class="tab-button"
            title={`${kindLabel}${m.aria_label_separator()}${displayName}`}
            aria-label={`${kindLabel}${m.aria_label_separator()}${displayName}`}
          >
            <div class="tab-content">
              {#if isGeographic}
                <MapIcon size={16} aria-hidden="true" class="tab-kind-icon" />
              {:else if attachment}
                <Link size={16} aria-hidden="true" class="tab-kind-icon" />
              {:else}
                <DataTable size={16} aria-hidden="true" class="tab-kind-icon" />
              {/if}
              {#if editingTabId === dataButton.id}
                <input
                  type="text"
                  class="tab-name-input"
                  aria-label={m.dataset_name_label()}
                  bind:value={editedName}
                  bind:this={nameInputRef}
                  onkeydown={handleTabKeyPress}
                  onblur={handleTabBlur}
                  onclick={(e: MouseEvent) => e.stopPropagation()}
                />
              {:else}
                <span class="tab-label">
                  {truncateFileName(displayName)}
                </span>
              {/if}
              {#if datasetCount > 1}
                <Tag type="high-contrast" size="sm" class="dataset-count-tag">
                  {datasetCount}
                </Tag>
              {/if}
            </div>
          </Button>
          <button
            type="button"
            class="tab-menu-button"
            use:registerMenuButton={dataButton.id}
            onclick={(e: MouseEvent) => tabMenu.toggle(dataButton.id, e)}
            aria-label={m.file_options()}
            title={m.file_options()}
            aria-haspopup="menu"
            aria-expanded={tabMenu.openTabId === dataButton.id}
          >
            <OverflowMenuVertical size={16} />
          </button>
          {#if tabMenu.openTabId === dataButton.id}
            {@const menuDatasets = getDatasetsForTab(dataButton.id)}
            <div
              class="tab-context-menu"
              style="top: {tabMenu.position.top}px; left: {tabMenu.position
                .left}px;"
              role="menu"
              aria-label={m.file_options()}
              tabindex="-1"
              onkeydown={tabMenu.handleKeydown}
            >
              {#if menuDatasets.length > 1}
                <div class="tab-menu-section-label">
                  {m.datasets_label()}
                </div>
                {#each menuDatasets as dataset (dataset.id)}
                  <div class="tab-menu-item-dataset-row">
                    {#if editingDatasetId === dataset.id}
                      <TextInput
                        size="sm"
                        hideLabel
                        labelText={m.dataset_name_label()}
                        value={editedDatasetName}
                        on:input={handleDatasetNameInput}
                        on:keydown={handleDatasetEditKeyPress}
                        on:blur={saveDatasetRename}
                        on:click={(e) => e.stopPropagation()}
                      />
                    {:else}
                      <button
                        type="button"
                        class="tab-menu-item tab-menu-item-dataset"
                        class:tab-menu-item-selected={dataset.isSelected}
                        onclick={(e: Event) =>
                          handleSelectDataset(dataset.id, e)}
                        role="menuitemradio"
                        aria-checked={dataset.isSelected}
                      >
                        <span class="dataset-check-icon">
                          {#if dataset.isSelected}
                            <Checkmark size={16} />
                          {/if}
                        </span>
                        <span class="dataset-name">{dataset.name}</span>
                      </button>
                    {/if}
                    <IconButton
                      kind="ghost"
                      size="small"
                      role="menuitem"
                      iconDescription={m.dataset_rename_action()}
                      icon={Edit}
                      on:click={(e) =>
                        startEditingDataset(dataset.id, dataset.name, e)}
                    />
                    <IconButton
                      kind="danger-ghost"
                      size="small"
                      role="menuitem"
                      iconDescription={m.dataset_delete_action()}
                      icon={TrashCan}
                      on:click={(e) =>
                        handleDeleteDataset(dataset.id, dataset.name, e)}
                    />
                  </div>
                {/each}
                <div class="tab-menu-divider"></div>
              {/if}
              <button
                type="button"
                class="tab-menu-item"
                onclick={(e: Event) =>
                  handleRenameFromMenu(dataButton.id, dataButton.label, e)}
                role="menuitem"
              >
                <Edit size={16} />
                {m.tab_rename_action()}
              </button>
              <button
                type="button"
                class="tab-menu-item"
                onclick={(e: Event) => handleDuplicateTab(dataButton.id, e)}
                role="menuitem"
              >
                <Copy size={16} />
                {m.tab_duplicate_action()}
              </button>
              <div class="tab-menu-divider"></div>
              <button
                type="button"
                class="tab-menu-item tab-menu-item-danger"
                onclick={(e: Event) =>
                  handleDeleteFromMenu(dataButton.id, dataButton.label, e)}
                role="menuitem"
              >
                <TrashCan size={16} />
                {m.tab_delete_action()}
              </button>
            </div>
          {/if}
        </div>
      {/each}

      {#if globalState.dataButtons.length === 0}
        <span class="no-files-text">{m.no_files_imported()}</span>
      {/if}
    {/if}
  </div>

  {#if canScrollLeft || canScrollRight}
    <IconButton
      kind="ghost"
      size="small"
      class="tabs-scroll-button"
      iconDescription={m.toolbar_tabs_scroll_right()}
      icon={ChevronRight}
      disabled={!canScrollRight}
      on:click={() => scrollTabs(1)}
    />
  {/if}

  <div class="add-btn-wrapper">
    <Button
      kind="ghost"
      size="small"
      iconDescription={isVizStep ? m.add_viz_tooltip() : m.add_data_tooltip()}
      portalTooltip
      icon={Add}
      on:click={isVizStep ? handleAddVizTab : openAddDataModal}
      aria-label={isVizStep ? m.add_viz_tooltip() : m.add_data_tooltip()}
    >
      {m.add_button_label()}
    </Button>
  </div>
</div>

<!-- The tabs sit in the panel's sticky header: WebKit clips a fixed dialog
     to the scroller of a sticky ancestor, so the dialogs live under <body>. -->
<div use:portal>
  <AddDataModal bind:open={isAddDataModalOpen} />

  <Modal
    preventCloseOnClickOutside={false}
    iconDescription={m.a11y_close_dialog()}
    danger
    open={isVizDeleteConfirmOpen}
    modalHeading={m.viz_list_delete_title()}
    primaryButtonText={m.delete_confirm_button()}
    secondaryButtonText={m.cancel()}
    size="sm"
    on:click:button--secondary={cancelVizDelete}
    on:click:button--primary={confirmVizDelete}
    on:close={cancelVizDelete}
  >
    <p>
      {m.viz_list_delete_message({ name: vizToDelete?.name ?? '' })}
    </p>
  </Modal>

  <Modal
    preventCloseOnClickOutside={false}
    iconDescription={m.a11y_close_dialog()}
    danger
    open={isDeleteConfirmOpen}
    modalHeading={m.file_delete_title()}
    primaryButtonText={m.delete_confirm_button()}
    secondaryButtonText={m.cancel()}
    size="sm"
    on:click:button--secondary={cancelDelete}
    on:click:button--primary={handleDeleteFile}
    on:close={cancelDelete}
  >
    <p>
      {m.file_delete_message({ name: fileToDelete?.name ?? '' })}
    </p>
  </Modal>

  <Modal
    preventCloseOnClickOutside={false}
    iconDescription={m.a11y_close_dialog()}
    danger
    open={isDeleteDatasetConfirmOpen}
    modalHeading={m.dataset_delete_title()}
    primaryButtonText={m.delete_confirm_button()}
    secondaryButtonText={m.cancel()}
    size="sm"
    on:click:button--secondary={cancelDeleteDataset}
    on:click:button--primary={confirmDeleteDataset}
    on:close={cancelDeleteDataset}
  >
    <p>
      {m.dataset_delete_message({ name: datasetToDelete?.name ?? '' })}
    </p>
  </Modal>
</div>

<style>
  .toolbar-tabs-collapsed {
    pointer-events: none;
  }

  .tabs-scroller {
    display: flex;
    align-self: stretch;
    align-items: flex-end;
    overflow-x: auto;
    overflow-y: hidden;
    white-space: nowrap;
    flex: 1 1 auto;
    min-width: 0;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior: contain;
  }

  .add-btn-wrapper {
    flex: 0 0 auto;
    align-self: flex-end;
    margin-bottom: 1px;
    margin-left: var(--cds-spacing-03);
  }

  .add-btn-wrapper :global(.bx--btn--ghost) {
    height: var(--kh-size-md);
    min-height: 0;
    background-color: var(--cds-layer-02);
    border: 1px solid var(--cds-border-subtle-01);
    border-bottom: none;
    color: var(--cds-text-secondary);
  }

  .add-btn-wrapper :global(.bx--btn--ghost:hover) {
    background-color: var(--cds-layer-hover-01);
    color: var(--cds-text-primary);
  }

  .scrollbar-hidden {
    -ms-overflow-style: none;
    scrollbar-width: none;
  }

  .scrollbar-hidden::-webkit-scrollbar {
    display: none;
  }

  .no-files-text {
    color: var(--cds-text-secondary);
    font-size: 0.875rem;
    padding: var(--cds-spacing-03) var(--cds-spacing-05);
    white-space: nowrap;
  }

  .tab-button-wrapper {
    position: relative;
    display: flex;
    align-items: center;
    flex: 1 1 0;
    /* Browser-tab behaviour: shrink down to a readable minimum that still
       shows part of the title, then let the scroller overflow horizontally. */
    min-width: 8rem;
    max-width: 250px;
    align-self: flex-end;
    height: var(--kh-size-md);
    margin-bottom: 1px;
    background-color: var(--cds-layer-02);
    border: 1px solid var(--cds-border-subtle-01);
    border-bottom: none;

    & + & {
      margin-left: -1px;
    }
  }

  /* The selected tab takes the panel's colour and covers the header's bottom
     rule, so it reads as one sheet with the content under it. */
  .tab-button-wrapper.selected {
    z-index: var(--z-base);
    height: calc(var(--kh-size-md) + 1px);
    margin-bottom: 0;
    background-color: var(--cds-layer-01);
  }

  .tab-button-wrapper :global(.tab-button.bx--btn--ghost) {
    height: 100%;
    min-height: 0;
    color: var(--cds-text-secondary);
  }

  .tab-button-wrapper.selected :global(.tab-button.bx--btn--ghost) {
    color: var(--cds-text-primary);
  }

  .tab-button-wrapper :global(.tab-button.bx--btn--ghost:hover) {
    background-color: var(--cds-layer-hover-01);
    color: var(--cds-text-primary);
  }

  .tab-button-wrapper.selected :global(.tab-button.bx--btn--ghost:hover) {
    background-color: transparent;
  }

  .tab-button-wrapper :global(.tab-button) {
    position: relative;
    padding-left: var(--cds-spacing-04);
    padding-right: var(--cds-spacing-04);
    min-width: 0;
    width: 100%;
    max-width: 100%;
  }

  .tab-button-wrapper.with-menu :global(.tab-button) {
    padding-right: calc(var(--cds-spacing-07) + 8px);
  }

  .tab-content {
    display: flex;
    align-items: center;
    gap: var(--cds-spacing-03);
    padding-right: var(--cds-spacing-02);
    min-width: 0;
    overflow: hidden;
  }

  .tab-content :global(.tab-kind-icon) {
    flex-shrink: 0;
  }

  .tab-label {
    display: inline-block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 100%;
    padding: 2px 4px;
    border-radius: 2px;
    transition: background-color 0.15s;
  }

  .tab-button-wrapper.selected .tab-label {
    cursor: text;
  }

  .tab-button-wrapper.selected .tab-label:hover {
    background-color: var(--cds-layer-hover-01);
  }

  .tab-name-input {
    width: 100px;
    max-width: 120px;
    padding: 2px 4px;
    font-size: inherit;
    font-family: inherit;
    font-weight: inherit;
    color: var(--cds-text-primary);
    background: transparent;
    border: none;
    border-radius: 2px;
    outline: none;
  }

  .tab-name-input:focus {
    outline: none;
    box-shadow: none;
  }

  .tab-content :global(.bx--tag) {
    flex-shrink: 0;
    font-size: 0.625rem;
    height: 18px;
    min-height: 18px;
  }

  .tab-menu-button {
    position: absolute;
    right: var(--cds-spacing-03);
    top: 50%;
    transform: translateY(-50%);
    background: transparent;
    border: none;
    padding: var(--cds-spacing-02);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    border-radius: var(--cds-border-radius);
    transition: background-color 0.15s ease;
    z-index: var(--z-content);
  }

  .tab-menu-button:hover {
    background-color: var(--cds-layer-hover-01);
  }

  .tab-menu-button:focus-visible,
  .tab-menu-item:focus-visible {
    outline: 2px solid var(--cds-focus, #0f62fe);
    outline-offset: -2px;
  }

  .tab-menu-button :global(svg) {
    fill: var(--cds-text-secondary);
  }

  .tab-menu-button:hover :global(svg) {
    fill: var(--cds-text-primary);
  }

  .tab-button-wrapper.selected .tab-menu-button :global(svg) {
    fill: var(--cds-text-primary);
  }

  .tab-context-menu {
    position: fixed;
    min-width: 160px;
    background-color: var(--cds-layer-01);
    border: 1px solid var(--cds-border-subtle-00);
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.3);
    z-index: var(--z-notification);
    border-radius: 2px;
  }

  .tab-menu-item {
    display: flex;
    align-items: center;
    gap: var(--cds-spacing-03);
    width: 100%;
    padding: var(--cds-spacing-03) var(--cds-spacing-04);
    border: none;
    background: transparent;
    color: var(--cds-text-primary);
    font-size: 0.875rem;
    text-align: left;
    cursor: pointer;
  }

  .tab-menu-item:hover {
    background-color: var(--cds-layer-hover-01);
  }

  .tab-menu-item:focus-visible {
    background-color: var(--cds-layer-hover-01);
  }

  .tab-menu-item :global(svg) {
    fill: var(--cds-text-secondary);
    flex-shrink: 0;
  }

  .tab-menu-item-danger {
    color: var(--cds-support-error);
  }

  .tab-menu-item-danger:hover {
    background-color: var(--cds-support-error);
    color: var(--cds-text-on-color);
  }

  .tab-menu-item-danger:hover :global(svg) {
    fill: var(--cds-text-on-color);
  }

  .tab-menu-divider {
    height: 1px;
    background-color: var(--cds-layer-accent-01);
    margin: var(--cds-spacing-02) 0;
  }

  .tab-menu-section-label {
    padding: var(--cds-spacing-02) var(--cds-spacing-04);
    font-size: 0.75rem;
    color: var(--cds-text-secondary);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.32px;
  }

  .tab-menu-item-dataset {
    padding-left: var(--cds-spacing-03);
  }

  .dataset-check-icon {
    width: 16px;
    height: 16px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .dataset-check-icon :global(svg) {
    fill: var(--cds-background-brand);
  }

  .dataset-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 180px;
  }

  .tab-menu-item-selected {
    background-color: var(--cds-layer-selected-01);
  }

  .tab-menu-item-selected:hover {
    background-color: var(--cds-layer-selected-hover-01);
  }

  :global(.dataset-count-tag) {
    min-width: 20px;
    justify-content: center;
  }

  .tab-menu-item-dataset-row {
    display: flex;
    align-items: center;
    gap: var(--cds-spacing-01);
  }

  .tab-menu-item-dataset-row .tab-menu-item-dataset {
    flex: 1;
    min-width: 0;
  }

  .tab-menu-item-dataset-row :global(.bx--text-input) {
    flex: 1;
    min-width: 0;
  }

  .tab-menu-item-dataset-row :global(.bx--btn--ghost),
  .tab-menu-item-dataset-row :global(.bx--btn--danger-ghost) {
    min-height: auto;
    padding: var(--cds-spacing-02);
  }
</style>
