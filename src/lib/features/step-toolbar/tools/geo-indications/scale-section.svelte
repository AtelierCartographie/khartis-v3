<script lang="ts">
  import FontFamilySelect from '$lib/features/step-toolbar/font-family-select.svelte';
  import SwitchedContent from '$lib/features/commons/components/switched-content.svelte';
  import {
    DistanceUnit,
    ScaleForm
  } from '$lib/features/commons/constants/ui.constants';
  import ColorPicker from '$lib/features/commons/components/color-picker.svelte';
  import ExpandableSection from '$lib/features/commons/components/expandable-section.svelte';
  import CompactNumberInput from '$lib/features/commons/components/compact-number-input.svelte';
  import SliderWithInput from '$lib/features/commons/components/slider-with-input.svelte';
  import ToggleTabs from '$lib/features/commons/components/toggle-tabs.svelte';
  import { basemapStyleStore } from '$lib/features/commons/stores/basemap-style.store.svelte';
  import { mapInstanceStore } from '$lib/features/commons/stores/map-instance.store.svelte';
  import { osmBasemapStore } from '$lib/features/map';
  import { hslToHex } from '$lib/features/commons/utils/color-utils';
  import * as m from '$lib/paraglide/messages';
  import {
    Column,
    Grid,
    InlineNotification,
    Row,
    Select,
    SelectItem
  } from 'carbon-components-svelte';
  import SimpleRadioGroup from '$lib/features/commons/components/simple-radio-group.svelte';
  import {
    CARTOGRAPHIC_FONT_FAMILY,
    clampFontSize,
    DEFAULT_FONT_SIZE,
    normalizeFontFamily,
    resolveFontSizeOptions
  } from '$lib/features/step-toolbar/fonts.constants';
  import {
    geoIndicationsActions,
    geoIndicationsState
  } from './geo-indications.store.svelte';
  import {
    type ColorPickerValidateEvent,
    formatScaleDistance,
    getScaleDistanceLimit,
    getScaleDistanceStep,
    SCALE_LINE_WIDTH_LIMITS
  } from './geo-indications.utils';
  import { getCurrentScaleDistanceContext } from './scale-distance-context.svelte';

  const scaleUnitsOptions = $derived.by(() => [
    { value: DistanceUnit.KILOMETERS, labelText: m.geo_kilometers() },
    { value: DistanceUnit.MILES, labelText: m.geo_miles() }
  ]);

  interface Props {
    open: boolean;
    onToggle: (expanded: boolean) => void;
  }

  const { open, onToggle }: Props = $props();

  const store = geoIndicationsActions;
  const geoState = $derived(geoIndicationsState);
  let localScaleFontFamily = $state<string>(CARTOGRAPHIC_FONT_FAMILY);
  let localScaleFontSize = $state<number>(DEFAULT_FONT_SIZE);
  const scaleFontSizeOptions = $derived(
    resolveFontSizeOptions(localScaleFontSize)
  );
  let mapViewRevision = $state(0);

  $effect(() => {
    localScaleFontFamily =
      normalizeFontFamily(geoState.scale.fontFamily) ??
      CARTOGRAPHIC_FONT_FAMILY;
    localScaleFontSize = clampFontSize(
      geoState.scale.fontSize,
      DEFAULT_FONT_SIZE
    );
  });

  $effect(() => {
    const map = mapInstanceStore.map;
    if (!map) {
      return;
    }

    const refresh = () => {
      mapViewRevision += 1;
    };

    map.on('move', refresh);
    map.on('zoom', refresh);
    map.on('resize', refresh);

    return () => {
      map.off('move', refresh);
      map.off('zoom', refresh);
      map.off('resize', refresh);
    };
  });

  const formOptions = $derived.by(() => [
    { value: ScaleForm.LINE, text: m.geo_scale_form_line() },
    { value: ScaleForm.BOX, text: m.geo_scale_form_box() }
  ]);

  const scaleHex = $derived(
    hslToHex(
      geoState.scale.color.hue,
      geoState.scale.color.saturation,
      geoState.scale.color.lightness
    )
  );
  const scaleDistanceLimit = $derived.by(() => {
    const _revision = mapViewRevision;
    const _zoomLevel = mapInstanceStore.zoomLevel;
    void _revision;
    void _zoomLevel;

    return getScaleDistanceLimit(
      geoState.scale.units,
      getCurrentScaleDistanceContext()
    );
  });
  const isScaleDisabled = $derived(
    basemapStyleStore.requiresMapLibre || osmBasemapStore.isActive
  );
  const scaleDistanceStep = $derived(
    getScaleDistanceStep(
      geoState.scale.distance > 0 ? geoState.scale.distance : scaleDistanceLimit
    )
  );
  const scaleDistanceHelperText = $derived.by(() => {
    const unitLabel =
      geoState.scale.units === DistanceUnit.KILOMETERS
        ? m.scale_unit_km()
        : m.scale_unit_mi();

    return m.geo_scale_max_distance_current_view({
      distance: formatScaleDistance(scaleDistanceLimit),
      unit: unitLabel
    });
  });

  let scaleDistanceValue = $derived(geoState.scale.distance);

  // The store rounds and clamps the distance, which can leave it unchanged:
  // read it back so the field never shows a value the scale does not use.
  function handleScaleDistanceChange(distance: number): void {
    store.setScaleDistance(distance);
    scaleDistanceValue = geoState.scale.distance;
  }

  function handleScaleFormChange(form: ScaleForm | undefined): void {
    if (form && form !== geoState.scale.form) {
      store.setScaleForm(form);
    }
  }
</script>

<ExpandableSection
  title={m.geo_scale()}
  scrollIntoViewOnOpen
  open={open}
  onToggle={onToggle}
  showToggle={true}
  toggleChecked={geoState.scale.enabled || isScaleDisabled}
  toggleDisabled={isScaleDisabled}
  onToggleChange={() => {
    if (!isScaleDisabled) {
      store.toggleScale();
    }
  }}
>
  {#if isScaleDisabled}
    <div class="section-content">
      <InlineNotification
        kind="info"
        lowContrast
        hideCloseButton
        subtitle={m.geo_scale_unavailable_tiled_basemap()}
      />
    </div>
  {:else}
    <div class="section-content">
      <p class="scale-center-note">{m.geo_scale_valid_at_map_center()}</p>

      <Grid noGutter>
        <Row>
          <Column>
            <div
              class="scale-form-field"
              role="group"
              aria-labelledby="scale-form-label"
            >
              <span id="scale-form-label" class="bx--label">
                {m.geo_style()}
              </span>
              <ToggleTabs
                size="sm"
                items={formOptions.map((option) => ({ label: option.text }))}
                activeIndex={formOptions.findIndex(
                  (option) => option.value === geoState.scale.form
                )}
                onchange={(index) =>
                  handleScaleFormChange(formOptions[index].value)}
                hideInactiveLabel={false}
              />
            </div>
          </Column>
        </Row>

        <Row>
          <Column>
            <label class="bx--label" for="distance-input">
              {m.geo_distance()}
            </label>
            <CompactNumberInput
              id="distance-input"
              bind:value={scaleDistanceValue}
              min={0}
              max={scaleDistanceLimit}
              step={scaleDistanceStep}
              width="100%"
              ariaDescribedby="distance-input-helper"
              onchange={handleScaleDistanceChange}
            />
            <div id="distance-input-helper" class="bx--form__helper-text">
              {scaleDistanceHelperText}
            </div>
          </Column>
        </Row>

        <Row>
          <Column>
            <SimpleRadioGroup
              name="scale-units"
              legendText={m.geo_units()}
              items={scaleUnitsOptions}
              selected={geoState.scale.units}
              onchange={(value) => store.setScaleUnits(value)}
            />
          </Column>
        </Row>

        <SwitchedContent value={geoState.scale.form}>
          {#if geoState.scale.form === ScaleForm.LINE}
            <Row>
              <Column>
                <SliderWithInput
                  label={m.thickness()}
                  min={SCALE_LINE_WIDTH_LIMITS.min}
                  max={SCALE_LINE_WIDTH_LIMITS.max}
                  step={SCALE_LINE_WIDTH_LIMITS.step}
                  value={geoState.scale.lineWidth}
                  onchange={store.setScaleLineWidth}
                />
              </Column>
            </Row>
          {/if}
        </SwitchedContent>

        <Row>
          <Column>
            <div class="text-style-row">
              <div class="text-style-font">
                <FontFamilySelect
                  id="scale-font-select"
                  labelText={m.legend_font()}
                  value={localScaleFontFamily}
                  fallback={CARTOGRAPHIC_FONT_FAMILY}
                  onchange={(nextFontFamily) => {
                    localScaleFontFamily = nextFontFamily;
                    store.setScaleFontFamily(nextFontFamily);
                  }}
                />
              </div>
              <div class="text-style-size">
                <Select
                  id="scale-font-size"
                  labelText={m.legend_font_size()}
                  selected={String(localScaleFontSize)}
                  on:change={(event) => {
                    const nextFontSize = Number(
                      (event.currentTarget as HTMLSelectElement).value
                    );
                    if (!Number.isFinite(nextFontSize)) {
                      return;
                    }

                    localScaleFontSize = nextFontSize;
                    store.setScaleFontSize(nextFontSize);
                  }}
                  size="sm"
                >
                  {#each scaleFontSizeOptions as sizeOption (sizeOption)}
                    <SelectItem value={sizeOption} text={sizeOption} />
                  {/each}
                </Select>
              </div>
            </div>
          </Column>
        </Row>

        <Row>
          <Column>
            <ColorPicker
              triggerLabel={m.color()}
              hex={scaleHex}
              hue={geoState.scale.color.hue}
              saturation={geoState.scale.color.saturation}
              lightness={geoState.scale.color.lightness}
              onValidate={({
                hue,
                saturation,
                lightness
              }: ColorPickerValidateEvent) => {
                store.setScaleColor({ hue, saturation, lightness });
              }}
            />
          </Column>
        </Row>
        <Row>
          <Column>
            <SliderWithInput
              label={m.legend_opacity()}
              value={geoState.scale.opacity}
              min={0}
              max={100}
              step={1}
              inputWidth="72px"
              onchange={store.setScaleOpacity}
            />
          </Column>
        </Row>
      </Grid>
    </div>
  {/if}
</ExpandableSection>

<style>
  /* A gap rather than sibling margins: the line thickness row sits in a
     display: contents wrapper, which breaks .bx--row + .bx--row. */
  .section-content :global(.bx--grid) {
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-05);
  }

  .scale-center-note {
    margin: 0 0 var(--cds-spacing-05);
    color: var(--cds-text-secondary);
    font-size: var(--cds-body-compact-01-font-size, 0.875rem);
    line-height: var(--cds-body-compact-01-line-height, 1.28572);
  }

  .text-style-row {
    display: flex;
    align-items: flex-end;
    gap: var(--cds-spacing-02);
    width: 100%;
  }

  .text-style-font {
    flex: 1;
    min-width: 0;
  }

  .text-style-size {
    width: var(--kh-text-size-control-width, 80px);
    flex-shrink: 0;
  }
</style>
