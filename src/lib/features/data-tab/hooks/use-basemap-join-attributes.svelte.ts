import { untrack } from 'svelte';
import { LogCategory, logger } from '$lib/features/commons/utils/logger';
import { duckDBOrchestrator } from '$lib/features/duckdb/orchestrator/orchestrator.svelte';
import type { BasemapAlias } from '$lib/features/duckdb/orchestrator/join-ops';
import type { BasemapMetadata } from '$lib/features/map/types/basemap.types';

const MAX_EAGER_BASEMAP_ALIAS_VALUES = 5000;

export interface UseBasemapJoinAttributesOptions {
  getSelectedBasemapId: () => string | undefined;
  getBasemaps: () => readonly BasemapMetadata[];
  /**
   * Basemap values shown in the join tables. Past the eager limit, only their
   * aliases are loaded, so a value joined by code still shows its name.
   */
  getDisplayedValues?: () => readonly string[];
}

export interface UseBasemapJoinAttributesReturn {
  readonly values: string[];
  readonly loading: boolean;
  readonly aliasesByValue: Record<string, BasemapAlias[]>;
  clearValues: () => void;
  requestValues: () => void;
}

export function useBasemapJoinAttributes({
  getSelectedBasemapId,
  getBasemaps,
  getDisplayedValues
}: UseBasemapJoinAttributesOptions): UseBasemapJoinAttributesReturn {
  let values = $state<string[]>([]);
  let loading = $state(false);
  let requestId = 0;
  let basemapId = $state<string | null>(null);
  let loadingKey = $state<string | null>(null);
  let aliasesByValue = $state<Record<string, BasemapAlias[]>>({});
  // Set once every alias of the basemap is loaded; otherwise the values whose
  // aliases were already requested.
  let aliasesComplete = false;
  let requestedAliasValues = new Set<string>();

  function clearValues(): void {
    requestId += 1;
    values = [];
    aliasesByValue = {};
    aliasesComplete = false;
    requestedAliasValues = new Set();
    basemapId = null;
    loading = false;
    loadingKey = null;
  }

  function isCurrentRequest(
    currentRequestId: number,
    currentBasemapId: string
  ) {
    return requestId === currentRequestId && loadingKey === currentBasemapId;
  }

  function fetchValues(basemap: BasemapMetadata): void {
    const currentBasemapId = basemap.file;
    if (loading && loadingKey === currentBasemapId) {
      return;
    }

    const currentRequestId = ++requestId;
    loading = true;
    loadingKey = currentBasemapId;

    void (async () => {
      try {
        const nextValues =
          await duckDBOrchestrator.getBasemapAttributeValues(basemap);
        if (!isCurrentRequest(currentRequestId, currentBasemapId)) {
          return;
        }

        let nextAliases: Record<string, BasemapAlias[]> = {};
        const eager =
          nextValues.length > 0 &&
          nextValues.length <= MAX_EAGER_BASEMAP_ALIAS_VALUES;
        const scopedValues = eager
          ? undefined
          : [...new Set(untrack(() => getDisplayedValues?.() ?? []))];
        if (eager || (scopedValues && scopedValues.length > 0)) {
          try {
            nextAliases =
              await duckDBOrchestrator.getBasemapAttributeAliasesByValue(
                basemap,
                scopedValues
              );
          } catch (error) {
            if (!isCurrentRequest(currentRequestId, currentBasemapId)) {
              return;
            }
            logger.error(
              'Failed to fetch basemap attribute aliases',
              LogCategory.MAP,
              error
            );
          }
          if (!isCurrentRequest(currentRequestId, currentBasemapId)) {
            return;
          }
        }

        // Published together: values without their aliases cannot translate a
        // matched variant, so the rows would show it in another language.
        values = nextValues;
        aliasesByValue = nextAliases;
        aliasesComplete = eager;
        requestedAliasValues = new Set(scopedValues);
        basemapId = currentBasemapId;
      } catch (error) {
        if (!isCurrentRequest(currentRequestId, currentBasemapId)) {
          return;
        }
        logger.error(
          'Failed to fetch basemap attribute values',
          LogCategory.MAP,
          error
        );
        values = [];
        aliasesByValue = {};
        basemapId = null;
      } finally {
        if (currentRequestId === requestId && loadingKey === currentBasemapId) {
          loading = false;
          loadingKey = null;
        }
      }
    })();
  }

  function fetchDisplayedAliases(
    basemap: BasemapMetadata,
    missing: string[]
  ): void {
    for (const value of missing) requestedAliasValues.add(value);
    const currentRequestId = requestId;
    void (async () => {
      try {
        const scoped =
          await duckDBOrchestrator.getBasemapAttributeAliasesByValue(
            basemap,
            missing
          );
        if (currentRequestId !== requestId || basemapId !== basemap.file) {
          return;
        }
        aliasesByValue = { ...aliasesByValue, ...scoped };
      } catch (error) {
        logger.error(
          'Failed to fetch basemap attribute aliases',
          LogCategory.MAP,
          error
        );
      }
    })();
  }

  $effect(() => {
    const displayed = getDisplayedValues?.() ?? [];
    const currentBasemapId = basemapId;
    if (!currentBasemapId || displayed.length === 0) return;
    untrack(() => {
      if (aliasesComplete) return;
      const missing = [
        ...new Set(
          displayed.filter((value) => !requestedAliasValues.has(value))
        )
      ];
      if (missing.length === 0) return;
      const basemap = getBasemaps().find(
        (candidate) => candidate.file === currentBasemapId
      );
      if (basemap) fetchDisplayedAliases(basemap, missing);
    });
  });

  function requestValues(): void {
    const selectedBasemapId = getSelectedBasemapId();
    if (!selectedBasemapId) {
      return;
    }

    if (
      basemapId === selectedBasemapId ||
      (loading && loadingKey === selectedBasemapId)
    ) {
      return;
    }

    const basemap = getBasemaps().find(
      (candidate) => candidate.file === selectedBasemapId
    );
    if (!basemap) return;

    fetchValues(basemap);
  }

  return {
    get values() {
      return values;
    },
    get loading() {
      return loading;
    },
    get aliasesByValue() {
      return aliasesByValue;
    },
    clearValues,
    requestValues
  };
}
