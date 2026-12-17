import {
  globalActions,
  globalState
} from '$lib/features/commons/stores/global.svelte';
import {
  StylingTools,
  type ToolbarStep,
  VisualizationTools
} from '$lib/features/commons/types/global';

const STYLING_TOOL_IDS: readonly (StylingTools | VisualizationTools)[] = [
  StylingTools.Format,
  StylingTools.Legend,
  StylingTools.GeoIndications,
  StylingTools.Annotations,
  StylingTools.ColorBlindness
];

function isStylingTool(
  tool: StylingTools | VisualizationTools | undefined
): tool is StylingTools {
  return tool !== undefined && STYLING_TOOL_IDS.includes(tool);
}

export function closeSelectedToolPanel(): void {
  const selectedTool = globalState.selectedTool;

  globalActions.setSelectedTool(undefined);

  if (isStylingTool(selectedTool)) {
    globalActions.restorePagePan();
  }
}

/** Opens a step as the step toolbar does: the open tool panel closes first. */
export function openStep(step: ToolbarStep): void {
  closeSelectedToolPanel();
  globalActions.setNavigationState(step);
}

export function selectTool(tool?: StylingTools | VisualizationTools): void {
  const selectedTool = globalState.selectedTool;

  if (!tool || selectedTool === tool) {
    closeSelectedToolPanel();
  } else {
    if (isStylingTool(selectedTool)) {
      globalActions.restorePagePan();
    }

    globalActions.setSelectedTool(tool);
  }
}
