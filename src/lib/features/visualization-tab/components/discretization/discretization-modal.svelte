<script lang="ts">
  import {
    claimFloatingPanel,
    floatingPanelIn,
    floatingPanelOut
  } from '$lib/features/commons/utils/floating-panel.svelte';
  import PanelHeader from '$lib/features/commons/components/panel-header.svelte';
  import { EVENT, KEY } from '$lib/features/commons/constants/dom.constants';
  import { portal } from '$lib/features/commons/utils/portal';
  import { scrollShadows } from '$lib/features/commons/utils/scroll-shadows';
  import {
    MAIN_TOOLBAR_ID,
    readToolbarPanelRight,
    resolveToolbarPanelWidthFromClassName
  } from '$lib/features/commons/utils/toolbar-width.utils';
  import * as m from '$lib/paraglide/messages';
  import DiscretizationPanel from './discretization-panel.svelte';
  import {
    type ClassificationConfig,
    ClassificationMethod,
    type PrimitiveFilter,
    type VisualizationConfig
  } from '$lib/features/commons/stores/visualization.store.svelte';
  import { resolveValueScopeClause } from '$lib/features/commons/services/row-scope.service';
  import {
    computeDivergingSplit,
    isDateDataMethod,
    isDivergingBreakpoint
  } from '$lib/features/commons/services/classification.service';
  import {
    resolveClassificationPatternConfig,
    resolveClassPatterns
  } from '$lib/features/commons/services/pattern-palette.service';
  import { buildClassPatternSvgBackground } from '$lib/features/commons/components/palette-popover/palette.constants';
  import {
    DEFAULT_CLASSIFICATION_CLASS_COUNT,
    type ShapeType,
    SLIDER_DEBOUNCE_MS
  } from '$lib/features/commons/constants/visualization.constants';
  import { datasetsStore } from '$lib/features/commons/stores/datasets.store.svelte';
  import { facetsStore, SCALE_MODE } from '../../adapters/facets-adapter';
  import { tick, untrack } from 'svelte';
  import type { DiscretizationNote } from '$lib/features/commons/utils/discretization.utils';
  import {
    DEFAULT_DISCRETIZATION_CLASS_COUNT_MAX,
    isQ6ContractHonoured,
    normalizeClassificationMethod,
    resolveBreakpointLowerClassCount,
    resolveComputedClassCount,
    resolveDiscretizationNote,
    resolveHeadTailClassCountMax,
    resolveRequestedClassCount
  } from '$lib/features/commons/utils/discretization.utils';
  import {
    createExclusiveContextualSurfaceId,
    engageExclusiveContextualSurface
  } from '$lib/features/commons/utils/contextual-surface-coordinator';
  import {
    type ClassificationBreaksComputation,
    computeClassificationBreaks,
    resolveClassificationBreakColors
  } from '../../hooks/use-classification-breaks.svelte';
  import {
    type CalendarPrecision,
    type CalendarStep,
    formatCalendarBoundary,
    inferCalendarGranularity,
    listCalendarStepOptions,
    parseCalendarBoundary
  } from '$lib/features/commons/utils/calendar-breaks.utils';
  import { resolveLocale } from '$lib/features/commons/utils/format.utils';
  import {
    formatCalendarStepName,
    toCalendarStepId
  } from './discretization.utils';

  const DAY_MS = 86_400_000;

  interface MethodSelection {
    method: ClassificationMethod;
    numClasses: number;
  }

  interface ClassBreak {
    min: number;
    max: number;
    count: number;
    color: string;
  }

  interface SizePreview {
    shape: ShapeType;
    minSize: number;
    maxSize: number;
  }

  interface BinFillStrategy {
    mode: 'unique' | 'classes';
    colors: string[];
  }

  interface Props {
    open?: boolean;
    visualization?: VisualizationConfig;
    primitive: PrimitiveFilter;
    classification?: ClassificationConfig;
    valueColumn?: string;
    showBreakpointControls?: boolean;
    role?: 'fill' | 'stroke' | 'size';
    sizePreview?: SizePreview;
    binFillStrategy?: BinFillStrategy;
    onclose?: () => void;
    onchange?: (classification: Partial<ClassificationConfig>) => void;
  }

  let {
    open = $bindable(false),
    visualization,
    primitive,
    classification: classificationOverride,
    valueColumn,
    showBreakpointControls = true,
    role = 'fill',
    sizePreview,
    binFillStrategy,
    onclose,
    onchange
  }: Props = $props();

  const activeClassification = $derived<ClassificationConfig | undefined>(
    classificationOverride
  );
  const activeValueColumn = $derived(valueColumn);
  const pooledColumnNames = $derived(
    facetsStore.enabled &&
      facetsStore.scaleMode === SCALE_MODE.SHARED &&
      facetsStore.baseVisualizationId === visualization?.id &&
      activeValueColumn &&
      facetsStore.variables.includes(activeValueColumn)
      ? facetsStore.variables
      : undefined
  );
  const activeContextKey = $derived(
    `${visualization?.id ?? ''}:${role}:${activeValueColumn ?? ''}:${pooledColumnNames?.join('|') ?? ''}`
  );

  let isCalculating = $state(false);
  let breaksRequestId = 0;
  let computeBreaksDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let lastLocalClassification = $state<
    Partial<ClassificationConfig> | undefined
  >(undefined);
  let lastLocalContextKey = $state('');

  let currentMethod = $state<ClassificationMethod>(ClassificationMethod.KMEANS);
  let currentNumClasses = $state(5);
  let discretizationNote = $state<DiscretizationNote | null>(null);
  let currentBreaks = $state<ClassBreak[]>([]);
  let currentBreakpoint = $state<number | null>(null);
  let currentBreakpointLowerClassCount = $state<number | null>(null);
  let headTailClassCountMax = $state(DEFAULT_DISCRETIZATION_CLASS_COUNT_MAX);
  let currentCalendarStep = $state<CalendarStep | undefined>(undefined);
  let calendarExtent = $state<{
    min: number;
    max: number;
    precision: CalendarPrecision | null;
  } | null>(null);
  // Calendar and manual date results both carry a step; before the first one, the stored config tells.
  const isDateValue = $derived(
    calendarExtent !== null || Boolean(activeClassification?.calendarStep)
  );
  const calendarStepOptions = $derived(
    calendarExtent
      ? listCalendarStepOptions(
          calendarExtent.min,
          calendarExtent.max,
          DEFAULT_DISCRETIZATION_CLASS_COUNT_MAX,
          currentBreakpoint,
          calendarExtent.precision
        ).map((step) => ({
          id: toCalendarStepId(step),
          text: formatCalendarStepName(step)
        }))
      : []
  );
  const calendarStepId = $derived(
    currentCalendarStep ? toCalendarStepId(currentCalendarStep) : ''
  );

  // A class shows its first day; the last bound is exclusive, so its inclusive day is shown.
  function formatCalendarBound(value: number, role: 'start' | 'end'): string {
    return role === 'end'
      ? formatCalendarBoundary(value - DAY_MS, undefined, resolveLocale())
      : formatCalendarBoundary(value, currentCalendarStep, resolveLocale());
  }

  // The pivot shows at its own precision: a pivot on 10 May never reads as the year alone.
  function formatCalendarPivot(value: number): string {
    return formatCalendarBoundary(
      value,
      inferCalendarGranularity([value]),
      resolveLocale()
    );
  }

  function parseCalendarBound(text: string): number | null {
    return parseCalendarBoundary(text, resolveLocale());
  }
  let lastAppliedSelection: MethodSelection = {
    method: ClassificationMethod.KMEANS,
    numClasses: DEFAULT_CLASSIFICATION_CLASS_COUNT
  };
  let panelRenderKey = $state(0);
  let panelRight = $state(readPanelRight());
  let wasOpen = $state(false);
  const contextualSurfaceId = createExclusiveContextualSurfaceId(
    'discretization-modal'
  );

  function readPanelRight(): string {
    return readToolbarPanelRight(() => resolveToolbarPanelWidthFromClassName());
  }

  function updatePanelPosition(): void {
    panelRight = readPanelRight();
  }

  function syncStateFromVisualization(
    classification: ClassificationConfig | undefined
  ) {
    const method = normalizeClassificationMethod(
      classification?.method ?? ClassificationMethod.KMEANS
    );
    const storedNumClasses =
      classification?.numClasses ?? classification?.classes ?? 5;
    const actualClassCount = classification?.counts?.length;

    currentMethod = method;
    currentNumClasses = resolveComputedClassCount(
      method,
      storedNumClasses,
      actualClassCount ?? storedNumClasses
    );
    currentBreakpoint = classification?.breakpointValue ?? null;
    currentCalendarStep = classification?.calendarStep;
    calendarExtent = null;
    currentBreakpointLowerClassCount = resolveBreakpointLowerClassCount(
      currentNumClasses,
      classification?.breakpointLowerClassCount
    );
    headTailClassCountMax = DEFAULT_DISCRETIZATION_CLASS_COUNT_MAX;
    discretizationNote = null;
    lastAppliedSelection = {
      method,
      numClasses: currentNumClasses
    };
    lastLocalClassification = cloneClassification(classification);
    lastLocalContextKey = activeContextKey;
  }

  function cloneClassification(
    classification: Partial<ClassificationConfig> | undefined
  ): Partial<ClassificationConfig> | undefined {
    if (!classification) {
      return undefined;
    }

    return {
      ...classification,
      breaks: classification.breaks ? [...classification.breaks] : undefined,
      counts: classification.counts ? [...classification.counts] : undefined,
      colors: classification.colors ? [...classification.colors] : undefined,
      labels: classification.labels ? [...classification.labels] : undefined,
      disabledLabels: classification.disabledLabels
        ? [...classification.disabledLabels]
        : undefined,
      categoryShapes: classification.categoryShapes
        ? [...classification.categoryShapes]
        : undefined,
      patternParams: classification.patternParams
        ? { ...classification.patternParams }
        : undefined
    };
  }

  function resolveDivergingPreviewColors(classCount: number): string[] {
    return resolveClassificationBreakColors(
      activeClassification,
      classCount,
      getCurrentBreakValues(),
      currentBreakpoint
    );
  }

  const divergingPreview = $derived(
    resolveDivergingPreviewColors(currentNumClasses)
  );

  // Patterns replace the class colors on the map: the strip and the
  // histogram show them too.
  const patternBackgrounds = $derived.by(() => {
    if (role !== 'fill') return undefined;
    const config = resolveClassificationPatternConfig(activeClassification);
    const count = currentBreaks.length;
    if (!config || count === 0) return undefined;
    const split = isDivergingBreakpoint(currentBreakpoint)
      ? computeDivergingSplit(count, getCurrentBreakValues(), currentBreakpoint)
      : undefined;
    return resolveClassPatterns(
      count,
      config,
      'sequential',
      config.contrast,
      activeClassification?.inverted ?? false,
      split
    ).map((pattern) => buildClassPatternSvgBackground(pattern));
  });

  function toClassBreaks(
    min: number,
    max: number,
    breaks: number[],
    counts: number[],
    colors: string[]
  ): ClassBreak[] {
    const allBreaks = [min, ...breaks, max];

    return counts.map((count, index) => ({
      min: allBreaks[index],
      max: allBreaks[index + 1],
      count,
      color: colors[index] || colors[colors.length - 1]
    }));
  }

  function getCurrentBreakValues(): number[] {
    if (currentBreaks.length > 1) {
      return currentBreaks.slice(0, -1).map((breakItem) => breakItem.max);
    }

    return activeClassification?.breaks ?? [];
  }

  function getCurrentCounts(): number[] {
    if (currentBreaks.length > 0) {
      return currentBreaks.map((breakItem) => breakItem.count);
    }

    return activeClassification?.counts ?? [];
  }

  function getLocalClassificationBase():
    Partial<ClassificationConfig> | undefined {
    return lastLocalContextKey === activeContextKey
      ? (lastLocalClassification ?? activeClassification)
      : activeClassification;
  }

  function buildBreakpointClassification(
    breakpointValue: number | null
  ): Partial<ClassificationConfig> | undefined {
    const breakValues = getCurrentBreakValues();
    const counts = getCurrentCounts();
    const actualClassCount =
      counts.length > 0 ? counts.length : currentBreaks.length;

    if (actualClassCount <= 0 || breakValues.length !== actualClassCount - 1) {
      return undefined;
    }

    currentNumClasses = actualClassCount;

    const baseClassification = getLocalClassificationBase();
    const colors = resolveClassificationBreakColors(
      baseClassification as ClassificationConfig | undefined,
      actualClassCount,
      breakValues,
      breakpointValue
    );

    if (currentBreaks.length === actualClassCount) {
      currentBreaks = currentBreaks.map((breakItem, index) => ({
        ...breakItem,
        color: colors[index] ?? breakItem.color
      }));
    }

    return {
      method: currentMethod,
      classes: actualClassCount,
      numClasses: actualClassCount,
      breaks: breakValues,
      counts,
      colors,
      breakpointValue,
      breakpointLowerClassCount:
        breakpointValue !== null
          ? resolveBreakpointLowerClassCount(
              actualClassCount,
              currentBreakpointLowerClassCount
            )
          : undefined,
      paletteId: baseClassification?.paletteId,
      inverted: baseClassification?.inverted ?? false,
      labels: undefined,
      disabledLabels: undefined,
      categoryShapes: undefined
    } satisfies Partial<ClassificationConfig>;
  }

  function applyBreaksResult(
    computation: ClassificationBreaksComputation | null
  ) {
    if (!computation) {
      return;
    }

    const { actualClassCount, colors, normalizedMethod, result } = computation;

    // A calendar step or manual dates set their own class count: fewer classes than requested is no loss.
    discretizationNote =
      result.calendarStep && !isDateDataMethod(normalizedMethod)
        ? null
        : resolveDiscretizationNote({
            method: normalizedMethod,
            requestedClassCount: computation.requestedClassCount,
            actualClassCount,
            naturalClassCount: result.naturalClassCount,
            emptyClassCount: result.counts.filter((count) => count === 0).length
          });
    currentCalendarStep = result.calendarStep;
    calendarExtent = result.calendarStep
      ? {
          min: result.min,
          max: result.max,
          precision: result.calendarPrecision ?? null
        }
      : null;

    // A method with a fixed class count cannot be applied to a series that refuses it.
    if (
      !isQ6ContractHonoured(normalizedMethod, actualClassCount) &&
      lastAppliedSelection.method !== normalizedMethod
    ) {
      currentMethod = lastAppliedSelection.method;
      currentNumClasses = lastAppliedSelection.numClasses;
      persistSelectionDraft(lastAppliedSelection, false);
      return;
    }

    lastAppliedSelection = {
      method: normalizedMethod,
      numClasses: actualClassCount
    };
    // The column type can override the stored method (a date is never classed by a numeric method).
    currentMethod = normalizedMethod;
    currentNumClasses = actualClassCount;
    currentBreakpointLowerClassCount = resolveBreakpointLowerClassCount(
      actualClassCount,
      computation.breakpointLowerClassCount ?? currentBreakpointLowerClassCount
    );
    currentBreaks = toClassBreaks(
      result.roundedMin ?? result.min,
      result.roundedMax ?? result.max,
      result.breaks,
      result.counts,
      colors
    );
    headTailClassCountMax =
      normalizedMethod === ClassificationMethod.HEAD_TAIL
        ? resolveHeadTailClassCountMax(result.naturalClassCount)
        : DEFAULT_DISCRETIZATION_CLASS_COUNT_MAX;

    const nextClassification = {
      method: normalizedMethod,
      classes: actualClassCount,
      numClasses: actualClassCount,
      breaks: result.breaks,
      counts: result.counts,
      roundedMin: result.roundedMin,
      roundedMax: result.roundedMax,
      calendarStep: currentCalendarStep,
      colors,
      breakpointValue: currentBreakpoint,
      breakpointLowerClassCount:
        currentBreakpoint !== null
          ? currentBreakpointLowerClassCount
          : undefined,
      paletteId: activeClassification?.paletteId,
      inverted: activeClassification?.inverted ?? false,
      labels: undefined,
      disabledLabels: undefined,
      categoryShapes: undefined
    } satisfies Partial<ClassificationConfig>;

    lastLocalClassification = cloneClassification(nextClassification);
    lastLocalContextKey = activeContextKey;
    onchange?.(nextClassification);
  }

  $effect(() => {
    const isOpening = open && !wasOpen;
    wasOpen = open;

    if (!isOpening) {
      return;
    }

    const classificationForSync =
      lastLocalContextKey === activeContextKey
        ? ((lastLocalClassification ?? activeClassification) as
            ClassificationConfig | undefined)
        : activeClassification;

    syncStateFromVisualization(classificationForSync);
    panelRenderKey += 1;
    updatePanelPosition();

    if (!visualization?.datasetId || !activeValueColumn) {
      return;
    }

    untrack(async () => {
      await tick();
      await computeBreaks();
    });
  });

  $effect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleKeydown = (e: KeyboardEvent) => {
      if (untrack(() => open) && e.key === KEY.ESCAPE) {
        handleClose();
      }
    };

    document.addEventListener(EVENT.KEYDOWN, handleKeydown);

    return () => {
      document.removeEventListener(EVENT.KEYDOWN, handleKeydown);
    };
  });

  $effect(() => {
    if (!open) {
      return;
    }

    return engageExclusiveContextualSurface(contextualSurfaceId, handleClose);
  });

  $effect(() => {
    if (!open || typeof window === 'undefined') {
      return;
    }

    updatePanelPosition();

    const toolbar = document.getElementById(MAIN_TOOLBAR_ID);
    const resizeObserver =
      toolbar && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            updatePanelPosition();
          })
        : null;

    if (toolbar && resizeObserver) {
      resizeObserver.observe(toolbar);
    }

    window.addEventListener(EVENT.RESIZE, updatePanelPosition);

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener(EVENT.RESIZE, updatePanelPosition);
    };
  });

  async function computeBreaks(): Promise<boolean> {
    if (!visualization?.datasetId || !activeValueColumn) {
      return false;
    }

    const dataset = datasetsStore.datasets.find(
      (d) => d.id === visualization.datasetId
    );
    if (!dataset?.sourceFileId) {
      return false;
    }

    const myRequestId = ++breaksRequestId;
    isCalculating = true;
    try {
      const storeMethod = normalizeClassificationMethod(currentMethod);
      const computation = await computeClassificationBreaks({
        datasetSourceFileId: dataset.sourceFileId,
        valueColumn: activeValueColumn,
        rowScopeClause: resolveValueScopeClause({
          datasetId: dataset.sourceFileId,
          vizFilters: visualization.dataFilters,
          primitive
        }),
        classification:
          isDateValue && activeClassification
            ? { ...activeClassification, calendarStep: currentCalendarStep }
            : activeClassification,
        method: storeMethod,
        numClasses: currentNumClasses,
        breakValues: getCurrentBreakValues(),
        breakpointValue: currentBreakpoint,
        breakpointLowerClassCount:
          currentBreakpoint !== null
            ? currentBreakpointLowerClassCount
            : undefined,
        pooledColumnNames
      });

      if (myRequestId !== breaksRequestId) return false;

      applyBreaksResult(computation);
      return Boolean(computation);
    } finally {
      isCalculating = false;
    }
  }

  // Coalesces rapid class-count / breakpoint text-input edits into a single
  // DuckDB recompute, matching the position slider's debounce (scheduleBreakpointPosition).
  function scheduleComputeBreaks(): Promise<boolean> {
    if (computeBreaksDebounceTimer !== null) {
      clearTimeout(computeBreaksDebounceTimer);
    }

    return new Promise<boolean>((resolve, reject) => {
      computeBreaksDebounceTimer = setTimeout(() => {
        computeBreaksDebounceTimer = null;
        computeBreaks().then(resolve, reject);
      }, SLIDER_DEBOUNCE_MS.CLASSIFICATION);
    });
  }

  $effect(() => () => {
    if (computeBreaksDebounceTimer !== null) {
      clearTimeout(computeBreaksDebounceTimer);
      computeBreaksDebounceTimer = null;
    }
  });

  function persistSelectionDraft(
    options?: {
      method?: ClassificationMethod;
      numClasses?: number;
      breakpointValue?: number | null;
      breakpointLowerClassCount?: number | null;
    },
    emit = true
  ) {
    const method = options?.method ?? currentMethod;
    const storeMethod = normalizeClassificationMethod(method);
    const requestedClassCount = resolveRequestedClassCount(
      storeMethod,
      options?.numClasses ?? currentNumClasses
    );
    const breakpointValue =
      options &&
      Object.prototype.hasOwnProperty.call(options, 'breakpointValue')
        ? (options.breakpointValue ?? null)
        : currentBreakpoint;
    const breakpointLowerClassCount =
      breakpointValue !== null
        ? resolveBreakpointLowerClassCount(
            requestedClassCount,
            options?.breakpointLowerClassCount ??
              currentBreakpointLowerClassCount
          )
        : undefined;

    const nextClassification = {
      method: storeMethod,
      classes: requestedClassCount,
      numClasses: requestedClassCount,
      breaks: undefined,
      counts: undefined,
      roundedMin: undefined,
      roundedMax: undefined,
      calendarStep: currentCalendarStep,
      breakpointValue,
      breakpointLowerClassCount,
      paletteId: activeClassification?.paletteId,
      inverted: activeClassification?.inverted ?? false,
      labels: undefined,
      disabledLabels: undefined,
      categoryShapes: undefined
    } satisfies Partial<ClassificationConfig>;

    lastLocalClassification = cloneClassification({
      ...(lastLocalContextKey === activeContextKey
        ? lastLocalClassification
        : activeClassification),
      ...nextClassification
    });
    lastLocalContextKey = activeContextKey;
    if (emit) {
      onchange?.(nextClassification);
    }
  }

  function handleMethodChange(method: ClassificationMethod) {
    currentMethod = method;
    // Back on calendar steps, the step is chosen again for the current class count.
    if (method === ClassificationMethod.CALENDAR) {
      currentCalendarStep = undefined;
    }
    currentNumClasses = resolveRequestedClassCount(
      normalizeClassificationMethod(method),
      method === ClassificationMethod.HEAD_TAIL
        ? DEFAULT_DISCRETIZATION_CLASS_COUNT_MAX
        : currentNumClasses
    );
    currentBreakpointLowerClassCount = resolveBreakpointLowerClassCount(
      currentNumClasses,
      currentBreakpointLowerClassCount
    );
    if (method !== ClassificationMethod.HEAD_TAIL) {
      headTailClassCountMax = DEFAULT_DISCRETIZATION_CLASS_COUNT_MAX;
    }
    persistSelectionDraft(
      {
        method,
        numClasses: currentNumClasses
      },
      false
    );
    void computeBreaks();
  }

  function handleClassesChange(num: number) {
    currentNumClasses = resolveRequestedClassCount(
      normalizeClassificationMethod(currentMethod),
      num
    );
    currentBreakpointLowerClassCount = resolveBreakpointLowerClassCount(
      currentNumClasses,
      currentBreakpointLowerClassCount
    );
    persistSelectionDraft({ numClasses: currentNumClasses }, false);
    void scheduleComputeBreaks();
  }

  function handleBreakpointChange(value: number | null) {
    currentBreakpoint = value;
    currentBreakpointLowerClassCount =
      value !== null
        ? resolveBreakpointLowerClassCount(
            currentNumClasses,
            currentBreakpointLowerClassCount
          )
        : null;
    void scheduleComputeBreaks().then((computed) => {
      if (computed) {
        return;
      }

      const nextClassification = buildBreakpointClassification(value);
      if (!nextClassification) {
        persistSelectionDraft({ breakpointValue: value });
        return;
      }

      lastLocalClassification = cloneClassification(nextClassification);
      lastLocalContextKey = activeContextKey;
      onchange?.(nextClassification);
    });
  }

  function resolveBreakpointFromLowerClassCount(
    lowerClassCount: number
  ): number | null {
    const breakValues = getCurrentBreakValues();
    if (breakValues.length === 0) {
      return null;
    }

    const index = Math.max(
      0,
      Math.min(breakValues.length - 1, lowerClassCount - 1)
    );
    const value = breakValues[index];

    return Number.isFinite(value) ? value : null;
  }

  function handleBreakpointPositionChange(lowerClassCount: number) {
    currentBreakpointLowerClassCount = resolveBreakpointLowerClassCount(
      currentNumClasses,
      lowerClassCount
    );
    if (currentBreakpoint === null) {
      currentBreakpoint = resolveBreakpointFromLowerClassCount(
        currentBreakpointLowerClassCount
      );
    }

    if (currentBreakpoint === null) {
      return;
    }

    void computeBreaks().then((computed) => {
      if (computed) {
        return;
      }

      const nextClassification =
        buildBreakpointClassification(currentBreakpoint);
      if (!nextClassification) {
        persistSelectionDraft({
          breakpointValue: currentBreakpoint,
          breakpointLowerClassCount: currentBreakpointLowerClassCount
        });
        return;
      }

      lastLocalClassification = cloneClassification(nextClassification);
      lastLocalContextKey = activeContextKey;
      onchange?.(nextClassification);
    });
  }

  function handleCalendarStepChange(id: string) {
    const option = calendarExtent
      ? listCalendarStepOptions(
          calendarExtent.min,
          calendarExtent.max,
          DEFAULT_DISCRETIZATION_CLASS_COUNT_MAX,
          currentBreakpoint,
          calendarExtent.precision
        ).find((step) => toCalendarStepId(step) === id)
      : undefined;
    if (!option) return;
    currentCalendarStep = option;
    void computeBreaks();
  }

  function handleBreaksChange(breaks: ClassBreak[]) {
    currentBreaks = breaks;
    void computeBreaks();
  }

  $effect(() => {
    if (!open) return;
    return claimFloatingPanel(handleClose);
  });

  function handleClose() {
    wasOpen = false;
    open = false;
    onclose?.();
  }
</script>

{#if open}
  <aside
    use:portal
    in:floatingPanelIn
    out:floatingPanelOut
    class="discretization-floating-panel"
    style:right={panelRight}
    aria-label={m.discretization()}
    data-role={role}
  >
    <PanelHeader
      title={m.discretization()}
      closeLabel={m.close()}
      onclose={handleClose}
    />
    <div class="kh-scroll-area">
      <div class="panel-body" aria-busy={isCalculating} use:scrollShadows>
        {#key panelRenderKey}
          <DiscretizationPanel
            bind:method={currentMethod}
            bind:numClasses={currentNumClasses}
            discretizationNote={discretizationNote}
            bind:breaks={currentBreaks}
            bind:breakpointValue={currentBreakpoint}
            bind:breakpointLowerClassCount={currentBreakpointLowerClassCount}
            showBreakpointControls={showBreakpointControls}
            divergingPreviewColors={divergingPreview}
            sizePreview={role === 'size' ? sizePreview : undefined}
            binFillStrategy={binFillStrategy}
            patternBackgrounds={patternBackgrounds}
            calendarStepOptions={calendarStepOptions}
            calendarStepId={calendarStepId}
            oncalendarstepchange={handleCalendarStepChange}
            isDateValue={isDateValue}
            formatBound={isDateValue ? formatCalendarBound : undefined}
            formatBreakpoint={isDateValue ? formatCalendarPivot : undefined}
            parseBound={isDateValue ? parseCalendarBound : undefined}
            classCountMax={currentMethod === ClassificationMethod.HEAD_TAIL
              ? headTailClassCountMax
              : DEFAULT_DISCRETIZATION_CLASS_COUNT_MAX}
            onmethodchange={handleMethodChange}
            onclasseschange={handleClassesChange}
            onbreakpointchange={handleBreakpointChange}
            onbreakpointpositionchange={handleBreakpointPositionChange}
            onbreakschange={handleBreaksChange}
          />
        {/key}
      </div>
    </div>
  </aside>
{/if}

<style lang="scss">
  .discretization-floating-panel {
    position: fixed;
    right: 0;
    /* Anchored, not centred: the panel grows downward when a class is added,
       so the class-count stepper stays under the cursor across clicks. */
    top: 10vh;
    width: 320px;
    min-height: 320px;
    max-height: min(80vh, calc(100dvh - 120px));
    z-index: var(--z-floating-panel);
    background: var(--cds-background, #ffffff);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    box-shadow:
      0 4px 16px rgba(0, 0, 0, 0.12),
      0 0 1px rgba(0, 0, 0, 0.15);
  }

  @media (max-width: 1023px) {
    .discretization-floating-panel {
      right: 0 !important;
      left: 0;
      top: auto;
      bottom: calc(
        60px + env(safe-area-inset-bottom, 0px) + var(--cds-spacing-03) + 48px +
          var(--cds-spacing-03)
      );
      width: 100vw;
      max-height: calc(
        100dvh - var(--cds-header-height, 48px) -
          60px - env(safe-area-inset-bottom, 0px) - var(--cds-spacing-03) -
          48px - var(--cds-spacing-03) - var(--cds-spacing-05)
      );
      z-index: calc(var(--z-mobile-toolbar) + 2);
      border-radius: 8px 8px 0 0;
      box-shadow: 0 -4px 12px rgba(0, 0, 0, 0.15);
    }
  }

  .panel-body {
    flex: 1;
    overflow-y: auto;
    padding-top: var(--cds-spacing-05);
  }
</style>
