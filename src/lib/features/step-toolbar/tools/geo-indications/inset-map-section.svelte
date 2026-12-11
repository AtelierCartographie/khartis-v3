<script lang="ts">
  import ColorPicker from '$lib/features/commons/components/color-picker.svelte';
  import BackgroundSettings from '$lib/features/commons/components/background-settings.svelte';
  import ExpandableSection from '$lib/features/commons/components/expandable-section.svelte';
  import SliderWithInput from '$lib/features/commons/components/slider-with-input.svelte';
  import { mapInstanceStore } from '$lib/features/commons/stores/map-instance.store.svelte';
  import { projectionStore } from '$lib/features/map';
  import { hslToHex } from '$lib/features/commons/utils/color-utils';
  import * as m from '$lib/paraglide/messages';
  import {
    type CarbonValueEvent,
    readCarbonStringValue
  } from '$lib/features/commons/utils/carbon-events.utils';
  import { sanitizeTextInput } from '$lib/features/commons/utils/sanitize.utils';
  import { Column, Grid, Row, TextArea } from 'carbon-components-svelte';
  import {
    geoIndicationsActions,
    geoIndicationsState
  } from './geo-indications.store.svelte';
  import {
    type ColorPickerValidateEvent,
    INSET_MAP_SIZE_LIMITS,
    INSET_MAP_WINDOW_LABEL_MAX_LENGTH,
    isInsetMapAvailableForViewport
  } from './geo-indications.utils';

  interface Props {
    open: boolean;
    onToggle: (expanded: boolean) => void;
  }

  const { open, onToggle }: Props = $props();

  const store = geoIndicationsActions;
  const geoState = $derived(geoIndicationsState);

  const insetMapWindowHex = $derived(
    hslToHex(
      geoState.insetMap.windowColor.hue,
      geoState.insetMap.windowColor.saturation,
      geoState.insetMap.windowColor.lightness
    )
  );
  const insetMapContinentHex = $derived(
    hslToHex(
      geoState.insetMap.continentColor.hue,
      geoState.insetMap.continentColor.saturation,
      geoState.insetMap.continentColor.lightness
    )
  );
  const insetMapSeaHex = $derived(
    hslToHex(
      geoState.insetMap.seaColor.hue,
      geoState.insetMap.seaColor.saturation,
      geoState.insetMap.seaColor.lightness
    )
  );
  const insetMapSphereHex = $derived(
    hslToHex(
      geoState.insetMap.sphereColor.hue,
      geoState.insetMap.sphereColor.saturation,
      geoState.insetMap.sphereColor.lightness
    )
  );
  const insetMapAvailable = $derived.by(() => {
    void mapInstanceStore.zoomLevel;
    void mapInstanceStore.deckViewState;
    void projectionStore.isProjectedCoordinates;
    void projectionStore.renderProjection;

    return isInsetMapAvailableForViewport(mapInstanceStore.getMapBounds(), {
      isProjectedCoordinates: projectionStore.isProjectedCoordinates,
      projection: projectionStore.renderProjection
    });
  });
</script>

<ExpandableSection
  title={m.geo_inset_map()}
  open={open}
  onToggle={onToggle}
  scrollIntoViewOnOpen
  showToggle={true}
  toggleChecked={geoState.insetMap.enabled && insetMapAvailable}
  toggleDisabled={!insetMapAvailable}
  disabled={!insetMapAvailable}
  disabledReason={!insetMapAvailable
    ? m.geo_inset_map_unavailable_scale()
    : undefined}
  description={!insetMapAvailable
    ? m.geo_inset_map_unavailable_scale()
    : undefined}
  onToggleChange={() => {
    if (insetMapAvailable) {
      store.toggleInsetMap();
    }
  }}
>
  <div class="section-content">
    <Grid noGutter>
      <Row>
        <Column>
          <SliderWithInput
            label={m.geo_inset_map_size()}
            min={INSET_MAP_SIZE_LIMITS[geoState.insetMap.type].min}
            max={INSET_MAP_SIZE_LIMITS[geoState.insetMap.type].max}
            step={1}
            value={geoState.insetMap.size}
            onchange={store.setInsetMapSize}
          />
        </Column>
      </Row>

      <Row>
        <Column>
          <TextArea
            rows={Math.max(1, geoState.insetMap.windowLabel.split('\n').length)}
            labelText={m.geo_inset_map_window_label()}
            placeholder={m.geo_inset_map_window_label_placeholder()}
            maxlength={INSET_MAP_WINDOW_LABEL_MAX_LENGTH}
            value={geoState.insetMap.windowLabel}
            on:input={(event: CarbonValueEvent) =>
              store.setInsetMapWindowLabel(
                sanitizeTextInput(readCarbonStringValue(event), {
                  trim: false
                })
              )}
          />
        </Column>
      </Row>

      <Row>
        <Column>
          <ColorPicker
            triggerLabel={m.geo_inset_map_window_color()}
            hex={insetMapWindowHex}
            hue={geoState.insetMap.windowColor.hue}
            saturation={geoState.insetMap.windowColor.saturation}
            lightness={geoState.insetMap.windowColor.lightness}
            onValidate={({
              hue,
              saturation,
              lightness
            }: ColorPickerValidateEvent) => {
              store.setInsetMapWindowColor({ hue, saturation, lightness });
            }}
          />
        </Column>
      </Row>

      <Row>
        <Column>
          <div class="colors-row">
            <div class="color-col">
              <ColorPicker
                triggerLabel={m.geo_inset_map_continent_color()}
                hex={insetMapContinentHex}
                hue={geoState.insetMap.continentColor.hue}
                saturation={geoState.insetMap.continentColor.saturation}
                lightness={geoState.insetMap.continentColor.lightness}
                onValidate={({
                  hue,
                  saturation,
                  lightness
                }: ColorPickerValidateEvent) => {
                  store.setInsetMapContinentColor({
                    hue,
                    saturation,
                    lightness
                  });
                }}
              />
            </div>
            <div class="color-col">
              <ColorPicker
                triggerLabel={m.geo_inset_map_sea_color()}
                hex={insetMapSeaHex}
                hue={geoState.insetMap.seaColor.hue}
                saturation={geoState.insetMap.seaColor.saturation}
                lightness={geoState.insetMap.seaColor.lightness}
                onValidate={({
                  hue,
                  saturation,
                  lightness
                }: ColorPickerValidateEvent) => {
                  store.setInsetMapSeaColor({ hue, saturation, lightness });
                }}
              />
            </div>
          </div>
        </Column>
      </Row>

      <Row>
        <Column>
          <ColorPicker
            triggerLabel={m.geo_inset_map_sphere_color()}
            hex={insetMapSphereHex}
            hue={geoState.insetMap.sphereColor.hue}
            saturation={geoState.insetMap.sphereColor.saturation}
            lightness={geoState.insetMap.sphereColor.lightness}
            onValidate={({
              hue,
              saturation,
              lightness
            }: ColorPickerValidateEvent) => {
              store.setInsetMapSphereColor({ hue, saturation, lightness });
            }}
          />
        </Column>
      </Row>

      <Row>
        <Column>
          <div class="section-divider"></div>
          <BackgroundSettings
            enabled={geoState.insetMap.background.enabled}
            color={geoState.insetMap.background.color}
            opacity={geoState.insetMap.background.opacity}
            shadow={geoState.insetMap.background.shadow}
            onEnabledChange={(enabled) =>
              store.setInsetMapBackground({ enabled })}
            onColorChange={(color) => store.setInsetMapBackground({ color })}
            onOpacityChange={(opacity) =>
              store.setInsetMapBackground({ opacity })}
            onShadowChange={(shadow) => store.setInsetMapBackground({ shadow })}
          />
        </Column>
      </Row>
    </Grid>
  </div>
</ExpandableSection>

<style>
  .section-content :global(.bx--row + .bx--row) {
    margin-top: var(--cds-spacing-05);
  }

  .section-divider {
    height: 1px;
    margin-bottom: var(--cds-spacing-05);
    background: var(--cds-border-subtle-01, #c6c6c6);
  }

  .colors-row {
    display: flex;
    gap: var(--cds-spacing-05);
    width: 100%;
  }

  .color-col {
    flex: 1;
    min-width: 0;
  }
</style>
