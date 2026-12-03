<script lang="ts">
  import { untrack } from 'svelte';
  import Button from '$lib/features/commons/components/carbon/button.svelte';
  import IconButton from '$lib/features/commons/components/carbon/icon-button.svelte';
  import ProjectionCard from '$lib/features/commons/components/projection-card.svelte';
  import { ViewMode } from '$lib/features/commons/constants/ui.constants';
  import { basemapStyleStore } from '$lib/features/commons/stores/basemap-style.store.svelte';
  import {
    globalActions,
    globalState
  } from '$lib/features/commons/stores/global.svelte';
  import type { ProjectionFilterId } from '$lib/features/commons/types/global';
  import { MAP_PROJECTION_TYPE } from '$lib/features/commons/constants';
  import { getStyleConfig } from '$lib/features/map/constants/carte-facile-layer-groups';
  import { shouldUseMapLibreInterleaved } from '$lib/features/map/utils/render-engine.utils';
  import {
    basemapService,
    getCustomBasemapOutlineSync,
    loadCustomBasemapOutline,
    mapProjectionStore,
    osmBasemapStore
  } from '$lib/features/map';
  import { supportsProjectionSuggestions } from '$lib/features/map/utils/projection-availability.utils';
  import { m } from '$lib/paraglide/messages';
  import { Grid, List, MagicWandFilled } from 'carbon-icons-svelte';
  import { getNationalProjectionBadge } from './national-region-label';
  import {
    getProjectionAvailabilityContext,
    getProjectionState,
    projectionActions
  } from './projection.store.svelte';
  import type { ProjectionSuggestion } from './projection-suggest.service';
  import { isProjectionSuggestionOrientationDefault } from './projection-suggestion-selection.utils';
  import { getCatalogueProjectionIdForSuggestion } from './projection-suggestion-catalogue.utils';
  import {
    getProjectionShapeFilterId,
    getSuggestionProjectionDescription,
    getSuggestionProjectionTitle,
    type ProjectionShapeFilterId
  } from './projection-label.utils';
  import { getThumbnailPaths } from './projection-thumbnail';
  import {
    findNativeSuggestion,
    getNativeCrsEpsg
  } from './native-projection.utils';
  import {
    getWorldLandGeometrySync,
    loadWorldLandGeometry
  } from '$lib/features/commons/utils/world-land-geometry';

  const INITIAL_VISIBLE_SUGGESTIONS = 3;
  const SUGGESTION_INCREMENT = 3;

  const description = $derived(m.projection_description());
  const isTiledBasemapEnabled = $derived(
    shouldUseMapLibreInterleaved({
      requiresMapLibre: basemapStyleStore.requiresMapLibre,
      hasOSMBasemap: osmBasemapStore.isActive
    })
  );
  const tiledZone = $derived(
    getStyleConfig(basemapStyleStore.selectedStyle)?.zone ?? 'monde'
  );
  const isGlobeProjectionEnabled = $derived(mapProjectionStore.isGlobe);

  function handleGlobeProjectionToggle(checked: boolean): void {
    if (!checked || tiledZone !== 'monde') {
      mapProjectionStore.setProjection(MAP_PROJECTION_TYPE.MERCATOR);
      return;
    }

    mapProjectionStore.setProjection(MAP_PROJECTION_TYPE.GLOBE, {
      explicit: true
    });
  }

  // The two projections a reference basemap can be drawn in, as thumbnails
  // built like the other suggestions.
  const WEB_MERCATOR_THUMBNAIL: ProjectionSuggestion = {
    id: 'web-mercator',
    name: 'Web Mercator',
    type: 'generic',
    proj4String: null,
    d3Config: { projection: 'geoMercator' },
    bbox: [-180, -80, 180, 84]
  };
  const FRANCE_MERCATOR_THUMBNAIL: ProjectionSuggestion = {
    ...WEB_MERCATOR_THUMBNAIL,
    id: 'web-mercator-france',
    bbox: [-5.5, 41, 10, 51.5]
  };
  const GLOBE_THUMBNAIL: ProjectionSuggestion = {
    id: 'globe',
    name: 'Globe',
    type: 'generic',
    proj4String: null,
    d3Config: { projection: 'geoOrthographic', rotate: [-10, -30, 0] },
    bbox: [-180, -90, 180, 90]
  };

  let worldLandGeometry = $state(getWorldLandGeometrySync());
  let basemapOutline = $state(
    getCustomBasemapOutlineSync(basemapService.currentMetadata)
  );

  $effect(() => {
    const metadata = basemapService.currentMetadata;
    let cancelled = false;
    basemapOutline = getCustomBasemapOutlineSync(metadata);
    void loadCustomBasemapOutline(metadata).then((outline) => {
      if (!cancelled) {
        basemapOutline = outline;
      }
    });
    return () => {
      cancelled = true;
    };
  });

  const regionalThumbnailGeometry = $derived(
    basemapOutline
      ? {
          land: basemapOutline,
          borders: { type: 'FeatureCollection' as const, features: [] }
        }
      : null
  );

  $effect(() => {
    if (worldLandGeometry) {
      return;
    }
    let cancelled = false;
    void loadWorldLandGeometry().then((geometry) => {
      if (!cancelled) {
        worldLandGeometry = geometry;
      }
    });
    return () => {
      cancelled = true;
    };
  });

  const projectionState = $derived(getProjectionState());
  const projectionContext = $derived(getProjectionAvailabilityContext());
  const suggestionCardsEnabled = $derived(
    supportsProjectionSuggestions(projectionContext)
  );
  const suggestions = $derived(projectionState.suggestions);
  $effect(() => {
    if (!suggestionCardsEnabled || suggestions !== undefined) {
      return;
    }

    untrack(() => projectionActions.suggestProjectionForCurrentData());
  });
  const suggestionItems = $derived.by(() => {
    if (!suggestions) {
      return [] satisfies ProjectionSuggestion[];
    }

    return [...suggestions.national, ...suggestions.generic];
  });
  const filterOptions = $derived.by(
    (): ReadonlyArray<{
      id: ProjectionFilterId;
      label: string;
    }> => [
      { id: 'all', label: m.projection_filter_all() },
      { id: 'Rectangulaire', label: m.projection_filter_rectangular() },
      { id: 'Arrondie', label: m.projection_filter_rounded() },
      { id: 'Discontinue', label: m.projection_filter_discontinuous() }
    ]
  );
  const projectionGroups = $derived.by(
    (): ReadonlyArray<{
      id: ProjectionShapeFilterId;
      label: string;
      shape: string;
    }> => [
      {
        id: 'Rectangulaire',
        label: m.projection_group_rectangular(),
        shape: 'rectangular'
      },
      {
        id: 'Arrondie',
        label: m.projection_group_rounded(),
        shape: 'round'
      },
      {
        id: 'Discontinue',
        label: m.projection_group_discontinuous(),
        shape: 'discontinuous'
      }
    ]
  );
  const availableFilterOptions = $derived(
    filterOptions.filter(
      (option) =>
        option.id === 'all' ||
        suggestionItems.some(
          (suggestion) => getSuggestionFilterId(suggestion) === option.id
        )
    )
  );
  const activeFilter = $derived.by(() => {
    const requestedFilter = globalState.projectionFilter ?? 'all';
    return availableFilterOptions.some(
      (option) => option.id === requestedFilter
    )
      ? requestedFilter
      : 'all';
  });
  const filteredListSuggestions = $derived(
    suggestionItems.filter(
      (suggestion) =>
        activeFilter === 'all' ||
        getSuggestionFilterId(suggestion) === activeFilter
    )
  );
  const suggestionResetSignature = $derived(
    `${activeFilter}:${suggestionItems
      .map((suggestion) => suggestion.id)
      .join('|')}`
  );
  let suggestionLimitState = $state({
    signature: '',
    limit: INITIAL_VISIBLE_SUGGESTIONS
  });
  const visibleSuggestionLimit = $derived(
    suggestionLimitState.signature === suggestionResetSignature
      ? suggestionLimitState.limit
      : INITIAL_VISIBLE_SUGGESTIONS
  );
  const visibleListSuggestions = $derived(
    filteredListSuggestions.slice(0, visibleSuggestionLimit)
  );
  const hasMoreListSuggestions = $derived(
    filteredListSuggestions.length > visibleSuggestionLimit
  );
  const hasSuggestionItems = $derived(suggestionItems.length > 0);
  const suggestionEmptyTitle = $derived(
    suggestionCardsEnabled
      ? m.projection_suggestions_empty_title()
      : m.projection_suggestions_unavailable_title()
  );
  const suggestionEmptySubtitle = $derived(
    suggestionCardsEnabled
      ? m.projection_suggestions_empty_subtitle()
      : m.projection_suggestions_unavailable_subtitle()
  );
  const unclassifiedGridSuggestions = $derived(
    suggestionItems.filter((suggestion) => !getSuggestionFilterId(suggestion))
  );
  const gridSuggestionGroups = $derived(
    projectionGroups
      .map((group) => ({
        ...group,
        suggestions: suggestionItems.filter(
          (suggestion) => getSuggestionFilterId(suggestion) === group.id
        )
      }))
      .filter((group) => group.suggestions.length > 0)
  );
  const viewMode = $derived(globalState.projectionViewMode ?? ViewMode.LIST);
  const nativeSuggestion = $derived(
    findNativeSuggestion(
      projectionState.suggestions,
      getNativeCrsEpsg(basemapService.currentBasemap?.metadata)
    )
  );
  function isSuggestionSelected(suggestion: ProjectionSuggestion) {
    if (
      projectionState.overrideActive !== true ||
      projectionState.overrideSource !== 'manual'
    ) {
      return suggestion.id === nativeSuggestion?.id;
    }

    // When a suggestion is actively applied, match ONLY by its id: distinct
    // suggestions can resolve to an identical d3Config (e.g. transverse CEA and
    // transverse Mercator both → geoTransverseMercator), so a config match would
    // light up several cards at once.
    if (projectionState.activeSuggestionId) {
      return projectionState.activeSuggestionId === suggestion.id;
    }

    if (
      !isProjectionSuggestionOrientationDefault(projectionState, suggestion)
    ) {
      return false;
    }

    if (isStoredSuggestionConfigSelected(suggestion)) {
      return true;
    }

    if (projectionState.customCode || projectionState.suggestionD3Config) {
      return false;
    }

    return (
      getCatalogueProjectionIdForSuggestion(suggestion) ===
      projectionState.selected
    );
  }

  function isStoredSuggestionConfigSelected(
    suggestion: ProjectionSuggestion
  ): boolean {
    if (
      projectionState.customCode &&
      suggestion.proj4String &&
      normalizeProjectionCode(projectionState.customCode) ===
        normalizeProjectionCode(suggestion.proj4String)
    ) {
      return true;
    }

    return areD3ConfigsEqual(
      projectionState.suggestionD3Config,
      suggestion.d3Config
    );
  }

  function normalizeProjectionCode(code: string): string {
    return code.trim().replace(/\s+/g, ' ');
  }

  function areD3ConfigsEqual(
    left: ProjectionSuggestion['d3Config'] | undefined,
    right: ProjectionSuggestion['d3Config'] | undefined
  ): boolean {
    if (!left || !right || left.projection !== right.projection) {
      return false;
    }

    return (
      arraysEqual(left.rotate, right.rotate) &&
      arraysEqual(left.center, right.center) &&
      arraysEqual(left.parallels, right.parallels) &&
      left.parallel === right.parallel &&
      left.angle === right.angle &&
      left.snippet === right.snippet
    );
  }

  function arraysEqual(
    left: readonly number[] | undefined,
    right: readonly number[] | undefined
  ): boolean {
    if (!left || !right) {
      return left === right;
    }
    if (left.length !== right.length) {
      return false;
    }
    return left.every((value, index) => value === right[index]);
  }

  function applySuggestion(suggestion: ProjectionSuggestion) {
    projectionActions.applySuggestion(suggestion);
  }

  function setFilter(id: ProjectionFilterId) {
    globalActions.setProjectionFilter(id);
  }

  function showMoreSuggestions() {
    suggestionLimitState = {
      signature: suggestionResetSignature,
      limit: Math.min(
        visibleSuggestionLimit + SUGGESTION_INCREMENT,
        filteredListSuggestions.length
      )
    };
  }

  function getSuggestionFilterId(
    suggestion: ProjectionSuggestion
  ): ProjectionShapeFilterId | undefined {
    return getProjectionShapeFilterId(suggestion.shape);
  }

  function getSuggestionTag(suggestion: ProjectionSuggestion): string {
    if (suggestion.type === 'national') {
      return getNationalProjectionBadge(
        suggestion,
        m.projection_tag_national()
      );
    }

    const filterId = getSuggestionFilterId(suggestion);
    return (
      projectionGroups.find((group) => group.id === filterId)?.label ??
      suggestion.shape ??
      ''
    );
  }
</script>

<div
  class="projection-content"
  class:projection-content--grid={viewMode === ViewMode.GRID}
>
  {#if isTiledBasemapEnabled}
    <div class="projection-header">
      <p class="projection-helper">{description}</p>
    </div>
    <div class="projection-cards">
      <ProjectionCard
        title={m.projection_web_mercator_title()}
        subtitle=""
        previewLabel={m.projection_preview_label()}
        paths={getThumbnailPaths(
          tiledZone === 'monde'
            ? WEB_MERCATOR_THUMBNAIL
            : FRANCE_MERCATOR_THUMBNAIL,
          worldLandGeometry
        )}
        selected={!isGlobeProjectionEnabled}
        variant="blue"
        description={m.projection_web_mercator_description()}
        onclick={() => handleGlobeProjectionToggle(false)}
      />
      {#if tiledZone === 'monde'}
        <ProjectionCard
          title={m.map_projection_globe()}
          subtitle=""
          previewLabel={m.projection_preview_label()}
          paths={getThumbnailPaths(GLOBE_THUMBNAIL, worldLandGeometry)}
          selected={isGlobeProjectionEnabled}
          variant="blue"
          description={m.projection_globe_description()}
          onclick={() => handleGlobeProjectionToggle(true)}
        />
      {/if}
    </div>
  {:else}
    <div class="projection-header">
      <p class="projection-helper">{description}</p>

      <div class="projection-buttons">
        <IconButton
          kind="ghost"
          icon={List}
          size="small"
          class={viewMode === ViewMode.LIST
            ? 'projection-view-button projection-view-button--active'
            : 'projection-view-button'}
          iconDescription={m.view_list()}
          isSelected={viewMode === ViewMode.LIST}
          aria-pressed={viewMode === ViewMode.LIST}
          on:click={() => projectionActions.setViewMode(ViewMode.LIST)}
        />

        <IconButton
          kind="ghost"
          icon={Grid}
          size="small"
          class={viewMode === ViewMode.GRID
            ? 'projection-view-button projection-view-button--active'
            : 'projection-view-button'}
          iconDescription={m.view_grid()}
          isSelected={viewMode === ViewMode.GRID}
          aria-pressed={viewMode === ViewMode.GRID}
          on:click={() => projectionActions.setViewMode(ViewMode.GRID)}
        />
      </div>
    </div>

    {#if viewMode === ViewMode.LIST}
      <div class="projection-tags">
        {#each availableFilterOptions as opt (opt.id)}
          <button
            type="button"
            class="projection-tag"
            class:projection-tag--selected={activeFilter === opt.id}
            onclick={() => setFilter(opt.id)}
          >
            {opt.label}
          </button>
        {/each}
      </div>

      {#if filteredListSuggestions.length > 0}
        <div class="projection-cards">
          {#each visibleListSuggestions as suggestion (suggestion.id)}
            <ProjectionCard
              title={getSuggestionProjectionTitle(suggestion)}
              subtitle=""
              tag={getSuggestionTag(suggestion)}
              previewLabel={m.projection_preview_label()}
              paths={getThumbnailPaths(
                suggestion,
                worldLandGeometry,
                regionalThumbnailGeometry
              )}
              selected={isSuggestionSelected(suggestion)}
              variant="blue"
              equalArea={suggestion.equalArea}
              description={getSuggestionProjectionDescription(suggestion)}
              onclick={() => applySuggestion(suggestion)}
            />
          {/each}
        </div>
      {:else}
        <div class="projection-empty-state">
          <p class="projection-empty-title">{suggestionEmptyTitle}</p>
          <p class="projection-empty-subtitle">{suggestionEmptySubtitle}</p>
        </div>
      {/if}

      {#if hasMoreListSuggestions}
        <Button
          kind="tertiary"
          size="small"
          icon={MagicWandFilled}
          class="show-more-btn"
          disabled={!suggestionCardsEnabled}
          on:click={showMoreSuggestions}
        >
          {m.show_other_suggestions()}
        </Button>
      {/if}
    {:else if hasSuggestionItems}
      {#if unclassifiedGridSuggestions.length > 0}
        <div class="projection-grid-featured">
          {#each unclassifiedGridSuggestions as suggestion (suggestion.id)}
            <ProjectionCard
              title={getSuggestionProjectionTitle(suggestion)}
              subtitle=""
              tag={getSuggestionTag(suggestion)}
              previewLabel={m.projection_preview_label()}
              paths={getThumbnailPaths(
                suggestion,
                worldLandGeometry,
                regionalThumbnailGeometry
              )}
              selected={isSuggestionSelected(suggestion)}
              variant="blue"
              equalArea={suggestion.equalArea}
              description={getSuggestionProjectionDescription(suggestion)}
              layout="vertical"
              fullWidth
              onclick={() => applySuggestion(suggestion)}
            />
          {/each}
        </div>
      {/if}

      <div class="projection-grid">
        {#each gridSuggestionGroups as group (group.id)}
          <section class="projection-grid-column" aria-label={group.label}>
            <h3>{group.label}</h3>
            <div class="projection-grid-cards">
              {#each group.suggestions as suggestion (suggestion.id)}
                <ProjectionCard
                  title={getSuggestionProjectionTitle(suggestion)}
                  subtitle=""
                  tag={getSuggestionTag(suggestion)}
                  previewLabel={m.projection_preview_label()}
                  paths={getThumbnailPaths(
                    suggestion,
                    worldLandGeometry,
                    regionalThumbnailGeometry
                  )}
                  selected={isSuggestionSelected(suggestion)}
                  variant="blue"
                  equalArea={suggestion.equalArea}
                  description={getSuggestionProjectionDescription(suggestion)}
                  layout="vertical"
                  fullWidth
                  showTag={false}
                  onclick={() => applySuggestion(suggestion)}
                />
              {/each}
            </div>
          </section>
        {/each}
      </div>
    {:else}
      <div class="projection-empty-state">
        <p class="projection-empty-title">{suggestionEmptyTitle}</p>
        <p class="projection-empty-subtitle">{suggestionEmptySubtitle}</p>
      </div>
    {/if}
  {/if}
</div>

<style lang="scss">
  .projection-content {
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-04);
    width: 100%;
    min-width: 0;
  }

  .projection-content--grid {
    gap: var(--cds-spacing-05);
  }

  .projection-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--cds-spacing-03);
  }

  .projection-helper {
    flex: 1 1 auto;
    min-width: 0;
    margin: 0;
    color: var(--khartis-additions-text-helper-suggestions, #0072c3);
    font-size: 0.75rem;
    line-height: 1rem;
    letter-spacing: 0.32px;
  }

  .projection-buttons {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    gap: 2px;
  }

  .projection-buttons :global(.projection-view-button.bx--btn) {
    width: 32px;
    min-width: 32px;
    height: var(--kh-size-sm);
    min-height: var(--kh-size-sm);
    padding: 8px;
    color: var(--cds-icon-primary, #161616);
  }

  .projection-buttons
    :global(.projection-view-button.projection-view-button--active.bx--btn) {
    background: var(--cds-background-active, rgba(141, 141, 141, 0.5));
  }

  .projection-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }

  .projection-tag {
    display: inline-flex;
    align-items: center;
    padding: 1px 8px;
    border-radius: 9px;
    font-size: 0.75rem;
    line-height: 1rem;
    letter-spacing: 0.32px;
    cursor: pointer;
    border: 1px solid
      var(--khartis-additions-border-inverse-suggestions, #82cfff);
    background-color: var(--khartis-additions-layer-01-suggestions, #e5f6ff);
    color: var(--khartis-additions-text-primary-suggestions, #003a6d);
  }

  .projection-tag:hover:not(.projection-tag--selected) {
    background-color: var(
      --khartis-additions-layer-hover-01-suggestions,
      #cceeff
    );
  }

  .projection-tag--selected {
    border-color: transparent;
    background-color: var(--khartis-additions-focus-suggestions, #0072c3);
    color: var(--khartis-additions-text-inverse-suggestions, #ffffff);
  }

  .projection-cards {
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-03);
    width: 100%;
    align-items: stretch;
  }

  .projection-content :global(.show-more-btn) {
    width: 100%;
    max-width: 100%;
    min-height: var(--kh-size-md);
    margin-top: 0;
  }

  .projection-empty-state {
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-02);
    padding: var(--cds-spacing-05);
    border: 1px solid
      var(--khartis-additions-border-tile-01-suggestions, #82cfff);
    background: var(--khartis-additions-layer-01-suggestions, #e5f6ff);
    color: var(--khartis-additions-text-primary-suggestions, #003a6d);
  }

  .projection-empty-title,
  .projection-empty-subtitle {
    margin: 0;
  }

  .projection-empty-title {
    font-size: 0.875rem;
    font-weight: 600;
    line-height: 1.125rem;
  }

  .projection-empty-subtitle {
    font-size: 0.75rem;
    line-height: 1rem;
  }

  /* The featured row and the category columns share their tracks, so that
     every card has the same width whatever the number per group. */
  .projection-grid-featured,
  .projection-grid {
    display: grid;
    grid-template-columns: repeat(
      auto-fill,
      minmax(min(var(--kh-card-w), 100%), 1fr)
    );
    column-gap: var(--cds-spacing-05);
    row-gap: var(--cds-spacing-05);
    width: 100%;
    align-items: start;
  }

  .projection-grid-featured {
    row-gap: var(--cds-spacing-03);
  }

  .projection-grid-cards {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cds-spacing-03);
  }

  .projection-grid-featured {
    align-items: stretch;
  }

  .projection-grid-column {
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-03);
    min-width: 0;
  }

  .projection-grid-column h3 {
    margin: 0;
    color: var(--khartis-additions-text-primary-suggestions, #003a6d);
    font-size: 0.75rem;
    font-weight: 600;
    line-height: 1rem;
  }

  .projection-grid-cards {
    display: grid;
  }

  .projection-grid-featured :global(.projection-card),
  .projection-grid-cards :global(.projection-card) {
    width: 100%;
    min-height: 176px;
  }
</style>
