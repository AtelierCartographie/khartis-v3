import { MAP_PROJECTION_TYPE } from '$lib/features/commons/constants';
import { basemapStyleStore } from '$lib/features/commons/stores/basemap-style.store.svelte';
import { mapInstanceStore } from '$lib/features/commons/stores/map-instance.store.svelte';
import {
  BasemapStyle,
  DEFAULT_TILED_BASEMAP_STYLE
} from '$lib/features/map/constants/basemap-styles';
import {
  getStyleConfig,
  getStylesForZone,
  type StyleVariantId,
  type ZoneId
} from '$lib/features/map/constants/carte-facile-layer-groups';
import {
  basemapService,
  getPreferredBasemapFile
} from '$lib/features/map/services/basemap.service.svelte';
import { mapProjectionStore } from '$lib/features/map/stores/map-projection.store.svelte';
import { osmBasemapStore } from '$lib/features/map/stores/osm-basemap.store.svelte';
import { resolveActiveBasemapMetadata } from '$lib/features/map/utils/basemap-metadata-resolution.utils';
import { shouldUseMapLibreInterleaved } from '$lib/features/map/utils/render-engine.utils';

/** The catalogue basemap the Habillage step customizes, when the project shows one. */
export function readReferenceBasemapMetadata() {
  const referenceBasemapId = basemapStyleStore.referenceBasemapId;
  if (!referenceBasemapId) {
    return null;
  }

  return resolveActiveBasemapMetadata({
    referenceBasemapId,
    resolvedBasemapId: getPreferredBasemapFile(
      basemapService.availableBasemaps,
      referenceBasemapId
    ),
    availableBasemaps: basemapService.availableBasemaps,
    currentMetadata: basemapService.currentMetadata
  });
}

/** A tiled style or an OpenStreetMap basemap is on, so MapLibre draws the map. */
export function hasTiledBasemap(): boolean {
  return shouldUseMapLibreInterleaved({
    requiresMapLibre: basemapStyleStore.requiresMapLibre,
    hasOSMBasemap: osmBasemapStore.isActive
  });
}

export function isTiledBasemapToggleOn(): boolean {
  return (
    osmBasemapStore.isActive ||
    basemapStyleStore.selectedStyle !== BasemapStyle.BLANK_WHITE
  );
}

/**
 * The Habillage step offers the reference basemap toggle once a tiled basemap
 * is on, or to a project without a catalogue basemap: a catalogue basemap
 * keeps its own vector layers.
 */
export function isTiledBasemapOffered(): boolean {
  return hasTiledBasemap() || !readReferenceBasemapMetadata();
}

export function resolveNextTiledStyleSelection(
  currentStyle: BasemapStyle,
  requestedStyle: BasemapStyle,
  hasActiveOSMBasemap: boolean
): BasemapStyle {
  if (requestedStyle === currentStyle && !hasActiveOSMBasemap) {
    return BasemapStyle.BLANK_WHITE;
  }

  return requestedStyle;
}

export function resolveTiledStyleContext(
  currentStyle: BasemapStyle,
  preferredStyle: BasemapStyle
): BasemapStyle {
  return currentStyle === BasemapStyle.BLANK_WHITE
    ? preferredStyle
    : currentStyle;
}

export function resolveTiledStyleFromToggle(
  checked: boolean,
  currentStyle: BasemapStyle,
  preferredStyle: BasemapStyle = DEFAULT_TILED_BASEMAP_STYLE
): BasemapStyle {
  if (!checked) {
    return BasemapStyle.BLANK_WHITE;
  }

  return currentStyle === BasemapStyle.BLANK_WHITE
    ? preferredStyle
    : currentStyle;
}

export function setFlatProjection(): void {
  if (mapProjectionStore.isGlobe) {
    mapProjectionStore.setProjection(MAP_PROJECTION_TYPE.MERCATOR);
  }
}

/** The tiled basemap toggle of the Habillage step. */
export function toggleTiledBasemap(checked: boolean): void {
  const isFirstActivation =
    checked && basemapStyleStore.selectedStyle === BasemapStyle.BLANK_WHITE;
  const preferredStyle = isFirstActivation
    ? BasemapStyle.MONDE_COULEURS
    : (basemapStyleStore.lastSelectedTiledStyle ?? BasemapStyle.MONDE_COULEURS);
  const nextStyle = resolveTiledStyleFromToggle(
    checked,
    basemapStyleStore.selectedStyle,
    preferredStyle
  );

  if (checked) {
    setFlatProjection();
  } else {
    mapInstanceStore.clearPersistedViewState();
  }

  if (checked && osmBasemapStore.isDisabledByUser) {
    osmBasemapStore.clear();
  } else if (osmBasemapStore.isActive) {
    if (checked) {
      osmBasemapStore.clear();
    } else {
      osmBasemapStore.disable();
    }
  }

  if (nextStyle !== basemapStyleStore.selectedStyle) {
    basemapStyleStore.setStyle(nextStyle);
  }
}

/** A zone tab of the tiled basemap: the same variant, in the new zone. */
export function selectTiledBasemapZone(
  zone: ZoneId,
  variant: StyleVariantId | undefined
): void {
  if (zone === 'france') {
    setFlatProjection();
  }

  const stylesInNewZone = getStylesForZone(zone);
  const newStyle =
    stylesInNewZone.find((style) => style.style === variant) ??
    stylesInNewZone[0];
  if (!newStyle) return;

  const nextStyle = newStyle.id as BasemapStyle;
  if (osmBasemapStore.isActive) {
    osmBasemapStore.clear();
  }
  if (nextStyle !== basemapStyleStore.selectedStyle) {
    basemapStyleStore.setStyle(nextStyle);
  }
}

/**
 * Reaches a basemap style through the gestures a user makes: the toggle when
 * the tiled basemap is off, the zone tab when the style lies in another zone,
 * then the style card.
 */
export function applyBasemapStyle(style: BasemapStyle): void {
  const isToggleOn = isTiledBasemapToggleOn();
  if (style === BasemapStyle.BLANK_WHITE) {
    if (isToggleOn) {
      toggleTiledBasemap(false);
    }
    return;
  }
  if (!isToggleOn) {
    toggleTiledBasemap(true);
  }
  const target = getStyleConfig(style);
  const currentZone = getStyleConfig(basemapStyleStore.selectedStyle)?.zone;
  if (target && target.zone !== currentZone) {
    selectTiledBasemapZone(target.zone, target.style);
  }
  if (basemapStyleStore.selectedStyle !== style) {
    selectTiledBasemapStyle(style);
  }
}

/** A style card of the tiled basemap: the card of the current style turns it off. */
export function selectTiledBasemapStyle(style: BasemapStyle): void {
  const hasActiveOSMBasemap = osmBasemapStore.isActive;
  const nextStyle = resolveNextTiledStyleSelection(
    basemapStyleStore.selectedStyle,
    style,
    hasActiveOSMBasemap
  );
  if (hasActiveOSMBasemap) {
    setFlatProjection();
    osmBasemapStore.clear();
  }
  if (nextStyle !== basemapStyleStore.selectedStyle) {
    basemapStyleStore.setStyle(nextStyle);
  }
}
