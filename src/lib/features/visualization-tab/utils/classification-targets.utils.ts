import {
  type ClassificationConfig,
  getEnabledPrimitiveFilters,
  getLinePrimitive,
  getLineThicknessClassification,
  getPrimitiveCategoryColumn,
  getPrimitiveClassification,
  getPrimitiveValueColumn,
  getSymbolFillCategoryColumn,
  getSymbolFillClassification,
  getSymbolFillValueColumn,
  getSymbolPrimitive,
  PrimitiveFilterType,
  type VisualizationConfig
} from '$lib/features/commons/stores/visualization.store.svelte';
import {
  ColorMode,
  FillMode
} from '$lib/features/commons/constants/visualization.constants';
import {
  CLASSIFIABLE_PRIMITIVES,
  type ClassifiablePrimitive,
  STROKE_CLASSIFIABLE_PRIMITIVES,
  type StrokeClassifiablePrimitive
} from '../hooks/use-primitive-panel-controller.svelte';

export interface ClassificationTarget {
  primitive: ClassifiablePrimitive;
  valueColumn: string | undefined;
  categoryColumn: string | undefined;
  classification: ClassificationConfig | undefined;
  usesBreaks: boolean;
  usesCategories: boolean;
}

export interface StrokeClassificationTarget {
  primitive: StrokeClassifiablePrimitive;
  valueColumn: string | undefined;
  categoryColumn: string | undefined;
  classification: ClassificationConfig | undefined;
  usesBreaks: boolean;
  usesCategories: boolean;
}

export interface ClassificationBreakTarget {
  valueColumn?: string;
  classification?: ClassificationConfig;
}

export interface LineThicknessTarget {
  valueColumn: string | undefined;
  classification: ClassificationConfig | undefined;
  usesBreaks: boolean;
}

export interface SymbolFillTarget {
  fillMode: FillMode | undefined;
  valueColumn: string | undefined;
  categoryColumn: string | undefined;
  classification: ClassificationConfig | undefined;
  usesBreaks: boolean;
  usesCategories: boolean;
}

export interface ClassificationTargetBuilders {
  usesBreakClassification: (
    viz: VisualizationConfig | undefined,
    primitive: ClassifiablePrimitive
  ) => boolean;
  usesCategoricalClassification: (
    viz: VisualizationConfig | undefined,
    primitive: ClassifiablePrimitive
  ) => boolean;
  usesLineThicknessBreakClassification: (
    viz: VisualizationConfig | undefined
  ) => boolean;
  getPrimitiveStrokeValueColumn: (
    viz: VisualizationConfig | undefined,
    primitive: StrokeClassifiablePrimitive
  ) => string | undefined;
  getPrimitiveStrokeCategoryColumn: (
    viz: VisualizationConfig | undefined,
    primitive: StrokeClassifiablePrimitive
  ) => string | undefined;
  getPrimitiveStrokeClassification: (
    viz: VisualizationConfig | undefined,
    primitive: StrokeClassifiablePrimitive
  ) => ClassificationConfig | undefined;
  usesStrokeBreakClassification: (
    viz: VisualizationConfig | undefined,
    primitive: StrokeClassifiablePrimitive
  ) => boolean;
  usesStrokeCategoricalClassification: (
    viz: VisualizationConfig | undefined,
    primitive: StrokeClassifiablePrimitive
  ) => boolean;
  usesSymbolFillBreakClassification: (
    viz: VisualizationConfig | undefined
  ) => boolean;
  usesSymbolFillCategoricalClassification: (
    viz: VisualizationConfig | undefined
  ) => boolean;
}

export function buildPrimitiveClassificationTargets(
  viz: VisualizationConfig | undefined,
  builders: Pick<
    ClassificationTargetBuilders,
    'usesBreakClassification' | 'usesCategoricalClassification'
  >
): ClassificationTarget[] {
  const enabled = getEnabledPrimitiveFilters(viz);
  return CLASSIFIABLE_PRIMITIVES.map((primitive) => {
    const isEnabled = enabled.includes(primitive);
    return {
      primitive,
      valueColumn: getPrimitiveValueColumn(viz, primitive),
      categoryColumn: getPrimitiveCategoryColumn(viz, primitive),
      classification: getPrimitiveClassification(viz, primitive),
      usesBreaks:
        isEnabled &&
        (primitive === PrimitiveFilterType.LINE
          ? getLinePrimitive(viz)?.colorMode === ColorMode.CLASSES
          : builders.usesBreakClassification(viz, primitive)),
      usesCategories:
        isEnabled && builders.usesCategoricalClassification(viz, primitive)
    };
  });
}

export function buildLineThicknessTarget(
  viz: VisualizationConfig | undefined,
  builders: Pick<
    ClassificationTargetBuilders,
    'usesLineThicknessBreakClassification'
  >
): LineThicknessTarget | null {
  const line = getLinePrimitive(viz);
  if (!line) {
    return null;
  }

  return {
    valueColumn: line.valueColumn,
    classification: getLineThicknessClassification(viz),
    usesBreaks:
      getEnabledPrimitiveFilters(viz).includes(PrimitiveFilterType.LINE) &&
      builders.usesLineThicknessBreakClassification(viz)
  };
}

export function buildPrimitiveStrokeClassificationTargets(
  viz: VisualizationConfig | undefined,
  builders: Pick<
    ClassificationTargetBuilders,
    | 'getPrimitiveStrokeValueColumn'
    | 'getPrimitiveStrokeCategoryColumn'
    | 'getPrimitiveStrokeClassification'
    | 'usesStrokeBreakClassification'
    | 'usesStrokeCategoricalClassification'
  >
): StrokeClassificationTarget[] {
  const enabled = getEnabledPrimitiveFilters(viz);
  return STROKE_CLASSIFIABLE_PRIMITIVES.map((primitive) => {
    const isEnabled = enabled.includes(primitive);
    return {
      primitive,
      valueColumn: builders.getPrimitiveStrokeValueColumn(viz, primitive),
      categoryColumn: builders.getPrimitiveStrokeCategoryColumn(viz, primitive),
      classification: builders.getPrimitiveStrokeClassification(viz, primitive),
      usesBreaks:
        isEnabled && builders.usesStrokeBreakClassification(viz, primitive),
      usesCategories:
        isEnabled &&
        builders.usesStrokeCategoricalClassification(viz, primitive)
    };
  });
}

export function buildSymbolFillTarget(
  viz: VisualizationConfig | undefined,
  builders: Pick<
    ClassificationTargetBuilders,
    | 'usesSymbolFillBreakClassification'
    | 'usesSymbolFillCategoricalClassification'
  >
): SymbolFillTarget | null {
  const symbol = getSymbolPrimitive(viz);
  if (!symbol) return null;
  const isEnabled = getEnabledPrimitiveFilters(viz).includes(
    PrimitiveFilterType.POINT
  );
  return {
    fillMode: symbol.fillMode,
    valueColumn: getSymbolFillValueColumn(viz),
    categoryColumn: getSymbolFillCategoryColumn(viz),
    classification: getSymbolFillClassification(viz),
    usesBreaks: isEnabled && builders.usesSymbolFillBreakClassification(viz),
    usesCategories:
      isEnabled && builders.usesSymbolFillCategoricalClassification(viz)
  };
}
