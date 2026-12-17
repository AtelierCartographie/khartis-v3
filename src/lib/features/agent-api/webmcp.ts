import { LogCategory, logger } from '$lib/features/commons/utils/logger';
import type { KhartisAgentApi } from './types';

/**
 * WebMCP (W3C community group draft; Chrome behind its WebMCP flag, which
 * agent-browser turns on): the page declares its tools to the browser, which
 * hands them to the agent with their schemas. Each tool calls the same API as
 * window.__khartis, so the two surfaces never drift apart.
 */
interface WebMcpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint: boolean };
  execute: (input: Record<string, unknown>) => Promise<unknown>;
}

interface ModelContext {
  registerTool: (
    tool: WebMcpTool,
    options: { signal: AbortSignal }
  ) => Promise<void> | void;
}

type ToolInput = Record<string, unknown>;

interface ToolSpec {
  name: string;
  title: string;
  description: string;
  properties?: Record<string, unknown>;
  required?: string[];
  readOnly?: boolean;
  call: (api: KhartisAgentApi, input: ToolInput) => unknown;
}

const text = (description: string) => ({ type: 'string', description });

// Values the app defines (styles, types) stay in its enums: a refused value
// comes back with the list of accepted ones.
const TOOLS: readonly ToolSpec[] = [
  {
    name: 'when_idle',
    title: 'Wait for Khartis to settle',
    description:
      'Waits until Khartis is at rest (project restored, saved, DuckDB quiet, layers built, map drawn) and reports what it still waits for after timeoutMs.',
    properties: {
      timeoutMs: { type: 'integer', minimum: 0 },
      quietMs: { type: 'integer', minimum: 0 }
    },
    readOnly: true,
    call: (api, input) =>
      api.whenIdle({
        timeoutMs: input.timeoutMs as number | undefined,
        quietMs: input.quietMs as number | undefined
      })
  },
  {
    name: 'read_state',
    title: 'Read the app state',
    description:
      'Compact state of Khartis: project, step, render engine, projection and the layers Deck.gl draws, the rows of the Calques panel, datasets with rows and join grading, visualizations with computed classes. stores adds the persisted stores.',
    properties: {
      stores: {
        description:
          'true for every persisted store, or the keys to keep (visualization, legend…).',
        oneOf: [
          { type: 'boolean' },
          { type: 'array', items: { type: 'string' } }
        ]
      }
    },
    readOnly: true,
    call: (api, input) =>
      api.state({ stores: input.stores as boolean | string[] | undefined })
  },
  {
    name: 'read_errors',
    title: 'Read errors and warnings',
    description:
      'Errors and warnings since the page loaded: console, notifications shown to the user, uncaught errors and rejections. Each entry has an increasing id.',
    readOnly: true,
    call: (api) => api.errors()
  },
  {
    name: 'read_perf',
    title: 'Read measured phases',
    description:
      'Durations of the phases Khartis measures (import, join, save, restore…) since the page loaded.',
    readOnly: true,
    call: (api) => api.perf()
  },
  {
    name: 'load_project',
    title: 'Open a .kh project',
    description:
      'Opens a .kh project from a link (/examples/<name>.kh for the bundled examples) and shows it, as « Ouvrir un projet » does.',
    properties: { url: text('Link to the .kh file, relative to the page.') },
    required: ['url'],
    call: (api, input) => api.loadProject(input.url as string)
  },
  {
    name: 'import_file',
    title: 'Create a project from a file',
    description:
      'Creates a project from a data file at a link (/tests-datasets/<format>/<file> in development), through the import panel; the Données step then joins it.',
    properties: { url: text('Link to the data file, relative to the page.') },
    required: ['url'],
    call: (api, input) => api.importFile(input.url as string)
  },
  {
    name: 'paste_data',
    title: 'Create a project from a pasted table',
    description:
      'Creates a project from CSV or TSV text, as pasting a table in the import panel does.',
    properties: { csv: text('The table, with its header row.') },
    required: ['csv'],
    call: (api, input) => api.pasteData(input.csv as string)
  },
  {
    name: 'join_to_basemap',
    title: 'Join a dataset to a basemap',
    description:
      'Joins a dataset to a catalogue basemap on one of its columns, through the gestures of the Données step. Ids come from read_state.',
    properties: {
      datasetId: text('Id of the dataset, from read_state.'),
      basemapId: text(
        'Id of the catalogue basemap, such as monde-countries-2024-medium.'
      ),
      column: text('Column naming the entities, such as a code or a name.')
    },
    required: ['datasetId', 'basemapId', 'column'],
    call: (api, input) =>
      api.joinToBasemap(
        input.datasetId as string,
        input.basemapId as string,
        input.column as string
      )
  },
  {
    name: 'set_basemap_style',
    title: 'Change the basemap style',
    description:
      'Changes the basemap style, and with it the render engine: blank-white draws with Deck.gl, a tiled style (monde-couleurs…) with MapLibre. Like the Habillage step, it offers no tiled style to a project on a catalogue basemap.',
    properties: {
      style: text('Style id, such as blank-white or monde-couleurs.')
    },
    required: ['style'],
    call: (api, input) => api.setBasemapStyle(input.style as string)
  },
  {
    name: 'create_visualization',
    title: 'Create a visualization',
    description:
      'Creates a visualization of a dataset (choropleth, proportional, categorical or bivariate) and computes its classes.',
    properties: {
      type: text('choropleth, proportional, categorical or bivariate.'),
      datasetId: text('Id of the dataset, from read_state.')
    },
    required: ['type', 'datasetId'],
    call: (api, input) =>
      api.createViz(input.type as string, input.datasetId as string)
  },
  {
    name: 'update_visualization',
    title: 'Change a visualization',
    description:
      'Changes a visualization: classification ({ method, numClasses }), modes, symbols, or any other field, which replaces the current one. Classes are then recomputed.',
    properties: {
      id: text('Id of the visualization, from read_state.'),
      patch: {
        type: 'object',
        description: 'Fields of the visualization configuration to set.'
      }
    },
    required: ['id', 'patch'],
    call: (api, input) =>
      api.updateViz(
        input.id as string,
        input.patch as Parameters<KhartisAgentApi['updateViz']>[1]
      )
  },
  {
    name: 'go_to_step',
    title: 'Show a step',
    description:
      'Shows the data, visualizations or styling step, as the step toolbar does, before clicking in it.',
    properties: { step: text('data, visualizations or styling.') },
    required: ['step'],
    call: (api, input) => api.goToStep(input.step as string)
  },
  {
    name: 'set_projection',
    title: 'Change the projection',
    description:
      'Applies a projection the Projection tool offers: under Deck.gl, one of the catalogue (equalEarth, naturalEarth1…), under MapLibre mercator or globe. A refusal lists the projections offered.',
    properties: {
      projection: text('Projection id, as read_state reports it.')
    },
    required: ['projection'],
    call: (api, input) => api.setProjection(input.projection as string)
  },
  {
    name: 'set_layer_visibility',
    title: 'Show or hide a layer',
    description:
      'Shows or hides a row of the Calques panel, a visualization primitive or a basemap layer. Ids come from read_state (layers).',
    properties: {
      id: text('Id of the row, from read_state.'),
      visible: { type: 'boolean' }
    },
    required: ['id', 'visible'],
    call: (api, input) =>
      api.setLayerVisibility(input.id as string, input.visible as boolean)
  },
  {
    name: 'move_layer',
    title: 'Move a layer',
    description:
      'Drags a row of the Calques panel to a position, 0 being the front, as the panel does. Groups of a tiled basemap have no drag handle.',
    properties: {
      id: text('Id of the row, from read_state.'),
      index: { type: 'integer', minimum: 0 }
    },
    required: ['id', 'index'],
    call: (api, input) =>
      api.moveLayer(input.id as string, input.index as number)
  }
];

function getModelContext(): ModelContext | null {
  const candidate = (document as Document & { modelContext?: unknown })
    .modelContext;
  return typeof candidate === 'object' &&
    candidate !== null &&
    typeof (candidate as Partial<ModelContext>).registerTool === 'function'
    ? (candidate as ModelContext)
    : null;
}

// The browser hands the result to the agent as JSON: a refusal keeps its
// message instead of becoming an opaque OperationError.
async function run(spec: ToolSpec, api: KhartisAgentApi, input: ToolInput) {
  try {
    return { ok: true, data: (await spec.call(api, input)) ?? null };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

/** Declares the API to WebMCP when the browser offers it; returns the undo. */
export function registerWebMcpTools(api: KhartisAgentApi): () => void {
  const modelContext = getModelContext();
  if (!modelContext) return () => undefined;

  const controller = new AbortController();
  const registrations = TOOLS.map(async (spec) =>
    modelContext.registerTool(
      {
        name: spec.name,
        title: spec.title,
        description: spec.description,
        inputSchema: {
          type: 'object',
          properties: spec.properties ?? {},
          required: spec.required ?? [],
          additionalProperties: false
        },
        annotations: { readOnlyHint: spec.readOnly ?? false },
        execute: (input) => run(spec, api, input ?? {})
      },
      { signal: controller.signal }
    )
  );
  // All the tools or none, as Chrome advises: a partial set misleads agents.
  void Promise.allSettled(registrations).then((results) => {
    const refused = results.find((result) => result.status === 'rejected');
    if (!refused) return;
    controller.abort();
    logger.warn('WebMCP refused the agent API tools', LogCategory.SYSTEM, {
      reason: (refused as PromiseRejectedResult).reason
    });
  });
  return () => controller.abort();
}
