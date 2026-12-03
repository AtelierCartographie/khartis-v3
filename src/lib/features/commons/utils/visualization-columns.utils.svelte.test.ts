import { describe, expect, it } from 'vitest';
import {
  filterVisualizableDataColumns,
  findLatestYearNumericColumn,
  findPreferredNumericColumn,
  findPreferredTextColumn,
  isAutoFacetDataColumn,
  isAutoFacetNumericColumn,
  isVisualizableDataColumn
} from './visualization-columns.utils';

describe('visualization column helpers', () => {
  it('filters geometry and internal columns out of visualization selectors', () => {
    const columns = [
      { name: 'population', type: 'number' },
      { name: 'geom', type: 'string' },
      { name: 'geometry', type: 'geometry' },
      { name: 'wkb_geometry', type: 'string' },
      { name: 'the_geom', type: 'string' },
      { name: '__id', type: 'number' },
      { name: '__feature_id__', type: 'string' },
      { name: 'name', type: 'text' }
    ];

    expect(
      filterVisualizableDataColumns(columns).map((column) => column.name)
    ).toEqual(['population', 'name']);
  });

  it('keeps explicit semantic id-like fields visible while hiding system columns', () => {
    expect(isVisualizableDataColumn({ name: 'OGC_FID', type: 'number' })).toBe(
      true
    );
    expect(isVisualizableDataColumn({ name: 'id', type: 'number' })).toBe(true);
    expect(isVisualizableDataColumn({ name: '__id', type: 'number' })).toBe(
      false
    );
  });

  it('rejects technical identifiers for automatic numeric facet variables', () => {
    expect(
      isAutoFacetNumericColumn({ name: 'population', type: 'number' })
    ).toBe(true);
    expect(isAutoFacetNumericColumn({ name: 'OGC_FID', type: 'number' })).toBe(
      false
    );
    expect(isAutoFacetNumericColumn({ name: 'id', type: 'number' })).toBe(
      false
    );
    expect(isAutoFacetNumericColumn({ name: 'label', type: 'text' })).toBe(
      false
    );
  });

  it('rejects technical identifiers for every automatic facet variable list', () => {
    expect(isAutoFacetDataColumn({ name: 'category', type: 'text' })).toBe(
      true
    );
    expect(isAutoFacetDataColumn({ name: 'OGC_FID', type: 'number' })).toBe(
      false
    );
    expect(isAutoFacetDataColumn({ name: 'id', type: 'text' })).toBe(false);
  });

  it('selects the latest numeric year column while respecting bounds and exclusions', () => {
    const columns = [
      { text: '_1799', type: 'number' },
      { text: '_1960', type: 'number' },
      { text: '_2020', type: 'number' },
      { text: '_2201', type: 'number' },
      { text: '__2024', type: 'number' },
      { text: '_2023', type: 'text' }
    ];

    expect(findLatestYearNumericColumn(columns)).toBe('_2020');
    expect(findLatestYearNumericColumn(columns, ['_2020'])).toBe('_1960');
  });

  it('should skip a 0/1 flag when a numeric column with a real range follows it', () => {
    const columns = [
      { name: 'Idcarreau', type: 'text', stats: { uniques: 374479 } },
      { name: 'secrt_car', type: 'number', stats: { uniques: 2 } },
      { name: 'pop', type: 'number', stats: { uniques: 301077 } }
    ];

    expect(findPreferredNumericColumn(columns)).toBe('pop');
  });

  it('should still pick a 0/1 flag when it is the only numeric column', () => {
    const columns = [
      { name: 'name', type: 'text', stats: { uniques: 10 } },
      { name: 'is_capital', type: 'number', stats: { uniques: 2 } }
    ];

    expect(findPreferredNumericColumn(columns)).toBe('is_capital');
  });

  it('should skip a text column with thousands of values when picking categories', () => {
    const columns = [
      { name: 'rivoli', type: 'text', stats: { uniques: 9178 } },
      { name: 'street', type: 'text', stats: { uniques: 8060 } },
      { name: 'type', type: 'text', stats: { uniques: 7 } }
    ];

    expect(findPreferredTextColumn(columns, { maxUniques: 8 })).toBe('type');
    expect(findPreferredTextColumn(columns)).toBe('rivoli');
  });

  it('should pick no category column when every text column exceeds the limit', () => {
    const columns = [
      { name: 'rivoli', type: 'text', stats: { uniques: 9178 } },
      { name: 'street', type: 'text', stats: { uniques: 8060 } }
    ];

    expect(findPreferredTextColumn(columns, { maxUniques: 8 })).toBeUndefined();
  });
});
