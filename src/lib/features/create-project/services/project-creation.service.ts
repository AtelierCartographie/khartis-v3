import {
  createProjectActions,
  createProjectState
} from '$lib/features/commons/stores/create-project.store.svelte';
import { projectStore } from '$lib/features/commons/stores/project.store.svelte';
import { projectsStore } from '$lib/features/commons/stores/projects.store.svelte';
import { sanitizeProjectName } from '$lib/features/commons/utils/sanitize.utils';
import { m } from '$lib/paraglide/messages';
import { getValidImportFiles } from './import-readiness.service';

function getNextProjectName(): string {
  const existingNames = new Set(projectsStore.projects.map((p) => p.name));
  let number = 1;
  let candidate = m.project_default_name({ number });
  while (existingNames.has(candidate)) {
    number++;
    candidate = m.project_default_name({ number });
  }
  return candidate;
}

/**
 * What « Créer le projet » does with the files the modal prepared: names the
 * project (the name typed, else the next free default name), creates it with
 * the valid files, and hands them over.
 */
export async function createProjectFromPreparedFiles(): Promise<void> {
  const { projectName, uploadedFiles } = createProjectState.newProject;
  const safeName = sanitizeProjectName(
    projectName.trim() || getNextProjectName()
  );
  const files = getValidImportFiles(uploadedFiles);

  createProjectActions.setProjectName(safeName);
  await projectStore.createProject(safeName, files);
  createProjectActions.handOverUploadedFiles(files);
  await projectsStore.refresh();
}
