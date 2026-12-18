import { EXCLUDED_COLUMNS } from '$lib/features/commons/constants/data.constants';
import { basemapStyleStore } from '$lib/features/commons/stores/basemap-style.store.svelte';
import { dataTabState } from '$lib/features/commons/stores/data-tab.store.svelte';
import { datasetsStore } from '$lib/features/commons/stores/datasets.store.svelte';
import { globalState } from '$lib/features/commons/stores/global.svelte';
import { projectStore } from '$lib/features/commons/stores/project.store.svelte';
import {
  ALL_PRIMITIVE_FILTERS,
  getLinePrimitive,
  getPolygonPrimitive,
  getPrimitiveCategoryColumn,
  getPrimitiveClassification,
  getPrimitiveSizeColumn,
  getPrimitiveValueColumn,
  getSymbolPrimitive,
  getTextPrimitive,
  PrimitiveFilterType,
  visualizationStore,
  type VisualizationConfig
} from '$lib/features/commons/stores/visualization.store.svelte';
import { mapInstanceStore } from '$lib/features/commons/stores/map-instance.store.svelte';
import { duckDBOrchestrator } from '$lib/features/duckdb';
import {
  basemapCatalogService,
  type JoinQuality,
  readAppliedLayers
} from '$lib/features/map';
import { persistenceRegistry } from '$lib/features/project-management/core';
import { buildLayers } from '$lib/features/step-toolbar/tools/layers';
import {
  getCurrentProjectionContext,
  resolveCurrentProjection
} from '$lib/features/step-toolbar/tools/projections';
import { readActiveEngine, readExpectedEngine } from './render-engine';
import type { StateOptions } from './types';

// The projection drawn, named as the Projection tool shows it. The id is the
// one setProjection takes, null for the basemap's own projection.
function readProjection(): { id: string | null; name: string } {
  const context = getCurrentProjectionContext();
  const { state } = context;
  const isManual =
    state.overrideActive === true && state.overrideSource === 'manual';
  const id = context.tiled
    ? context.tiled.globe
      ? 'globe'
      : 'mercator'
    : isManual
      ? (state.activeSuggestionId ?? state.selected)
      : null;
  return { id, name: resolveCurrentProjection(context).name };
}

// The layers Deck.gl last received on the main map, the facet maps aside.
function readRenderedLayers() {
  const target = mapInstanceStore.deckOverlay ?? mapInstanceStore.deckInstance;
  if (!target) {
    return [];
  }
  return readAppliedLayers(target).map((layer) => ({
    id: layer.id,
    type:
      (layer.constructor as { layerName?: string }).layerName ??
      layer.constructor.name,
    visible: layer.props.visible !== false
  }));
}

function summarizeJoin(stats: JoinQuality) {
  return {
    joined: stats.joinedCount,
    toVerify: stats.toVerifyCount,
    duplicates: stats.duplicateCount,
    notFound: stats.unrecognizedCount,
    entities: stats.totalEntities
  };
}

// The modes the map draws, per enabled primitive.
function readPrimitives(visualization: VisualizationConfig) {
  const polygon = getPolygonPrimitive(visualization);
  const symbol = getSymbolPrimitive(visualization);
  const line = getLinePrimitive(visualization);
  const text = getTextPrimitive(visualization);
  // Only the columns a primitive maps.
  const columns = (primitive: PrimitiveFilterType) =>
    Object.fromEntries(
      Object.entries({
        value: getPrimitiveValueColumn(visualization, primitive),
        category: getPrimitiveCategoryColumn(visualization, primitive),
        size: getPrimitiveSizeColumn(visualization, primitive)
      }).filter(([, column]) => column)
    );
  return {
    ...(polygon?.enabled && {
      polygon: {
        fill: polygon.fillMode,
        stroke: polygon.strokeMode,
        columns: columns(PrimitiveFilterType.POLYGON)
      }
    }),
    ...(symbol?.enabled && {
      symbol: {
        mode: symbol.mode,
        fill: symbol.fillMode,
        columns: columns(PrimitiveFilterType.POINT)
      }
    }),
    ...(line?.enabled && {
      line: {
        color: line.colorMode,
        thickness: line.thicknessMode,
        columns: columns(PrimitiveFilterType.LINE)
      }
    }),
    ...(text?.enabled && {
      text: {
        label: text.labelColumn ?? null,
        color: text.colorMode,
        size: text.sizeMode
      }
    })
  };
}

// The classes the engine computed, per classed primitive.
function readClasses(visualization: VisualizationConfig) {
  return ALL_PRIMITIVE_FILTERS.flatMap((primitive) => {
    const classification = getPrimitiveClassification(visualization, primitive);
    if (!classification?.breaks?.length) return [];
    return [
      {
        primitive,
        column: getPrimitiveValueColumn(visualization, primitive) ?? null,
        method: classification.method,
        classes: classification.numClasses ?? classification.classes,
        breaks: classification.breaks,
        counts: classification.counts ?? null
      }
    ];
  });
}

async function readTableRows(tableName: string): Promise<number | null> {
  try {
    return await duckDBOrchestrator.getFilteredRowCount(tableName);
  } catch {
    return null;
  }
}

async function readJoinStats(
  datasetId: string,
  basemapId: string,
  column: string,
  isSelected: boolean
) {
  const basemap = basemapCatalogService.basemaps.find(
    (candidate) => candidate.file === basemapId
  );
  if (!basemap) return null;
  try {
    const stats = await duckDBOrchestrator.computeJoinStats(
      datasetId,
      basemap,
      column,
      {
        // The values ignored in the join step belong to the dataset on screen.
        excludedValues: isSelected
          ? dataTabState.basemapJoin.ignoredEntities.map(
              (entity) => entity.dataValue
            )
          : []
      }
    );
    return summarizeJoin(stats);
  } catch {
    return null;
  }
}

function readStores(selection: StateOptions['stores']) {
  if (!selection) return undefined;
  const serialized = persistenceRegistry.serializeAll();
  if (selection === true) return serialized;
  return Object.fromEntries(
    Object.entries(serialized).filter(([key]) => selection.includes(key))
  );
}

/**
 * A compact reading of the app: what the persisted stores hold, plus what
 * they leave out (render engine, table rows, join grading, computed breaks).
 * Column names and counts only: no row values.
 */
export async function readState(options: StateOptions = {}) {
  const project = projectStore.currentProject;
  const selectedDatasetId = datasetsStore.selectedDataset?.id ?? null;
  const activeIds = new Set(
    visualizationStore.activeVisualizations.map((viz) => viz.id)
  );

  const datasets = await Promise.all(
    datasetsStore.datasets.map(async (dataset) => {
      const duckDataset =
        duckDBOrchestrator.getDatasetBySourceFile(dataset.sourceFileId) ??
        duckDBOrchestrator.getDataset(dataset.id);
      const joinedBasemap = duckDataset?.joinedBasemap ?? null;
      const geoColumn = duckDataset?.geoColumn ?? null;
      return {
        id: dataset.id,
        name: dataset.name,
        sourceFileId: dataset.sourceFileId,
        table: dataset.tableName,
        rows: dataset.rowCount,
        tableRows: duckDataset ? await readTableRows(dataset.tableName) : null,
        // The columns the data table shows: not the identifiers and the
        // geometry Khartis adds.
        columns: dataset.columns
          .map((column) => column.name)
          .filter(
            (name) => !(EXCLUDED_COLUMNS as readonly string[]).includes(name)
          ),
        geometry: dataset.geometry?.type ?? null,
        join: joinedBasemap
          ? {
              basemap: joinedBasemap,
              column: geoColumn,
              gps: Boolean(duckDataset?.gpsMode),
              stats:
                geoColumn && !duckDataset?.gpsMode
                  ? await readJoinStats(
                      dataset.sourceFileId,
                      joinedBasemap,
                      geoColumn,
                      dataset.id === selectedDatasetId
                    )
                  : null
            }
          : null
      };
    })
  );

  return {
    project: project
      ? {
          id: project.id,
          name: project.manifest.name,
          schemaVersion: project.manifest.version,
          dirty: projectStore.isDirty
        }
      : null,
    ui: {
      step: globalState.selectedStep,
      tool: globalState.selectedTool ?? null,
      createProjectModalOpen: globalState.isCreateProjectModalOpen,
      selectedDatasetId,
      selectedVisualizationId:
        visualizationStore.selectedVisualization?.id ?? null
    },
    render: {
      engine: readExpectedEngine(),
      activeEngine: readActiveEngine(),
      basemapStyle: basemapStyleStore.selectedStyle,
      referenceBasemap: basemapStyleStore.referenceBasemapId,
      projection: readProjection(),
      layers: readRenderedLayers()
    },
    // The rows of the Calques panel, front first.
    layers: buildLayers().map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind ?? null,
      visible: row.visible,
      movable: !row.tiledLayerGroupIds
    })),
    datasets,
    visualizations: visualizationStore.visualizations.map((viz) => ({
      id: viz.id,
      name: viz.name,
      datasetId: viz.datasetId,
      type: viz.type,
      enabled: viz.enabled,
      active: activeIds.has(viz.id),
      primitives: readPrimitives(viz),
      classes: readClasses(viz)
    })),
    stores: readStores(options.stores)
  };
}
