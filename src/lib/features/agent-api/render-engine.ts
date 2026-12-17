import { basemapStyleStore } from '$lib/features/commons/stores/basemap-style.store.svelte';
import { mapInstanceStore } from '$lib/features/commons/stores/map-instance.store.svelte';
import {
  MAP_RENDER_ENGINE,
  osmBasemapStore,
  resolveMapRenderEngine,
  type MapRenderEngine
} from '$lib/features/map';

/** The engine the map switches to for the current basemap, as use-map-init decides. */
export function readExpectedEngine(): MapRenderEngine {
  return resolveMapRenderEngine({
    requiresMapLibre: basemapStyleStore.requiresMapLibre,
    hasOSMBasemap: osmBasemapStore.isActive
  });
}

/**
 * The engine running now; null while one is being set up. MapLibre runs
 * Deck.gl as an overlay, the orthographic engine owns its Deck instance.
 */
export function readActiveEngine(): MapRenderEngine | null {
  if (mapInstanceStore.map && mapInstanceStore.deckOverlay) {
    return MAP_RENDER_ENGINE.MAPLIBRE_INTERLEAVED;
  }
  return mapInstanceStore.deckInstance
    ? MAP_RENDER_ENGINE.DECK_ORTHOGRAPHIC
    : null;
}
