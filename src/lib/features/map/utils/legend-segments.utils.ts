import type { PatternType as MotifPatternType } from '@ateliercartographie/motif.js';
import { motif } from '@ateliercartographie/motif.js';
import {
  getPatternOverlayColorHex,
  isValidPatternId,
  resolveMotifOptions,
  stripSvgDefsWrapper
} from '../layers/pattern-texture';
import {
  resolveClassPatternPalette,
  resolveMissingDataClassPattern
} from '../layers/polygon-pattern-layer.utils';
import type { PatternParams } from '$lib/features/commons/constants/pattern.constants';
import type { ClassPattern } from '$lib/features/commons/services/pattern-palette.service';
import { datasetsStore } from '$lib/features/commons/stores/datasets.store.svelte';
import {
  type ClassificationConfig,
  getLinePrimitive,
  getLineThicknessClassification,
  getPolygonPrimitive,
  getPrimitiveCategoryColumn,
  getPrimitiveClassification,
  getPrimitiveValueColumn,
  getSymbolFillCategoryColumn,
  getSymbolFillClassification,
  getSymbolFillValueColumn,
  getSymbolPrimitive,
  getTextPrimitive,
  type PrimitiveFilter,
  PrimitiveFilterType,
  type VisualizationConfig
} from '$lib/features/commons/stores/visualization.store.svelte';
import {
  formatValue,
  resolveLocale
} from '$lib/features/commons/utils/format.utils';
import {
  formatCalendarBoundary,
  formatCalendarClassLabel
} from '$lib/features/commons/utils/calendar-breaks.utils';
import { getSingleClassValue } from '$lib/features/commons/utils/discretization.utils';
import {
  type ColumnDomain,
  rowScopeStore
} from '../stores/row-scope.store.svelte';
import {
  CATEGORY_SHAPE_CYCLE,
  CategoryShapeMode,
  ColorMode,
  DEFAULT_COLORS,
  DENSITY_DEFAULTS,
  DEFAULT_LINEAR_SYMBOL_BAR_WIDTH,
  FillMode,
  ShapeType,
  SizeMode,
  SLIDER_LIMITS,
  StrokeMode,
  SymbolMode,
  ThicknessMode,
  VISUALIZATION_DEFAULTS
} from '$lib/features/commons/constants/visualization.constants';
import * as m from '$lib/paraglide/messages';
import {
  isSignedProportionalSymbol,
  resolveSymbolSignColors,
  SYMBOL_SIGN_LABELS
} from '$lib/features/commons/utils/symbol-sign.utils';
import {
  type CategoricalFooterShapeType,
  type CategoricalShapeType,
  type CategoryItem,
  categoryLegendEntry,
  classLegendEntry,
  type CommonLegendTextOptions,
  createLegendSvg,
  draw_categorical_legend,
  draw_legend_side_header,
  draw_legend_side_note,
  draw_khartis_density_legend,
  draw_khartis_line_width_legend,
  draw_khartis_proportional_line_legend,
  draw_khartis_swatch_legend,
  draw_quanti_color_legend,
  draw_symbols_legend,
  type KhartisLegendSwatchItem,
  type KhartisLegendSwatchType,
  type KhartisLineWidthLegendStep,
  type LegendColorSwatch,
  type LegendPatternFill,
  type LegendSvgDefinition,
  MISSING_LEGEND_ENTRY,
  type QuantiColorSwatch,
  type SymbolType
} from '$lib/features/commons/components/legend';
import {
  getCategoricalColorLegendPrimitives,
  getClassedColorLegendPrimitives,
  getDensityLegendScale,
  getLineWidthLegendScale,
  getPointSizeLegendScale,
  type LegendSwatchPrimitive,
  type LineWidthLegendScale,
  type PointSizeLegendScale,
  resolveLegendColorSwatchPrimitive,
  resolveMissingDataLegendPrimitive,
  resolveMissingDataPointShape
} from './legend.utils';
import {
  type LegendItem,
  type RenderedLegendSegmentKind,
  type ResolvedLegendItemLayout,
  resolveLegendEntryLabel,
  resolveLegendItemLayout
} from '$lib/features/step-toolbar/tools/legend';
import {
  facetsStore,
  resolveSharedFacetScaleColumns,
  type SharedFacetScaleColumn
} from '$lib/features/step-toolbar/tools/facets';
import {
  getLegendComponents,
  type LegendComponent,
  type LegendSubtitlePrimitive
} from '$lib/features/commons/utils/legend-subtitle.utils';
import { resolveVariableTextSizeBounds } from '../layers/text-layer-data.utils';
import { POLYGON_STROKE_WIDTH_DIVISOR } from '../layers/stroke-width.constants';
import { isMissingThematicValue } from '../layers/layer-highlight.utils';
import { getClassIndexForValue } from './data-styling.utils';

const legendPatternFillCache: Record<string, LegendPatternFill> = {};

function getLegendPatternFill(
  patternId: string,
  patternColor: string,
  patternParams?: PatternParams
): LegendPatternFill | null {
  if (!isValidPatternId(patternId)) return null;
  const cacheKey = JSON.stringify({
    patternId,
    patternColor,
    angle: patternParams?.angle,
    size: patternParams?.size,
    scale: patternParams?.scale
  });
  const cached = legendPatternFillCache[cacheKey];
  if (cached) return cached;

  const pattern = motif({
    ...resolveMotifOptions(patternId, patternParams),
    fill: patternColor
  });
  const fill: LegendPatternFill = {
    defs: stripSvgDefsWrapper(pattern.defs.outerHTML),
    fillUrl: pattern.url
  };
  legendPatternFillCache[cacheKey] = fill;
  return fill;
}

function getClassPatternLegendFill(pattern: ClassPattern): LegendPatternFill {
  const cacheKey = JSON.stringify(pattern);
  const cached = legendPatternFillCache[cacheKey];
  if (cached) return cached;

  const result = motif({
    type: pattern.type as MotifPatternType,
    angle: pattern.angle,
    scale: pattern.scale,
    size: pattern.size,
    fill: pattern.fill,
    background: 'transparent',
    patchSize: pattern.patchSize
  });
  const fill: LegendPatternFill = {
    defs: stripSvgDefsWrapper(result.defs.outerHTML),
    fillUrl: result.url,
    ...(pattern.background ? { background: pattern.background } : {})
  };
  legendPatternFillCache[cacheKey] = fill;
  return fill;
}

export function getClassPatternLegendFills(
  patterns: ClassPattern[]
): LegendPatternFill[] {
  return patterns.map(getClassPatternLegendFill);
}

type LegendTextStyle = {
  fontFamily: string;
  fontSize: number;
};

type LegendCategoricalEntry = {
  key: string;
  label: string;
  color: string;
  originalIndex: number;
  /** The data value the map matches this entry's color against. */
  value: string;
};

type LegendSegmentContext = {
  includeMissingDataFooter: boolean;
  layout: ResolvedLegendItemLayout;
  entryLabel: string | null;
};

/** Text options plus the gap list legends keep between their entries. */
type LegendDraftOptions = CommonLegendTextOptions & { entrySpacing: number };

/**
 * Names the legend entry a map feature falls in, from the feature's own
 * column values, or null when the legend cannot tell. readValue returns
 * undefined for a column the feature's table lacks, null for a missing value.
 */
export type LegendEntryResolver = (
  readValue: (column: string) => unknown
) => string | null;

type LegendSegmentDraft = {
  key: string;
  className: string;
  primitive: LegendSubtitlePrimitive;
  consumesMissingData?: boolean;
  resolveEntry?: LegendEntryResolver;
  create: (
    options: LegendDraftOptions,
    context: LegendSegmentContext
  ) => LegendSvgDefinition | null;
};

export type LegendSegment = {
  key: string;
  className: string;
  kind: RenderedLegendSegmentKind;
  svg: LegendSvgDefinition;
  resolveEntry?: LegendEntryResolver;
};

// Segments whose symbols are drawn at map size (proportional or classed sizes
// and widths): shrinking them would break the match with the map.
const MAP_SIZE_SEGMENT_KEYS = new Set([
  'point-size',
  'point-size-classes',
  'double-point-size',
  'double-point-size-primary',
  'double-point-size-secondary',
  'proportional-line-width',
  'line-width',
  'text-size',
  'text-size-classes'
]);

export function isMapSizeLegendSegment(segment: Pick<LegendSegment, 'key'>) {
  return MAP_SIZE_SEGMENT_KEYS.has(segment.key);
}

const NON_LIST_SEGMENT_KEYS = new Set([
  'proportional-line-width',
  'point-size',
  'double-point-size',
  'double-point-size-primary',
  'double-point-size-secondary',
  'text-size',
  'density',
  'missing-data'
]);

function getLegendSegmentKind(
  draft: LegendSegmentDraft
): RenderedLegendSegmentKind {
  if (
    draft.key.startsWith('quantitative-color') ||
    draft.className === 'legend-svg--quantitative'
  ) {
    return 'class-bar';
  }
  if (draft.key.startsWith('unique-')) {
    return 'unique';
  }
  return NON_LIST_SEGMENT_KEYS.has(draft.key) ? 'other' : 'entries';
}

function getLegendCategoricalClassification(
  viz: VisualizationConfig | undefined,
  primitive: LegendSwatchPrimitive
): ClassificationConfig | undefined {
  if (!viz) {
    return undefined;
  }

  switch (primitive) {
    case 'point': {
      const symbol = getSymbolPrimitive(viz);
      if (
        symbol?.enabled &&
        symbol.mode === SymbolMode.CATEGORIES &&
        getPrimitiveCategoryColumn(viz, PrimitiveFilterType.POINT)
      ) {
        return getPrimitiveClassification(viz, PrimitiveFilterType.POINT);
      }
      if (
        symbol?.enabled &&
        symbol.fillMode === FillMode.CATEGORIES &&
        getSymbolFillCategoryColumn(viz)
      ) {
        return getSymbolFillClassification(viz);
      }
      return undefined;
    }
    case 'line':
      return getPrimitiveClassification(viz, PrimitiveFilterType.LINE);
    case 'area':
    default:
      return (
        getPrimitiveClassification(viz, PrimitiveFilterType.POLYGON) ??
        viz.classification
      );
  }
}

function getLegendClassedColorClassification(
  viz: VisualizationConfig | undefined,
  primitive: LegendSwatchPrimitive
): ClassificationConfig | undefined {
  if (!viz) {
    return undefined;
  }

  switch (primitive) {
    case 'point': {
      const symbol = getSymbolPrimitive(viz);
      if (
        symbol?.enabled &&
        symbol.fillMode === FillMode.CLASSES &&
        getSymbolFillValueColumn(viz) !== undefined
      ) {
        return getSymbolFillClassification(viz);
      }
      return undefined;
    }
    case 'line':
      return getPrimitiveClassification(viz, PrimitiveFilterType.LINE);
    case 'area':
    default:
      return (
        getPrimitiveClassification(viz, PrimitiveFilterType.POLYGON) ??
        viz.classification
      );
  }
}

function getLegendCategoricalEntries(
  viz: VisualizationConfig | undefined,
  primitive: LegendSwatchPrimitive
): LegendCategoricalEntry[] {
  const classification = getLegendCategoricalClassification(viz, primitive);
  const colors = classification?.colors ?? [];
  if (colors.length === 0) {
    return [];
  }

  const labels = classification?.labels ?? [];
  const values = classification ? getCategoryValues(classification) : [];
  const disabled = new Set(
    (classification?.disabledLabels ?? []).map((label) => String(label))
  );

  return colors
    .map((color, index) => {
      const label =
        labels[index] ?? m.palette_category_default_label({ index: index + 1 });

      return {
        key: `${label}-${index}`,
        label,
        color,
        originalIndex: index,
        value: values[index] ?? label
      };
    })
    .filter((entry) => !disabled.has(entry.label));
}

function getLegendPointCategoryShape(
  viz: VisualizationConfig | undefined,
  categoryIndex: number
): ShapeType {
  const symbol = getSymbolPrimitive(viz);
  if (!symbol) {
    return ShapeType.CIRCLE;
  }

  if (
    symbol.mode === SymbolMode.CATEGORIES &&
    symbol.categoryShape === CategoryShapeMode.DIFFERENT
  ) {
    const classification =
      viz && getPrimitiveClassification(viz, PrimitiveFilterType.POINT);

    return (
      classification?.categoryShapes?.[categoryIndex] ??
      CATEGORY_SHAPE_CYCLE[categoryIndex % CATEGORY_SHAPE_CYCLE.length] ??
      symbol.shape ??
      ShapeType.CIRCLE
    );
  }

  return symbol.shape ?? ShapeType.CIRCLE;
}

function getLegendPointCategorySize(
  viz: VisualizationConfig | undefined,
  categoryIndex: number
): number {
  const symbol = getSymbolPrimitive(viz);
  if (!symbol) {
    return 8;
  }

  if (
    symbol.mode !== SymbolMode.CATEGORIES ||
    symbol.categoryShape !== CategoryShapeMode.ORDERED
  ) {
    return 8;
  }

  const classification =
    viz && getPrimitiveClassification(viz, PrimitiveFilterType.POINT);
  const total = Math.max(
    classification?.labels?.length ?? 0,
    classification?.colors?.length ?? 0
  );
  if (total <= 1) {
    return 8;
  }

  const minSize = Math.max(1, symbol.minSize ?? 1);
  const maxSize = Math.max(minSize, symbol.maxSize ?? minSize);
  const interpolatedSize =
    minSize + ((maxSize - minSize) * categoryIndex) / (total - 1);

  return Math.round(
    normalizeLegendValue(interpolatedSize, minSize, maxSize, 6, 14)
  );
}

function normalizeLegendValue(
  value: number,
  minValue: number,
  maxValue: number,
  minDisplay: number,
  maxDisplay: number
): number {
  if (maxValue <= minValue) {
    return (minDisplay + maxDisplay) / 2;
  }

  return (
    minDisplay +
    ((value - minValue) / (maxValue - minValue)) * (maxDisplay - minDisplay)
  );
}

// Class steps are radii, the swatch takes the drawn size, so the legend shows
// each class at the size the map gives it — the way the proportional legend
// already reads. Stretching the classes onto a fixed display range showed the
// same contrast at the same size whatever the symbols actually measured.
function getPointLegendDisplaySize(size: number): number {
  return size > 0 ? size * 2 : 0;
}

function getUniquePointLegendDisplaySize(size: number | undefined): number {
  const clampedSize = Math.max(
    SLIDER_LIMITS.symbolSize.min,
    Math.min(
      SLIDER_LIMITS.symbolSize.max,
      size ?? VISUALIZATION_DEFAULTS.symbolSize
    )
  );

  return normalizeLegendValue(
    clampedSize,
    SLIDER_LIMITS.symbolSize.min,
    SLIDER_LIMITS.symbolSize.max,
    6,
    24
  );
}

function getLineLegendDisplayWidth(
  scale: LineWidthLegendScale,
  width: number
): number {
  const widths = scale.steps.map((step) => step.size);
  const minWidth = Math.min(...widths);
  const maxWidth = Math.max(...widths);

  return normalizeLegendValue(width, minWidth, maxWidth, 2, 8);
}

function getTextLegendSymbolPath(size = 7): string {
  const unit = (size * 2) / 7;
  const y0 = -unit * 7;
  return `M ${-size / 2} ${y0} h${unit * 5} v${unit} h${-unit * 2} v${unit * 6} h${-unit} v${-unit * 6} h${-unit * 2} v${-unit} Z`;
}

function getTextLegendStrokeWidth(
  haloWidth: number | undefined,
  haloEnabled: boolean | undefined
): number {
  if (!haloEnabled) {
    return 0;
  }

  return Math.max(0.5, Math.min(2, haloWidth ?? 1));
}

function toFiniteLegendNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value === 'bigint') {
    const numberValue = Number(value);
    return Number.isFinite(numberValue) ? numberValue : null;
  }

  if (typeof value === 'string') {
    const normalized = value
      .trim()
      .replace(/[\u00a0\u202f\s]/g, '')
      .replace(',', '.');
    const numberValue = Number(normalized);
    return Number.isFinite(numberValue) ? numberValue : null;
  }

  return null;
}

function getStatisticsNumber(
  statistics: unknown,
  key: 'min' | 'max'
): number | null {
  if (!statistics || typeof statistics !== 'object' || !(key in statistics)) {
    return null;
  }

  return toFiniteLegendNumber(
    (statistics as Record<'min' | 'max', unknown>)[key]
  );
}

function getStatisticsValueSample(statistics: unknown): number[] | null {
  if (
    !statistics ||
    typeof statistics !== 'object' ||
    !('value_sample' in statistics)
  ) {
    return null;
  }

  const sample = (statistics as { value_sample?: unknown }).value_sample;
  if (!Array.isArray(sample)) {
    return null;
  }

  const values = sample
    .map(toFiniteLegendNumber)
    .filter((value): value is number => value !== null);

  return values.length > 1 ? values : null;
}

function collectNumericColumnValues(
  visualizationId: string | undefined,
  datasetId: string | undefined,
  columnName: string | undefined,
  primitive: PrimitiveFilter
): number[] {
  const statistics =
    datasetId && columnName
      ? datasetsStore.getColumnStatistics(datasetId, columnName)
      : null;
  const sample = getStatisticsValueSample(statistics);

  // Every symbol drawer reads the extent of these values, so the resolved
  // scope can stand in for the rows it no longer draws.
  const scopedDomain = visualizationId
    ? rowScopeStore.getScopedDomain(visualizationId, primitive, columnName)
    : null;
  if (scopedDomain) {
    return clampValuesToDomain(sample, scopedDomain.min, scopedDomain.max);
  }

  return sample ?? getStatisticsSampleValues(statistics);
}

function clampValuesToDomain(
  sample: number[] | null,
  min: number,
  max: number
): number[] {
  if (!sample) {
    return buildSampleValues(min, max);
  }

  const inside = sample.filter((value) => value > min && value < max);
  return [min, ...inside, max];
}

function buildSignColorSwatches(viz: VisualizationConfig): LegendColorSwatch[] {
  const [positive, negative] = resolveSymbolSignColors(viz);
  return [
    { color: positive, label: SYMBOL_SIGN_LABELS.POSITIVE },
    { color: negative, label: SYMBOL_SIGN_LABELS.NEGATIVE }
  ];
}

function getNumericColumnValues(
  viz: VisualizationConfig | undefined,
  columnName: string | undefined,
  primitive: PrimitiveFilter
): number[] {
  const sharedFacetColumns = getSharedFacetScaleColumns(viz, columnName);
  if (sharedFacetColumns.length > 0) {
    return sharedFacetColumns.flatMap((column) =>
      collectNumericColumnValues(
        column.visualizationId,
        column.datasetId,
        column.columnName,
        primitive
      )
    );
  }

  return collectNumericColumnValues(
    viz?.id,
    viz?.datasetId,
    columnName,
    primitive
  );
}

function buildSampleValues(minValue: number, maxValue: number): number[] {
  if (minValue === maxValue) {
    return [maxValue];
  }

  return [minValue, minValue + (maxValue - minValue) / 2, maxValue];
}

function getStatisticsSampleValues(statistics: unknown): number[] {
  const minValue = getStatisticsNumber(statistics, 'min');
  const maxValue = getStatisticsNumber(statistics, 'max');

  if (minValue === null || maxValue === null) {
    return [];
  }

  return buildSampleValues(minValue, maxValue);
}

// A collection on a shared scale draws every facet against the merged domain
// of its variables, so the legend has to read that same domain.
function getSharedFacetScaleColumns(
  viz: VisualizationConfig | undefined,
  columnName: string | undefined
): SharedFacetScaleColumn[] {
  if (!viz || !columnName || !facetsStore.enabled) {
    return [];
  }

  return resolveSharedFacetScaleColumns({
    visualizations: facetsStore.facetVisualizations,
    scaleMode: facetsStore.scaleMode,
    primarySlotPath: facetsStore.primarySlotPath,
    visualizationId: viz.id,
    columnName
  });
}

function getColumnDomain(
  viz: VisualizationConfig | undefined,
  columnName: string | undefined,
  primitive: PrimitiveFilter
): ColumnDomain | null {
  if (!viz?.datasetId || !columnName) {
    return null;
  }

  const sharedFacetColumns = getSharedFacetScaleColumns(viz, columnName);
  const columns =
    sharedFacetColumns.length > 0
      ? sharedFacetColumns
      : [{ visualizationId: viz.id, datasetId: viz.datasetId, columnName }];

  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;

  for (const column of columns) {
    const domain = resolveColumnDomain(column, primitive);
    if (!domain) {
      continue;
    }

    min = Math.min(min, domain.min);
    max = Math.max(max, domain.max);
  }

  return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
}

function resolveColumnDomain(
  column: SharedFacetScaleColumn,
  primitive: PrimitiveFilter
): ColumnDomain | null {
  const scopedDomain = rowScopeStore.getScopedDomain(
    column.visualizationId,
    primitive,
    column.columnName
  );
  if (scopedDomain) {
    return scopedDomain;
  }

  const statistics = datasetsStore.getColumnStatistics(
    column.datasetId,
    column.columnName
  );
  const min = getStatisticsNumber(statistics, 'min');
  const max = getStatisticsNumber(statistics, 'max');
  return min === null || max === null ? null : { min, max };
}

function getLegendStepLabel(
  step:
    | NonNullable<PointSizeLegendScale['steps']>[number]
    | NonNullable<LineWidthLegendScale['steps']>[number],
  breaks: number[] | undefined,
  colorCount = 0
): string {
  if (step.kind === 'continuous') {
    return formatBreakValue(step.value);
  }

  return breaks ? getColorScaleLabel(breaks, colorCount, step.index) : '';
}

function formatBreakValue(value: number): string {
  return formatValue(value, { maxFractionDigits: 1 });
}

const MAX_LEGEND_BREAK_FRACTION_DIGITS = 6;

function getBreakFractionDigits(breaks: number[]): number {
  for (
    let fractionDigits = 1;
    fractionDigits <= MAX_LEGEND_BREAK_FRACTION_DIGITS;
    fractionDigits += 1
  ) {
    const labels = breaks.map((value) =>
      formatValue(value, { maxFractionDigits: fractionDigits })
    );

    if (new Set(labels).size === breaks.length) {
      return fractionDigits;
    }
  }

  return MAX_LEGEND_BREAK_FRACTION_DIGITS;
}

/** Period label of a calendar class: `[start, next start[` read at the step granularity. */
function getCalendarClassLabel(
  classification: ClassificationConfig,
  index: number
): string | null {
  const step = classification.calendarStep;
  if (!step) return null;
  const breaks = (classification.breaks ?? []).filter(Number.isFinite);
  const bounds = [
    classification.roundedMin,
    ...breaks,
    classification.roundedMax
  ];
  const start = bounds[index];
  const end = bounds[index + 1];
  if (
    typeof start !== 'number' ||
    typeof end !== 'number' ||
    !Number.isFinite(start) ||
    !Number.isFinite(end)
  ) {
    return null;
  }
  return formatCalendarClassLabel(start, end, step, resolveLocale());
}

function getCalendarThresholdFormatter(
  classification: ClassificationConfig
): ((value: number) => string) | undefined {
  const step = classification.calendarStep;
  if (!step) return undefined;
  const locale = resolveLocale();
  return (value) => formatCalendarBoundary(value, step, locale);
}

function getClassLabel(
  classification: ClassificationConfig,
  breaks: number[],
  colorCount: number,
  index: number
): string {
  return (
    getCalendarClassLabel(classification, index) ??
    getColorScaleLabel(breaks, colorCount, index)
  );
}

function getColorScaleLabel(
  breaks: number[],
  colorCount: number,
  index: number
): string {
  if (breaks.length === 0) {
    return '';
  }

  const fractionDigits = getBreakFractionDigits(breaks);
  const formatScaleBreak = (value: number) =>
    formatValue(value, { maxFractionDigits: fractionDigits });

  if (colorCount === breaks.length + 1) {
    const firstBreak = breaks[0];
    if (index === 0) {
      return firstBreak !== undefined
        ? `< ${formatScaleBreak(firstBreak)}`
        : '';
    }

    if (index < breaks.length) {
      const lowerBreak = breaks[index - 1];
      const upperBreak = breaks[index];
      return lowerBreak !== undefined && upperBreak !== undefined
        ? `${formatScaleBreak(lowerBreak)} – ${formatScaleBreak(upperBreak)}`
        : '';
    }

    const lastBreak = breaks[breaks.length - 1];
    return lastBreak !== undefined ? `≥ ${formatScaleBreak(lastBreak)}` : '';
  }

  if (colorCount === breaks.length) {
    if (index < breaks.length - 1) {
      const lowerBreak = breaks[index];
      const upperBreak = breaks[index + 1];
      return lowerBreak !== undefined && upperBreak !== undefined
        ? `${formatScaleBreak(lowerBreak)} – ${formatScaleBreak(upperBreak)}`
        : '';
    }

    const lastBreak = breaks[breaks.length - 1];
    return lastBreak !== undefined ? `≥ ${formatScaleBreak(lastBreak)}` : '';
  }

  const fallbackBreak =
    index < breaks.length ? breaks[index] : breaks[breaks.length - 1];
  return fallbackBreak !== undefined ? formatScaleBreak(fallbackBreak) : '';
}

function getEffectiveClassedColors(
  colors: string[],
  breaks: number[]
): string[] {
  if (breaks.length > 0 && colors.length > breaks.length + 1) {
    return colors.slice(0, breaks.length + 1);
  }

  return colors;
}

function getShapePath(shape: ShapeType): string {
  switch (shape) {
    case ShapeType.SQUARE:
      return 'M-6,-6H6V6H-6Z';
    case ShapeType.BAR:
      return 'M-2,-7H2V7H-2Z';
    case ShapeType.SPIKE:
      return 'M0,-8L6,7H-6Z';
    case ShapeType.CROSS:
      return 'M-3,-8H3V-3H8V3H3V8H-3V3H-8V-3H-3Z';
    case ShapeType.DIAMOND:
      return 'M0,-8L8,0L0,8L-8,0Z';
    case ShapeType.TRIANGLE:
      return 'M0,-8L8,7H-8Z';
    case ShapeType.STAR:
      return 'M0,-8L2,-2H8L3,2L5,8L0,4L-5,8L-3,2L-8,-2H-2Z';
    case ShapeType.RECTANGLE:
      return 'M-8,-4H8V4H-8Z';
    case ShapeType.CIRCLE:
    default:
      return 'M0,-7A7,7,0,1,1,0,7A7,7,0,1,1,0,-7';
  }
}

function getSymbolLegendType(shape: ShapeType): SymbolType | null {
  switch (shape) {
    case ShapeType.CIRCLE:
      return 'circle';
    case ShapeType.SQUARE:
      return 'square';
    case ShapeType.BAR:
      return 'bar';
    case ShapeType.SPIKE:
      return 'spike';
    default:
      return null;
  }
}

function getLegendSegmentDrafts(
  viz: VisualizationConfig | undefined
): LegendSegmentDraft[] {
  const drafts = [
    getDensityLegendDraft(viz),
    ...getClassedColorLegendPrimitives(viz).map((primitive) =>
      getClassedColorLegendDraft(viz, primitive)
    ),
    ...getCategoricalColorLegendPrimitives(viz).map((primitive) =>
      getCategoricalLegendDraft(viz, primitive)
    ),
    getTextColorLegendDraft(viz),
    getTextSizeLegendDraft(viz),
    getUniquePointSymbolLegendDraft(viz),
    ...getPointSizeLegendDrafts(viz),
    getLineWidthLegendDraft(viz),
    getStrokeColorLegendDraft(viz, 'area'),
    getStrokeColorLegendDraft(viz, 'point')
  ].filter((draft): draft is LegendSegmentDraft => draft !== null);

  if (viz) {
    const uniqueDrafts = [
      getUniquePolygonLegendDraft(viz),
      getUniqueLineLegendDraft(viz)
    ];
    for (const uniqueDraft of uniqueDrafts) {
      if (
        uniqueDraft &&
        !drafts.some((draft) => draft.primitive === uniqueDraft.primitive)
      ) {
        drafts.push(uniqueDraft);
      }
    }
  }

  if (
    viz &&
    isLegendMissingDataShown(viz, resolveMissingDataLegendPrimitive(viz)) &&
    !drafts.some((draft) => draft.consumesMissingData)
  ) {
    const missingDataDraft = getMissingDataLegendDraft(viz);
    if (missingDataDraft) {
      drafts.push(missingDataDraft);
    }
  }

  return drafts;
}

export function getLegendSegments(
  item: LegendItem,
  viz: VisualizationConfig | undefined,
  legendTextStyle: LegendTextStyle
): LegendSegment[] {
  const primitiveDrafts = getLegendSegmentDrafts(viz).filter(
    (draft) => !item.primitive || draft.primitive === item.primitive
  );
  // The missing-data entry is shared by the primitive's channels, so it is
  // placed across all of them before the frame keeps its own channel.
  const missingDataDraft = primitiveDrafts.findLast(
    (draft) => draft.consumesMissingData
  );
  const drafts = filterDraftsByComponent(primitiveDrafts, item, viz);
  const lastMissingDataDraftIndex = missingDataDraft
    ? drafts.indexOf(missingDataDraft)
    : -1;
  const layout = resolveLegendItemLayout(item);
  const entryLabel = resolveLegendEntryLabel(item);
  // A side title is drawn apart; the entries then fill the rest of the width
  // the frame was dragged to.
  const sideHeaderWidth = layout.titleSide
    ? (getLegendSideHeader(item, legendTextStyle)?.width ?? 0)
    : 0;
  const minWidth =
    layout.width !== null
      ? Math.max(0, layout.width - sideHeaderWidth) || undefined
      : undefined;

  return drafts
    .map((draft, index): LegendSegment | null => {
      const textOptions = getLegendTextOptions(
        item,
        index,
        drafts.length,
        legendTextStyle
      );
      const svg = draft.create(
        {
          ...textOptions,
          ...(layout.titleSide
            ? { title: null, subtitle: null, note: null }
            : {}),
          minWidth,
          entrySpacing: layout.entrySpacing
        },
        {
          includeMissingDataFooter: index === lastMissingDataDraftIndex,
          layout,
          entryLabel
        }
      );

      return svg
        ? {
            key: draft.key,
            className: draft.className,
            kind: getLegendSegmentKind(draft),
            svg,
            resolveEntry: draft.resolveEntry
          }
        : null;
    })
    .filter((segment): segment is LegendSegment => segment !== null);
}

// Blocks without a channel of their own (a lone missing-data entry) go with
// the first channel.
function getDraftComponent(draft: LegendSegmentDraft): LegendComponent | null {
  if (draft.key === 'missing-data') {
    return null;
  }
  if (draft.key.startsWith('stroke-color')) {
    return 'stroke';
  }
  if (
    draft.key.includes('size') ||
    draft.key.includes('line-width') ||
    draft.key === 'unique-point-symbol'
  ) {
    return 'size';
  }
  return 'color';
}

function filterDraftsByComponent(
  drafts: LegendSegmentDraft[],
  item: LegendItem,
  viz: VisualizationConfig | undefined
): LegendSegmentDraft[] {
  if (!item.component || !item.primitive || !viz) {
    return drafts;
  }

  // A primitive's single legend records its channel but keeps every block.
  const components = getLegendComponents(viz, item.primitive);
  if (components.length < 2) {
    return drafts;
  }

  const isFirstComponent = components[0] === item.component;
  return drafts.filter((draft) => {
    const component = getDraftComponent(draft);
    return component === null ? isFirstComponent : component === item.component;
  });
}

const SIDE_TITLE_WIDTH_SHARE = 0.4;
const SIDE_TITLE_MIN_WIDTH_PX = 60;

/** The title and subtitle of a legend whose title sits at the left of its entries. */
export function getLegendSideHeader(
  item: LegendItem,
  legendTextStyle: LegendTextStyle
): LegendSvgDefinition | null {
  // A frame dragged wider or narrower gives the side title its share of the
  // width, so the title, subtitle and note reflow with the handle.
  const { width } = resolveLegendItemLayout(item);
  return draw_legend_side_header({
    title: item.title,
    subtitle: item.subtitle,
    fontSize: legendTextStyle.fontSize,
    fontFamily: legendTextStyle.fontFamily,
    maxWidth:
      width !== null
        ? Math.max(SIDE_TITLE_MIN_WIDTH_PX, width * SIDE_TITLE_WIDTH_SHARE)
        : undefined
  });
}

/** The note of a legend whose title sits at the left, across the whole frame. */
export function getLegendSideNote(
  item: LegendItem,
  legendTextStyle: LegendTextStyle,
  width: number
): LegendSvgDefinition | null {
  return draw_legend_side_note({
    note: item.note,
    width,
    fontSize: legendTextStyle.fontSize,
    fontFamily: legendTextStyle.fontFamily
  });
}

function getLegendTextOptions(
  item: LegendItem,
  index: number,
  count: number,
  legendTextStyle: LegendTextStyle
): CommonLegendTextOptions {
  return {
    fontFamily: legendTextStyle.fontFamily,
    fontSize: legendTextStyle.fontSize,
    title: index === 0 ? item.title : null,
    subtitle: index === 0 ? item.subtitle : null,
    note: index === count - 1 ? item.note : null
  };
}

function withEntryLabel<T extends { label: string }>(
  entry: T,
  context: LegendSegmentContext
): T {
  return context.entryLabel ? { ...entry, label: context.entryLabel } : entry;
}

function toLegendSvg(
  input: LegendSvgDefinition | string
): LegendSvgDefinition | null {
  const svg = typeof input === 'string' ? createLegendSvg(input) : input;
  return svg.width > 0 && svg.height > 0 ? svg : null;
}

function getClassedValueColumn(
  viz: VisualizationConfig,
  primitive: LegendSwatchPrimitive
): string | undefined {
  return primitive === 'point'
    ? getSymbolFillValueColumn(viz)
    : getPrimitiveValueColumn(viz, LEGEND_SWATCH_PRIMITIVE_FILTER[primitive]);
}

function getCategoryColumn(
  viz: VisualizationConfig,
  primitive: LegendSwatchPrimitive
): string | undefined {
  if (primitive === 'point') {
    return getSymbolPrimitive(viz)?.mode === SymbolMode.CATEGORIES
      ? getPrimitiveCategoryColumn(viz, PrimitiveFilterType.POINT)
      : getSymbolFillCategoryColumn(viz);
  }
  return getPrimitiveCategoryColumn(
    viz,
    LEGEND_SWATCH_PRIMITIVE_FILTER[primitive]
  );
}

// Classes are assigned as the map assigns them, from the breaks and the
// class count the map uses, so the legend points at the class the reader sees.
function createClassEntryResolver(
  column: string | undefined,
  breaks: readonly number[] | undefined,
  classCount: number,
  options: { singleClass?: boolean; mapClassCount?: number } = {}
): LegendEntryResolver | undefined {
  const finiteBreaks = (breaks ?? []).filter(Number.isFinite);
  if (!column || classCount < 1) {
    return undefined;
  }

  return (readValue) => {
    const value = readValue(column);
    if (value === undefined) {
      return null;
    }
    const numericValue = isMissingThematicValue(value) ? NaN : Number(value);
    if (!Number.isFinite(numericValue)) {
      return MISSING_LEGEND_ENTRY;
    }
    if (options.singleClass) {
      return classLegendEntry(0);
    }
    const classIndex = getClassIndexForValue(
      numericValue,
      finiteBreaks,
      options.mapClassCount ?? classCount
    );
    return classIndex === null
      ? null
      : classLegendEntry(Math.min(classIndex, classCount - 1));
  };
}

// The class count the layers hand to their classed size accessors.
function getMapSizeClassCount(
  classification: ClassificationConfig | undefined
): number | undefined {
  return classification?.numClasses ?? classification?.colors?.length;
}

function createClassedColorEntryResolver(
  column: string | undefined,
  classification: ClassificationConfig
): LegendEntryResolver | undefined {
  const colors = classification.colors ?? [];
  const breaks = (classification.breaks ?? []).filter(Number.isFinite);
  return createClassEntryResolver(
    column,
    breaks,
    getEffectiveClassedColors(colors, breaks).length,
    {
      singleClass: getSingleClassValue(classification) !== null,
      mapClassCount: colors.length
    }
  );
}

function createClassedEntryResolver(
  viz: VisualizationConfig,
  primitive: LegendSwatchPrimitive,
  classification: ClassificationConfig
): LegendEntryResolver | undefined {
  return createClassedColorEntryResolver(
    getClassedValueColumn(viz, primitive),
    classification
  );
}

function getCategoryValues(classification: ClassificationConfig): string[] {
  return (classification.categoryValues ?? classification.labels ?? []).map(
    (value) => String(value)
  );
}

function createCategoryEntryResolver(
  column: string | undefined
): LegendEntryResolver | undefined {
  if (!column) {
    return undefined;
  }

  return (readValue) => {
    const value = readValue(column);
    if (value === undefined) {
      return null;
    }
    return isMissingThematicValue(value)
      ? MISSING_LEGEND_ENTRY
      : categoryLegendEntry(String(value));
  };
}

function createCategoricalEntryResolver(
  viz: VisualizationConfig,
  primitive: LegendSwatchPrimitive
): LegendEntryResolver | undefined {
  return createCategoryEntryResolver(getCategoryColumn(viz, primitive));
}

function getClassedColorLegendDraft(
  viz: VisualizationConfig | undefined,
  primitive: LegendSwatchPrimitive
): LegendSegmentDraft | null {
  if (!viz) {
    return null;
  }

  const classification = getLegendClassedColorClassification(viz, primitive);
  const colors = classification?.colors ?? [];

  if (!classification || colors.length === 0) {
    return null;
  }

  // A single class is drawn as one swatch, from the list below.
  const isSingleClass = getSingleClassValue(classification) !== null;

  if (!isSingleClass && primitive === 'area') {
    const classPatternPalette = resolveClassPatternPalette(
      classification,
      FillMode.CLASSES
    );
    if (classPatternPalette) {
      return getQuantitativeColorLegendDraft(
        viz,
        classification,
        getClassPatternLegendFills(classPatternPalette)
      );
    }

    if (!classification.patternId) {
      return getQuantitativeColorLegendDraft(viz, classification);
    }
  } else if (!isSingleClass) {
    const barDraft = getQuantitativeColorLegendDraft(
      viz,
      classification,
      undefined,
      primitive
    );
    if (barDraft) {
      return barDraft;
    }
  }

  const items = getClassedColorLegendItems(viz, classification, primitive);
  if (items.length === 0) {
    return null;
  }

  const type = getSwatchType(
    primitive,
    primitive === 'area' && Boolean(classification.patternId)
  );
  return {
    key: `classed-color-${primitive}`,
    primitive,
    resolveEntry: createClassedEntryResolver(viz, primitive, classification),
    className:
      type === 'pattern' ? 'legend-svg--patterns' : 'legend-svg--categorical',
    consumesMissingData: isLegendMissingDataShown(viz, primitive),
    create: (options, context) =>
      toLegendSvg(
        draw_khartis_swatch_legend(items, {
          ...options,
          type,
          ...getMissingDataFooterOptions(
            viz,
            context.includeMissingDataFooter,
            primitive
          )
        })
      )
  };
}

function getStrokeColorLegendDraft(
  viz: VisualizationConfig | undefined,
  primitive: 'area' | 'point'
): LegendSegmentDraft | null {
  const config =
    primitive === 'point' ? getSymbolPrimitive(viz) : getPolygonPrimitive(viz);
  const classification = config?.strokeClassification;
  const colors = classification?.colors ?? [];
  if (
    !viz ||
    !config?.enabled ||
    !classification ||
    colors.length === 0 ||
    (config.strokeMode !== StrokeMode.CLASSES &&
      config.strokeMode !== StrokeMode.CATEGORIES)
  ) {
    return null;
  }

  if (repeatsFillLegend(viz, primitive, config.strokeMode, classification)) {
    return null;
  }

  if (config.strokeMode === StrokeMode.CLASSES) {
    const barDraft = getStrokeClassesLegendDraft(
      viz,
      classification,
      primitive
    );
    if (barDraft) return barDraft;
  }

  const filter = LEGEND_SWATCH_PRIMITIVE_FILTER[primitive];
  let entries: { label: string; color: string; entryKey: string }[];
  let resolveEntry: LegendEntryResolver | undefined;
  if (config.strokeMode === StrokeMode.CLASSES) {
    const breaks = (classification.breaks ?? []).filter(Number.isFinite);
    if (breaks.length === 0 && !classification.calendarStep) return null;
    const classColors = getEffectiveClassedColors(colors, breaks);
    entries = classColors.map((color, index) => ({
      label: getClassLabel(classification, breaks, classColors.length, index),
      color,
      entryKey: classLegendEntry(index)
    }));
    resolveEntry = createClassedColorEntryResolver(
      config.strokeValueColumn ?? getPrimitiveValueColumn(viz, filter),
      classification
    );
  } else {
    const labels = classification.labels ?? [];
    const values = getCategoryValues(classification);
    const disabled = new Set((classification.disabledLabels ?? []).map(String));
    entries = colors
      .map((color, index) => {
        const label =
          labels[index] ??
          m.palette_category_default_label({ index: index + 1 });
        return {
          label,
          color,
          entryKey: categoryLegendEntry(values[index] ?? label)
        };
      })
      .filter((entry) => !disabled.has(entry.label));
    resolveEntry = createCategoryEntryResolver(
      config.strokeCategoryColumn ?? getPrimitiveCategoryColumn(viz, filter)
    );
  }

  const symbol =
    primitive === 'point'
      ? getShapePath(getSymbolPrimitive(viz)?.shape ?? ShapeType.CIRCLE)
      : null;
  const strokeOpacity = getPrimitivePaintOpacity(viz, primitive).stroke;
  const items: KhartisLegendSwatchItem[] = entries.map(
    ({ label, color, entryKey }) => ({
      label,
      fill: 'none',
      stroke: color,
      strokeWidth: 2,
      strokeOpacity,
      entryKey,
      ...(symbol ? { symbol, size: 8 } : {})
    })
  );
  if (items.length === 0) return null;

  return {
    key: `stroke-color-${primitive}`,
    primitive,
    resolveEntry,
    className: 'legend-svg--categorical',
    consumesMissingData: false,
    create: (options) =>
      toLegendSvg(
        draw_khartis_swatch_legend(items, {
          ...options,
          type: getSwatchType(primitive, false)
        })
      )
  };
}

function getStrokeClassesLegendDraft(
  viz: VisualizationConfig,
  classification: ClassificationConfig,
  primitive: 'area' | 'point'
): LegendSegmentDraft | null {
  const config =
    primitive === 'point' ? getSymbolPrimitive(viz) : getPolygonPrimitive(viz);
  const filter = LEGEND_SWATCH_PRIMITIVE_FILTER[primitive];
  const valueColumn =
    config?.strokeValueColumn ?? getPrimitiveValueColumn(viz, filter);
  const domain = getColumnDomain(viz, valueColumn, filter);
  const thresholds = buildQuantiColorThresholds({
    breaks: classification.breaks,
    colors: classification.colors,
    min: classification.roundedMin ?? domain?.min,
    max: classification.roundedMax ?? domain?.max
  });
  if (!thresholds) return null;
  const formatThreshold = getCalendarThresholdFormatter(classification);

  return {
    key: `stroke-color-${primitive}`,
    primitive,
    resolveEntry: createClassedColorEntryResolver(valueColumn, classification),
    className: 'legend-svg--quantitative',
    consumesMissingData: false,
    create: (options, context) =>
      toLegendSvg(
        draw_quanti_color_legend(thresholds, classification.colors ?? [], {
          ...options,
          ...getClassBarLayoutOptions(context.layout),
          outlineWidth: 2,
          formatThreshold,
          swatch: getQuantiColorSwatch(viz, primitive, true),
          opacity: getPrimitivePaintOpacity(viz, primitive).stroke
        })
      )
  };
}

function repeatsFillLegend(
  viz: VisualizationConfig,
  primitive: 'area' | 'point',
  strokeMode: StrokeMode,
  stroke: ClassificationConfig
): boolean {
  const classed = strokeMode === StrokeMode.CLASSES;
  const fillPrimitives = classed
    ? getClassedColorLegendPrimitives(viz)
    : getCategoricalColorLegendPrimitives(viz);
  if (!fillPrimitives.includes(primitive)) return false;

  const fill = classed
    ? getLegendClassedColorClassification(viz, primitive)
    : getLegendCategoricalClassification(viz, primitive);
  const sameList = (a: unknown[] = [], b: unknown[] = []) =>
    a.length === b.length && a.every((value, index) => value === b[index]);
  return (
    !!fill &&
    sameList(fill.colors, stroke.colors) &&
    (classed
      ? sameList(fill.breaks, stroke.breaks)
      : sameList(fill.labels, stroke.labels))
  );
}

function getTextColorLegendDraft(
  viz: VisualizationConfig | undefined
): LegendSegmentDraft | null {
  const text = getTextPrimitive(viz);
  const classification =
    viz && getPrimitiveClassification(viz, PrimitiveFilterType.TEXT);

  if (!viz || !text?.enabled || !classification?.colors?.length) {
    return null;
  }

  const stroke = text.halo ? (text.haloColor ?? DEFAULT_COLORS.halo) : 'none';
  const strokeWidth = getTextLegendStrokeWidth(text.haloWidth, text.halo);
  const symbol = getTextLegendSymbolPath();

  if (
    text.colorMode === ColorMode.CATEGORIES &&
    getPrimitiveCategoryColumn(viz, PrimitiveFilterType.TEXT)
  ) {
    const disabled = new Set(
      (classification.disabledLabels ?? []).map((label) => String(label))
    );
    const values = getCategoryValues(classification);
    const allCategories: CategoryItem[] = (classification.colors ?? [])
      .map((color, index) => {
        const label =
          classification.labels?.[index] ??
          m.palette_category_default_label({ index: index + 1 });

        return {
          label,
          fill: color,
          stroke,
          strokeWidth,
          symbol,
          size: 9,
          opacity: text.opacity,
          entryKey: categoryLegendEntry(values[index] ?? label)
        };
      })
      .filter((entry) => !disabled.has(entry.label));
    const categories = allCategories;

    if (categories.length === 0) {
      return null;
    }

    return {
      key: 'text-categorical-color',
      primitive: 'text',
      resolveEntry: createCategoryEntryResolver(
        getPrimitiveCategoryColumn(viz, PrimitiveFilterType.TEXT)
      ),
      className: 'legend-svg--text-color',
      consumesMissingData: isTextLegendMissingDataShown(viz),
      create: (options, context) =>
        toLegendSvg(
          draw_categorical_legend(categories, {
            ...options,
            type: 'symbol',
            ...getTextCategoricalMissingDataFooterOptions(
              text,
              context.includeMissingDataFooter
            )
          })
        )
    };
  }

  if (
    text.colorMode === ColorMode.CLASSES &&
    getPrimitiveValueColumn(viz, PrimitiveFilterType.TEXT)
  ) {
    const breaks = (classification.breaks ?? []).filter(Number.isFinite);
    const colors = getEffectiveClassedColors(
      classification.colors ?? [],
      breaks
    );
    const items = colors.map((color, index) => ({
      label: getClassLabel(classification, breaks, colors.length, index),
      fill: color,
      stroke,
      strokeWidth,
      symbol,
      size: 9,
      opacity: text.opacity,
      entryKey: classLegendEntry(index)
    }));

    if (items.length === 0) {
      return null;
    }

    return {
      key: 'text-classed-color',
      primitive: 'text',
      resolveEntry: createClassedColorEntryResolver(
        getPrimitiveValueColumn(viz, PrimitiveFilterType.TEXT),
        classification
      ),
      className: 'legend-svg--text-color',
      consumesMissingData: isTextLegendMissingDataShown(viz),
      create: (options, context) =>
        toLegendSvg(
          draw_khartis_swatch_legend(items, {
            ...options,
            type: 'symbol',
            ...getTextMissingDataFooterOptions(
              text,
              context.includeMissingDataFooter
            )
          })
        )
    };
  }

  return null;
}

// Classed labels step through discrete font sizes, exactly like classed
// symbols step through discrete radii, so the legend shows one glyph per class
// at the size the renderer gives it — not the continuous ramp of the
// proportional mode.
function getTextSizeClassLegendItems(
  viz: VisualizationConfig,
  text: NonNullable<VisualizationConfig['text']>,
  style: {
    baseSize: number;
    fill: string;
    stroke: string;
  }
): KhartisLegendSwatchItem[] {
  const classification = getPrimitiveClassification(
    viz,
    PrimitiveFilterType.TEXT
  );
  const breaks = (classification?.breaks ?? []).filter(Number.isFinite);
  const classCount = getClassificationClassCount(classification);

  if (breaks.length === 0 || classCount < 1) {
    return [];
  }

  const { minSize, maxSize } = resolveVariableTextSizeBounds(style.baseSize);
  const strokeWidth = getTextLegendStrokeWidth(text.haloWidth, text.halo);
  const colors = classification?.colors ?? [];

  return Array.from({ length: classCount }, (_, index) => {
    // Same linear step the renderer applies per class index.
    const classSize =
      classCount === 1
        ? maxSize
        : minSize + (index * (maxSize - minSize)) / (classCount - 1);

    return {
      label: getColorScaleLabel(breaks, classCount, index),
      entryKey: classLegendEntry(index),
      fill:
        text.colorMode === ColorMode.UNIQUE
          ? style.fill
          : (colors[index] ?? style.fill),
      stroke: style.stroke,
      strokeWidth,
      opacity: text.opacity,
      symbol: getTextLegendSymbolPath(),
      size: Math.round(classSize)
    };
  });
}

function getTextSizeLegendDraft(
  viz: VisualizationConfig | undefined
): LegendSegmentDraft | null {
  const text = getTextPrimitive(viz);

  if (
    !viz ||
    !text?.enabled ||
    (text.sizeMode !== SizeMode.PROPORTIONAL &&
      text.sizeMode !== SizeMode.CLASSES) ||
    !text.valueColumn
  ) {
    return null;
  }

  const values = getNumericColumnValues(
    viz,
    text.valueColumn,
    PrimitiveFilterType.TEXT
  );
  if (values.length === 0) {
    return null;
  }

  const baseSize = text.size ?? SLIDER_LIMITS.textSize.min;
  const clampedBaseSize = Math.min(
    Math.max(baseSize, SLIDER_LIMITS.textSize.min),
    SLIDER_LIMITS.textSize.max
  );
  // draw_symbols_legend builds its glyph twice as tall as the size it is given,
  // so half the font size draws the largest label at the size the map uses.
  const proportionalLegendSize = clampedBaseSize / 2;
  const fill =
    text.colorMode === ColorMode.UNIQUE
      ? Array.isArray(text.color)
        ? (text.color[0] ?? DEFAULT_COLORS.text)
        : (text.color ?? DEFAULT_COLORS.text)
      : DEFAULT_COLORS.text;
  const stroke = text.halo ? (text.haloColor ?? DEFAULT_COLORS.halo) : 'none';

  if (text.sizeMode === SizeMode.CLASSES) {
    const items = getTextSizeClassLegendItems(viz, text, {
      baseSize: clampedBaseSize,
      fill,
      stroke
    });

    if (items.length === 0) {
      return null;
    }

    return {
      key: 'text-size-classes',
      primitive: 'text',
      resolveEntry: createClassEntryResolver(
        text.valueColumn,
        getPrimitiveClassification(viz, PrimitiveFilterType.TEXT)?.breaks,
        items.length
      ),
      className: 'legend-svg--text-size',
      consumesMissingData: isTextLegendMissingDataShown(viz),
      create: (options, context) =>
        toLegendSvg(
          draw_khartis_swatch_legend(items, {
            ...options,
            type: 'symbol',
            ...getTextMissingDataFooterOptions(
              text,
              context.includeMissingDataFooter
            )
          })
        )
    };
  }

  return {
    key: 'text-size',
    primitive: 'text',
    className: 'legend-svg--text-size',
    consumesMissingData: isTextLegendMissingDataShown(viz),
    create: (options, context) =>
      toLegendSvg(
        draw_symbols_legend(values, {
          ...options,
          type: 'text',
          size: proportionalLegendSize,
          fill,
          stroke,
          nodata: context.includeMissingDataFooter
            ? Boolean(text.missingData?.show)
            : false,
          nodataLabel: context.includeMissingDataFooter
            ? m.missing_data_text()
            : undefined
        })
      )
  };
}

// Classed colors read as one graduated bar whatever the primitive, like a
// choropleth: each class cell holds the primitive's own mark.
function getQuantiColorSwatch(
  viz: VisualizationConfig,
  primitive: LegendSwatchPrimitive,
  outline = false
): QuantiColorSwatch {
  switch (primitive) {
    case 'line':
      return {
        type: 'line',
        strokeWidth: getLineLegendSwatchWidth(viz),
        dashed: getLinePrimitive(viz)?.dashed ?? false
      };
    case 'point':
      return {
        type: 'symbol',
        path: getShapePath(getSymbolPrimitive(viz)?.shape ?? ShapeType.CIRCLE),
        outline,
        nodataPath: getShapePath(
          resolveMissingDataPointShape(
            getLegendMissingDataConfig(viz, 'point')?.shape
          )
        )
      };
    case 'area':
    default:
      return { type: 'box' };
  }
}

function getClassBarLayoutOptions(layout: ResolvedLegendItemLayout): {
  variable_width: boolean;
  orientation: 'horizontal' | 'vertical';
  lowAtBottom: boolean;
} {
  return {
    variable_width: layout.proportionalClasses,
    orientation: layout.classBarOrientation,
    lowAtBottom: layout.lowAtBottom
  };
}

function getQuantitativeColorLegendDraft(
  viz: VisualizationConfig,
  classification: ClassificationConfig,
  classPatternFills?: (LegendPatternFill | null)[],
  primitive: LegendSwatchPrimitive = 'area'
): LegendSegmentDraft | null {
  const filter = LEGEND_SWATCH_PRIMITIVE_FILTER[primitive];
  const valueColumn = getClassedValueColumn(viz, primitive);
  const domain = getColumnDomain(viz, valueColumn, filter);
  // A shared facet scale merges several domains, so the classification's own
  // bounds stop describing it — except calendar bounds, computed on the pool.
  const hasSharedScale =
    !classification.calendarStep &&
    getSharedFacetScaleColumns(viz, valueColumn).length > 0;
  const formatThreshold = getCalendarThresholdFormatter(classification);
  const roundedMin = hasSharedScale ? undefined : classification.roundedMin;
  const roundedMax = hasSharedScale ? undefined : classification.roundedMax;
  const thresholds = buildQuantiColorThresholds({
    breaks: classification.breaks,
    colors: classification.colors,
    min: roundedMin ?? domain?.min,
    max: roundedMax ?? domain?.max
  });

  if (!thresholds) {
    return null;
  }

  return {
    key:
      primitive === 'area'
        ? 'quantitative-color'
        : `quantitative-color-${primitive}`,
    primitive,
    resolveEntry: createClassedEntryResolver(viz, primitive, classification),
    className: classPatternFills
      ? 'legend-svg--patterns'
      : 'legend-svg--quantitative',
    consumesMissingData: isLegendMissingDataShown(viz, primitive),
    create: (options, context) =>
      toLegendSvg(
        draw_quanti_color_legend(thresholds, classification.colors ?? [], {
          ...options,
          ...getClassBarLayoutOptions(context.layout),
          classPatternFills,
          formatThreshold,
          swatch: getQuantiColorSwatch(viz, primitive),
          opacity:
            primitive === 'line'
              ? getPrimitivePaintOpacity(viz, primitive).stroke
              : getPrimitivePaintOpacity(viz, primitive).fill,
          ...getQuantiColorMissingDataOptions(
            viz,
            context.includeMissingDataFooter,
            primitive
          )
        })
      )
  };
}

// The no-data box mirrors the map: missing-data color with its hatch.
function getQuantiColorMissingDataOptions(
  viz: VisualizationConfig,
  includeFooter: boolean,
  primitive: LegendSwatchPrimitive = 'area'
): {
  nodata: boolean;
  nodataLabel?: string;
  nodataFill?: string;
  nodataPatternFill?: LegendPatternFill | null;
} {
  if (!includeFooter || !isLegendMissingDataShown(viz, primitive)) {
    return { nodata: false };
  }

  const item = getMissingDataLegendItem(viz, primitive);
  return {
    nodata: true,
    nodataLabel: item.label,
    nodataFill: item.fill ?? item.stroke,
    nodataPatternFill: item.patternFill
  };
}

function getCategoricalLegendDraft(
  viz: VisualizationConfig | undefined,
  primitive: LegendSwatchPrimitive
): LegendSegmentDraft | null {
  if (!viz) {
    return null;
  }

  const classification = getLegendCategoricalClassification(viz, primitive);
  const entries = getLegendCategoricalEntries(viz, primitive);

  if (!classification || entries.length === 0) {
    return null;
  }

  if (primitive === 'area') {
    const classPatternPalette = resolveClassPatternPalette(
      classification,
      FillMode.CATEGORIES
    );
    if (classPatternPalette) {
      const patternFills = getClassPatternLegendFills(classPatternPalette);
      const opacity = getPrimitivePaintOpacity(viz, 'area').fill;
      const categories: CategoryItem[] = entries.map((entry) => ({
        label: entry.label,
        fill: classPatternPalette[0]?.background ?? 'none',
        fillOpacity: opacity,
        patternFill: patternFills[entry.originalIndex] ?? null,
        patternOpacity: opacity,
        entryKey: categoryLegendEntry(entry.value)
      }));

      return {
        key: 'categorical-patterns',
        primitive,
        resolveEntry: createCategoricalEntryResolver(viz, primitive),
        className: 'legend-svg--patterns',
        consumesMissingData: isLegendMissingDataShown(viz, primitive),
        create: (options, context) =>
          toLegendSvg(
            draw_categorical_legend(categories, {
              ...options,
              type: 'pattern',
              ...getCategoricalMissingDataFooterOptions(
                viz,
                primitive,
                context.includeMissingDataFooter
              )
            })
          )
      };
    }

    if (classification.patternId) {
      const items = entries.map((entry) => ({
        ...getPatternLegendItem(entry.label, entry.color, classification),
        entryKey: categoryLegendEntry(entry.value)
      }));

      return {
        key: 'categorical-patterns',
        primitive,
        resolveEntry: createCategoricalEntryResolver(viz, primitive),
        className: 'legend-svg--patterns',
        consumesMissingData: isLegendMissingDataShown(viz, primitive),
        create: (options, context) =>
          toLegendSvg(
            draw_khartis_swatch_legend(items, {
              ...options,
              type: 'pattern',
              ...getCategoricalSwatchFooterOptions(
                viz,
                context.includeMissingDataFooter,
                primitive
              )
            })
          )
      };
    }
  }

  const { type, categories } = getCategoricalLegendItems(
    viz,
    entries,
    primitive
  );

  return {
    key: `categorical-color-${primitive}`,
    primitive,
    resolveEntry: createCategoricalEntryResolver(viz, primitive),
    className: 'legend-svg--categorical',
    consumesMissingData: isLegendMissingDataShown(viz, primitive),
    create: (options, context) =>
      toLegendSvg(
        draw_categorical_legend(categories, {
          ...options,
          type,
          ...getCategoricalMissingDataFooterOptions(
            viz,
            primitive,
            context.includeMissingDataFooter
          )
        })
      )
  };
}

function getPointSizeLegendDrafts(
  viz: VisualizationConfig | undefined
): LegendSegmentDraft[] {
  const scale = getPointSizeLegendScale(
    viz,
    getColumnDomain(viz, viz?.mapping.sizeColumn, PrimitiveFilterType.POINT)
  );

  if (!viz || !scale) {
    return [];
  }

  const type = getSymbolLegendType(scale.shape);
  const symbol = getSymbolPrimitive(viz);
  const maxSize = symbol?.maxSize ?? 18;
  const barWidth = symbol?.barWidth ?? DEFAULT_LINEAR_SYMBOL_BAR_WIDTH;

  if (scale.kind === 'proportional' && !scale.secondary && type) {
    const values = getNumericColumnValues(
      viz,
      viz.mapping.sizeColumn,
      PrimitiveFilterType.POINT
    );
    if (values.length > 0) {
      return [
        {
          key: 'point-size',
          primitive: 'point',
          className: 'legend-svg--symbols',
          consumesMissingData: isLegendMissingDataShown(viz, 'point'),
          create: (options, context) =>
            toLegendSvg(
              // A single graduated column carries its meaning in the size
              // alone, so the symbols stay unfilled outlines.
              draw_symbols_legend(values, {
                ...options,
                type,
                size: maxSize,
                bar_width: barWidth,
                ...(isSignedProportionalSymbol(viz)
                  ? { colorSwatches: buildSignColorSwatches(viz) }
                  : {}),
                nodata: context.includeMissingDataFooter
                  ? isLegendMissingDataShown(viz, 'point')
                  : false,
                nodataLabel: context.includeMissingDataFooter
                  ? m.missing_data_text()
                  : undefined
              })
            )
        }
      ];
    }
  }

  if (scale.secondary && type) {
    const primaryColumn = symbol?.sizeColumn ?? viz.mapping.sizeColumn;
    const secondaryColumn = scale.secondary.valueColumn;

    if (!primaryColumn || !secondaryColumn) {
      return [];
    }

    // A shared scale means one graduated column reads for both variables, so
    // the column stays neutral and the colour boxes underneath carry the
    // variables — the same shape the cross-zero legend uses for + and -.
    if (scale.commonScale !== false) {
      const sharedValues = [
        ...getNumericColumnValues(
          viz,
          primaryColumn,
          PrimitiveFilterType.POINT
        ),
        ...getNumericColumnValues(
          viz,
          secondaryColumn,
          PrimitiveFilterType.POINT
        )
      ];
      if (sharedValues.length === 0) {
        return [];
      }

      return [
        {
          key: 'double-point-size',
          primitive: 'point',
          className: 'legend-svg--double-symbols',
          consumesMissingData: isLegendMissingDataShown(viz, 'point'),
          create: (options, context) =>
            toLegendSvg(
              draw_symbols_legend(sharedValues, {
                ...options,
                type,
                size: maxSize,
                bar_width: barWidth,
                colorSwatches: [
                  { color: scale.fillColor, label: primaryColumn },
                  {
                    color: scale.secondary?.fillColor ?? scale.fillColor,
                    label: secondaryColumn
                  }
                ],
                nodata: context.includeMissingDataFooter
                  ? isLegendMissingDataShown(viz, 'point')
                  : false,
                nodataLabel: context.includeMissingDataFooter
                  ? m.missing_data_text()
                  : undefined
              })
            )
        }
      ];
    }

    // Own scales cannot share a graduated column: each variable gets a
    // complete symbol legend of its own, named and coloured after its column.
    return [
      {
        column: primaryColumn,
        color: scale.fillColor,
        key: 'double-point-size-primary'
      },
      {
        column: secondaryColumn,
        color: scale.secondary.fillColor,
        key: 'double-point-size-secondary'
      }
    ]
      .map((variable): LegendSegmentDraft | null => {
        const values = getNumericColumnValues(
          viz,
          variable.column,
          PrimitiveFilterType.POINT
        );
        if (values.length === 0) {
          return null;
        }

        return {
          key: variable.key,
          primitive: 'point',
          className: 'legend-svg--symbols',
          consumesMissingData: isLegendMissingDataShown(viz, 'point'),
          create: (
            options: CommonLegendTextOptions,
            context: LegendSegmentContext
          ) =>
            toLegendSvg(
              draw_symbols_legend(values, {
                ...options,
                subtitle: variable.column,
                type,
                size: maxSize,
                fill: variable.color,
                stroke: scale.strokeColor,
                bar_width: barWidth,
                nodata: context.includeMissingDataFooter
                  ? isLegendMissingDataShown(viz, 'point')
                  : false,
                nodataLabel: context.includeMissingDataFooter
                  ? m.missing_data_text()
                  : undefined
              })
            )
        };
      })
      .filter((draft): draft is LegendSegmentDraft => draft !== null);
  }

  const items = getPointSizeLegendItems(viz, scale);
  if (items.length === 0) {
    return [];
  }

  return [
    {
      key: 'point-size-classes',
      primitive: 'point',
      // Classed sizes read the symbol's value column, as the map sizes them.
      resolveEntry: createClassEntryResolver(
        symbol?.valueColumn,
        getPrimitiveClassification(viz, PrimitiveFilterType.POINT)?.breaks ??
          viz.classification?.breaks,
        items.length,
        {
          mapClassCount: getMapSizeClassCount(
            getPrimitiveClassification(viz, PrimitiveFilterType.POINT)
          )
        }
      ),
      className: 'legend-svg--symbols',
      consumesMissingData: isLegendMissingDataShown(viz, 'point'),
      create: (options, context) =>
        toLegendSvg(
          draw_khartis_swatch_legend(items, {
            ...options,
            type: 'symbol',
            ...getMissingDataFooterOptions(
              viz,
              context.includeMissingDataFooter,
              'point'
            )
          })
        )
    }
  ];
}

function getUniquePointSymbolLegendDraft(
  viz: VisualizationConfig | undefined
): LegendSegmentDraft | null {
  const symbol = getSymbolPrimitive(viz);

  if (!viz || !symbol?.enabled || symbol.mode !== SymbolMode.UNIQUE) {
    return null;
  }

  if (
    symbol.fillMode === FillMode.CLASSES ||
    symbol.fillMode === FillMode.CATEGORIES
  ) {
    return null;
  }

  const fill =
    symbol.fillMode === FillMode.NONE
      ? 'none'
      : resolveLegendColor(symbol.fillColor, DEFAULT_COLORS.fill);
  const stroke =
    symbol.strokeMode === StrokeMode.NONE
      ? 'none'
      : resolveLegendColor(symbol.strokeColor, DEFAULT_COLORS.stroke);

  const item: KhartisLegendSwatchItem = {
    label: m.symbols_title(),
    fill,
    stroke,
    strokeWidth:
      symbol.strokeMode === StrokeMode.NONE
        ? 0
        : Math.max(
            0.5,
            symbol.strokeWidth ?? VISUALIZATION_DEFAULTS.strokeWidth
          ),
    fillOpacity: normalizeLegendOpacity(symbol.opacity, 1),
    strokeOpacity: normalizeLegendOpacity(symbol.strokeOpacity, 1),
    symbol: getShapePath(symbol.shape ?? ShapeType.CIRCLE),
    size: getUniquePointLegendDisplaySize(symbol.size)
  };

  return {
    key: 'unique-point-symbol',
    primitive: 'point',
    className: 'legend-svg--symbols',
    consumesMissingData: isLegendMissingDataShown(viz, 'point'),
    create: (options, context) =>
      toLegendSvg(
        draw_khartis_swatch_legend([withEntryLabel(item, context)], {
          ...options,
          type: 'symbol',
          ...getMissingDataFooterOptions(
            viz,
            context.includeMissingDataFooter,
            'point'
          )
        })
      )
  };
}

// A polygon fill with no variable still needs naming (see
// getEnabledLegendPrimitives): like unique symbols, it gets one entry in its
// map style instead of a frame holding only a title.
function getUniquePolygonLegendDraft(
  viz: VisualizationConfig
): LegendSegmentDraft | null {
  const polygon = getPolygonPrimitive(viz);
  if (!polygon?.enabled) {
    return null;
  }

  const fillNone = polygon.fillMode === FillMode.NONE;
  const strokeNone = polygon.strokeMode === StrokeMode.NONE;
  if (
    (polygon.fillMode !== FillMode.UNIQUE && !fillNone) ||
    (polygon.strokeMode !== StrokeMode.UNIQUE && !strokeNone) ||
    (fillNone && strokeNone)
  ) {
    return null;
  }

  const fill = resolveLegendColor(polygon.fillColor, DEFAULT_COLORS.fill);
  const classification =
    getPrimitiveClassification(viz, PrimitiveFilterType.POLYGON) ??
    viz.classification;
  const classPatternPalette = fillNone
    ? null
    : resolveClassPatternPalette(classification, FillMode.UNIQUE);
  const patternItem =
    !fillNone && !classPatternPalette && classification?.patternId
      ? getPatternLegendItem(m.polygons_title(), fill, classification)
      : null;
  const patternFill = classPatternPalette
    ? (getClassPatternLegendFills(classPatternPalette)[0] ?? null)
    : (patternItem?.patternFill ?? null);

  const item: KhartisLegendSwatchItem = {
    label: m.polygons_title(),
    fill: fillNone
      ? 'none'
      : classPatternPalette
        ? (classPatternPalette[0]?.background ?? 'none')
        : fill,
    stroke: strokeNone
      ? 'none'
      : resolveLegendColor(polygon.strokeColor, DEFAULT_COLORS.stroke),
    strokeWidth: strokeNone
      ? 0
      : Math.min(
          3,
          (polygon.strokeWidth ?? VISUALIZATION_DEFAULTS.strokeWidth) /
            POLYGON_STROKE_WIDTH_DIVISOR
        ),
    fillOpacity: normalizeLegendOpacity(polygon.fillOpacity, 1),
    strokeOpacity: normalizeLegendOpacity(polygon.strokeOpacity, 1),
    patternFill,
    patternOpacity: patternFill
      ? normalizeLegendOpacity(polygon.fillOpacity, 1)
      : undefined,
    dashed: !strokeNone && polygon.strokeDashed
  };

  return {
    key: 'unique-polygon',
    primitive: 'area',
    className: 'legend-svg--unique',
    consumesMissingData: isLegendMissingDataShown(viz, 'area'),
    create: (options, context) =>
      toLegendSvg(
        draw_khartis_swatch_legend([withEntryLabel(item, context)], {
          ...options,
          type: patternFill ? 'pattern' : 'box',
          ...getMissingDataFooterOptions(
            viz,
            context.includeMissingDataFooter,
            'area'
          )
        })
      )
  };
}

function getUniqueLineLegendDraft(
  viz: VisualizationConfig
): LegendSegmentDraft | null {
  const line = getLinePrimitive(viz);
  if (
    !line?.enabled ||
    line.colorMode !== ColorMode.UNIQUE ||
    line.thicknessMode !== ThicknessMode.UNIQUE
  ) {
    return null;
  }

  const step: KhartisLineWidthLegendStep = {
    label: m.lines_title(),
    width: Math.max(1, Math.min(8, line.width ?? 2)),
    color: resolveLegendColor(line.color, DEFAULT_COLORS.line),
    opacity: normalizeLegendOpacity(line.opacity, 1),
    dashed: line.dashed ?? false
  };

  return {
    key: 'unique-line',
    primitive: 'line',
    className: 'legend-svg--unique',
    consumesMissingData: isLegendMissingDataShown(viz, 'line'),
    create: (options, context) =>
      toLegendSvg(
        draw_khartis_line_width_legend([withEntryLabel(step, context)], {
          ...options,
          ...getMissingDataFooterOptions(
            viz,
            context.includeMissingDataFooter,
            'line'
          )
        })
      )
  };
}

function getLineWidthLegendDraft(
  viz: VisualizationConfig | undefined
): LegendSegmentDraft | null {
  const line = getLinePrimitive(viz);
  const sizeColumn = line?.sizeColumn ?? viz?.mapping.sizeColumn;
  const scale = getLineWidthLegendScale(
    viz,
    getColumnDomain(viz, sizeColumn, PrimitiveFilterType.LINE),
    getNumericColumnValues(viz, sizeColumn, PrimitiveFilterType.LINE)
  );

  if (!viz || !scale) {
    return null;
  }

  if (scale.kind === 'proportional') {
    const proportionalSteps = scale.steps.map((step) => ({
      label: getLegendStepLabel(step, undefined),
      width: step.size
    }));

    return {
      key: 'proportional-line-width',
      primitive: 'line',
      className: 'legend-svg--line-width',
      consumesMissingData: isLegendMissingDataShown(viz, 'line'),
      create: (options, context) =>
        toLegendSvg(
          draw_khartis_proportional_line_legend(proportionalSteps, {
            ...options,
            dashed: scale.dashed,
            footerItems: getMissingDataFooterOptions(
              viz,
              context.includeMissingDataFooter,
              'line'
            ).footerItems
          })
        )
    };
  }

  // Classed thicknesses read like classed colors: one class bar, here with
  // a line growing thicker from class to class.
  const classification = getLineThicknessClassification(viz);
  const strokeWidths: number[] = [];
  for (const step of scale.steps) {
    if (step.kind === 'classes') {
      strokeWidths[step.index] = getLineLegendDisplayWidth(scale, step.size);
    }
  }
  const domain = getColumnDomain(viz, sizeColumn, PrimitiveFilterType.LINE);
  const colors = strokeWidths.map(() => scale.color);
  const thresholds = buildQuantiColorThresholds({
    breaks: classification?.breaks,
    colors,
    min: classification?.roundedMin ?? domain?.min,
    max: classification?.roundedMax ?? domain?.max
  });
  if (!thresholds) {
    return null;
  }

  return {
    key: 'line-width',
    primitive: 'line',
    // Classed widths read the line's value column, as the map sizes them.
    resolveEntry: createClassEntryResolver(
      getLinePrimitive(viz)?.valueColumn,
      classification?.breaks,
      strokeWidths.length,
      { mapClassCount: getMapSizeClassCount(classification) }
    ),
    className: 'legend-svg--quantitative',
    consumesMissingData: isLegendMissingDataShown(viz, 'line'),
    create: (options, context) =>
      toLegendSvg(
        draw_quanti_color_legend(thresholds, colors, {
          ...options,
          ...getClassBarLayoutOptions(context.layout),
          swatch: {
            type: 'line',
            strokeWidth: Math.max(...strokeWidths),
            strokeWidths,
            dashed: scale.dashed
          },
          opacity: scale.opacity,
          ...getQuantiColorMissingDataOptions(
            viz,
            context.includeMissingDataFooter,
            'line'
          )
        })
      )
  };
}

function getDensityLegendDraft(
  viz: VisualizationConfig | undefined
): LegendSegmentDraft | null {
  const scale = getDensityLegendScale(viz);

  if (!viz || !scale) {
    return null;
  }

  return {
    key: 'density',
    primitive: 'area',
    className: 'legend-svg--density',
    consumesMissingData: isLegendMissingDataShown(viz, 'area'),
    create: (options, context) =>
      toLegendSvg(
        draw_khartis_density_legend({
          ...options,
          ratioLabel: m.density_ratio_label({ ratio: String(scale.ratio) }),
          dotSize: scale.dotSize,
          fill: scale.fillColor,
          ...getMissingDataFooterOptions(
            viz,
            context.includeMissingDataFooter,
            'area'
          )
        })
      )
  };
}

function getMissingDataLegendDraft(
  viz: VisualizationConfig
): LegendSegmentDraft | null {
  const primitive = resolveMissingDataLegendPrimitive(viz);
  const missingData = getLegendMissingDataConfig(viz, primitive);
  if (!missingData?.show) {
    return null;
  }

  const item = getMissingDataLegendItem(viz, primitive);

  return {
    key: 'missing-data',
    primitive,
    className: 'legend-svg--missing-data',
    create: (options, _context) =>
      toLegendSvg(
        draw_khartis_swatch_legend([item], {
          ...options,
          type: primitive === 'point' ? 'symbol' : 'pattern'
        })
      )
  };
}

function getCategoricalLegendItems(
  viz: VisualizationConfig,
  entries: LegendCategoricalEntry[],
  primitive: ReturnType<typeof resolveLegendColorSwatchPrimitive>
): { type: CategoricalShapeType; categories: CategoryItem[] } {
  let type: CategoricalShapeType = 'box';
  const opacity = getPrimitivePaintOpacity(viz, primitive);
  const categories: CategoryItem[] = entries.map((entry) => ({
    label: entry.label,
    fill: entry.color,
    stroke: 'none',
    strokeWidth: 0,
    fillOpacity: opacity.fill,
    entryKey: categoryLegendEntry(entry.value)
  }));

  if (primitive === 'line') {
    type = 'line';
    categories.forEach((category) => {
      category.stroke = category.fill;
      category.strokeWidth = getLineLegendSwatchWidth(viz);
      category.strokeOpacity = opacity.stroke;
    });
  } else if (primitive === 'point') {
    type = 'symbol';
    categories.forEach((category, index) => {
      const shape = getLegendPointCategoryShape(
        viz,
        entries[index].originalIndex
      );
      category.symbol = getShapePath(shape);
      category.stroke = 'rgba(0, 0, 0, 0.25)';
      category.strokeWidth = 0.75;
      category.size = getLegendPointCategorySize(
        viz,
        entries[index].originalIndex
      );
    });
  }

  return { type, categories };
}

function getClassedColorLegendItems(
  viz: VisualizationConfig,
  classification: ClassificationConfig,
  primitive: ReturnType<typeof resolveLegendColorSwatchPrimitive>
): KhartisLegendSwatchItem[] {
  const breaks = (classification.breaks ?? []).filter(Number.isFinite);
  const colors = getEffectiveClassedColors(classification.colors ?? [], breaks);
  const opacity = getPrimitivePaintOpacity(viz, primitive);
  const singleClassValue = getSingleClassValue(classification);

  return colors.map((color, index): KhartisLegendSwatchItem => {
    const label =
      singleClassValue !== null
        ? formatValue(singleClassValue)
        : getClassLabel(classification, breaks, colors.length, index);
    const entryKey = classLegendEntry(index);

    if (primitive === 'line') {
      return {
        label,
        stroke: color,
        strokeWidth: getLineLegendSwatchWidth(viz),
        opacity: opacity.stroke,
        dashed: getLinePrimitive(viz)?.dashed ?? false,
        entryKey
      };
    }

    if (primitive === 'point') {
      const symbol = getSymbolPrimitive(viz);
      return {
        label,
        fill: color,
        stroke: 'rgba(0, 0, 0, 0.25)',
        strokeWidth: 0.75,
        fillOpacity: opacity.fill,
        symbol: getShapePath(symbol?.shape ?? ShapeType.CIRCLE),
        size: 8,
        entryKey
      };
    }

    return {
      label,
      fill: color,
      stroke: 'rgba(0, 0, 0, 0.15)',
      strokeWidth: 1,
      fillOpacity: opacity.fill,
      entryKey
    };
  });
}

function getPointSizeLegendItems(
  viz: VisualizationConfig,
  scale: PointSizeLegendScale
): KhartisLegendSwatchItem[] {
  const classification = getPrimitiveClassification(
    viz,
    PrimitiveFilterType.POINT
  );
  const breaks = classification?.breaks ?? viz.classification?.breaks;
  const classCount = getClassificationClassCount(classification);

  return scale.steps.map((step) => ({
    label: getLegendStepLabel(step, breaks, classCount),
    ...(step.kind === 'classes'
      ? { entryKey: classLegendEntry(step.index) }
      : {}),
    fill: scale.fillColor,
    stroke: scale.strokeColor,
    strokeWidth: 0.75,
    fillOpacity: scale.fillOpacity,
    symbol: getShapePath(scale.shape),
    size: getPointLegendDisplaySize(step.size)
  }));
}

function getMissingDataFooterOptions(
  viz: VisualizationConfig,
  includeFooter = true,
  primitive: LegendSwatchPrimitive = resolveMissingDataLegendPrimitive(viz)
): {
  footerItems?: KhartisLegendSwatchItem[];
  footerType?: KhartisLegendSwatchType;
} {
  if (!includeFooter || !isLegendMissingDataShown(viz, primitive)) {
    return {};
  }

  return {
    footerItems: [getMissingDataLegendItem(viz, primitive)],
    footerType: getSwatchType(primitive, primitive === 'area')
  };
}

function getCategoricalSwatchFooterOptions(
  viz: VisualizationConfig,
  includeMissingData: boolean,
  primitive: LegendSwatchPrimitive
): {
  footerItems?: KhartisLegendSwatchItem[];
  footerType?: KhartisLegendSwatchType;
} {
  const missingDataOptions = getMissingDataFooterOptions(
    viz,
    includeMissingData,
    primitive
  );
  const footerItems: KhartisLegendSwatchItem[] =
    missingDataOptions.footerItems ?? [];

  return footerItems.length > 0
    ? {
        footerItems,
        footerType:
          missingDataOptions.footerType ?? getSwatchType(primitive, false)
      }
    : {};
}

function getTextMissingDataFooterOptions(
  text: NonNullable<ReturnType<typeof getTextPrimitive>>,
  includeFooter = true
): {
  footerItems?: KhartisLegendSwatchItem[];
  footerType?: KhartisLegendSwatchType;
} {
  if (!includeFooter || !text.missingData?.show) {
    return {};
  }

  return {
    footerItems: [getTextMissingDataLegendItem(text)],
    footerType: 'symbol'
  };
}

function getTextCategoricalMissingDataFooterOptions(
  text: NonNullable<ReturnType<typeof getTextPrimitive>>,
  includeFooter = true
): {
  footerItems?: CategoryItem[];
  footerType?: CategoricalFooterShapeType;
} {
  const footerItems: CategoryItem[] =
    includeFooter && text.missingData?.show
      ? [getTextMissingDataLegendItem(text)]
      : [];

  return footerItems.length > 0
    ? {
        footerItems,
        footerType: 'symbol'
      }
    : {};
}

function getCategoricalMissingDataFooterOptions(
  viz: VisualizationConfig,
  primitive: LegendSwatchPrimitive,
  includeFooter = true
): {
  footerItems?: CategoryItem[];
  footerType?: CategoricalFooterShapeType;
} {
  const missingDataPrimitive = resolveMissingDataLegendPrimitive(viz);
  const includeMissingData =
    includeFooter && isLegendMissingDataShown(viz, missingDataPrimitive);
  const item = includeMissingData
    ? getMissingDataLegendItem(viz, missingDataPrimitive)
    : null;
  const footerItems: CategoryItem[] = item ? [item] : [];
  if (footerItems.length === 0) {
    return {};
  }

  const footerType = getSwatchType(
    primitive,
    primitive === 'area' && Boolean(item?.patternFill)
  );

  return {
    footerItems,
    footerType:
      footerType === 'pattern' || footerType === 'line'
        ? footerType
        : footerType === 'symbol'
          ? 'symbol'
          : 'box'
  };
}

function getMissingDataLegendItem(
  viz: VisualizationConfig,
  primitive: LegendSwatchPrimitive
): KhartisLegendSwatchItem {
  return {
    ...getMissingDataLegendSwatch(viz, primitive),
    entryKey: MISSING_LEGEND_ENTRY
  };
}

function getMissingDataLegendSwatch(
  viz: VisualizationConfig,
  primitive: LegendSwatchPrimitive
): KhartisLegendSwatchItem {
  const missingData = getLegendMissingDataConfig(viz, primitive);
  const color = missingData?.color ?? DEFAULT_COLORS.missingData;

  if (primitive === 'point') {
    return {
      label: m.missing_data_text(),
      fill: color,
      stroke: 'rgba(0, 0, 0, 0.25)',
      strokeWidth: 0.75,
      symbol: getShapePath(resolveMissingDataPointShape(missingData?.shape)),
      size: Math.max(6, Math.min(14, missingData?.size ?? 6))
    };
  }

  if (primitive === 'line') {
    return {
      label: m.missing_data_text(),
      stroke: color,
      strokeWidth: 2
    };
  }

  // Only polygon fills draw the missing-data pattern on the map.
  const missingDataPattern =
    primitive === 'area' ? resolveMissingDataClassPattern(missingData) : null;

  return {
    label: m.missing_data_text(),
    fill: missingDataPattern
      ? (missingDataPattern.background ?? 'none')
      : color,
    stroke: 'rgba(0, 0, 0, 0.15)',
    strokeWidth: 1,
    patternFill: missingDataPattern
      ? getClassPatternLegendFill(missingDataPattern)
      : null,
    patternOpacity: 1
  };
}

function getTextMissingDataLegendItem(
  text: NonNullable<ReturnType<typeof getTextPrimitive>>
): KhartisLegendSwatchItem {
  return {
    label: m.missing_data_text(),
    fill: text.missingData?.color ?? DEFAULT_COLORS.missingData,
    stroke: text.halo ? (text.haloColor ?? DEFAULT_COLORS.halo) : 'none',
    strokeWidth: getTextLegendStrokeWidth(text.haloWidth, text.halo),
    symbol: getTextLegendSymbolPath(),
    size: 9,
    opacity: text.opacity,
    entryKey: MISSING_LEGEND_ENTRY
  };
}

function getPatternLegendItem(
  label: string,
  color: string,
  classification: ClassificationConfig
): KhartisLegendSwatchItem {
  return {
    label,
    fill: color,
    stroke: 'rgba(0, 0, 0, 0.15)',
    strokeWidth: 1,
    patternFill: classification.patternId
      ? getLegendPatternFill(
          classification.patternId,
          getPatternOverlayColorHex(color),
          classification.patternParams
        )
      : null
  };
}

function getLegendMissingDataConfig(
  viz: VisualizationConfig | undefined,
  primitive: LegendSwatchPrimitive
): VisualizationConfig['missingData'] {
  if (!viz) {
    return undefined;
  }

  switch (primitive) {
    case 'point':
      return getSymbolPrimitive(viz)?.missingData ?? viz.missingData;
    case 'line':
      return getLinePrimitive(viz)?.missingData ?? viz.missingData;
    case 'area':
    default:
      return getPolygonPrimitive(viz)?.missingData ?? viz.missingData;
  }
}

const LEGEND_SWATCH_PRIMITIVE_FILTER: Record<
  LegendSwatchPrimitive,
  PrimitiveFilter
> = {
  area: PrimitiveFilterType.POLYGON,
  point: PrimitiveFilterType.POINT,
  line: PrimitiveFilterType.LINE
};

function isLegendMissingDataShown(
  viz: VisualizationConfig | undefined,
  primitive: LegendSwatchPrimitive
): boolean {
  if (!viz || !getLegendMissingDataConfig(viz, primitive)?.show) {
    return false;
  }

  return rowScopeStore.hasMissingData(
    viz.id,
    LEGEND_SWATCH_PRIMITIVE_FILTER[primitive]
  );
}

function isTextLegendMissingDataShown(viz: VisualizationConfig): boolean {
  return (
    Boolean(getTextPrimitive(viz)?.missingData?.show) &&
    rowScopeStore.hasMissingData(viz.id, PrimitiveFilterType.TEXT)
  );
}

function getSwatchType(
  primitive: LegendSwatchPrimitive,
  hasPattern: boolean
): KhartisLegendSwatchType {
  if (hasPattern) {
    return 'pattern';
  }

  if (primitive === 'line') {
    return 'line';
  }

  if (primitive === 'point') {
    return 'symbol';
  }

  return 'box';
}

type PrimitivePaintOpacity = { fill: number; stroke: number };

// The legend fades a mark the way the map does: fill and stroke apart.
function getPrimitivePaintOpacity(
  viz: VisualizationConfig,
  primitive: LegendSwatchPrimitive
): PrimitivePaintOpacity {
  switch (primitive) {
    case 'point': {
      const symbol = getSymbolPrimitive(viz);
      return {
        fill: normalizeLegendOpacity(symbol?.opacity, 1),
        stroke: normalizeLegendOpacity(symbol?.strokeOpacity, 1)
      };
    }
    case 'line': {
      const opacity = normalizeLegendOpacity(getLinePrimitive(viz)?.opacity, 1);
      return { fill: opacity, stroke: opacity };
    }
    case 'area':
    default: {
      const polygon = getPolygonPrimitive(viz);
      return {
        fill: normalizeLegendOpacity(polygon?.fillOpacity, 1),
        stroke: normalizeLegendOpacity(polygon?.strokeOpacity, 1)
      };
    }
  }
}

function getLineLegendSwatchWidth(viz: VisualizationConfig): number {
  return Math.max(
    2,
    Math.min(6, getLinePrimitive(viz)?.width ?? viz.style.lineWidth ?? 3)
  );
}

function normalizeLegendOpacity(
  value: number | undefined,
  fallback: number
): number {
  const resolved = value ?? fallback;
  const normalized = resolved > 1 ? resolved / 100 : resolved;
  return Math.max(0, Math.min(1, normalized));
}

function resolveLegendColor(
  color: string | string[] | undefined,
  fallback: string
): string {
  if (Array.isArray(color)) {
    return typeof color[0] === 'string' ? color[0] : fallback;
  }

  return typeof color === 'string' ? color : fallback;
}

function getClassificationClassCount(
  classification: ClassificationConfig | undefined
): number {
  if (!classification) {
    return 0;
  }

  return (
    (classification.breaks?.length
      ? classification.breaks.length + 1
      : undefined) ??
    classification.numClasses ??
    classification.labels?.length ??
    classification.colors?.length ??
    0
  );
}

function buildQuantiColorThresholds(options: {
  breaks?: number[];
  colors?: string[];
  min?: number | null;
  max?: number | null;
}): number[] | null {
  const breaks = (options.breaks ?? [])
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const colorCount = options.colors?.length ?? 0;
  const min = options.min;
  const max = options.max;

  if (colorCount <= 0) {
    return null;
  }

  if (breaks.length === colorCount + 1) {
    return breaks;
  }

  if (
    Number.isFinite(min) &&
    Number.isFinite(max) &&
    breaks.length === colorCount - 1
  ) {
    return [min as number, ...breaks, max as number];
  }

  if (Number.isFinite(max) && breaks.length === colorCount) {
    return [...breaks, max as number];
  }

  return null;
}

/** A primitive's fill, its stroke, or the second value of double symbols. */
export type LegendRowChannel = 'fill' | 'stroke' | 'secondary';

export interface LegendRowStyle {
  /** The color the row is drawn in, absent when the primitive draws none. */
  color?: string;
  /** A symbol's shape for the row. */
  shape?: ShapeType;
}

function firstColor(color: string | string[] | undefined): string | undefined {
  return Array.isArray(color) ? color[0] : color;
}

function readClassedColor(
  classification: ClassificationConfig | undefined,
  value: unknown
): string | undefined {
  const colors = classification?.colors ?? [];
  if (!classification || colors.length === 0 || isMissingThematicValue(value)) {
    return undefined;
  }
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) return undefined;
  if (getSingleClassValue(classification) !== null) return colors[0];
  const breaks = (classification.breaks ?? []).filter(Number.isFinite);
  const classColors = getEffectiveClassedColors(colors, breaks);
  const classIndex = getClassIndexForValue(numericValue, breaks, colors.length);
  return classIndex === null
    ? undefined
    : classColors[Math.min(classIndex, classColors.length - 1)];
}

function readCategoryIndex(
  classification: ClassificationConfig | undefined,
  value: unknown
): number | null {
  if (!classification || isMissingThematicValue(value)) return null;
  const key = String(value);
  const labels = classification.labels ?? [];
  const values = getCategoryValues(classification);
  const disabled = new Set((classification.disabledLabels ?? []).map(String));
  const count = classification.colors?.length ?? 0;
  for (let index = 0; index < count; index += 1) {
    const label = labels[index];
    if ((values[index] ?? label) !== key) continue;
    return label !== undefined && disabled.has(label) ? null : index;
  }
  return null;
}

function readCategoryColor(
  classification: ClassificationConfig | undefined,
  value: unknown
): string | undefined {
  const index = readCategoryIndex(classification, value);
  return index === null ? undefined : classification?.colors?.[index];
}

function readStrokeColor(
  config: {
    strokeMode: StrokeMode;
    strokeColor?: string | string[];
    strokeClassification?: ClassificationConfig;
    strokeValueColumn?: string;
    strokeCategoryColumn?: string;
  },
  readValue: (column: string) => unknown
): string | undefined {
  switch (config.strokeMode) {
    case StrokeMode.CLASSES:
      return config.strokeValueColumn
        ? readClassedColor(
            config.strokeClassification,
            readValue(config.strokeValueColumn)
          )
        : undefined;
    case StrokeMode.CATEGORIES:
      return config.strokeCategoryColumn
        ? readCategoryColor(
            config.strokeClassification,
            readValue(config.strokeCategoryColumn)
          )
        : undefined;
    case StrokeMode.UNIQUE:
      return firstColor(config.strokeColor);
    default:
      return undefined;
  }
}

// The layers' own fallback for the second value of double symbols.
const DOUBLE_SYMBOL_SECONDARY_FILL = '#ff832b';

function readSymbolRowStyle(
  viz: VisualizationConfig,
  channel: LegendRowChannel,
  readValue: (column: string) => unknown
): LegendRowStyle {
  const symbol = getSymbolPrimitive(viz);
  if (!symbol) return {};
  const categoryColumn = getPrimitiveCategoryColumn(
    viz,
    PrimitiveFilterType.POINT
  );
  const categoryIndex =
    symbol.mode === SymbolMode.CATEGORIES && categoryColumn
      ? readCategoryIndex(
          getPrimitiveClassification(viz, PrimitiveFilterType.POINT),
          readValue(categoryColumn)
        )
      : null;
  const shape =
    categoryIndex === null
      ? (symbol.shape ?? ShapeType.CIRCLE)
      : getLegendPointCategoryShape(viz, categoryIndex);
  if (channel === 'stroke') {
    return { shape, color: readStrokeColor(symbol, readValue) };
  }
  if (channel === 'secondary') {
    return {
      shape,
      color: symbol.fillColorB ?? DOUBLE_SYMBOL_SECONDARY_FILL
    };
  }

  let color: string | undefined;
  if (symbol.fillMode === FillMode.NONE) {
    color = undefined;
  } else if (symbol.mode === SymbolMode.CATEGORIES && categoryColumn) {
    color =
      categoryIndex === null
        ? undefined
        : getPrimitiveClassification(viz, PrimitiveFilterType.POINT)?.colors?.[
            categoryIndex
          ];
  } else if (
    symbol.fillMode === FillMode.CATEGORIES &&
    getSymbolFillCategoryColumn(viz)
  ) {
    color = readCategoryColor(
      getSymbolFillClassification(viz),
      readValue(getSymbolFillCategoryColumn(viz) as string)
    );
  } else if (
    symbol.fillMode === FillMode.CLASSES &&
    getSymbolFillValueColumn(viz)
  ) {
    color = readClassedColor(
      getSymbolFillClassification(viz),
      readValue(getSymbolFillValueColumn(viz) as string)
    );
  } else {
    color = firstColor(symbol.fillColor);
  }
  return { shape, color };
}

function readPolygonRowStyle(
  viz: VisualizationConfig,
  channel: LegendRowChannel,
  readValue: (column: string) => unknown
): LegendRowStyle {
  const polygon = getPolygonPrimitive(viz);
  if (!polygon) return {};
  if (channel === 'stroke') {
    return { color: readStrokeColor(polygon, readValue) };
  }
  const classification =
    getPrimitiveClassification(viz, PrimitiveFilterType.POLYGON) ??
    viz.classification;
  switch (polygon.fillMode) {
    case FillMode.CLASSES:
      return {
        color: polygon.valueColumn
          ? readClassedColor(classification, readValue(polygon.valueColumn))
          : undefined
      };
    case FillMode.CATEGORIES:
      return {
        color: polygon.categoryColumn
          ? readCategoryColor(classification, readValue(polygon.categoryColumn))
          : undefined
      };
    case FillMode.UNIQUE:
      return { color: firstColor(polygon.fillColor) };
    case FillMode.DENSITY:
      return { color: viz.density?.color ?? DENSITY_DEFAULTS.color };
    default:
      return {};
  }
}

function readColorModeRowStyle(
  colorMode: ColorMode,
  color: string | string[] | undefined,
  classification: ClassificationConfig | undefined,
  valueColumn: string | undefined,
  categoryColumn: string | undefined,
  readValue: (column: string) => unknown
): LegendRowStyle {
  switch (colorMode) {
    case ColorMode.CLASSES:
      return {
        color: valueColumn
          ? readClassedColor(classification, readValue(valueColumn))
          : undefined
      };
    case ColorMode.CATEGORIES:
      return {
        color: categoryColumn
          ? readCategoryColor(classification, readValue(categoryColumn))
          : undefined
      };
    case ColorMode.UNIQUE:
      return { color: firstColor(color) };
    default:
      return {};
  }
}

/**
 * The color, and a symbol's shape, one row is drawn in by a primitive of a
 * visualization, read like the legend reads it: from the classes, the
 * categories or the single color the primitive uses.
 */
export function resolveLegendRowStyle(
  viz: VisualizationConfig,
  primitive: PrimitiveFilter,
  channel: LegendRowChannel,
  readValue: (column: string) => unknown
): LegendRowStyle {
  switch (primitive) {
    case PrimitiveFilterType.POINT:
      return readSymbolRowStyle(viz, channel, readValue);
    case PrimitiveFilterType.POLYGON:
      return readPolygonRowStyle(viz, channel, readValue);
    case PrimitiveFilterType.LINE: {
      const line = getLinePrimitive(viz);
      return line
        ? readColorModeRowStyle(
            line.colorMode,
            line.color,
            getPrimitiveClassification(viz, PrimitiveFilterType.LINE),
            line.valueColumn,
            line.categoryColumn,
            readValue
          )
        : {};
    }
    case PrimitiveFilterType.TEXT: {
      const text = getTextPrimitive(viz);
      return text
        ? readColorModeRowStyle(
            text.colorMode,
            text.color,
            getPrimitiveClassification(viz, PrimitiveFilterType.TEXT),
            text.valueColumn,
            text.categoryColumn,
            readValue
          )
        : {};
    }
  }
}
