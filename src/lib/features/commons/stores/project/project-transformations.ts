import type {
  ColumnTransformation,
  UploadedFile
} from '../../types/create-project.types';
import type { ProjectStateContainer } from './project-state.svelte';
import { getSourceFileIndex } from './project-files';
import { markDirtyAndSave } from './project-persistence';
import { detachTablesFrom } from '../../utils/dataset-attachment.utils';

export async function addColumnTransformation(
  container: ProjectStateContainer,
  fileId: string,
  transformation: ColumnTransformation
): Promise<void> {
  const fileIndex = getSourceFileIndex(container, fileId);
  if (fileIndex === -1) return;

  const project = container._state.currentProject!;
  const file = project.data.sourceFiles[fileIndex];
  const updatedTransformations = [
    ...(file.columnTransformations ?? []),
    transformation
  ];

  const updatedFiles = [...project.data.sourceFiles];
  updatedFiles[fileIndex] = {
    ...file,
    columnTransformations: updatedTransformations
  };

  container._state.currentProject = {
    ...project,
    data: { ...project.data, sourceFiles: updatedFiles }
  };

  await markDirtyAndSave(container);
}

export async function clearColumnTransformations(
  container: ProjectStateContainer,
  fileId: string,
  options?: Pick<
    UploadedFile,
    'duckdbTableName' | 'joinedBasemap' | 'geoColumn' | 'gpsMode' | 'gpsColumns'
  >
): Promise<void> {
  const fileIndex = getSourceFileIndex(container, fileId);
  if (fileIndex === -1) return;

  const project = container._state.currentProject!;
  // Resetting a geo file undoes its enrichments, so its tables detach.
  const updatedFiles = detachTablesFrom(project.data.sourceFiles, fileId);
  updatedFiles[fileIndex] = {
    ...updatedFiles[fileIndex],
    columnTransformations: [],
    deletedRowIds: [],
    enrichmentSnapshot: undefined,
    joinedColumnOrigins: undefined,
    ...(options?.duckdbTableName
      ? { duckdbTableName: options.duckdbTableName }
      : {}),
    ...('joinedBasemap' in (options ?? {})
      ? { joinedBasemap: options?.joinedBasemap }
      : {}),
    ...('geoColumn' in (options ?? {})
      ? { geoColumn: options?.geoColumn }
      : {}),
    ...('gpsMode' in (options ?? {}) ? { gpsMode: options?.gpsMode } : {}),
    ...('gpsColumns' in (options ?? {})
      ? { gpsColumns: options?.gpsColumns }
      : {})
  };

  container._state.currentProject = {
    ...project,
    data: { ...project.data, sourceFiles: updatedFiles }
  };

  await markDirtyAndSave(container);
}

export async function clearFileJoin(
  container: ProjectStateContainer,
  fileId: string
): Promise<void> {
  const fileIndex = getSourceFileIndex(container, fileId);
  if (fileIndex === -1) return;

  const project = container._state.currentProject!;
  const updatedFiles = [...project.data.sourceFiles];
  updatedFiles[fileIndex] = {
    ...updatedFiles[fileIndex],
    joinedBasemap: undefined,
    geoColumn: undefined,
    gpsMode: undefined,
    gpsColumns: undefined,
    joinCorrections: undefined
  };

  container._state.currentProject = {
    ...project,
    data: { ...project.data, sourceFiles: updatedFiles }
  };

  await markDirtyAndSave(container);
}

export async function updateFileJoinedBasemap(
  container: ProjectStateContainer,
  fileId: string,
  joinedBasemap: string
): Promise<void> {
  const fileIndex = getSourceFileIndex(container, fileId);
  if (fileIndex === -1) return;

  const project = container._state.currentProject!;
  const updatedFiles = [...project.data.sourceFiles];
  updatedFiles[fileIndex] = {
    ...updatedFiles[fileIndex],
    joinedBasemap
  };

  container._state.currentProject = {
    ...project,
    data: { ...project.data, sourceFiles: updatedFiles }
  };

  await markDirtyAndSave(container);
}

export async function updateFileCsvOptions(
  container: ProjectStateContainer,
  fileId: string,
  csvOptions: UploadedFile['csvOptions']
): Promise<void> {
  const fileIndex = getSourceFileIndex(container, fileId);
  if (fileIndex === -1) return;

  const project = container._state.currentProject!;
  const updatedFiles = [...project.data.sourceFiles];
  updatedFiles[fileIndex] = { ...updatedFiles[fileIndex], csvOptions };

  container._state.currentProject = {
    ...project,
    data: { ...project.data, sourceFiles: updatedFiles }
  };

  await markDirtyAndSave(container);
}

export async function updateFileSpreadsheetOptions(
  container: ProjectStateContainer,
  fileId: string,
  spreadsheetOptions: UploadedFile['spreadsheetOptions']
): Promise<void> {
  const fileIndex = getSourceFileIndex(container, fileId);
  if (fileIndex === -1) return;

  const project = container._state.currentProject!;
  const updatedFiles = [...project.data.sourceFiles];
  updatedFiles[fileIndex] = { ...updatedFiles[fileIndex], spreadsheetOptions };

  container._state.currentProject = {
    ...project,
    data: { ...project.data, sourceFiles: updatedFiles }
  };

  await markDirtyAndSave(container);
}

export async function addDeletedRows(
  container: ProjectStateContainer,
  fileId: string,
  rowIds: number[]
): Promise<void> {
  const fileIndex = getSourceFileIndex(container, fileId);
  if (fileIndex === -1) {
    return;
  }

  const project = container._state.currentProject!;
  const file = project.data.sourceFiles[fileIndex];
  const existingDeleted = file.deletedRowIds ?? [];
  const newDeletedIds = [...new Set([...existingDeleted, ...rowIds])];

  const updatedFiles = [...project.data.sourceFiles];
  updatedFiles[fileIndex] = {
    ...file,
    deletedRowIds: newDeletedIds
  };

  container._state.currentProject = {
    ...project,
    data: { ...project.data, sourceFiles: updatedFiles }
  };

  await markDirtyAndSave(container);
}
