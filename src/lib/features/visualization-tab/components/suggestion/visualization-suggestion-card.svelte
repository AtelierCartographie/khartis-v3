<script lang="ts">
  import { KEY } from '$lib/features/commons/constants/dom.constants';
  import VariableBadge from '$lib/features/commons/components/variable-badge.svelte';
  import type { VariableBadgeType } from '$lib/features/commons/types/variable-badge.types';
  import type { VizSuggestion } from '$lib/features/commons/services/viz-suggester.service';
  import * as m from '$lib/paraglide/messages';
  import SimpleRadio from '$lib/features/commons/components/simple-radio.svelte';
  import clsx from 'clsx';
  import VisualizationSuggestionPreview from './visualization-suggestion-preview.svelte';
  import { readComposition } from '../../utils/viz-preview.utils';

  interface Props {
    suggestion: VizSuggestion;
    selected?: boolean;
    disabled?: boolean;
    resolveBadgeType: (columnName: string) => VariableBadgeType;
    activate?: () => void;
  }

  let {
    suggestion,
    selected = false,
    disabled = false,
    resolveBadgeType,
    activate
  }: Props = $props();

  const displayRows = $derived(buildDisplayRows(suggestion));
  const primitiveLabel = $derived(getPrimitiveLabel(suggestion));
  const cardClasses = $derived(
    clsx('viz-suggestion-card', {
      selected,
      disabled
    })
  );

  function getModeLabel(semioType: string): string {
    const labels: Record<string, () => string> = {
      QTA: m.viz_suggestion_mode_proportional,
      QTR: m.viz_suggestion_mode_classes,
      QL: m.viz_suggestion_mode_categories,
      QLO: m.viz_suggestion_mode_categories
    };

    return labels[semioType]?.() ?? semioType;
  }

  function getPrimitiveLabel(suggestion: VizSuggestion): string {
    if ((suggestion.id ?? '').startsWith('texts_')) {
      return m.viz_suggestion_primitive_texts();
    }

    const geometries = suggestion.geometries ?? [];
    if (
      geometries.includes('point') ||
      readComposition(suggestion).primitive === 'filledSymbols'
    ) {
      return m.viz_suggestion_primitive_symbols();
    }
    if (geometries.includes('line')) {
      return m.viz_suggestion_primitive_lines();
    }
    return m.viz_suggestion_primitive_polygons();
  }

  interface DisplayRow {
    /** Opens the rows of a second primitive drawn by the same suggestion. */
    heading?: string;
    typeLabel: string | null;
    variable: string | null;
  }

  function buildDisplayRows(suggestion: VizSuggestion): DisplayRow[] {
    const id = suggestion.id ?? '';
    const columns = suggestion.columns ?? [];
    const semioTypes = suggestion.semioTypes ?? [];
    const geometries = suggestion.geometries ?? [];
    const rows: DisplayRow[] = [];

    if (readComposition(suggestion).primitive === 'filledSymbols') {
      const [sizeColumn, fillColumn] = columns;
      return [
        {
          typeLabel: m.viz_suggestion_mode_proportional(),
          variable: sizeColumn ?? null
        },
        {
          heading: m.viz_suggestion_primitive_polygons(),
          typeLabel: getModeLabel(semioTypes[1]),
          variable: fillColumn ?? null
        }
      ];
    }

    if (id.startsWith('texts_')) {
      columns.forEach((columnName, index) => {
        rows.push({
          typeLabel: index === 0 ? null : getModeLabel(semioTypes[index]),
          variable: columnName
        });
      });
      return rows;
    }

    if (geometries.includes('point')) {
      if (!semioTypes.includes('QTA')) {
        rows.push({
          typeLabel: m.viz_suggestion_mode_unique(),
          variable: null
        });
      }
      columns.forEach((columnName, index) => {
        const semioType = semioTypes[index];
        if (semioType === 'label') {
          rows.push(labelRow(columnName));
        } else if (semioType === 'QTA') {
          rows.push({
            typeLabel: m.viz_suggestion_mode_proportional(),
            variable: columnName
          });
        } else {
          rows.push({
            typeLabel: getModeLabel(semioType),
            variable: columnName
          });
        }
      });
      return rows;
    }

    if (columns.length === 0) {
      rows.push({ typeLabel: m.viz_suggestion_mode_unique(), variable: null });
      return rows;
    }

    columns.forEach((columnName, index) => {
      rows.push(
        semioTypes[index] === 'label'
          ? labelRow(columnName)
          : { typeLabel: getModeLabel(semioTypes[index]), variable: columnName }
      );
    });
    return rows;
  }

  // Labels are drawn by the text primitive, shown as its own block.
  function labelRow(columnName: string): DisplayRow {
    return {
      heading: m.viz_suggestion_primitive_texts(),
      typeLabel: null,
      variable: columnName
    };
  }

  function handleActivate() {
    if (!disabled) {
      activate?.();
    }
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (!disabled && (event.key === KEY.ENTER || event.key === KEY.SPACE)) {
      event.preventDefault();
      handleActivate();
    }
  }
</script>

<div
  class={cardClasses}
  role="radio"
  tabindex={disabled ? -1 : 0}
  aria-checked={selected}
  aria-disabled={disabled}
  onclick={handleActivate}
  onkeydown={handleKeyDown}
>
  <!-- A drawing of the map, names included: not part of the card's name. -->
  <div class="preview-panel" aria-hidden="true">
    <VisualizationSuggestionPreview suggestion={suggestion} />
  </div>

  <div class="content-panel">
    <div class="header">
      <p class="title">{primitiveLabel}</p>

      <div class="radio-wrapper kh-card-radio">
        <SimpleRadio
          checked={selected}
          disabled={disabled}
          labelText={suggestion.label}
          hideLabel
          variant="suggestions"
          decorative
        />
      </div>
    </div>

    <div class="details">
      {#each displayRows as row, idx (`${row.variable ?? 'mode'}-${idx}`)}
        <div class="detail-row">
          {#if row.heading}
            <p class="title primitive-heading">{row.heading}</p>
          {/if}
          {#if row.typeLabel}
            <p class="type-label">{row.typeLabel}</p>
          {/if}

          {#if row.variable}
            <div class="variable-row">
              <span class="variable-arrow" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                  <path
                    d="M4 2V10H12"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
              </span>

              <VariableBadge
                label={row.variable}
                type={resolveBadgeType(row.variable)}
                interactive={false}
              />
            </div>
          {/if}
        </div>
      {/each}
    </div>
  </div>
</div>

<style lang="scss">
  .viz-suggestion-card {
    --viz-card-background: var(
      --khartis-additions-layer-01-suggestions,
      #e5f6ff
    );
    --viz-card-border-color: var(
      --khartis-additions-border-tile-01-suggestions,
      #82cfff
    );
    --viz-card-border-width: 1px;
    --viz-card-focus-color: var(--khartis-additions-focus-suggestions, #0072c3);
    --kh-card-radio-color: var(
      --khartis-additions-text-primary-suggestions,
      #003a6d
    );
    --kh-card-radio-disabled-color: var(
      --khartis-additions-icon-disabled-suggestions,
      rgba(0, 58, 109, 0.25)
    );
    --kh-card-radio-focus-color: var(--viz-card-focus-color);
    display: flex;
    align-items: stretch;
    min-height: var(--kh-card-thumb);
    border: var(--viz-card-border-width) solid var(--viz-card-border-color);
    background: var(--viz-card-background);
    box-sizing: border-box;
    cursor: pointer;
    outline: none;
    transition:
      background-color 180ms ease,
      border-color 180ms ease,
      box-shadow 180ms ease;
  }

  /* The thicker frame is an inset shadow so it can ease in without the
     content shifting by the border's width. */
  .viz-suggestion-card.selected {
    --viz-card-border-color: var(--viz-card-focus-color);
    box-shadow: inset 0 0 0 3px var(--viz-card-focus-color);
  }

  @media (prefers-reduced-motion: reduce) {
    .viz-suggestion-card {
      transition: none;
    }
  }

  .viz-suggestion-card.disabled {
    cursor: default;
    opacity: 0.5;
  }

  .viz-suggestion-card:hover:not(.disabled) {
    --viz-card-background: var(
      --khartis-additions-layer-hover-01-suggestions,
      #cceeff
    );
  }

  .viz-suggestion-card:focus-visible {
    outline: 2px solid var(--viz-card-focus-color);
    outline-offset: 0;
  }

  .preview-panel {
    width: var(--kh-card-thumb);
    min-width: var(--kh-card-thumb);
    min-height: var(--kh-card-thumb);
    flex: 0 0 var(--kh-card-thumb);
    align-self: stretch;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 1px;
    box-sizing: border-box;
    background: var(--khartis-additions-layer-02-suggestions, #ffffff);
  }

  .content-panel {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    min-width: 0;
    padding: var(--kh-pad-panel);
    background: var(--viz-card-background);
    box-sizing: border-box;
  }

  .header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--kh-gap-inline);
    margin-bottom: var(--kh-gap-label);
  }

  .title {
    margin: 0;
    flex: 1 1 auto;
    min-width: 0;
    color: var(--khartis-additions-text-primary-suggestions, #003a6d);
    font-size: 0.875rem;
    font-weight: 600;
    line-height: 1.125rem;
    letter-spacing: 0.16px;
    overflow-wrap: break-word;
  }

  .primitive-heading {
    margin-top: var(--kh-gap-label);
  }

  .radio-wrapper {
    flex-shrink: 0;
    padding-right: var(--cds-spacing-02);
  }

  .details {
    display: flex;
    flex-direction: column;
    gap: var(--kh-gap-label);
  }

  .detail-row {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .type-label {
    margin: 0;
    color: var(--khartis-additions-text-secondary-suggestions, #00539a);
    font-size: 0.75rem;
    line-height: 1rem;
    letter-spacing: 0.32px;
  }

  .variable-row {
    display: flex;
    align-items: flex-end;
    gap: var(--cds-spacing-02);
    min-width: 0;
  }

  .variable-arrow {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    color: var(--khartis-additions-text-secondary-suggestions, #00539a);
  }

  .variable-row :global(.variable-badge) {
    min-width: 0;
  }
</style>
