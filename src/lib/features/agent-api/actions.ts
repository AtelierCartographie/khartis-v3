import {
  FileStatus,
  GeoreferenceType
} from '$lib/features/commons/constants/ui.constants';
import {
  createProjectActions,
  createProjectState
} from '$lib/features/commons/stores/create-project.store.svelte';
import { basemapStyleStore } from '$lib/features/commons/stores/basemap-style.store.svelte';
import { dataTabActions } from '$lib/features/commons/stores/data-tab.store.svelte';
import { datasetsStore } from '$lib/features/commons/stores/datasets.store.svelte';
import { isToolbarStep } from '$lib/features/commons/stores/global.svelte';
import { projectStore } from '$lib/features/commons/stores/project.store.svelte';
import {
  ClassificationMethod,
  visualizationStore,
  VisualizationType,
  type VisualizationConfig
} from '$lib/features/commons/stores/visualization.store.svelte';
import { fetchProjectArchive } from '$lib/features/commons/utils/fetch-with-timeout';
import {
  canSubmitImport,
  createProjectFromPreparedFiles,
  useProjectNavigation
} from '$lib/features/create-project';
import {
  listLinkableColumnNames,
  openDatasetTab,
  selectBasemapForJoin
} from '$lib/features/data-tab';
import {
  basemapCatalogService,
  BasemapStyle,
  MAP_RENDER_ENGINE
} from '$lib/features/map';
import { openStep } from '$lib/features/step-toolbar';
import {
  buildLayers,
  layersActions
} from '$lib/features/step-toolbar/tools/layers';
import {
  listCatalogueProjectionIds,
  listReferenceBasemapProjections,
  projectionActions,
  selectReferenceBasemapProjection
} from '$lib/features/step-toolbar/tools/projections';
import {
  applyBasemapStyle,
  isTiledBasemapOffered,
  recomputeVisualizationClasses
} from '$lib/features/visualization-tab';
import { whenIdle } from './idle';
import { readExpectedEngine } from './render-engine';
import type { ActionReport } from './types';

type ActionDetails = Pick<
  ActionReport,
  'projectId' | 'datasetIds' | 'visualizationId'
>;

// Actions run one at a time: the import panel and the current project are
// shared, so one started before the previous one ends waits for it.
let previousAction: Promise<unknown> = Promise.resolve();

// An action starts on an app at rest, so that it never races the app's own
// work (the restore after a page load), and ends at rest. What it created is
// read last: a project's datasets only appear as its restore runs.
function act(
  run: () => Promise<void>,
  details: () => ActionDetails = () => ({})
): Promise<ActionReport> {
  const action = previousAction.then(async () => {
    await whenIdle();
    await run();
    const report = await whenIdle();
    return {
      ...report,
      moduleVersion: window.__khartis?.moduleVersion ?? 0,
      ...details()
    };
  });
  previousAction = action.catch(() => undefined);
  return action;
}

function resolveUrl(url: string): string {
  return new URL(url, window.location.href).href;
}

// Agents type the arguments by hand: a wrong one is refused with what the call
// expects, before the app acts on it or shows an error notification.
function isLink(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function expectDataset(datasetId: string) {
  const dataset = datasetsStore.datasets.find((item) => item.id === datasetId);
  if (!dataset) {
    throw new Error(`No dataset ${datasetId}: state() lists them.`);
  }
  return dataset;
}

function expectPatch(patch: unknown): Partial<VisualizationConfig> {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
    throw new Error(
      'updateViz takes the fields to change as an object, such as { classification: { method: "quantiles", numClasses: 5 } }.'
    );
  }
  const { classification } = patch as Partial<VisualizationConfig>;
  if (classification?.method !== undefined) {
    expectOneOf(
      classification.method,
      Object.values(ClassificationMethod),
      'classification method'
    );
  }
  const { numClasses } = classification ?? {};
  if (
    numClasses !== undefined &&
    !(Number.isInteger(numClasses) && numClasses > 0)
  ) {
    throw new Error(
      `classification.numClasses is a whole number of classes: got ${String(numClasses)}.`
    );
  }
  // The breaks follow numClasses, which the panel writes; classes alone would
  // be ignored without a word.
  if (classification?.classes !== undefined && !numClasses) {
    throw new Error(
      'Set classification.numClasses, the class count the panel asks for: classes is the count the engine kept.'
    );
  }
  return patch as Partial<VisualizationConfig>;
}

function expectOneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  label: string
): T {
  if (!(allowed as readonly unknown[]).includes(value)) {
    const problem =
      value === undefined
        ? `Missing ${label}`
        : `Unknown ${label} "${String(value)}"`;
    throw new Error(`${problem}: expected one of ${allowed.join(', ')}.`);
  }
  return value as T;
}

/** Opens a `.kh` project, then shows it as « Ouvrir un projet » does. */
export async function loadProject(
  source: string | Blob
): Promise<ActionReport> {
  if (!isLink(source) && !(source instanceof Blob)) {
    throw new Error(
      'loadProject takes the link of a .kh file, or the file itself (File or Blob).'
    );
  }
  return act(
    async () => {
      const file =
        typeof source === 'string'
          ? await fetchProjectArchive(resolveUrl(source))
          : source instanceof File
            ? source
            : new File([source], 'project.kh', { type: 'application/zip' });
      await projectStore.importProject(file);
      await useProjectNavigation({}).navigateAfterAction({ showLayout: true });
    },
    () => ({ projectId: projectStore.currentProject?.id })
  );
}

// The import panel prepares the files; « Créer le projet » turns the valid
// ones into a new project.
function createProjectFromPreparation(
  prepare: () => Promise<void>
): Promise<ActionReport> {
  return act(
    async () => {
      // Starts from an empty panel: the error of a previous import stays in it.
      createProjectActions.resetNewProject();
      await prepare();
      const { error, isProcessingFiles, uploadedFiles } =
        createProjectState.newProject;
      if (error) {
        throw new Error(error);
      }
      if (!canSubmitImport(uploadedFiles, isProcessingFiles)) {
        const problems = uploadedFiles
          .filter((file) => file.status !== FileStatus.COMPLETE)
          .map(
            (file) =>
              `${file.name}: ${file.errorMessage ?? file.validation?.warnings?.join(' ') ?? file.status}`
          );
        throw new Error(
          `No project can be created from this import. ${problems.join('; ')}`
        );
      }
      await createProjectFromPreparedFiles();
      await useProjectNavigation({}).navigateAfterAction();
    },
    () => ({
      projectId: projectStore.currentProject?.id,
      datasetIds: datasetsStore.datasets.map((dataset) => dataset.id)
    })
  );
}

/** Creates a project from a file or a link, through the import panel. */
export async function importFile(source: string | File): Promise<ActionReport> {
  if (!isLink(source) && !(source instanceof File)) {
    throw new Error(
      'importFile takes the link of a data file, or the file itself (File).'
    );
  }
  return createProjectFromPreparation(async () => {
    if (typeof source === 'string') {
      createProjectActions.setOnlineFileUrl(resolveUrl(source));
      await createProjectActions.loadOnlineFile();
    } else {
      await createProjectActions.processFiles([source]);
    }
  });
}

/** Creates a project from pasted CSV or TSV, through the import panel. */
export async function pasteData(csv: string): Promise<ActionReport> {
  if (typeof csv !== 'string') {
    throw new Error(
      'pasteData takes the table as text: CSV or TSV, with its header row.'
    );
  }
  return createProjectFromPreparation(() =>
    createProjectActions.processPastedData(csv)
  );
}

export async function setBasemapStyle(style: string): Promise<ActionReport> {
  const basemapStyle = expectOneOf(
    style,
    Object.values(BasemapStyle),
    'basemap style'
  );
  return act(async () => {
    if (basemapStyle !== BasemapStyle.BLANK_WHITE && !isTiledBasemapOffered()) {
      throw new Error(
        `The Habillage step offers no tiled basemap while the catalogue basemap "${basemapStyleStore.referenceBasemapId}" is shown. Use a project without a catalogue basemap, such as /examples/etablissements-scolaires-brest-2026.kh.`
      );
    }
    applyBasemapStyle(basemapStyle);
  });
}

export async function createViz(
  type: string,
  datasetId: string
): Promise<ActionReport> {
  const visualizationType = expectOneOf(
    type,
    Object.values(VisualizationType),
    'visualization type'
  );
  let visualizationId: string | undefined;
  return act(
    async () => {
      expectDataset(datasetId);
      visualizationId = visualizationStore.createVisualization(
        visualizationType,
        datasetId
      ).id;
      // The Visualisations panel computes the classes of the visualization
      // it shows; the agent gets them whatever the step on screen.
      await recomputeVisualizationClasses(visualizationId);
    },
    () => ({ visualizationId })
  );
}

/**
 * Dispatches a change to the store's mutation methods. Each field replaces
 * the visualization's own, as updateVisualization merges them.
 */
export async function updateViz(
  id: string,
  patch: Partial<VisualizationConfig>
): Promise<ActionReport> {
  if (!visualizationStore.visualizations.some((viz) => viz.id === id)) {
    throw new Error(`No visualization ${id}: state() lists them.`);
  }
  const { classification, modes, symbols, ...rest } = expectPatch(patch);
  return act(
    async () => {
      if (Object.keys(rest).length > 0) {
        visualizationStore.updateVisualization(id, rest);
      }
      if (modes) {
        visualizationStore.updateModes(id, modes);
      }
      if (symbols) {
        visualizationStore.updateSymbols(id, symbols);
      }
      if (classification) {
        visualizationStore.updateClassification(id, classification);
      }
      // The panel recomputes the classes of the visualization it shows: a
      // column, a filter or a method changed here gets them whatever the step.
      await recomputeVisualizationClasses(id);
    },
    () => ({ visualizationId: id })
  );
}

/**
 * Joins a dataset to a basemap of the catalogue on one of its columns, through
 * the gestures of the Données step: the dataset tab, the column naming the
 * entities, then the basemap. Each one settles before the next, as the step
 * reacts to it on screen.
 */
export async function joinToBasemap(
  datasetId: string,
  basemapId: string,
  column: string
): Promise<ActionReport> {
  return act(async () => {
    const dataset = expectDataset(datasetId);
    const columns = listLinkableColumnNames(dataset.columns);
    if (!columns.includes(column)) {
      throw new Error(
        `No column "${column}" in ${dataset.name}: expected one of ${columns.join(', ')}.`
      );
    }
    const basemap = basemapCatalogService.basemaps.find(
      (item) => item.file === basemapId
    );
    if (!basemap) {
      throw new Error(`No basemap "${basemapId}" in the catalogue.`);
    }

    openDatasetTab(datasetId);
    await whenIdle();
    dataTabActions.setGeolocationState({
      geoReference: GeoreferenceType.ENTITIES,
      linkedVariable: columns.indexOf(column),
      linkedVariableName: column
    });
    await whenIdle();
    await selectBasemapForJoin(basemap, {
      abortSignal: new AbortController().signal
    });
  });
}

export async function goToStep(step: string): Promise<ActionReport> {
  if (!isToolbarStep(step)) {
    throw new Error(
      `Unknown step "${step}": expected data, visualizations or styling.`
    );
  }
  return act(async () => openStep(step));
}

/**
 * A projection the Projection tool offers: under Deck.gl, one of « Autres
 * projections », the catalogue the tool lists for this map; under MapLibre,
 * the Web Mercator or globe card.
 */
export async function setProjection(projection: string): Promise<ActionReport> {
  return act(async () => {
    if (readExpectedEngine() === MAP_RENDER_ENGINE.MAPLIBRE_INTERLEAVED) {
      selectReferenceBasemapProjection(
        expectOneOf(projection, listReferenceBasemapProjections(), 'projection')
      );
      return;
    }
    projectionActions.setSelected(
      expectOneOf(projection, listCatalogueProjectionIds(), 'projection')
    );
  });
}

// The Calques panel rebuilds its rows as it opens; an action does the same
// before it acts on one.
function expectLayerRow(id: string) {
  layersActions.syncWithVisualizations();
  const rows = buildLayers();
  const index = rows.findIndex((row) => row.id === id);
  if (index === -1) {
    throw new Error(`No layer "${id}": state().layers lists them.`);
  }
  return { row: rows[index], index, count: rows.length };
}

/** The eye of a row of the Calques panel. */
export async function setLayerVisibility(
  id: string,
  visible: boolean
): Promise<ActionReport> {
  if (typeof visible !== 'boolean') {
    throw new Error(
      `setLayerVisibility takes true or false: got ${String(visible)}.`
    );
  }
  return act(async () => {
    if (expectLayerRow(id).row.visible !== visible) {
      layersActions.toggleLayerVisibility(id);
    }
  });
}

/** Drags a row of the Calques panel to a position, 0 being the front. */
export async function moveLayer(
  id: string,
  index: number
): Promise<ActionReport> {
  return act(async () => {
    const { row, index: from, count } = expectLayerRow(id);
    if (row.tiledLayerGroupIds) {
      throw new Error(
        `The Calques panel has no drag handle for "${row.name}", a group of the tiled basemap.`
      );
    }
    if (!Number.isInteger(index) || index < 0 || index >= count) {
      throw new Error(
        `index is a position from 0 to ${count - 1}: got ${String(index)}.`
      );
    }
    if (index !== from) {
      layersActions.reorderLayers(from, index);
    }
  });
}
