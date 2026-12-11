import {
  sweepStorageGarbage,
  type KhartisProject,
  type ProjectData,
  type ListedProjectMetadata
} from '$lib/features/project-management';
import { LogCategory, logger } from '../utils/logger';
import { persistenceRegistry } from '$lib/features/project-management/core';
import { shouldSkipLastProjectRestore } from '../utils/pwa-reset';
import type {
  ColumnTransformation,
  UploadedFile
} from '../types/create-project.types';
import {
  addColumnTransformation as addColumnTransformationFn,
  addDeletedRows as addDeletedRowsFn,
  addFilesToProject as addFilesToProjectFn,
  addVirtualSourceFile as addVirtualSourceFileFn,
  clearColumnTransformations as clearColumnTransformationsFn,
  clearProject as clearProjectFn,
  createProject as createProjectFn,
  createProjectState,
  deleteProject as deleteProjectFn,
  duplicateProject as duplicateProjectFn,
  exportProject as exportProjectFn,
  importProject as importProjectFn,
  listProjects as listProjectsFn,
  loadLastProject as loadLastProjectFn,
  loadProject as loadProjectFn,
  markDirty as markDirtyFn,
  type ProjectStateContainer,
  removeFileFromProject as removeFileFromProjectFn,
  renameFile as renameFileFn,
  saveCurrentProject as saveCurrentProjectFn,
  type SaveCurrentProjectOptions,
  updateFileCsvOptions as updateFileCsvOptionsFn,
  updateFileSpreadsheetOptions as updateFileSpreadsheetOptionsFn,
  updateFileJoinedBasemap as updateFileJoinedBasemapFn,
  clearFileJoin as clearFileJoinFn
} from './project';

const STORAGE_SWEEP_IDLE_TIMEOUT_MS = 10_000;

function scheduleStorageSweep(): void {
  const sweep = () => {
    sweepStorageGarbage().catch((error: unknown) => {
      logger.warn(
        'Failed to sweep unreferenced project files',
        LogCategory.PERSISTENCE,
        error
      );
    });
  };

  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(sweep, { timeout: STORAGE_SWEEP_IDLE_TIMEOUT_MS });
  } else {
    setTimeout(sweep, STORAGE_SWEEP_IDLE_TIMEOUT_MS);
  }
}

function createProjectStore() {
  const state = $state(createProjectState());
  let initPromise: Promise<void> | undefined;

  const container: ProjectStateContainer = {
    _state: state
  };

  persistenceRegistry.setSaveCallback(() => saveCurrentProject());
  persistenceRegistry.setStatusCallback((status) => {
    state.isDirty = status.isDirty;
    if (status.lastSaved) {
      state.lastSaved = new Date(status.lastSaved);
    }
  });
  persistenceRegistry.updateSavePolicy({
    enabled: state.autoSaveEnabled,
    debounceInterval: state.autoSaveInterval
  });

  async function initialize(): Promise<void> {
    state.isLoading = true;
    try {
      if (!shouldSkipLastProjectRestore()) {
        await loadLastProjectFn(container);
      }
    } finally {
      state.isLoading = false;
      state.isInitialized = true;
      scheduleStorageSweep();
    }
  }

  async function waitForInit(): Promise<void> {
    if (initPromise) {
      await initPromise;
    }
  }

  async function addFilesToProject(newFiles: UploadedFile[]): Promise<void> {
    return addFilesToProjectFn(container, newFiles);
  }

  function addVirtualSourceFile(file: UploadedFile): void {
    addVirtualSourceFileFn(container, file);
    markAsDirty();
  }

  async function removeFileFromProject(fileId: string): Promise<void> {
    return removeFileFromProjectFn(container, fileId);
  }

  async function renameFile(fileId: string, newName: string): Promise<void> {
    return renameFileFn(container, fileId, newName);
  }

  async function addColumnTransformation(
    fileId: string,
    transformation: ColumnTransformation
  ): Promise<void> {
    return addColumnTransformationFn(container, fileId, transformation);
  }

  async function clearColumnTransformations(
    fileId: string,
    options?: Pick<
      UploadedFile,
      | 'duckdbTableName'
      | 'joinedBasemap'
      | 'geoColumn'
      | 'gpsMode'
      | 'gpsColumns'
    >
  ): Promise<void> {
    return clearColumnTransformationsFn(container, fileId, options);
  }

  async function clearFileJoin(fileId: string): Promise<void> {
    return clearFileJoinFn(container, fileId);
  }

  async function updateFileJoinedBasemap(
    fileId: string,
    joinedBasemap: string
  ): Promise<void> {
    return updateFileJoinedBasemapFn(container, fileId, joinedBasemap);
  }

  async function updateFileCsvOptions(
    fileId: string,
    csvOptions: UploadedFile['csvOptions']
  ): Promise<void> {
    return updateFileCsvOptionsFn(container, fileId, csvOptions);
  }

  async function updateFileSpreadsheetOptions(
    fileId: string,
    spreadsheetOptions: UploadedFile['spreadsheetOptions']
  ): Promise<void> {
    return updateFileSpreadsheetOptionsFn(
      container,
      fileId,
      spreadsheetOptions
    );
  }

  async function addDeletedRows(
    fileId: string,
    rowIds: number[]
  ): Promise<void> {
    return addDeletedRowsFn(container, fileId, rowIds);
  }

  async function createProject(
    name: string,
    files: UploadedFile[]
  ): Promise<void> {
    return createProjectFn(container, name, files);
  }

  async function loadProject(id: string): Promise<void> {
    return loadProjectFn(container, id);
  }

  async function saveCurrentProject(
    options?: SaveCurrentProjectOptions
  ): Promise<void> {
    return saveCurrentProjectFn(container, options);
  }

  async function deleteProject(id: string): Promise<void> {
    return deleteProjectFn(container, id);
  }

  async function duplicateProject(
    id: string,
    newName?: string
  ): Promise<string> {
    return duplicateProjectFn(container, id, newName);
  }

  async function listProjects(): Promise<ListedProjectMetadata[]> {
    return listProjectsFn();
  }

  async function exportProject(customName?: string): Promise<void> {
    return exportProjectFn(container, customName);
  }

  async function importProject(file: File): Promise<void> {
    return importProjectFn(container, file);
  }

  function markAsDirty(): void {
    markDirtyFn(container);
  }

  function updateProjectName(name: string): void {
    if (!state.currentProject) {
      return;
    }

    state.currentProject.manifest.name = name;
    state.currentProject.manifest.updatedAt = new Date();
    markAsDirty();
  }

  function updateProjectData(data: Partial<ProjectData>): void {
    if (!state.currentProject) {
      return;
    }

    state.currentProject.data = {
      ...state.currentProject.data,
      ...data
    };
    state.currentProject.manifest.updatedAt = new Date();
    markAsDirty();
  }

  async function clearProject(): Promise<void> {
    return clearProjectFn(container);
  }

  if (typeof window !== 'undefined') {
    initPromise = initialize();
  }

  return {
    waitForInit,
    get currentProject(): KhartisProject | undefined {
      return state.currentProject;
    },
    get projectName(): string {
      return state.currentProject?.manifest.name || '';
    },
    get isDirty(): boolean {
      return state.isDirty;
    },
    get isInitialized(): boolean {
      return state.isInitialized;
    },
    get isLoading(): boolean {
      return state.isLoading;
    },
    addFilesToProject,
    addVirtualSourceFile,
    removeFileFromProject,
    renameFile,
    addColumnTransformation,
    clearColumnTransformations,
    updateFileJoinedBasemap,
    clearFileJoin,
    updateFileCsvOptions,
    updateFileSpreadsheetOptions,
    addDeletedRows,
    createProject,
    loadProject,
    saveCurrentProject,
    deleteProject,
    duplicateProject,
    listProjects,
    exportProject,
    importProject,
    markAsDirty,
    updateProjectName,
    updateProjectData,
    clearProject
  };
}

export const projectStore = createProjectStore();
