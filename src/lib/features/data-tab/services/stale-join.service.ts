import {
  dataTabActions,
  dataTabState
} from '$lib/features/commons/stores/data-tab.store.svelte';
import { datasetsStore } from '$lib/features/commons/stores/datasets.store.svelte';
import { projectStore } from '$lib/features/commons/stores/project.store.svelte';
import { duckDBOrchestrator } from '$lib/features/duckdb/orchestrator/orchestrator.svelte';

interface ClearJoinOnMissingColumnsOptions {
  sourceFileId: string;
  datasetId: string;
  columnNames: ReadonlySet<string>;
}

/**
 * Drops the join of a dataset whose join column or GPS columns no longer exist,
 * as after a re-import with other options. The join lives in the source file,
 * the datasets store and the DuckDB orchestrator, and the persisted state is
 * resolved from all three, so each copy is cleared.
 *
 * @returns whether a join was cleared.
 */
export async function clearJoinOnMissingColumns(
  options: ClearJoinOnMissingColumnsOptions
): Promise<boolean> {
  const { sourceFileId, datasetId, columnNames } = options;
  const isMissing = (column?: string | null): boolean =>
    Boolean(column) && !columnNames.has(column!);

  const geolocation = dataTabState.geolocation;
  const linkedColumnMissing = isMissing(geolocation.linkedVariableName);
  const gpsSelectionMissing =
    isMissing(geolocation.latitudeColumn) ||
    isMissing(geolocation.longitudeColumn);
  if (linkedColumnMissing || gpsSelectionMissing) {
    dataTabActions.setGeolocationState({
      ...(linkedColumnMissing
        ? { linkedVariable: null, linkedVariableName: '' }
        : {}),
      ...(gpsSelectionMissing
        ? { latitudeColumn: undefined, longitudeColumn: undefined }
        : {})
    });
  }

  const file = projectStore.currentProject?.data.sourceFiles.find(
    (candidate) => candidate.id === sourceFileId
  );
  const dataset = datasetsStore.datasets.find(
    (candidate) => candidate.id === datasetId
  );
  const duckDataset =
    duckDBOrchestrator.getDatasetBySourceFile(sourceFileId) ??
    duckDBOrchestrator.getDataset(datasetId);

  const geoColumn =
    duckDataset?.geoColumn ?? dataset?.geoColumn ?? file?.geoColumn;
  const gpsColumns = duckDataset?.gpsColumns ?? file?.gpsColumns;
  const joinColumnMissing =
    isMissing(geoColumn) ||
    isMissing(gpsColumns?.lat) ||
    isMissing(gpsColumns?.lon);

  if (linkedColumnMissing || joinColumnMissing) {
    dataTabActions.clearJoinStats();
  }
  if (!joinColumnMissing) {
    return false;
  }

  if (duckDataset) {
    duckDBOrchestrator.updateDatasetJoinInfo(duckDataset.id, {
      joinedBasemap: undefined,
      geoColumn: undefined,
      gpsMode: false,
      gpsColumns: undefined
    });
  }
  datasetsStore.clearDatasetJoin(datasetId);
  await projectStore.clearFileJoin(sourceFileId);
  return true;
}
