import type { LngLatBoundsLike, Map as MapLibreMap } from 'maplibre-gl';
import type { Table as ArrowTable } from 'apache-arrow/Arrow';
import { calculateBoundsFromGeoArrow } from '../core';
import { MAP_TIMING } from '../constants/timing.constants';
import {
  mapInstanceStore,
  type ViewportFitReason
} from '$lib/features/commons/stores/map-instance.store.svelte';

export interface UseMapBoundsProps {
  getMap: () => MapLibreMap | null;
  getIsMapLoaded: () => boolean;
  getDatasetId: () => string | undefined;
  getFitPaddingPx: () => number;
  onBoundsUpdated: (zoom: number) => void;
  onFitComplete?: () => void;
}

interface FitViewportOptions {
  animate?: boolean;
  reason?: ViewportFitReason;
  /** Overrides the layout fit padding, e.g. 0 to reproduce a framing as is. */
  paddingPx?: number;
}

export interface UseMapBoundsReturn {
  fitToArrowBounds: (
    jsTable: ArrowTable | null,
    datasetId?: string,
    options?: FitViewportOptions
  ) => void;
  fitToBounds: (bounds: LngLatBoundsLike, options?: FitViewportOptions) => void;
  resetFitState: () => void;
}

export function useMapBounds(props: UseMapBoundsProps): UseMapBoundsReturn {
  const {
    getMap,
    getIsMapLoaded,
    getDatasetId,
    getFitPaddingPx,
    onBoundsUpdated,
    onFitComplete
  } = props;

  let lastFitDatasetId: string | null = null;

  function getNormalizedFitPaddingPx(): number {
    const padding = getFitPaddingPx();

    if (!Number.isFinite(padding) || padding < 0) {
      return MAP_TIMING.FITBOUNDS_PADDING_PX;
    }

    return Math.round(padding);
  }

  function executeFitBounds(
    bounds: LngLatBoundsLike,
    { animate = false, reason = 'dataset', paddingPx }: FitViewportOptions = {}
  ): void {
    const map = getMap();
    if (!map) {
      onFitComplete?.();
      return;
    }

    const padding = paddingPx ?? getNormalizedFitPaddingPx();
    mapInstanceStore.markViewportAutoFit(reason);

    // Without animation, fitBounds fires moveend before it returns: the
    // listener goes first, or the fitted zoom waits for the next move.
    map.once('moveend', () => {
      onBoundsUpdated(map.getZoom());
      onFitComplete?.();
    });
    map.fitBounds(bounds, {
      padding: {
        top: padding,
        right: padding,
        bottom: padding,
        left: padding
      },
      duration: animate ? MAP_TIMING.ZOOM_ANIMATION_MS : 0
    });
  }

  function fitToArrowBounds(
    jsTable: ArrowTable | null,
    datasetId?: string,
    options: FitViewportOptions = {}
  ): void {
    const currentDatasetId = datasetId ?? getDatasetId();
    const map = getMap();

    if (
      !jsTable ||
      !getIsMapLoaded() ||
      !map ||
      (currentDatasetId && lastFitDatasetId === currentDatasetId)
    ) {
      return;
    }

    const bounds = calculateBoundsFromGeoArrow(jsTable);
    if (bounds) {
      executeFitBounds(bounds, {
        reason: options.reason ?? 'dataset',
        animate: options.animate
      });
      if (currentDatasetId) {
        lastFitDatasetId = currentDatasetId;
      }
    } else {
      onFitComplete?.();
    }
  }

  function resetFitState(): void {
    lastFitDatasetId = null;
  }

  function fitToBounds(
    bounds: LngLatBoundsLike,
    options: FitViewportOptions = {}
  ): void {
    const map = getMap();
    if (!map || !getIsMapLoaded()) return;
    executeFitBounds(bounds, {
      reason: options.reason ?? 'dataset',
      animate: options.animate,
      paddingPx: options.paddingPx
    });
  }

  return {
    fitToArrowBounds,
    fitToBounds,
    resetFitState
  };
}
