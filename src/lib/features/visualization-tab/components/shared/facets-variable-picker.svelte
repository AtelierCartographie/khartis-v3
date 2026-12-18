<script lang="ts">
  import * as m from '$lib/paraglide/messages';
  import { NONE_FIELD_ID } from '../../hooks/use-field-selection.svelte';
  import {
    Checkbox,
    CheckboxCheckedFilled,
    Checkmark,
    ChevronDown
  } from 'carbon-icons-svelte';
  import Switch from '$lib/features/commons/components/switch.svelte';
  import VariableBadge from '$lib/features/commons/components/variable-badge.svelte';
  import type { VariableBadgeType } from '$lib/features/commons/types/variable-badge.types';
  import { clickOutside } from '$lib/features/commons/utils/click-outside';
  import {
    createExclusiveContextualSurfaceId,
    engageExclusiveContextualSurface
  } from '$lib/features/commons/utils/contextual-surface-coordinator';
  import { isAutoFacetDataColumn } from '$lib/features/commons/utils/visualization-columns.utils';
  import { KEY } from '$lib/features/commons/constants/dom.constants';
  import { tick } from 'svelte';

  interface DataField {
    id: number;
    text: string;
    type?: string;
  }

  interface Props {
    dataFields: DataField[];
    singleSelectItems?: DataField[];
    selectedFieldId: number;
    selectedFieldIds?: number[];
    isCollectionEnabled: boolean;
    canEnableCollection?: boolean;
    showCollectionFooter?: boolean;
    titleText?: string;
    open?: boolean;
    onSelect: (fieldId: number) => void;
    onCollectionChange?: (fieldIds: number[]) => void;
    onToggleCollection?: (enabled: boolean) => void;
  }

  let {
    dataFields,
    singleSelectItems = dataFields,
    selectedFieldId,
    selectedFieldIds = [],
    isCollectionEnabled,
    canEnableCollection = true,
    showCollectionFooter = true,
    titleText,
    open = $bindable(false),
    onSelect,
    onCollectionChange,
    onToggleCollection
  }: Props = $props();

  function resolveVariableBadgeType(field: DataField): VariableBadgeType {
    if (field.type === 'number' || field.type === 'numeric') return 'numeric';
    if (field.type === 'boolean') return 'boolean';
    if (field.type === 'date') return 'date';
    if (field.type === 'geometry') return 'geo';
    return 'string';
  }

  const selectedField = $derived(
    singleSelectItems.find((f) => f.id === selectedFieldId) ?? null
  );
  const collectionDataFields = $derived(
    singleSelectItems.filter(isAutoFacetDataColumn)
  );
  const selectedCollectionFieldIds = $derived.by(() => {
    const ids = selectedFieldIds.length ? selectedFieldIds : [selectedFieldId];
    return ids.filter((id) =>
      collectionDataFields.some((field) => field.id === id)
    );
  });

  const triggerLabel = $derived.by(() => {
    if (!isCollectionEnabled) return null;
    const count = selectedCollectionFieldIds.length;
    if (count === 0) return null;
    if (count === 1) {
      return (
        collectionDataFields.find(
          (f) => f.id === selectedCollectionFieldIds[0]
        ) ?? null
      );
    }
    return null;
  });

  const collectionCount = $derived(
    isCollectionEnabled && selectedCollectionFieldIds.length > 1
      ? selectedCollectionFieldIds.length
      : 0
  );
  const contextualSurfaceId = createExclusiveContextualSurfaceId(
    'facets-variable-picker'
  );

  const displayItems = $derived(
    (isCollectionEnabled ? collectionDataFields : singleSelectItems).filter(
      (f) => f.id !== NONE_FIELD_ID
    )
  );

  let triggerButton = $state<HTMLButtonElement | null>(null);
  let listElement = $state<HTMLDivElement | null>(null);

  function handleTriggerClick() {
    open = !open;
  }

  function handleOutsideClick() {
    open = false;
  }

  function getOptions(): HTMLElement[] {
    return Array.from(
      listElement?.querySelectorAll<HTMLElement>('[role="option"]') ?? []
    );
  }

  // Escape closes the list and gives the focus back to the trigger; the
  // arrows, Home and End move through the options, from the trigger too.
  async function handleKeydown(event: KeyboardEvent): Promise<void> {
    if (event.key === KEY.ESCAPE) {
      if (!open) return;
      event.preventDefault();
      event.stopPropagation();
      open = false;
      triggerButton?.focus();
      return;
    }

    const isNavigationKey =
      event.key === KEY.ARROW_DOWN ||
      event.key === KEY.ARROW_UP ||
      event.key === KEY.HOME ||
      event.key === KEY.END;
    if (!isNavigationKey) return;

    const target = event.target as HTMLElement | null;
    const fromTrigger = target === triggerButton;
    if (!fromTrigger && target?.getAttribute('role') !== 'option') return;

    event.preventDefault();
    if (!open) {
      open = true;
      await tick();
    }

    const options = getOptions();
    if (options.length === 0) return;

    const current = fromTrigger
      ? options.findIndex(
          (option) => option.getAttribute('aria-selected') === 'true'
        )
      : options.indexOf(target as HTMLElement);
    let next: number;
    if (event.key === KEY.HOME) next = 0;
    else if (event.key === KEY.END) next = options.length - 1;
    else if (current === -1)
      next = event.key === KEY.ARROW_UP ? options.length - 1 : 0;
    else if (fromTrigger) next = current;
    else
      next =
        (current + (event.key === KEY.ARROW_UP ? -1 : 1) + options.length) %
        options.length;
    options[next]?.focus();
  }

  function isSelected(fieldId: number): boolean {
    if (isCollectionEnabled)
      return selectedCollectionFieldIds.includes(fieldId);
    return selectedFieldId === fieldId;
  }

  function handleItemClick(fieldId: number) {
    if (isCollectionEnabled) {
      const next = selectedCollectionFieldIds.includes(fieldId)
        ? selectedCollectionFieldIds.filter((id) => id !== fieldId)
        : [...selectedCollectionFieldIds, fieldId];
      onCollectionChange?.(next);
    } else {
      onSelect(fieldId);
      open = false;
      triggerButton?.focus();
    }
  }

  function handleToggle(checked: boolean) {
    onToggleCollection?.(checked);
  }

  $effect(() => {
    if (!open) {
      return;
    }

    return engageExclusiveContextualSurface(contextualSurfaceId, () => {
      open = false;
    });
  });
</script>

{#if titleText}
  <span class="field-label">{titleText}</span>
{/if}

<div
  class="variable-dropdown"
  use:clickOutside={{ enabled: open }}
  onoutsideclick={handleOutsideClick}
>
  <button
    type="button"
    class="dropdown-trigger"
    bind:this={triggerButton}
    aria-expanded={open}
    aria-haspopup="listbox"
    onclick={handleTriggerClick}
    onkeydown={handleKeydown}
  >
    <div class="trigger-value">
      {#if isCollectionEnabled && collectionCount > 1}
        <span class="collection-count">
          {m.facets_variables_count({ count: collectionCount })}
        </span>
      {:else if isCollectionEnabled && triggerLabel}
        <VariableBadge
          label={triggerLabel.text}
          type={resolveVariableBadgeType(triggerLabel)}
          interactive={false}
        />
      {:else if selectedField && selectedFieldId !== NONE_FIELD_ID}
        <VariableBadge
          label={selectedField.text}
          type={resolveVariableBadgeType(selectedField)}
          interactive={false}
        />
      {:else}
        <span class="placeholder">{m.none()}</span>
      {/if}
    </div>
    <span class="chevron" class:rotated={open}>
      <ChevronDown size={16} />
    </span>
  </button>

  {#if open}
    <div
      class="dropdown-list"
      role="listbox"
      tabindex="-1"
      bind:this={listElement}
      onkeydown={handleKeydown}
    >
      <div class="list-items">
        {#each displayItems as field (field.id)}
          <button
            type="button"
            role="option"
            aria-selected={isSelected(field.id)}
            class="list-item"
            class:selected={isSelected(field.id)}
            onclick={() => handleItemClick(field.id)}
          >
            {#if isCollectionEnabled}
              <span class="checkbox-icon">
                {#if isSelected(field.id)}
                  <CheckboxCheckedFilled size={20} />
                {:else}
                  <Checkbox size={20} />
                {/if}
              </span>
            {/if}
            <VariableBadge
              label={field.text}
              type={resolveVariableBadgeType(field)}
              interactive={false}
            />
            {#if !isCollectionEnabled && isSelected(field.id)}
              <span class="checkmark"><Checkmark size={16} /></span>
            {/if}
          </button>
        {/each}
      </div>

      {#if showCollectionFooter}
        <div class="dropdown-footer" class:disabled={!canEnableCollection}>
          <Switch
            size="sm"
            labelText={m.facets_toggle_create_collection()}
            toggled={isCollectionEnabled}
            disabled={!canEnableCollection}
            onchange={handleToggle}
          />
        </div>
      {/if}
    </div>
  {/if}
</div>

<style lang="scss">
  .field-label {
    margin-bottom: var(--cds-spacing-02);
  }

  .variable-dropdown {
    position: relative;
    width: 100%;
    max-width: var(--khartis-dropdown-max-width, none);
  }

  .dropdown-trigger {
    display: flex;
    align-items: center;
    gap: var(--cds-spacing-03);
    width: 100%;
    height: 32px;
    padding: 7px var(--cds-spacing-05);
    background: var(--cds-field);
    border: none;
    border-bottom: 1px solid var(--cds-border-strong-01, #8d8d8d);
    cursor: pointer;
    text-align: left;

    &:hover {
      background: var(--cds-field-hover);
    }

    &:focus-visible {
      outline: 2px solid var(--cds-focus);
      outline-offset: -2px;
    }
  }

  .trigger-value {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    display: flex;
    align-items: center;
  }

  .chevron {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    color: var(--cds-icon-primary, #161616);
    transition: transform 0.15s ease;

    &.rotated {
      transform: rotate(180deg);
    }
  }

  .placeholder {
    font-size: 0.875rem;
    color: var(--cds-text-placeholder, #a8a8a8);
  }

  .collection-count {
    font-size: 0.75rem;
    color: var(--cds-text-secondary, #525252);
  }

  .dropdown-list {
    position: absolute;
    top: 100%;
    left: 0;
    right: 0;
    z-index: var(--z-dropdown);
    background: var(--khartis-control-surface-background, #f4f4f4);
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.3);
  }

  .list-items {
    max-height: 200px;
    overflow-y: auto;
    overflow-x: hidden;
  }

  .list-item {
    display: flex;
    align-items: center;
    gap: var(--cds-spacing-03);
    width: 100%;
    min-height: 40px;
    padding: 7px var(--cds-spacing-05);
    background: transparent;
    border: none;
    border-bottom: 1px solid var(--cds-border-subtle-01, #e0e0e0);
    cursor: pointer;
    text-align: left;

    &:hover {
      background: var(--cds-layer-hover-01, #e8e8e8);
    }

    &:focus-visible {
      outline: 2px solid var(--cds-focus);
      outline-offset: -2px;
    }

    &.selected {
      background: var(--cds-layer-selected-01, #e0e0e0);
    }

    :global(.variable-badge) {
      flex: 1;
      min-width: 0;
    }
  }

  .trigger-value :global(.variable-badge) {
    flex: 1;
    min-width: 0;
  }

  .checkbox-icon {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    color: var(--cds-icon-primary, #161616);
  }

  .checkmark {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    color: var(--cds-icon-primary, #161616);
  }

  .dropdown-footer {
    border-top: 1px solid var(--cds-border-subtle-01, #e0e0e0);
    padding: var(--cds-spacing-02) var(--cds-spacing-03);
    background: var(--khartis-control-surface-background, #f4f4f4);

    &.disabled {
      opacity: 0.5;
    }

    :global(.kh-switch-label) {
      font-size: 0.75rem;
      color: var(--cds-text-secondary, #525252);
    }
  }
</style>
