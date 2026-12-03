import {
  MAX_CATEGORY_COLOR_CLASSES,
  type VizSuggestion
} from '$lib/features/commons/services/viz-suggester.service';
import type { VisualizationOriginMode } from '$lib/features/commons/stores/visualization.store.svelte';

type SuggestionSignatureSource = Pick<
  VizSuggestion,
  'id' | 'nbColumns' | 'columns' | 'geometries' | 'semioTypes'
>;

interface AutoApplySuggestionOptions {
  hasPersistedSuggestionKey?: boolean;
  /** The dataset's columns changed since its suggestions were first shown. */
  datasetColumnsChanged?: boolean;
  suggestionCount: number;
  visualizationCount: number;
  targetVisualizationOriginMode: VisualizationOriginMode;
}

interface ResolveDisplayedSuggestionKeyOptions {
  selectedSuggestionKey?: string;
  persistedSuggestionKey?: string;
  matchedSuggestionKey?: string;
  originMode?: VisualizationOriginMode;
}

interface ResolveSuggestionCardActionOptions {
  displayedSuggestionKey?: string;
  originSuggestionKey?: string;
  originMode?: VisualizationOriginMode;
  hasRestoreState?: boolean;
  isTargetActive?: boolean;
}

interface IncludePersistedSuggestionOptions {
  hasAppliedSuggestionState?: boolean;
  hasPersistedSuggestionKey?: boolean;
  originMode?: VisualizationOriginMode;
}

export function getSuggestionSignature(
  suggestion: SuggestionSignatureSource
): string {
  return [
    suggestion.id,
    suggestion.nbColumns,
    (suggestion.columns ?? []).join('|'),
    suggestion.geometries.join('|'),
    suggestion.semioTypes.join('|')
  ].join('::');
}

export function parseSuggestionSignature(
  signature: string | undefined
): VizSuggestion | undefined {
  if (!signature) {
    return undefined;
  }

  const [id, nbColumnsText, columnsText, geometriesText, semioTypesText] =
    signature.split('::');

  if (
    !id ||
    nbColumnsText === undefined ||
    columnsText === undefined ||
    geometriesText === undefined ||
    semioTypesText === undefined
  ) {
    return undefined;
  }

  const nbColumns = Number(nbColumnsText);
  if (!Number.isFinite(nbColumns)) {
    return undefined;
  }

  return {
    id,
    label: id,
    nbColumns,
    columns: columnsText ? columnsText.split('|') : [],
    geometries: geometriesText
      ? (geometriesText.split('|') as VizSuggestion['geometries'])
      : [],
    semioTypes: semioTypesText
      ? (semioTypesText.split('|') as VizSuggestion['semioTypes'])
      : []
  };
}

export function includePersistedSuggestion(
  suggestions: VizSuggestion[],
  suggestionKey: string | undefined,
  dataGeometry?: VizSuggestion['dataGeometry']
): VizSuggestion[] {
  if (!suggestionKey) {
    return suggestions;
  }

  if (
    suggestions.some(
      (suggestion) => getSuggestionSignature(suggestion) === suggestionKey
    )
  ) {
    return suggestions;
  }

  const persistedSuggestion = parseSuggestionSignature(suggestionKey);
  if (!persistedSuggestion) {
    return suggestions;
  }

  return [{ ...persistedSuggestion, dataGeometry }, ...suggestions];
}

export function shouldIncludePersistedSuggestion({
  hasAppliedSuggestionState = false,
  hasPersistedSuggestionKey = false,
  originMode
}: IncludePersistedSuggestionOptions): boolean {
  if (!hasPersistedSuggestionKey) {
    return false;
  }

  if (originMode === 'auto-suggestion' || originMode === 'manual-suggestion') {
    return true;
  }

  return originMode === 'manual-blank' && hasAppliedSuggestionState;
}

export function resolveSuggestionCardAction(
  currentSuggestion: string | ResolveSuggestionCardActionOptions | undefined,
  nextSuggestion: SuggestionSignatureSource
): 'apply' | 'clear' {
  const nextSuggestionKey = getSuggestionSignature(nextSuggestion);
  const displayedSuggestionKey =
    typeof currentSuggestion === 'string'
      ? currentSuggestion
      : currentSuggestion?.displayedSuggestionKey;

  if (
    typeof currentSuggestion !== 'string' &&
    currentSuggestion?.isTargetActive === false
  ) {
    return 'apply';
  }

  if (displayedSuggestionKey === nextSuggestionKey) {
    return 'clear';
  }

  if (
    typeof currentSuggestion !== 'string' &&
    currentSuggestion?.hasRestoreState &&
    (currentSuggestion.originMode === undefined ||
      currentSuggestion.originMode === 'auto-suggestion' ||
      currentSuggestion.originMode === 'manual-suggestion') &&
    currentSuggestion.originSuggestionKey === nextSuggestionKey
  ) {
    return 'clear';
  }

  return 'apply';
}

/**
 * A visualization the user has not touched follows the top suggestion. A
 * restored one keeps its suggestion, unless the dataset's columns changed
 * since (a column retyped in the data step, a column added or renamed).
 */
export function shouldAutoApplySuggestion({
  hasPersistedSuggestionKey = false,
  datasetColumnsChanged = false,
  suggestionCount,
  visualizationCount,
  targetVisualizationOriginMode
}: AutoApplySuggestionOptions): boolean {
  return (
    (!hasPersistedSuggestionKey || datasetColumnsChanged) &&
    suggestionCount > 0 &&
    visualizationCount === 1 &&
    targetVisualizationOriginMode === 'auto-suggestion'
  );
}

export function resolveDisplayedSuggestionKey({
  selectedSuggestionKey,
  persistedSuggestionKey,
  matchedSuggestionKey,
  originMode
}: ResolveDisplayedSuggestionKeyOptions): string | undefined {
  if (selectedSuggestionKey) return selectedSuggestionKey;
  if (originMode === 'manual-blank' || originMode === 'custom') {
    return undefined;
  }
  if (persistedSuggestionKey) return persistedSuggestionKey;
  return matchedSuggestionKey;
}

export interface ClearedSuggestion {
  visualizationId: string;
  suggestion: VizSuggestion;
  index: number;
}

/**
 * Keeps a just-cleared suggestion card at its place in the list. Clearing
 * drops the suggestion key from the visualization origin, so a card that was
 * listed only from that key would otherwise vanish.
 */
export function keepClearedSuggestion(
  suggestions: VizSuggestion[],
  cleared: ClearedSuggestion | undefined,
  visualizationId: string | undefined
): VizSuggestion[] {
  if (!cleared || cleared.visualizationId !== visualizationId) {
    return suggestions;
  }

  const clearedKey = getSuggestionSignature(cleared.suggestion);
  if (
    suggestions.some(
      (suggestion) => getSuggestionSignature(suggestion) === clearedKey
    )
  ) {
    return suggestions;
  }

  const index = Math.min(Math.max(cleared.index, 0), suggestions.length);
  return [
    ...suggestions.slice(0, index),
    cleared.suggestion,
    ...suggestions.slice(index)
  ];
}

const firstSeenColumnSignatures = new Map<string, string>();

export function getDatasetColumnSignature(
  columns: ReadonlyArray<{ name: string; type?: string }>
): string {
  return columns
    .map((column) => `${column.name}:${column.type ?? ''}`)
    .join('|');
}

/**
 * Whether the dataset's columns differ from the first ones its suggestions
 * were computed on in this session. The first call records that baseline, so
 * a project reopened later starts from its restored columns.
 */
export function haveDatasetColumnsChanged(
  datasetId: string,
  columnSignature: string
): boolean {
  const firstSeen = firstSeenColumnSignatures.get(datasetId);
  if (firstSeen === undefined) {
    firstSeenColumnSignatures.set(datasetId, columnSignature);
    return false;
  }
  return firstSeen !== columnSignature;
}

interface DatasetForEmptySuggestions {
  geoColumn?: string;
  geoDetection?: { suggestedPrimaryGeoColumn?: { columnName: string } };
  columns?: Array<{ name: string; type: string; stats?: { uniques?: number } }>;
}

export interface OverCategorizedTextColumn {
  name: string;
  categories: number;
}

/** First text variable with too many categories to be suggested as categories. */
export function findOverCategorizedTextColumn(
  dataset: DatasetForEmptySuggestions | null | undefined
): OverCategorizedTextColumn | undefined {
  // The column the data is joined by identifies places, it is no variable.
  const joinColumn =
    dataset?.geoColumn ??
    dataset?.geoDetection?.suggestedPrimaryGeoColumn?.columnName;
  const column = (dataset?.columns ?? []).find(
    (candidate) =>
      candidate.type === 'text' &&
      !candidate.name.startsWith('__') &&
      candidate.name !== joinColumn &&
      (candidate.stats?.uniques ?? 0) > MAX_CATEGORY_COLOR_CLASSES
  );
  return column
    ? { name: column.name, categories: column.stats?.uniques ?? 0 }
    : undefined;
}

export { MAX_CATEGORY_COLOR_CLASSES };
