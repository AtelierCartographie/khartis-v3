import { describe, expect, it, vi } from 'vitest';
import {
  ColorMode,
  SizeMode,
  SymbolMode
} from '$lib/features/commons/constants/visualization.constants';
import type { VisualizationConfig } from '$lib/features/commons/stores/visualization.store.svelte';
import {
  getComponentLegendSubtitle,
  getEnabledLegendPrimitives,
  getVisualizationLegendSubtitleParts,
  joinLegendSubtitleParts
} from './legend-subtitle.utils';

vi.mock('$lib/features/commons/stores/datasets.store.svelte', () => ({
  datasetsStore: { getColumnStatistics: () => null }
}));

function buildVisualization(
  text: Partial<NonNullable<VisualizationConfig['text']>>
): VisualizationConfig {
  return {
    mapping: {},
    text: {
      enabled: true,
      sizeMode: SizeMode.FIXED,
      colorMode: ColorMode.UNIQUE,
      ...text
    }
  } as unknown as VisualizationConfig;
}

describe('getEnabledLegendPrimitives — text', () => {
  it('should not claim a legend for labels drawn at a single size and colour', () => {
    expect(getEnabledLegendPrimitives(buildVisualization({}))).toEqual([]);
  });

  it('should claim a legend once the label size carries a variable', () => {
    expect(
      getEnabledLegendPrimitives(
        buildVisualization({
          sizeMode: SizeMode.PROPORTIONAL,
          valueColumn: 'population'
        })
      )
    ).toEqual(['text']);

    expect(
      getEnabledLegendPrimitives(
        buildVisualization({
          sizeMode: SizeMode.CLASSES,
          valueColumn: 'population'
        })
      )
    ).toEqual(['text']);
  });

  it('should claim a legend once the label colour carries a variable', () => {
    expect(
      getEnabledLegendPrimitives(
        buildVisualization({ colorMode: ColorMode.CLASSES })
      )
    ).toEqual(['text']);

    expect(
      getEnabledLegendPrimitives(
        buildVisualization({ colorMode: ColorMode.CATEGORIES })
      )
    ).toEqual(['text']);
  });

  it('should not claim a legend for a variable size without a column to read', () => {
    expect(
      getEnabledLegendPrimitives(
        buildVisualization({ sizeMode: SizeMode.PROPORTIONAL })
      )
    ).toEqual([]);
  });
});

describe('legend subtitle — classed symbols', () => {
  // Switching to "En classes" moves the size column to valueColumn and clears
  // sizeColumn; the mapping keeps the column of the suggestion it started from.
  const classedSymbols = {
    mapping: {
      sizeColumn: 'population_total',
      valueColumn: 'population_total'
    },
    symbol: {
      enabled: true,
      mode: SymbolMode.CLASSES,
      valueColumn: 'year',
      sizeColumn: undefined
    }
  } as unknown as VisualizationConfig;

  it('should name the classed column when symbols are classed', () => {
    expect(
      joinLegendSubtitleParts(
        getVisualizationLegendSubtitleParts(classedSymbols)
      )
    ).toBe('year');
    expect(getComponentLegendSubtitle(classedSymbols, 'point', 'size')).toBe(
      'year'
    );
  });

  it('should name the size column when symbols are proportional', () => {
    const proportional = {
      mapping: { sizeColumn: 'population_total' },
      symbol: {
        enabled: true,
        mode: SymbolMode.PROPORTIONAL,
        sizeColumn: 'capacity_total'
      }
    } as unknown as VisualizationConfig;

    expect(
      joinLegendSubtitleParts(getVisualizationLegendSubtitleParts(proportional))
    ).toBe('capacity_total');
    expect(getComponentLegendSubtitle(proportional, 'point', 'size')).toBe(
      'capacity_total'
    );
  });
});
