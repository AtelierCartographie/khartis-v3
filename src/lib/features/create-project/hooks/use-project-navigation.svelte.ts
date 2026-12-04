import type {
  NavigateAfterActionOptions,
  ProjectNavigation,
  ProjectNavigationOptions
} from '../types/navigation.types';
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { createProjectActions } from '$lib/features/commons/stores/create-project.store.svelte';
import {
  globalActions,
  globalState
} from '$lib/features/commons/stores/global.svelte';
import { visualizationStore } from '$lib/features/commons/stores/visualization.store.svelte';
import { ToolbarStep } from '$lib/features/commons/types/global';

export type {
  NavigateAfterActionOptions,
  ProjectNavigation,
  ProjectNavigationOptions
} from '../types/navigation.types';

function showOpenedProjectLayout(): void {
  globalActions.setSelectedTool(undefined);
  globalActions.setNavigationState(
    visualizationStore.visualizations.length > 0
      ? ToolbarStep.Styling
      : ToolbarStep.Data
  );
  globalActions.resetPageZoom();
}

export function useProjectNavigation(
  options: ProjectNavigationOptions
): ProjectNavigation {
  async function navigateAfterAction(
    navigation: NavigateAfterActionOptions = {}
  ): Promise<void> {
    if (navigation.showLayout) showOpenedProjectLayout();
    globalState.isCreateProjectModalOpen = false;
    createProjectActions.resetAllTabs();
    options.onClose?.();
    await goto(resolve('/'), { replace: true });
  }

  return { navigateAfterAction };
}
