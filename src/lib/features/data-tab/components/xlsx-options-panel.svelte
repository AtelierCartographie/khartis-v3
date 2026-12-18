<script lang="ts">
  import Button from '$lib/features/commons/components/button-native.svelte';
  import CompactNumberInput from '$lib/features/commons/components/compact-number-input.svelte';
  import SimpleCheckbox from '$lib/features/commons/components/simple-checkbox.svelte';
  import Switch from '$lib/features/commons/components/switch.svelte';
  import {
    getComboBoxTexts,
    translateCarbonId
  } from '$lib/features/commons/utils/carbon-a11y.utils';
  import type {
    SpreadsheetImportOptions,
    SpreadsheetReadChoice
  } from '$lib/features/data-pipeline';
  import * as m from '$lib/paraglide/messages';
  import { ComboBox, InlineLoading } from 'carbon-components-svelte';

  export interface WorkbookSheet {
    name: string;
    hidden: boolean;
  }

  interface Props {
    currentOptions: SpreadsheetImportOptions | undefined;
    loadSheets: () => Promise<WorkbookSheet[]>;
    onClose: () => void;
    onApply: (choice: SpreadsheetReadChoice) => Promise<void>;
  }

  let { currentOptions, loadSheets, onClose, onApply }: Props = $props();

  let sheets = $state<WorkbookSheet[]>([]);
  let isLoadingSheets = $state(true);
  let sheet = $state('');
  let autoDetect = $state(false);
  let headerRow = $state(1);
  let hasHeader = $state(true);
  let isApplying = $state(false);

  $effect(() => {
    sheet = currentOptions?.sheet ?? '';
    headerRow = currentOptions?.headerRow ?? 1;
    hasHeader = currentOptions?.hasHeader ?? true;
    autoDetect = false;
  });

  $effect(() => {
    let cancelled = false;
    isLoadingSheets = true;
    loadSheets()
      .then((loaded) => {
        if (!cancelled) sheets = loaded;
      })
      .catch(() => {
        if (!cancelled) sheets = [];
      })
      .finally(() => {
        if (!cancelled) isLoadingSheets = false;
      });
    return () => {
      cancelled = true;
    };
  });

  // A ComboBox renders its menu only when opened: a workbook can hold more
  // sheets than a Carbon Select mounts without freezing.
  const sheetItems = $derived(
    sheets.map((candidate) => ({
      id: candidate.name,
      text: candidate.hidden
        ? m.xlsx_options_sheet_hidden({ sheet: candidate.name })
        : candidate.name
    }))
  );

  const hasChanges = $derived(
    sheet !== currentOptions?.sheet ||
      autoDetect ||
      headerRow !== currentOptions?.headerRow ||
      hasHeader !== currentOptions?.hasHeader
  );

  function handleSheetSelect(event: CustomEvent<{ selectedId?: unknown }>) {
    const selected = event.detail.selectedId;
    if (typeof selected !== 'string' || selected === sheet) return;
    sheet = selected;
    // Another sheet has its own layout: detect its header.
    autoDetect = true;
  }

  const selectedSheetText = $derived(
    sheetItems.find((item) => item.id === sheet)?.text
  );

  // The field shows the selected sheet: filter only once the user types.
  function filterSheet(item: { text: string }, value: string): boolean {
    if (!value || value === selectedSheetText) return true;
    return item.text.toLowerCase().includes(value.toLowerCase());
  }

  async function handleApply() {
    if (!sheet) return;
    isApplying = true;
    try {
      await onApply(autoDetect ? { sheet } : { sheet, headerRow, hasHeader });
      onClose();
    } catch {
      // Error already handled by onApply (notification shown)
    } finally {
      isApplying = false;
    }
  }
</script>

<div class="xlsx-options">
  <p class="kh-help">{m.xlsx_options_description()}</p>

  {#if isLoadingSheets}
    <InlineLoading description={m.xlsx_options_loading_sheets()} />
  {:else}
    <ComboBox
      {...getComboBoxTexts()}
      translateWithId={translateCarbonId}
      translateWithIdSelection={translateCarbonId}
      portalMenu
      size="sm"
      labelText={m.xlsx_options_sheet()}
      items={sheetItems}
      selectedId={sheet}
      shouldFilterItem={filterSheet}
      disabled={isApplying}
      on:select={handleSheetSelect}
    />
  {/if}

  <SimpleCheckbox
    labelText={m.xlsx_options_auto_detect()}
    checked={autoDetect}
    disabled={isApplying}
    onchange={(checked) => (autoDetect = checked)}
  />

  <div class="field">
    <label class="bx--label" for="xlsx-header-row">
      {m.xlsx_options_header_row()}
    </label>
    <CompactNumberInput
      id="xlsx-header-row"
      value={headerRow}
      onchange={(value) => (headerRow = value)}
      min={1}
      max={1_048_576}
      width="100%"
      disabled={isApplying || autoDetect}
      ariaDescribedby="xlsx-header-row-helper"
    />
    <p class="kh-help" id="xlsx-header-row-helper">
      {m.xlsx_options_header_row_helper()}
    </p>
  </div>

  <Switch
    labelText={m.xlsx_options_has_header()}
    toggled={hasHeader}
    disabled={isApplying || autoDetect}
    onchange={(toggled) => (hasHeader = toggled)}
    labelA={m.no()}
    labelB={m.yes()}
    showStateLabel
  />

  {#if isApplying}
    <InlineLoading description={m.csv_options_reloading()} />
  {/if}

  <div class="actions">
    <Button kind="ghost" size="small" disabled={isApplying} onclick={onClose}>
      {m.csv_options_cancel()}
    </Button>
    <Button
      kind="primary"
      size="small"
      disabled={isApplying || !hasChanges || !sheet}
      onclick={handleApply}
    >
      {m.button_apply()}
    </Button>
  </div>
</div>

<style>
  .xlsx-options {
    display: flex;
    flex-direction: column;
    gap: var(--kh-gap-param);
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-02);
  }

  .actions {
    display: flex;
    gap: var(--cds-spacing-03);
    padding-top: var(--cds-spacing-03);
  }
</style>
