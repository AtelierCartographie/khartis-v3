<script lang="ts">
  import Button from '$lib/features/commons/components/carbon/button.svelte';
  import { InfoPopover } from '$lib/features/commons/components/viz-controls';
  import { m } from '$lib/paraglide/messages';
  import {
    CheckmarkOutline,
    Reset,
    SettingsAdjust,
    WarningAlt
  } from 'carbon-icons-svelte';
  import { basemapService } from '$lib/features/map';
  import {
    isDrawnInOriginalProjection,
    resolveCurrentProjectionDisplay,
    resolveImportedBasemapOriginalProjection
  } from './projection-label.utils';
  import {
    isSuggestionAutoApplied,
    projectionActions
  } from './projection.store.svelte';
  import {
    describeMapGeoreferenceAvailability,
    getCurrentProjectionContext,
    getMapGeoreferenceAvailability
  } from './projection-georeference.utils';
  import {
    getCrsCatalogVersion,
    resolveCoordinateSystem
  } from './crs-catalog.store.svelte';

  interface Props {
    onopensettings: () => void;
  }

  let { onopensettings }: Props = $props();

  const context = $derived.by(() => {
    // Names read from the PROJ database land asynchronously.
    void getCrsCatalogVersion();
    return getCurrentProjectionContext();
  });

  $effect(() => {
    const nativeEpsg = context.basemapProjection?.nativeEpsg;
    if (nativeEpsg) {
      void resolveCoordinateSystem(`EPSG:${nativeEpsg}`);
    }
  });
  const gisAvailability = $derived.by(() => {
    void context;
    return getMapGeoreferenceAvailability();
  });
  const display = $derived(
    context.tiled
      ? {
          name: context.tiled.globe
            ? m.map_projection_globe()
            : m.projection_current_web_mercator(),
          description: m.projection_tiled_helper()
        }
      : resolveCurrentProjectionDisplay(
          context.state,
          context.basemapProjection,
          context.projectionPresets
        )
  );

  // An imported basemap drawn in another projection than its file's.
  const original = $derived.by(() => {
    if (context.tiled) return undefined;
    const projection = resolveImportedBasemapOriginalProjection(
      basemapService.currentMetadata
    );
    return projection && !isDrawnInOriginalProjection(context.state, projection)
      ? projection
      : undefined;
  });
  const originalInfo = $derived(
    original
      ? [
          isSuggestionAutoApplied()
            ? m.projection_original_auto_applied()
            : m.projection_original_native(),
          original.description
        ]
          .filter(Boolean)
          .join(' ')
      : ''
  );
</script>

<div class="projection-current">
  <span class="projection-current-label">{m.projection_current_label()}</span>
  <div class="projection-current-row">
    <span class="projection-current-name" title={display.name}>
      {display.name}
    </span>
    {#if display.description}
      <InfoPopover text={display.description} />
    {/if}
    <InfoPopover
      text={describeMapGeoreferenceAvailability(gisAvailability)}
      icon={gisAvailability.available ? CheckmarkOutline : WarningAlt}
      label={describeMapGeoreferenceAvailability(gisAvailability)}
      buttonClass={gisAvailability.available
        ? 'projection-gis-status is-available'
        : 'projection-gis-status'}
    />

    <div class="projection-current-actions">
      <Button
        kind="tertiary"
        size="small"
        icon={SettingsAdjust}
        iconDescription={m.projection_current_settings()}
        tooltipPosition="bottom"
        tooltipAlignment="end"
        on:click={onopensettings}
      />
    </div>
  </div>
  {#if original}
    <span class="projection-current-label projection-original-label">
      {m.projection_original_label()}
    </span>
    <div class="projection-current-row projection-original-row">
      <span class="projection-original-name" title={original.name}>
        {original.name}
      </span>
      <InfoPopover text={originalInfo} />
      <div class="projection-current-actions">
        <Button
          kind="tertiary"
          size="small"
          icon={Reset}
          iconDescription={m.projection_original_restore()}
          tooltipPosition="bottom"
          tooltipAlignment="end"
          on:click={() =>
            projectionActions.restoreImportedBasemapProjection(
              original?.catalogueProjectionId
            )}
        />
      </div>
    </div>
  {/if}
</div>

<style lang="scss">
  .projection-current {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin-inline: calc(-1 * var(--kh-pad-panel));
    padding: var(--kh-gap-param) var(--kh-pad-panel);
    background: var(--khartis-control-surface-background, #f4f4f4);
  }

  .projection-current-row {
    display: flex;
    align-items: center;
    gap: var(--cds-spacing-02);
    min-width: 0;
  }

  .projection-current-label {
    color: var(--cds-text-secondary, #525252);
    font-size: var(--cds-label-01-font-size, 0.75rem);
    line-height: var(--cds-label-01-line-height, 1rem);
    letter-spacing: var(--cds-label-01-letter-spacing, 0.32px);
  }

  .projection-current-row :global(.projection-gis-status) {
    color: var(--cds-text-secondary, #525252);
  }

  .projection-current-row :global(.projection-gis-status.is-available) {
    color: var(--cds-support-success, #24a148);
  }

  .projection-current-actions {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    margin-left: auto;
  }

  .projection-original-label {
    margin-top: var(--cds-spacing-03);
  }

  .projection-original-name {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    color: var(--cds-text-primary, #161616);
    font-size: 0.875rem;
    line-height: 1.125rem;
    letter-spacing: 0.16px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .projection-current-name {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    color: var(--cds-text-primary, #161616);
    font-size: 0.875rem;
    font-weight: 600;
    line-height: 1.125rem;
    letter-spacing: 0.16px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
