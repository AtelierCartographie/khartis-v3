import type { Layer } from '@deck.gl/core';

// The stack each Deck.gl target (the orthographic Deck, or MapLibre's
// MapboxOverlay, which keeps its layers private) last received. useMapLayers
// records it in development only, for state().render.layers of the agent API;
// keying by target leaves the facet maps' own stacks apart.
const appliedLayersByTarget = new WeakMap<object, readonly Layer[]>();

export function recordAppliedLayers(
  target: object,
  layers: readonly Layer[]
): void {
  appliedLayersByTarget.set(target, layers);
}

export function readAppliedLayers(target: object): readonly Layer[] {
  return appliedLayersByTarget.get(target) ?? [];
}
