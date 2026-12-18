/**
 * Development only. The agent API is unstable by contract: it changes as soon
 * as its shape proves wrong, and it is outside the project-format
 * compatibility promise (docs/API_AGENTS.md).
 */
import type { VisualizationConfig } from '$lib/features/commons/stores/visualization.store.svelte';
import type { PerfMeasure } from '$lib/features/commons/utils/perf-marks.utils';

/** What `whenIdle` still waits for. */
export type IdleCondition =
  | 'project'
  | 'save'
  | 'duckdb'
  | 'workers'
  | 'layers'
  | 'maplibre'
  | 'deck'
  | 'frames';

export interface IdleReport {
  idle: boolean;
  /** Time spent waiting. */
  ms: number;
  /** Present when `idle` is false. */
  waitingOn?: IdleCondition[];
}

/** What an action returns: the idle report, plus what the action created. */
export interface ActionReport extends IdleReport {
  moduleVersion: number;
  projectId?: string;
  datasetIds?: string[];
  visualizationId?: string;
}

export interface WhenIdleOptions {
  /** Gives up after this delay and reports what it still waits for. */
  timeoutMs?: number;
  /** DuckDB counts as idle once no query has run for this long. */
  quietMs?: number;
}

export interface StateOptions {
  /**
   * The persisted stores, from the serializers saving uses: `true` for all of
   * them, or the keys to keep (`globalUi`, `visualization`…).
   */
  stores?: boolean | string[];
}

export interface AgentLogEntry {
  id: number;
  /** Milliseconds since the page started loading. */
  at: number;
  level: 'error' | 'warning';
  source: 'console' | 'notification' | 'window' | 'promise';
  message: string;
  /** Identical consecutive entries are folded into the first one. */
  repeat?: number;
}

export interface KhartisAgentApi {
  readonly kind: 'khartis-agent-api';
  /** Increments each time hot module replacement installs a new instance. */
  readonly moduleVersion: number;
  /** When this instance was installed. */
  readonly loadedAt: string;
  whenIdle(options?: WhenIdleOptions): Promise<IdleReport>;
  state(options?: StateOptions): Promise<unknown>;
  errors(): AgentLogEntry[];
  perf(): PerfMeasure[];
  loadProject(source: string | Blob): Promise<ActionReport>;
  importFile(source: string | File): Promise<ActionReport>;
  pasteData(csv: string): Promise<ActionReport>;
  joinToBasemap(
    datasetId: string,
    basemapId: string,
    column: string
  ): Promise<ActionReport>;
  setBasemapStyle(style: string): Promise<ActionReport>;
  createViz(type: string, datasetId: string): Promise<ActionReport>;
  updateViz(
    id: string,
    patch: Partial<VisualizationConfig>
  ): Promise<ActionReport>;
  goToStep(step: string): Promise<ActionReport>;
  setProjection(projection: string): Promise<ActionReport>;
  setLayerVisibility(id: string, visible: boolean): Promise<ActionReport>;
  moveLayer(id: string, index: number): Promise<ActionReport>;
}
