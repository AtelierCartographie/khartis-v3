import { readPerfMeasures } from '$lib/features/commons/utils/perf-marks.utils';
import { readErrorLog, startErrorLog } from './error-log.svelte';
import type { KhartisAgentApi } from './types';
import { registerWebMcpTools } from './webmcp';

/** The build guard of vite.config.ts fails a build that contains this name. */
export const AGENT_API_KIND = 'khartis-agent-api';

type Runtime = typeof import('./runtime');

let runtimePromise: Promise<Runtime> | undefined;
let unregisterWebMcpTools = (): void => undefined;

// The runtime reaches the stores. Loaded at the first call, once the app has
// started, it never changes the order in which the app's own modules run.
function loadRuntime(): Promise<Runtime> {
  runtimePromise ??= import('./runtime');
  return runtimePromise;
}

/** Development only: puts the agent API on `window.__khartis`. */
export function installAgentApi(): void {
  const moduleVersion = (window.__khartis?.moduleVersion ?? 0) + 1;
  startErrorLog();

  const api: KhartisAgentApi = {
    kind: AGENT_API_KIND,
    moduleVersion,
    loadedAt: new Date().toISOString(),
    whenIdle: async (options) => (await loadRuntime()).whenIdle(options),
    state: async (options) => (await loadRuntime()).readState(options),
    errors: () => readErrorLog(),
    perf: () => readPerfMeasures(),
    loadProject: async (source) => (await loadRuntime()).loadProject(source),
    importFile: async (source) => (await loadRuntime()).importFile(source),
    pasteData: async (csv) => (await loadRuntime()).pasteData(csv),
    joinToBasemap: async (datasetId, basemapId, column) =>
      (await loadRuntime()).joinToBasemap(datasetId, basemapId, column),
    setBasemapStyle: async (style) =>
      (await loadRuntime()).setBasemapStyle(style),
    createViz: async (type, datasetId) =>
      (await loadRuntime()).createViz(type, datasetId),
    updateViz: async (id, patch) => (await loadRuntime()).updateViz(id, patch),
    goToStep: async (step) => (await loadRuntime()).goToStep(step),
    setProjection: async (projection) =>
      (await loadRuntime()).setProjection(projection),
    setLayerVisibility: async (id, visible) =>
      (await loadRuntime()).setLayerVisibility(id, visible),
    moveLayer: async (id, index) => (await loadRuntime()).moveLayer(id, index)
  };
  window.__khartis = Object.freeze(api);
  unregisterWebMcpTools();
  unregisterWebMcpTools = registerWebMcpTools(api);
}

if (import.meta.hot) {
  import.meta.hot.accept();
  // A module the API reaches was hot-replaced: this new instance takes over,
  // and moduleVersion tells the agent that the app's modules changed.
  if (import.meta.hot.data.installed) installAgentApi();
  import.meta.hot.dispose((data) => {
    data.installed = true;
    unregisterWebMcpTools();
  });
}
