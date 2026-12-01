import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/features/duckdb', () => ({
  DuckDBSimplifiedType: {
    NUMERIC: 'numeric',
    BOOLEAN: 'boolean',
    DATE: 'date',
    STRING: 'string',
    GEOMETRY: 'geometry',
    OTHER: 'other'
  }
}));

vi.mock('$lib/features/commons/utils/logger', () => ({
  logger: { debug: vi.fn(), warn: vi.fn() },
  LogCategory: { VISUALIZATION: 'VISUALIZATION' }
}));

import { vizSuggester } from '$lib/features/commons/services/viz-suggester.service';
import { overwriteGetLocale } from '$lib/paraglide/runtime.js';
import type { ColumnAnalysis } from '$lib/features/data-pipeline/types';

function col(
  overrides: Partial<ColumnAnalysis> & { name: string }
): ColumnAnalysis {
  return {
    type: 'string',
    stats: { totalCount: 100, uniqueCount: 10, nullCount: 0 },
    ...overrides
  };
}

const qlCol = col({
  name: 'land_use',
  type: 'string',
  stats: { totalCount: 200, uniqueCount: 8, nullCount: 0 }
});

const qtaCol = col({
  name: 'population',
  type: 'number',
  stats: {
    totalCount: 100,
    uniqueCount: 50,
    nullCount: 0,
    share_integers: 1.0,
    share_rank_interval: 0.05,
    extent_magnitude: 3,
    min: 1000,
    max: 1000000
  }
});

const boundedPopulationCol = col({
  name: 'population_2024',
  type: 'number',
  stats: {
    totalCount: 3,
    uniqueCount: 3,
    nullCount: 0,
    min: 80,
    max: 160,
    share_integers: 1.0,
    share_floats: 0,
    share_rank_interval: 0,
    extent_magnitude: 1
  }
});

const labelCol = col({
  name: 'commune',
  type: 'string',
  stats: { totalCount: 100, uniqueCount: 98, nullCount: 0 }
});

const qtrCol = col({
  name: 'density',
  type: 'number',
  stats: {
    totalCount: 100,
    uniqueCount: 90,
    nullCount: 0,
    share_floats: 1,
    share_integers: 0,
    share_rank_interval: 0,
    extent_magnitude: 2,
    min: 1.5,
    max: 320.4
  }
});

const geoidCol = col({
  name: 'iso',
  type: 'string',
  stats: { totalCount: 100, uniqueCount: 100, nullCount: 0 }
});

const geometryCol = col({
  name: 'geom',
  type: 'geometry',
  stats: { totalCount: 100, uniqueCount: 100, nullCount: 0 }
});

const latitudeCol = col({
  name: 'lat',
  type: 'number',
  geo_type: 'latitude',
  geo_confidence: 0.98,
  stats: {
    totalCount: 100,
    uniqueCount: 100,
    nullCount: 0,
    min: 42,
    max: 49,
    share_floats: 1
  }
});

const longitudeCol = col({
  name: 'lon',
  type: 'number',
  geo_type: 'longitude',
  geo_confidence: 0.98,
  stats: {
    totalCount: 100,
    uniqueCount: 100,
    nullCount: 0,
    min: 1,
    max: 7,
    share_floats: 1
  }
});

const constantCol = col({
  name: 'flag',
  type: 'string',
  stats: { totalCount: 100, uniqueCount: 1, nullCount: 0 }
});

describe('suggestVisualizations — guard', () => {
  it('returns empty array when geometryType is null', () => {
    expect(vizSuggester.suggestVisualizations([qlCol], null)).toEqual([]);
  });

  it('returns empty array for null geometry even with many columns', () => {
    expect(vizSuggester.suggestVisualizations([qlCol, qtaCol], null)).toEqual(
      []
    );
  });
});

describe('suggestVisualizations — no thematic columns', () => {
  it('returns nbColumns=0 suggestions for Polygon with empty column list', () => {
    const results = vizSuggester.suggestVisualizations([], 'Polygon');
    expect(results.length).toBeGreaterThan(0);
    for (const s of results) expect(s.nbColumns).toBe(0);
  });

  it('GEOID-only column falls back to nbColumns=0 suggestions', () => {
    const results = vizSuggester.suggestVisualizations([geoidCol], 'Polygon');
    for (const s of results) expect(s.nbColumns).toBe(0);
  });

  it('uniqueCount=1 column falls back to nbColumns=0 suggestions', () => {
    const results = vizSuggester.suggestVisualizations(
      [constantCol],
      'Polygon'
    );
    for (const s of results) expect(s.nbColumns).toBe(0);
  });

  it('geometry-only column falls back to nbColumns=0 suggestions', () => {
    const results = vizSuggester.suggestVisualizations(
      [geometryCol],
      'Polygon'
    );
    for (const s of results) expect(s.nbColumns).toBe(0);
  });
});

describe('suggestVisualizations — Polygon thematic', () => {
  it('includes polygons_colorful_QL for a QL string column', () => {
    const results = vizSuggester.suggestVisualizations([qlCol], 'Polygon');
    const ids = results.map((s) => s.id);
    expect(ids).toContain('polygons_colorful_QL');
  });

  it('returns suggestions referencing the column name', () => {
    const results = vizSuggester.suggestVisualizations([qlCol], 'Polygon');
    const withColumn = results.filter((s) => s.columns?.includes('land_use'));
    expect(withColumn.length).toBeGreaterThan(0);
  });

  it('keeps bounded absolute numeric columns eligible on Polygon datasets', () => {
    const results = vizSuggester.suggestVisualizations(
      [boundedPopulationCol],
      'Polygon',
      { maxSuggestions: 10 }
    );
    const withColumn = results.filter((s) =>
      s.columns?.includes('population_2024')
    );
    expect(withColumn.length).toBeGreaterThan(0);
    expect(withColumn.map((s) => s.id)).toContain('symbols_proportional');
  });

  it('GEOID column does not appear in suggestion columns', () => {
    const results = vizSuggester.suggestVisualizations(
      [geoidCol, qlCol],
      'Polygon'
    );
    for (const s of results) {
      expect(s.columns ?? []).not.toContain('iso');
    }
  });

  it('geometry columns do not appear in suggestion columns', () => {
    const results = vizSuggester.suggestVisualizations(
      [geometryCol, qlCol],
      'Polygon'
    );
    for (const s of results) {
      expect(s.columns ?? []).not.toContain('geom');
    }
  });
});

describe('suggestVisualizations — Point thematic', () => {
  it('includes symbols_proportional for a QTA numeric column on Point', () => {
    const results = vizSuggester.suggestVisualizations([qtaCol], 'Point', {
      maxSuggestions: 10
    });
    const ids = results.map((s) => s.id);
    expect(ids).toContain('symbols_proportional');
  });

  it('geo-detected coordinate columns do not appear in suggestion columns', () => {
    const results = vizSuggester.suggestVisualizations(
      [latitudeCol, longitudeCol, qlCol, qtaCol],
      'Point',
      { maxSuggestions: 10 }
    );

    for (const s of results) {
      expect(s.columns ?? []).not.toContain('lat');
      expect(s.columns ?? []).not.toContain('lon');
    }
  });
});

describe('suggestVisualizations — categorical legibility guards', () => {
  const tenCategoriesCol = col({
    name: 'commune_type',
    type: 'string',
    stats: { totalCount: 300, uniqueCount: 10, nullCount: 0 }
  });

  const sixCategoriesCol = col({
    name: 'land_cover',
    type: 'string',
    stats: { totalCount: 200, uniqueCount: 6, nullCount: 0 }
  });

  const nearUniqueCategoriesCol = col({
    name: 'commune_type',
    type: 'string',
    stats: { totalCount: 12, uniqueCount: 8, nullCount: 0 }
  });

  it('does not suggest categorical color viz above the color class limit', () => {
    const results = vizSuggester.suggestVisualizations(
      [tenCategoriesCol],
      'Polygon',
      { maxSuggestions: 10 }
    );
    const ids = results.map((s) => s.id);
    expect(ids).not.toContain('polygons_colorful_QL');
    expect(ids).not.toContain('symbols_differents');
  });

  it('does not suggest categorical viz when categories are nearly one per entity', () => {
    const results = vizSuggester.suggestVisualizations(
      [nearUniqueCategoriesCol],
      'Polygon',
      { maxSuggestions: 10 }
    );
    for (const s of results) {
      expect(s.columns ?? []).not.toContain('commune_type');
    }
  });

  it('keeps color categorical viz but drops shape viz between the two limits', () => {
    const results = vizSuggester.suggestVisualizations(
      [sixCategoriesCol],
      'Point',
      { maxSuggestions: 10 }
    );
    const ids = results.map((s) => s.id);
    expect(ids).toContain('symbols_uniques_colorful_QL');
    expect(ids).not.toContain('symbols_differents');
  });
});

describe('suggestVisualizations — legibility factor', () => {
  it('penalizes proportional symbols when values barely differ', () => {
    const flatCol = col({
      name: 'population',
      type: 'number',
      stats: {
        totalCount: 100,
        uniqueCount: 50,
        nullCount: 0,
        min: 900,
        max: 1100,
        share_integers: 1.0,
        share_rank_interval: 0.05,
        extent_magnitude: 0
      }
    });
    const wideCol = col({
      name: 'population',
      type: 'number',
      stats: {
        totalCount: 100,
        uniqueCount: 50,
        nullCount: 0,
        min: 1000,
        max: 1000000,
        share_integers: 1.0,
        share_rank_interval: 0.05,
        extent_magnitude: 3
      }
    });

    const flat = vizSuggester
      .suggestVisualizations([flatCol], 'Point', { maxSuggestions: 10 })
      .find((s) => s.id === 'symbols_proportional');
    const wide = vizSuggester
      .suggestVisualizations([wideCol], 'Point', { maxSuggestions: 10 })
      .find((s) => s.id === 'symbols_proportional');

    expect(flat?.score ?? 0).toBeLessThan(wide?.score ?? 0);
  });

  it('penalizes crowded categorical palettes vs comfortable ones', () => {
    const comfy = col({
      name: 'land_use',
      type: 'string',
      stats: { totalCount: 300, uniqueCount: 5, nullCount: 0 }
    });
    const crowded = col({
      name: 'land_use',
      type: 'string',
      stats: { totalCount: 300, uniqueCount: 8, nullCount: 0 }
    });

    const comfyScore = vizSuggester
      .suggestVisualizations([comfy], 'Polygon', { maxSuggestions: 10 })
      .find((s) => s.id === 'polygons_colorful_QL')?.score;
    const crowdedScore = vizSuggester
      .suggestVisualizations([crowded], 'Polygon', { maxSuggestions: 10 })
      .find((s) => s.id === 'polygons_colorful_QL')?.score;

    expect(crowdedScore ?? 0).toBeLessThan(comfyScore ?? 0);
  });
});

describe('suggestVisualizations — label columns', () => {
  const labelCol = col({
    name: 'nom_commune',
    type: 'string',
    stats: { totalCount: 100, uniqueCount: 95, nullCount: 0 }
  });

  const ratioCol = col({
    name: 'taux_pauvrete',
    type: 'number',
    stats: {
      totalCount: 100,
      uniqueCount: 90,
      nullCount: 0,
      min: 2,
      max: 40,
      share_integers: 0.05,
      share_floats: 0.95,
      share_rank_interval: 0,
      extent_magnitude: 1
    }
  });

  it('suggests proportional symbols with top-N labels when a stock and a label coexist', () => {
    const stockCol = col({
      name: 'population',
      type: 'number',
      stats: {
        totalCount: 800,
        uniqueCount: 750,
        nullCount: 0,
        min: 1000,
        max: 2000000,
        share_integers: 1.0,
        share_rank_interval: 0.05,
        extent_magnitude: 4,
        skewness: 3
      }
    });
    const results = vizSuggester.suggestVisualizations(
      [labelCol, stockCol],
      'Point',
      { maxSuggestions: 10 }
    );
    const combined = results.find(
      (s) => s.id === 'symbols_proportional_labeled'
    );
    const plain = results.find((s) => s.id === 'symbols_proportional');
    expect(combined).toBeDefined();
    expect(combined?.columns).toEqual(['population', 'nom_commune']);
    expect(plain).toBeDefined();
    expect(combined!.score ?? 0).toBeLessThan(plain!.score ?? 0);
    expect(results.map((s) => s.id)).not.toContain('texts_proportional');
  });

  it('ranks core visualizations (choropleth) above text suggestions for the same column', () => {
    const results = vizSuggester.suggestVisualizations(
      [labelCol, ratioCol],
      'Polygon',
      { maxSuggestions: 10 }
    );
    const choropleth = results.find((s) => s.id === 'choropleth');
    const text = results.find((s) => s.id === 'texts_colorful_QTR');
    expect(choropleth).toBeDefined();
    expect(text).toBeDefined();
    expect(text!.score ?? 0).toBeLessThan(choropleth!.score ?? 0);
  });

  it('suggests a labeled choropleth when a ratio and a label coexist on polygons', () => {
    const results = vizSuggester.suggestVisualizations(
      [labelCol, ratioCol],
      'Polygon',
      { maxSuggestions: 10 }
    );
    const labeled = results.find((s) => s.id === 'choropleth_labeled');
    const plain = results.find((s) => s.id === 'choropleth');
    expect(labeled).toBeDefined();
    expect(labeled?.columns).toEqual(['taux_pauvrete', 'nom_commune']);
    expect(labeled!.score ?? 0).toBeLessThan(plain!.score ?? 0);
    expect(results.map((s) => s.id)).not.toContain('polygons_uniques');
  });

  it('never emits a text suggestion for a column too weak to drive a thematic viz', () => {
    const weakRatioCol = col({
      name: 'valeur',
      type: 'number',
      stats: {
        totalCount: 100,
        uniqueCount: 60,
        nullCount: 0,
        min: 200,
        max: 900,
        share_integers: 0.6,
        share_floats: 0.4,
        share_rank_interval: 0.5,
        extent_magnitude: 1
      }
    });
    const results = vizSuggester.suggestVisualizations(
      [labelCol, weakRatioCol],
      'Polygon',
      { maxSuggestions: 10 }
    );
    for (const s of results) {
      expect(s.id.startsWith('texts_')).toBe(false);
      expect(s.columns ?? []).not.toContain('valeur');
    }
  });

  it('label column feeds text suggestions but not thematic ones', () => {
    const results = vizSuggester.suggestVisualizations(
      [labelCol, ratioCol],
      'Polygon',
      { maxSuggestions: 10 }
    );
    const textSuggestions = results.filter((s) => s.id.startsWith('texts_'));
    expect(textSuggestions.length).toBeGreaterThan(0);
    expect(textSuggestions[0].columns).toContain('nom_commune');

    const thematicOnly = results.filter(
      (s) => !s.id.startsWith('texts_') && !s.id.endsWith('_labeled')
    );
    for (const s of thematicOnly) {
      expect(s.columns ?? []).not.toContain('nom_commune');
    }
  });
});

describe('suggestVisualizations — weak thematic columns', () => {
  it('falls back to nbColumns=0 when the only column has a near-zero semio score', () => {
    const weakNumericCol = col({
      name: 'valeur',
      type: 'number',
      stats: {
        totalCount: 100,
        uniqueCount: 60,
        nullCount: 0,
        min: 200,
        max: 900,
        share_integers: 0.6,
        share_floats: 0.4,
        share_rank_interval: 0.5,
        extent_magnitude: 1
      }
    });
    const results = vizSuggester.suggestVisualizations(
      [weakNumericCol],
      'Polygon',
      { maxSuggestions: 10 }
    );
    for (const s of results) expect(s.nbColumns).toBe(0);
  });
});

describe('suggestVisualizations — maxSuggestions', () => {
  it('respects maxSuggestions=1', () => {
    const results = vizSuggester.suggestVisualizations(
      [qlCol, qtaCol],
      'Polygon',
      {
        maxSuggestions: 1
      }
    );
    expect(results).toHaveLength(1);
  });

  it('respects maxSuggestions=2', () => {
    const results = vizSuggester.suggestVisualizations(
      [qlCol, qtaCol],
      'Polygon',
      {
        maxSuggestions: 2
      }
    );
    expect(results.length).toBeLessThanOrEqual(2);
  });

  it('defaults to maxSuggestions=3', () => {
    const results = vizSuggester.suggestVisualizations(
      [qlCol, qtaCol, geoidCol, constantCol],
      'Polygon'
    );
    expect(results.length).toBeLessThanOrEqual(3);
  });
});

describe('suggestVisualizations — ranking by confidence', () => {
  it('should open with the best scored suggestion', () => {
    const results = vizSuggester.suggestVisualizations(
      [qlCol, qtaCol],
      'Polygon',
      { maxSuggestions: 10 }
    );

    expect(results.length).toBeGreaterThan(1);
    expect(results[0].score).toBe(
      Math.max(...results.map((s) => s.score ?? 0))
    );
  });

  it('assigns every suggestion a finite score within 0..100', () => {
    const results = vizSuggester.suggestVisualizations(
      [qlCol, qtaCol],
      'Polygon',
      { maxSuggestions: 10 }
    );

    expect(results.length).toBeGreaterThan(0);
    for (const s of results) {
      expect(Number.isFinite(s.score)).toBe(true);
      expect(s.score).toBeGreaterThanOrEqual(0);
      expect(s.score).toBeLessThanOrEqual(100);
    }
  });
});

describe('suggestVisualizations — labels', () => {
  const labelsInLocale = (locale: 'fr' | 'en') => {
    overwriteGetLocale(() => locale);
    return new Map(
      vizSuggester
        .suggestVisualizations([labelCol, qtrCol, qtaCol], 'Polygon', {
          maxSuggestions: 40
        })
        .map((s) => [s.id, s.label])
    );
  };

  afterEach(() => overwriteGetLocale(() => 'fr'));

  it('reads every label in the locale active when the suggestion is built', () => {
    const french = labelsInLocale('fr');
    const english = labelsInLocale('en');
    expect(french.size).toBeGreaterThan(0);

    const frozen = [...french]
      .filter(([id, label]) => english.get(id) === label)
      .map(([id]) => id);
    expect(frozen).toEqual([]);
  });
});

describe('suggestVisualizations — dates', () => {
  const dateCol = col({
    name: 'date_adhesion',
    type: 'date',
    stats: { totalCount: 100, uniqueCount: 80, nullCount: 0 }
  });

  it('should keep one slot for a date column that ratios would otherwise push out', () => {
    const results = vizSuggester.suggestVisualizations(
      [labelCol, qtrCol, qtaCol, dateCol],
      'Polygon'
    );

    expect(results).toHaveLength(3);
    expect(results.at(-1)).toMatchObject({
      id: 'choropleth',
      columns: ['date_adhesion']
    });
    expect(results[0].columns).not.toContain('date_adhesion');
  });

  it('should keep the date on the first page without dropping the suggestion it displaces when more suggestions are returned', () => {
    const firstPage = vizSuggester.suggestVisualizations(
      [labelCol, qtrCol, qtaCol],
      'Polygon'
    );
    const results = vizSuggester.suggestVisualizations(
      [labelCol, qtrCol, qtaCol, dateCol],
      'Polygon',
      { maxSuggestions: 12, pageSize: 3 }
    );

    expect(results.at(2)).toMatchObject({
      id: 'choropleth',
      columns: ['date_adhesion']
    });
    const key = (suggestion: { id: string; columns?: string[] }) =>
      `${suggestion.id}::${(suggestion.columns ?? []).join('|')}`;
    expect(results.length).toBeGreaterThan(3);
    expect(results.map(key)).toContain(key(firstPage.at(2)!));
  });

  it('should never suggest a date as a proportional quantity', () => {
    const results = vizSuggester.suggestVisualizations(
      [qtaCol, dateCol],
      'Point',
      { maxSuggestions: 20 }
    );

    const dateSizes = results.filter(
      (suggestion) =>
        suggestion.id.includes('proportional') &&
        suggestion.columns?.[0] === 'date_adhesion'
    );
    expect(dateSizes).toEqual([]);
    expect(
      results.some((suggestion) =>
        suggestion.columns?.includes('date_adhesion')
      )
    ).toBe(true);
  });
});

describe('suggestVisualizations — wide tables', () => {
  const yearCol = (name: string, nullCount: number) =>
    col({
      name,
      type: 'number',
      stats: {
        totalCount: 266,
        uniqueCount: 250,
        nullCount,
        min: 0.5,
        max: 98.4,
        share_integers: 0,
        share_floats: 1,
        share_rank_interval: 0,
        extent_magnitude: 1.5,
        skewness: 0.1
      }
    });

  it('should map the latest year when year columns score the same, whatever their missing values', () => {
    const results = vizSuggester.suggestVisualizations(
      [labelCol, yearCol('_1960', 2), yearCol('_2020', 5), yearCol('_1990', 3)],
      'Polygon'
    );

    expect(results[0]).toMatchObject({ id: 'choropleth', columns: ['_2020'] });
  });
});

describe('suggestVisualizations — every column', () => {
  const groupingCol = (name: string, uniqueCount: number) =>
    col({
      name,
      type: 'string',
      stats: { totalCount: 34953, uniqueCount, nullCount: 0 }
    });
  const births = col({
    name: 'naissances',
    type: 'number',
    stats: {
      totalCount: 34953,
      uniqueCount: 578,
      nullCount: 0,
      min: 0,
      max: 27367,
      share_integers: 1,
      share_floats: 0,
      share_rank_interval: 0.0105,
      extent_magnitude: 5
    }
  });

  it('should map a stock that ranks after five crowded groupings', () => {
    const results = vizSuggester.suggestVisualizations(
      [
        groupingCol('code_departement', 100),
        groupingCol('code_epci', 1260),
        groupingCol('code_region', 17),
        groupingCol('code_canton', 2054),
        groupingCol('code_arrondissement', 332),
        births
      ],
      'Polygon',
      { maxSuggestions: 12 }
    );

    expect(results).toContainEqual(
      expect.objectContaining({
        id: 'symbols_proportional',
        columns: ['naissances']
      })
    );
  });
});

describe('suggestVisualizations — score parts', () => {
  const stock = (name: string, totalCount = 332) =>
    col({
      name,
      type: 'number',
      stats: {
        totalCount,
        uniqueCount: totalCount,
        nullCount: 0,
        min: 30359,
        max: 15907951,
        share_integers: 1,
        share_floats: 0,
        share_rank_interval: 0,
        extent_magnitude: 3
      }
    });
  const zone = col({
    name: 'zone',
    type: 'string',
    stats: { totalCount: 332, uniqueCount: 4, nullCount: 0 }
  });
  const rate = (totalCount: number) =>
    col({
      name: 'taux_natalite',
      type: 'number',
      stats: {
        totalCount,
        uniqueCount: totalCount,
        nullCount: 0,
        min: 0.5,
        max: 30.4,
        share_integers: 0,
        share_floats: 1,
        share_rank_interval: 0,
        extent_magnitude: 1
      }
    });
  const ids = (results: { id: string }[]) => results.map((s) => s.id);

  it('should rank a single-variable map above a two-variable one built on the same columns', () => {
    const results = vizSuggester.suggestVisualizations(
      [zone, stock('population')],
      'Polygon',
      { maxSuggestions: 12 }
    );

    expect(ids(results).indexOf('symbols_proportional')).toBeLessThan(
      ids(results).indexOf('symbols_proportional_colorful_QL')
    );
  });

  it('should pair only comparable stocks in double proportional symbols', () => {
    const unlike = vizSuggester.suggestVisualizations(
      [stock('AREA_TOT_2024'), stock('POP_TOT_2023')],
      'Polygon',
      { maxSuggestions: 12 }
    );
    const alike = vizSuggester.suggestVisualizations(
      [stock('POP_2010'), stock('POP_2020')],
      'Polygon',
      { maxSuggestions: 12 }
    );

    expect(ids(unlike)).not.toContain('symbols_proportional_double');
    expect(ids(alike)).toContain('symbols_proportional_double');
  });

  it('should temper proportional symbols on tens of thousands of features', () => {
    const few = vizSuggester.suggestVisualizations(
      [stock('population', 300)],
      'Polygon',
      { maxSuggestions: 12 }
    );
    const many = vizSuggester.suggestVisualizations(
      [stock('population', 35000)],
      'Polygon',
      { maxSuggestions: 12 }
    );
    const score = (results: { id: string; score?: number }[]) =>
      results.find((s) => s.id === 'symbols_proportional')?.score ?? 0;

    expect(score(many)).toBeLessThan(score(few));
    expect(
      vizSuggester.suggestVisualizations(
        [stock('population', 35000), rate(35000)],
        'Polygon'
      )[0].id
    ).toBe('choropleth');
  });
});

describe('suggestVisualizations — first page', () => {
  const country = col({
    name: 'pays',
    type: 'string',
    stats: { totalCount: 120, uniqueCount: 120, nullCount: 0 }
  });
  const balance = col({
    name: 'taux_solde',
    type: 'number',
    stats: {
      totalCount: 120,
      uniqueCount: 118,
      nullCount: 0,
      min: -12.5,
      max: 9.8,
      share_integers: 0,
      share_floats: 1,
      share_rank_interval: 0,
      extent_magnitude: 1
    }
  });
  const population = col({
    name: 'population',
    type: 'number',
    stats: {
      totalCount: 120,
      uniqueCount: 120,
      nullCount: 0,
      min: 30000,
      max: 140000000,
      share_integers: 1,
      share_floats: 0,
      share_rank_interval: 0,
      extent_magnitude: 3
    }
  });
  const family = (id: string) =>
    id.startsWith('texts_')
      ? 'text'
      : id.startsWith('symbols_')
        ? 'symbol'
        : 'polygon';

  it('should not spend the first page on a labeled variant of the opening map', () => {
    const page = vizSuggester
      .suggestVisualizations([country, balance, population], 'Polygon')
      .map((suggestion) => suggestion.id);

    expect(page[0]).toBe('choropleth');
    expect(page).not.toContain('choropleth_labeled');
  });

  it('should show at least two primitives on the first page when the data allows it', () => {
    const page = vizSuggester.suggestVisualizations(
      [country, balance, population],
      'Polygon'
    );

    expect(new Set(page.map((s) => family(s.id))).size).toBeGreaterThan(1);
  });

  it('should keep every suggestion past the first page, only reordered', () => {
    const all = vizSuggester.suggestVisualizations(
      [country, balance, population],
      'Polygon',
      { maxSuggestions: 40 }
    );

    expect(all.map((s) => s.id)).toContain('choropleth_labeled');
  });
});

describe('suggestVisualizations — fills and symbols', () => {
  const zone = col({
    name: 'zone',
    type: 'string',
    stats: { totalCount: 120, uniqueCount: 4, nullCount: 0 }
  });

  it('should suggest classed fills under proportional symbols for a rate and a stock on polygons', () => {
    const results = vizSuggester.suggestVisualizations(
      [qtrCol, qtaCol],
      'Polygon',
      { maxSuggestions: 40 }
    );

    expect(results).toContainEqual(
      expect.objectContaining({
        id: 'choropleth_symbols_proportional',
        columns: ['population', 'density']
      })
    );
  });

  it('should suggest category fills under proportional symbols for a category and a stock on polygons', () => {
    const results = vizSuggester.suggestVisualizations(
      [zone, qtaCol],
      'Polygon',
      { maxSuggestions: 40 }
    );

    expect(results).toContainEqual(
      expect.objectContaining({
        id: 'polygons_colorful_QL_symbols_proportional',
        columns: ['population', 'zone']
      })
    );
  });

  it('should keep fills under symbols for polygon datasets only', () => {
    const ids = vizSuggester
      .suggestVisualizations([qtrCol, qtaCol, zone], 'Point', {
        maxSuggestions: 40
      })
      .map((suggestion) => suggestion.id);

    expect(ids).not.toContain('choropleth_symbols_proportional');
    expect(ids).not.toContain('polygons_colorful_QL_symbols_proportional');
  });
});

describe('suggestVisualizations — one phenomenon as a stock and a rate', () => {
  const flag = col({
    name: 'nombre_flag',
    type: 'string',
    stats: { totalCount: 227, uniqueCount: 3, nullCount: 60 }
  });
  const count = col({
    name: 'nombre_sousalimentees',
    type: 'number',
    stats: {
      totalCount: 227,
      uniqueCount: 70,
      nullCount: 140,
      min: 0.1,
      max: 194.6,
      share_integers: 0.1,
      share_floats: 0.9,
      share_rank_interval: 0,
      extent_magnitude: 3
    }
  });
  const share = col({
    name: 'part_sousalimentees',
    type: 'number',
    stats: {
      totalCount: 227,
      uniqueCount: 80,
      nullCount: 120,
      min: 5.2,
      max: 53.4,
      share_integers: 0,
      share_floats: 1,
      share_rank_interval: 0,
      extent_magnitude: 1
    }
  });

  it('should not build a map on a quality flag column', () => {
    const results = vizSuggester.suggestVisualizations(
      [flag, count, share],
      'Polygon',
      { maxSuggestions: 40 }
    );

    expect(results.filter((s) => s.columns?.includes('nombre_flag'))).toEqual(
      []
    );
  });
});

describe('suggestVisualizations — labeled symbols on points', () => {
  const directive = (totalCount: number) =>
    col({
      name: 'directive_ippc',
      type: 'string',
      stats: { totalCount, uniqueCount: 3, nullCount: 0 }
    });
  const site = (totalCount: number) =>
    col({
      name: 'nom_de_linstallation',
      type: 'string',
      stats: { totalCount, uniqueCount: totalCount, nullCount: 0 }
    });

  it('should label category symbols with their names on a small point set', () => {
    const results = vizSuggester.suggestVisualizations(
      [directive(96), site(96)],
      'Point',
      { maxSuggestions: 12 }
    );

    expect(results).toContainEqual(
      expect.objectContaining({
        id: 'symbols_uniques_colorful_QL_labeled',
        columns: ['directive_ippc', 'nom_de_linstallation']
      })
    );
  });

  it('should not label every symbol of a large point set', () => {
    const ids = vizSuggester
      .suggestVisualizations([directive(2000), site(2000)], 'Point', {
        maxSuggestions: 12
      })
      .map((suggestion) => suggestion.id);

    expect(ids).not.toContain('symbols_uniques_colorful_QL_labeled');
  });
});
