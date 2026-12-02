<script lang="ts">
  import { ACCEPTED_BASEMAP_EXTENSIONS } from '../../utils/enrichment.utils';
  import Button from '$lib/features/commons/components/carbon/button.svelte';
  import type { BasemapMetadata } from '$lib/features/map/types/basemap.types';
  import * as m from '$lib/paraglide/messages';
  import { DOC_LINK } from '$lib/features/commons/constants/doc-links.constants';
  import {
    InlineLoading,
    InlineNotification,
    TextInput
  } from 'carbon-components-svelte';
  import {
    CheckmarkFilled,
    CloudUpload,
    Launch,
    WarningFilled
  } from 'carbon-icons-svelte';
  import { getLocale } from '$lib/paraglide/runtime';
  import { KEY } from '$lib/features/commons/constants/dom.constants';
  import BasemapCardVertical from '../basemap-card-vertical.svelte';
  import {
    type CarbonValueEvent,
    readCarbonStringValue
  } from '$lib/features/commons/utils/carbon-events.utils';

  interface ProjectGeoBasemapCard {
    basemap: BasemapMetadata;
    score?: number;
  }

  interface Props {
    projectGeoBasemaps: ProjectGeoBasemapCard[];
    basemapSelected: string;
    onSelectProjectGeoBasemap: (basemap: BasemapMetadata) => void;
    importedBasemap: BasemapMetadata | null;
    importError: string | null;
    importUploading: boolean;
    onFileDrop: (event: DragEvent) => void;
    onFileInputChange: (event: Event) => void;
    onLoadUrl: (url: string) => void | Promise<void>;
  }

  let {
    projectGeoBasemaps,
    basemapSelected,
    onSelectProjectGeoBasemap,
    importedBasemap,
    importError,
    importUploading,
    onFileDrop,
    onFileInputChange,
    onLoadUrl
  }: Props = $props();

  let isDragging = $state(false);
  let fileInputRef = $state<HTMLInputElement | null>(null);
  let importUrl = $state('');

  // Outcome of the import started from this tab, shown in the drop zone like
  // the feedback of pasted data; cleared by the next import.
  let importOutcome = $state<'success' | 'error' | null>(null);
  let wasUploading = false;
  $effect(() => {
    const uploading = importUploading;
    if (uploading) {
      importOutcome = null;
    } else if (wasUploading) {
      importOutcome = importError
        ? 'error'
        : importedBasemap
          ? 'success'
          : null;
    }
    wasUploading = uploading;
  });

  const importedTitle = $derived(
    importedBasemap
      ? getLocale() === 'fr'
        ? importedBasemap.title_fr
        : importedBasemap.title_en
      : ''
  );

  async function handleLoadUrlClick() {
    if (!importUrl.trim()) return;
    await onLoadUrl(importUrl.trim());
    if (!importError) {
      importUrl = '';
    }
  }

  function handleImportUrlInput(event: CarbonValueEvent) {
    importUrl = readCarbonStringValue(event, importUrl);
  }
</script>

<div class="tab-content">
  {#if projectGeoBasemaps.length > 0}
    <div class="project-files-section">
      <h4 class="import-title">{m.basemap_project_files_title()}</h4>
      <p class="kh-help">{m.basemap_project_files_description()}</p>
      <div class="project-files-cards">
        {#each projectGeoBasemaps as { basemap, score } (basemap.file)}
          <BasemapCardVertical
            basemap={basemap}
            selected={basemap.file === basemapSelected}
            matchScore={score}
            showMatchScore={score !== undefined}
            showMetadata={false}
            variant="gray"
            disabled={importUploading}
            onclick={() => onSelectProjectGeoBasemap(basemap)}
          />
        {/each}
      </div>
    </div>
  {/if}

  <h4 class="import-title">{m.basemap_import_modal_title()}</h4>
  <p class="kh-help">
    {m.basemap_import_modal_description()}
  </p>

  <div
    class="dropzone"
    class:dropzone-active={isDragging}
    class:dropzone-busy={importUploading}
    aria-busy={importUploading}
    role="button"
    tabindex={0}
    ondragover={(e: DragEvent) => {
      e.preventDefault();
      isDragging = true;
    }}
    ondragleave={() => {
      isDragging = false;
    }}
    ondrop={(e: DragEvent) => {
      e.preventDefault();
      isDragging = false;
      onFileDrop(e);
    }}
    onclick={() => {
      if (!importUploading) fileInputRef?.click();
    }}
    onkeydown={(e: KeyboardEvent) => {
      if (importUploading) return;
      if (e.key === KEY.ENTER || e.key === KEY.SPACE) fileInputRef?.click();
    }}
  >
    <span class="dropzone-text">{m.basemap_import_dropzone_text()}</span>
    {#if importUploading}
      <div class="dropzone-feedback" role="status">
        <InlineLoading
          status="active"
          description={m.basemap_import_status_loading()}
        />
      </div>
    {:else if importOutcome === 'success' && importedBasemap && !isDragging}
      <div class="dropzone-feedback dropzone-feedback--success" role="status">
        <CheckmarkFilled size={20} class="dropzone-feedback-icon" />
        <span class="dropzone-feedback-title">
          {m.basemap_import_status_done()}
        </span>
        <span class="dropzone-feedback-detail">{importedTitle}</span>
      </div>
    {:else if importOutcome === 'error' && !isDragging}
      <div class="dropzone-feedback dropzone-feedback--error" role="status">
        <WarningFilled size={20} class="dropzone-feedback-icon" />
        <span class="dropzone-feedback-title">
          {m.basemap_import_status_failed()}
        </span>
      </div>
    {/if}
    <input
      bind:this={fileInputRef}
      type="file"
      accept={ACCEPTED_BASEMAP_EXTENSIONS.join(',')}
      multiple
      onchange={onFileInputChange}
      hidden
    />
  </div>

  <div class="url-import-section">
    <span class="section-label">{m.basemap_import_url_label()}</span>
    <div class="url-import-row">
      <TextInput
        size="sm"
        labelText={m.basemap_import_url_label()}
        hideLabel
        value={importUrl}
        placeholder={m.url_placeholder()}
        on:input={handleImportUrlInput}
      />
      <Button
        kind="tertiary"
        size="field"
        icon={CloudUpload}
        disabled={!importUrl.trim() || importUploading}
        on:click={handleLoadUrlClick}
      >
        {m.basemap_import_url_button()}
      </Button>
    </div>
  </div>

  {#if importedBasemap}
    <div class="imported-basemap-section">
      <span class="section-label">{m.basemap_import_file_imported()}</span>
      <BasemapCardVertical
        basemap={importedBasemap}
        selected={true}
        showMatchScore={false}
        variant="blue"
      />
    </div>
  {/if}

  {#if importError}
    <InlineNotification
      closeButtonDescription={m.a11y_close_notification()}
      kind="error"
      role="alert"
      title={m.basemap_custom_error()}
      subtitle={importError}
      hideCloseButton={false}
      lowContrast
    />
  {/if}

  <div class="learn-more-link">
    <Button
      kind="ghost"
      icon={Launch}
      iconDescription={m.learn_more()}
      href={DOC_LINK.IMPORT_BASEMAP}
      target="_blank"
      size="small"
    >
      {m.basemap_import_learn_more()}
    </Button>
  </div>
</div>

<style>
  .dropzone-feedback {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--kh-gap-label);
    padding: var(--cds-spacing-04);
    background: var(--khartis-control-surface-background);
    border: 2px solid var(--cds-border-subtle);
    pointer-events: none;
    text-align: center;
    animation: kh-fade-in 150ms ease-out;
  }

  .dropzone-feedback :global(.bx--inline-loading) {
    width: auto;
  }

  .dropzone-feedback--success {
    border-color: var(--cds-support-success);
  }

  .dropzone-feedback--success :global(.dropzone-feedback-icon) {
    fill: var(--cds-support-success);
  }

  .dropzone-feedback--error {
    border-color: var(--cds-support-error);
  }

  .dropzone-feedback--error :global(.dropzone-feedback-icon) {
    fill: var(--cds-support-error);
  }

  .dropzone-feedback-title {
    font-weight: 600;
    font-size: var(--kh-font-body);
    line-height: var(--kh-line-body);
    color: var(--cds-text-primary);
  }

  .dropzone-feedback-detail {
    font-size: var(--kh-font-label);
    line-height: var(--kh-line-label);
    color: var(--cds-text-secondary);
    overflow-wrap: anywhere;
  }

  .dropzone-busy {
    cursor: progress;
  }

  @keyframes kh-fade-in {
    from {
      opacity: 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .dropzone-feedback {
      animation: none;
    }
  }

  .tab-content {
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-04);
  }

  .import-title {
    margin: 0;
    font-size: 0.875rem;
    font-weight: 600;
    color: var(--cds-text-primary);
  }

  .kh-help {
    color: var(--cds-text-secondary);
    font-size: 0.8125rem;
    line-height: 1.25rem;
    margin: 0;
  }

  .dropzone {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 180px;
    padding: var(--cds-spacing-05);
    border: 2px dashed var(--cds-border-subtle);
    border-radius: var(--cds-spacing-02);
    background-color: var(--cds-layer-01);
    cursor: pointer;
    transition: all 0.2s ease-out;
  }

  .dropzone:hover,
  .dropzone-active {
    border-color: var(--cds-background-brand);
    background-color: var(--cds-highlight);
  }

  .dropzone-text {
    font-size: 0.875rem;
    color: var(--cds-text-secondary);
    text-align: center;
  }

  .url-import-section {
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-03);
  }

  .section-label {
    font-size: 0.875rem;
    font-weight: 500;
    color: var(--cds-text-secondary);
  }

  .url-import-row {
    display: flex;
    gap: var(--cds-spacing-03);
    align-items: flex-end;
  }

  .url-import-row :global(.bx--text-input-wrapper) {
    flex: 1;
  }

  .project-files-cards {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cds-spacing-03);
    --basemap-card-width: var(--kh-card-w);
  }

  .project-files-section,
  .imported-basemap-section {
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-03);
  }

  .learn-more-link {
    padding-top: var(--cds-spacing-04);
  }

  .learn-more-link :global(.bx--btn--ghost) {
    color: var(--cds-text-helper, #6f6f6f);
    font-size: 0.75rem;
  }

  .learn-more-link :global(.bx--btn--ghost:hover) {
    color: var(--cds-text-secondary, #525252);
  }

  .learn-more-link :global(.bx--btn--ghost svg) {
    fill: var(--cds-text-helper, #6f6f6f);
  }
</style>
