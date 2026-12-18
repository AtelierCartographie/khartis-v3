import type { Map as MapLibreMap } from 'maplibre-gl';
import { dataOrchestratorService } from '$lib/features/commons/services/data-orchestrator.service.svelte';
import { loadingStore } from '$lib/features/commons/stores/loading.store.svelte';
import { mapInstanceStore } from '$lib/features/commons/stores/map-instance.store.svelte';
import { projectStore } from '$lib/features/commons/stores/project.store.svelte';
import { hasPendingTableBuilds, readQueryActivity } from '$lib/features/duckdb';
import {
  densityLoadingStore,
  hasPendingWorkerParse,
  MAP_RENDER_ENGINE,
  mapLoadingStore
} from '$lib/features/map';
import { persistenceRegistry } from '$lib/features/project-management/core';
import { readExpectedEngine } from './render-engine';
import type { IdleCondition, IdleReport, WhenIdleOptions } from './types';

type DeckInstance = NonNullable<typeof mapInstanceStore.deckInstance>;

const POLL_INTERVAL_MS = 50;
const DEFAULT_TIMEOUT_MS = 20_000;
// The projection suggestion waits 300 ms for an idle connection before it
// queries; derived table builds are tracked as pending builds instead.
const DEFAULT_QUIET_MS = 500;
const FRAME_TIMEOUT_MS = 1_000;
const MAP_IDLE_TIMEOUT_MS = 3_000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** False when the frames do not come: a hidden page gets none. */
function waitForFrames(count: number): Promise<boolean> {
  return new Promise((resolve) => {
    let remaining = count;
    const timer = setTimeout(() => resolve(false), FRAME_TIMEOUT_MS);
    const step = () => {
      remaining -= 1;
      if (remaining > 0) {
        requestAnimationFrame(step);
        return;
      }
      clearTimeout(timer);
      resolve(true);
    };
    requestAnimationFrame(step);
  });
}

function isMapLibreSettled(map: MapLibreMap): boolean {
  return map.loaded() && map.areTilesLoaded() && !map.isMoving();
}

// Deck accepts nested layer lists with empty slots.
function hasUnloadedLayer(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasUnloadedLayer);
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { isLoaded?: unknown }).isLoaded === false
  );
}

function isDeckSettled(deck: DeckInstance): boolean {
  if (!deck.isInitialized) return false;
  if (deck.needsRedraw({ clearRedrawFlags: false })) return false;
  return !hasUnloadedLayer(deck.props.layers);
}

function readBusyConditions(quietMs: number): IdleCondition[] {
  const waiting: IdleCondition[] = [];

  // A restore can be cancelled by a project change: read the flags each time
  // rather than awaiting one restore.
  if (
    !projectStore.isInitialized ||
    projectStore.isLoading ||
    dataOrchestratorService.isProjectRestoreInProgress
  ) {
    waiting.push('project');
  }

  // The project saves 750 ms after a change: a reload before the save ends
  // loses that change, and can fail the restore.
  if (persistenceRegistry.isDirty || persistenceRegistry.isSaving) {
    waiting.push('save');
  }

  const queries = readQueryActivity();
  if (
    queries.inFlight > 0 ||
    performance.now() - queries.lastSettledAt < quietMs ||
    hasPendingTableBuilds()
  ) {
    waiting.push('duckdb');
  }

  if (hasPendingWorkerParse()) {
    waiting.push('workers');
  }

  if (
    loadingStore.isLoading ||
    densityLoadingStore.isLoading ||
    mapLoadingStore.isPreparingLayers ||
    mapLoadingStore.isUpdatingLayers ||
    mapLoadingStore.isReferenceBasemapLoading
  ) {
    waiting.push('layers');
  }

  return [...waiting, ...readRenderConditions()];
}

// The engine the basemap calls for, once set up and settled: a switch
// destroys one engine before the other loads, and an absent engine would
// otherwise look idle.
function readRenderConditions(): IdleCondition[] {
  if (readExpectedEngine() === MAP_RENDER_ENGINE.MAPLIBRE_INTERLEAVED) {
    const map = mapInstanceStore.map;
    return map && mapInstanceStore.deckOverlay && isMapLibreSettled(map)
      ? []
      : ['maplibre'];
  }
  const deck = mapInstanceStore.deckInstance;
  return deck && isDeckSettled(deck) ? [] : ['deck'];
}

function waitForMapIdle(map: MapLibreMap): Promise<boolean> {
  return new Promise((resolve) => {
    const handleIdle = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      map.off('idle', handleIdle);
      resolve(false);
    }, MAP_IDLE_TIMEOUT_MS);
    map.once('idle', handleIdle);
    map.triggerRepaint();
  });
}

// What the render state cannot tell: that a frame was actually drawn, as the
// export does before it reads the canvases (redrawDeckForExport).
async function confirmRender(): Promise<IdleCondition[]> {
  if (!(await waitForFrames(2))) return ['frames'];

  if (readExpectedEngine() === MAP_RENDER_ENGINE.MAPLIBRE_INTERLEAVED) {
    const map = mapInstanceStore.map;
    return map && (await waitForMapIdle(map)) ? [] : ['maplibre'];
  }

  const deck = mapInstanceStore.deckInstance;
  if (!deck) return ['deck'];
  deck.redraw('agent-api');
  return (await waitForFrames(2)) ? [] : ['frames'];
}

// A delay that is not a number of milliseconds is refused: NaN would never
// time out, and a string compares by luck.
function readDelay(value: unknown, fallback: number, name: string): number {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(
      `${name} is a number of milliseconds, 0 or more: got ${String(value)}.`
    );
  }
  return value;
}

/**
 * Resolves when every condition holds at once, or reports what it still
 * waits for after timeoutMs, rather than waiting forever.
 */
export async function whenIdle(
  options: WhenIdleOptions | null = {}
): Promise<IdleReport> {
  const timeoutMs = readDelay(
    options?.timeoutMs,
    DEFAULT_TIMEOUT_MS,
    'timeoutMs'
  );
  const quietMs = readDelay(options?.quietMs, DEFAULT_QUIET_MS, 'quietMs');
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);

  for (;;) {
    let waitingOn = readBusyConditions(quietMs);
    if (waitingOn.length === 0) {
      waitingOn = await confirmRender();
      // Without frames nothing will change until the page is shown again.
      if (waitingOn.includes('frames')) {
        return { idle: false, waitingOn, ms: elapsed() };
      }
      if (waitingOn.length === 0) {
        // The frames drawn may have started new work (a parse, a query).
        waitingOn = readBusyConditions(quietMs);
        if (waitingOn.length === 0) return { idle: true, ms: elapsed() };
      }
    }
    if (performance.now() - start >= timeoutMs) {
      return { idle: false, waitingOn, ms: elapsed() };
    }
    await delay(POLL_INTERVAL_MS);
  }
}
