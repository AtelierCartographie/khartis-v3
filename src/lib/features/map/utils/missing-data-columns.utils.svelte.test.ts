// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  ProportionalType,
  SymbolMode
} from '$lib/features/commons/constants/visualization.constants';
import {
  PrimitiveFilterType,
  type VisualizationConfig
} from '$lib/features/commons/stores/visualization.store.svelte';
import { getPrimitiveMissingDataColumns } from './missing-data-columns.utils';

function proportionalSymbols(
  proportionalType: ProportionalType
): VisualizationConfig {
  return {
    mapping: {},
    style: {},
    primitiveFilters: [PrimitiveFilterType.POINT],
    symbol: {
      enabled: true,
      mode: SymbolMode.PROPORTIONAL,
      proportionalType,
      sizeColumn: 'population_total',
      valueColumn: 'capacity_total'
    }
  } as unknown as VisualizationConfig;
}

describe('getPrimitiveMissingDataColumns — proportional symbols', () => {
  it('should count the second variable when symbols are double', () => {
    expect(
      getPrimitiveMissingDataColumns(
        proportionalSymbols(ProportionalType.DOUBLE),
        PrimitiveFilterType.POINT
      )
    ).toEqual([
      { column: 'population_total', numeric: true },
      { column: 'capacity_total', numeric: true }
    ]);
  });

  it('should count the size variable only when symbols are single', () => {
    expect(
      getPrimitiveMissingDataColumns(
        proportionalSymbols(ProportionalType.SINGLE),
        PrimitiveFilterType.POINT
      )
    ).toEqual([{ column: 'population_total', numeric: true }]);
  });
});
