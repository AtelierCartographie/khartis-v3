import { describe, expect, it, vi } from 'vitest';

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

import {
  detectSemioType,
  isYearColumn,
  isYearValue
} from '$lib/features/commons/utils/semio-detector.utils';
import { formatValueByType } from '$lib/features/commons/utils/format.utils';

const NUMERIC = 'numeric';
const STRING = 'string';

function analysis(
  name: string,
  type_simple: string,
  overrides: Record<string, unknown> = {}
) {
  return { name, type_simple, count: 100, uniques: 50, nulls: 0, ...overrides };
}

describe('detectSemioType — STRING columns', () => {
  it('detects GEOID for id-keyword column with all-unique values', () => {
    const result = detectSemioType(
      analysis('country_id', STRING, {
        uniques: 100,
        share_rank_interval: 0
      }) as never
    );
    expect(result.semioType).toBe('geoid');
    expect(result.semioScore).toBeGreaterThan(0);
  });

  it('detects QL for low-cardinality category column', () => {
    const result = detectSemioType(
      analysis('land_use', STRING, {
        count: 200,
        uniques: 5,
        nulls: 0
      }) as never
    );
    expect(result.semioType).toBe('QL');
  });

  it('detects LABEL for a name-keyword column with distinct values', () => {
    const result = detectSemioType(
      analysis('nom_commune', STRING, {
        count: 200,
        uniques: 195
      }) as never
    );
    expect(result.semioType).toBe('label');
    expect(result.semioScore).toBeGreaterThanOrEqual(0.6);
  });

  it('detects LABEL for keyword-less near-unique text values over geoid', () => {
    const result = detectSemioType(
      analysis('entity', STRING, {
        count: 100,
        uniques: 95
      }) as never
    );
    expect(result.semioType).toBe('label');
  });

  it('keeps id-keyword columns as GEOID, not label', () => {
    const result = detectSemioType(
      analysis('code_insee', STRING, {
        count: 100,
        uniques: 100
      }) as never
    );
    expect(result.semioType).toBe('geoid');
  });

  it('QL score increases when both shareUniques and uniqueCount are low', () => {
    const high = detectSemioType(
      analysis('cat', STRING, { count: 100, uniques: 5 }) as never
    );
    const low = detectSemioType(
      analysis('cat', STRING, { count: 100, uniques: 30 }) as never
    );
    expect(high.semioScore).toBeGreaterThan(low.semioScore);
  });
});

describe('detectSemioType — ordinal text categories', () => {
  it('detects QLO for ordered text categories (faible/moyen/élevé)', () => {
    const result = detectSemioType(
      analysis('risque', STRING, {
        count: 300,
        uniques: 3,
        categories: ['Faible', 'Moyen', 'Élevé']
      }) as never
    );
    expect(result.semioType).toBe('QLO');
  });

  it('detects QLO for numeric-prefixed category labels', () => {
    const result = detectSemioType(
      analysis('classe', STRING, {
        count: 300,
        uniques: 4,
        categories: ['1 - Très faible', '2 - Faible', '3 - Moyen', '4 - Élevé']
      }) as never
    );
    expect(result.semioType).toBe('QLO');
  });

  it('keeps unordered text categories as QL', () => {
    const result = detectSemioType(
      analysis('occupation_sol', STRING, {
        count: 300,
        uniques: 3,
        categories: ['Forêt', 'Prairie', 'Urbain']
      }) as never
    );
    expect(result.semioType).toBe('QL');
  });
});

describe('detectSemioType — NUMERIC columns', () => {
  it('detects GEOLAT for lat column with valid range', () => {
    const result = detectSemioType(
      analysis('lat', NUMERIC, {
        uniques: 100,
        min: -48,
        max: 48,
        share_integers: 0,
        share_floats: 1.0,
        share_rank_interval: 0,
        extent_magnitude: 1
      }) as never
    );
    expect(result.semioType).toBe('geolat');
  });

  it('detects GEOLON for lon column', () => {
    const result = detectSemioType(
      analysis('lon', NUMERIC, {
        uniques: 100,
        min: -10,
        max: 10,
        share_integers: 0,
        share_floats: 1.0,
        share_rank_interval: 0,
        extent_magnitude: 1
      }) as never
    );
    expect(result.semioType).toBe('geolon');
  });

  it('vetoes GEOLAT when a lat-keyword column is out of coordinate range', () => {
    const result = detectSemioType(
      analysis('lat', NUMERIC, {
        uniques: 100,
        min: 100,
        max: 2000,
        share_integers: 0,
        share_floats: 1.0,
        share_rank_interval: 0,
        extent_magnitude: 1
      }) as never
    );
    expect(result.semioType).not.toBe('geolat');
  });

  it('detects GEOLAT for a y column with plausible coordinate values', () => {
    const result = detectSemioType(
      analysis('y', NUMERIC, {
        uniques: 100,
        min: -48.5,
        max: 48.2,
        share_integers: 0,
        share_floats: 1.0,
        share_rank_interval: 0,
        extent_magnitude: 1
      }) as never
    );
    expect(result.semioType).toBe('geolat');
  });

  it('does not read projected x coordinates (Lambert) as longitude', () => {
    const result = detectSemioType(
      analysis('x', NUMERIC, {
        uniques: 100,
        min: 610000,
        max: 720000,
        share_integers: 0,
        share_floats: 1.0,
        share_rank_interval: 0,
        extent_magnitude: 1
      }) as never
    );
    expect(result.semioType).not.toBe('geolon');
  });

  it('detects QTA for integer column with large extent', () => {
    const result = detectSemioType(
      analysis('population', NUMERIC, {
        uniques: 100,
        min: 1000,
        max: 1000000,
        share_integers: 1.0,
        share_floats: 0.0,
        share_rank_interval: 0.05,
        extent_magnitude: 3
      }) as never
    );
    expect(result.semioType).toBe('QTA');
  });

  it('does not classify bounded numeric thematic values as longitude without a coordinate keyword', () => {
    const result = detectSemioType(
      analysis('population_2024', NUMERIC, {
        uniques: 3,
        min: 80,
        max: 160,
        share_integers: 1.0,
        share_floats: 0,
        share_rank_interval: 0,
        extent_magnitude: 1
      }) as never
    );
    expect(result.semioType).toBe('QTA');
  });

  it('detects QTR for ratio-keyword float column', () => {
    const result = detectSemioType(
      analysis('taux_pauvrete', NUMERIC, {
        uniques: 100,
        min: 0,
        max: 1,
        share_integers: 0,
        share_floats: 0.95,
        share_rank_interval: 0.3,
        extent_magnitude: 1
      }) as never
    );
    expect(result.semioType).toBe('QTR');
  });

  it('detects QLO for rank-keyword column with high shareRankInterval', () => {
    const result = detectSemioType(
      analysis('rank_order', NUMERIC, {
        uniques: 50,
        min: 1,
        max: 50,
        share_integers: 1.0,
        share_floats: 0,
        share_rank_interval: 0.95,
        extent_magnitude: 1
      }) as never
    );
    expect(result.semioType).toBe('QLO');
  });

  it('classifies denormalized numeric code column (low shareUniques) as QL despite id keyword', () => {
    const result = detectSemioType(
      analysis('code_region_2016', NUMERIC, {
        count: 34953,
        uniques: 18,
        nulls: 0,
        min: 1,
        max: 94,
        share_integers: 1.0,
        share_floats: 0,
        share_rank_interval: 0,
        extent_magnitude: 1.97
      }) as never
    );
    expect(result.semioType).toBe('QL');
  });

  it('classifies denormalized string code column (code_departement) as QL', () => {
    const result = detectSemioType(
      analysis('code_departement', STRING, {
        count: 34953,
        uniques: 96,
        nulls: 0
      }) as never
    );
    expect(result.semioType).toBe('QL');
  });

  it('does not read a numeric feature key (fid) as a geographic reference, unlike a code', () => {
    const sequence = {
      count: 34953,
      uniques: 34953,
      nulls: 0,
      min: 1,
      max: 34953,
      share_integers: 1.0,
      share_floats: 0,
      share_rank_interval: 1,
      extent_magnitude: 4.54
    };
    const fid = detectSemioType(analysis('fid', NUMERIC, sequence) as never);
    const code = detectSemioType(analysis('code', NUMERIC, sequence) as never);

    expect(fid.semioScore).toBe(0);
    expect(code.semioType).toBe('geoid');
    expect(code.semioScore).toBeGreaterThan(0.45);
  });

  it('does NOT classify as GEOID when id-keyword column has only 1 unique value', () => {
    const result = detectSemioType(
      analysis('code', STRING, {
        count: 100,
        uniques: 1,
        nulls: 0
      }) as never
    );
    expect(result.semioScore).toBe(0);
  });

  it('detects QLO for a year column (keyword + plausible range)', () => {
    const result = detectSemioType(
      analysis('Année', NUMERIC, {
        uniques: 30,
        min: 1990,
        max: 2020,
        share_integers: 1.0,
        share_floats: 0,
        share_rank_interval: 0.4,
        extent_magnitude: 0
      }) as never
    );
    expect(result.semioType).toBe('QLO');
  });

  it('detects QLO for a year column with BigInt min/max from DuckDB', () => {
    const result = detectSemioType(
      analysis('year', NUMERIC, {
        uniques: 30,
        min: 1990n,
        max: 2020n,
        share_integers: 1.0,
        share_floats: 0,
        share_rank_interval: 0.4,
        extent_magnitude: 0
      }) as never
    );
    expect(result.semioType).toBe('QLO');
  });

  it('does NOT treat a year-keyword column outside the plausible range as QLO', () => {
    const result = detectSemioType(
      analysis('annees_experience', NUMERIC, {
        uniques: 40,
        min: 0,
        max: 45,
        share_integers: 1.0,
        share_floats: 0,
        share_rank_interval: 0.05,
        extent_magnitude: 1
      }) as never
    );
    expect(result.semioType).not.toBe('QLO');
  });

  it('detects QTR for accented ratio keyword (densité) without explicit taux/rate', () => {
    const result = detectSemioType(
      analysis('densité', NUMERIC, {
        uniques: 90,
        min: 2,
        max: 900,
        share_integers: 0.1,
        share_floats: 0.9,
        share_rank_interval: 0,
        extent_magnitude: 2
      }) as never
    );
    expect(result.semioType).toBe('QTR');
  });

  it('QTA score is boosted by stock keywords vs anonymous integer column', () => {
    const stats = {
      uniques: 100,
      min: 1000,
      max: 1000000,
      share_integers: 1.0,
      share_floats: 0,
      share_rank_interval: 0.05,
      extent_magnitude: 3
    };
    const withKeyword = detectSemioType(
      analysis('total_naissances', NUMERIC, stats) as never
    );
    const withoutKeyword = detectSemioType(
      analysis('valeur', NUMERIC, stats) as never
    );
    expect(withKeyword.semioType).toBe('QTA');
    expect(withKeyword.semioScore).toBeGreaterThan(withoutKeyword.semioScore);
  });

  it('detects QTA for a heavily skewed decimal stock without any keyword', () => {
    const result = detectSemioType(
      analysis('pib_2022', NUMERIC, {
        uniques: 100,
        min: 0.4,
        max: 25000,
        share_integers: 0.05,
        share_floats: 0.95,
        share_rank_interval: 0,
        extent_magnitude: 5,
        skewness: 4.2
      }) as never
    );
    expect(result.semioType).toBe('QTA');
  });

  it('detects QTR for a bounded symmetric float column without any keyword', () => {
    const result = detectSemioType(
      analysis('valeur', NUMERIC, {
        uniques: 100,
        min: 3,
        max: 97,
        share_integers: 0.05,
        share_floats: 0.95,
        share_rank_interval: 0,
        extent_magnitude: 2,
        skewness: 0.2
      }) as never
    );
    expect(result.semioType).toBe('QTR');
  });

  it('normalizes scores to [0, 1] and exposes the runner-up type', () => {
    const result = detectSemioType(
      analysis('taux_pauvrete', NUMERIC, {
        uniques: 100,
        min: 0,
        max: 1,
        share_integers: 0,
        share_floats: 0.95,
        share_rank_interval: 0.3,
        extent_magnitude: 1
      }) as never
    );
    expect(result.semioType).toBe('QTR');
    expect(result.semioScore).toBeGreaterThan(0);
    expect(result.semioScore).toBeLessThanOrEqual(1);
    expect(result.runnerUp).toBeDefined();
    expect(result.runnerUp?.semioType).not.toBe('QTR');
    expect(result.runnerUp?.semioScore).toBeLessThanOrEqual(result.semioScore);
  });

  it('QTR score is boosted by ratio keywords vs plain float column', () => {
    const withKeyword = detectSemioType(
      analysis('taux', NUMERIC, {
        uniques: 50,
        min: 0,
        max: 1,
        share_integers: 0,
        share_floats: 0.9,
        share_rank_interval: 0.3,
        extent_magnitude: 1
      }) as never
    );
    const withoutKeyword = detectSemioType(
      analysis('valeur', NUMERIC, {
        uniques: 50,
        min: 0,
        max: 1,
        share_integers: 0,
        share_floats: 0.9,
        share_rank_interval: 0.3,
        extent_magnitude: 1
      }) as never
    );
    expect(withKeyword.semioScore).toBeGreaterThan(withoutKeyword.semioScore);
  });
});

describe('detectSemioType — French and English vocabulary', () => {
  // Statistics measured on nuts2_data.geojson and the INSEE births table.
  const eurostatRate = {
    count: 332,
    uniques: 332,
    min: 6.046359,
    max: 30.408098,
    share_integers: 0,
    share_floats: 1,
    share_rank_interval: 0,
    extent_magnitude: 1
  };
  const landShare = {
    count: 270,
    nulls: 62,
    uniques: 270,
    min: 0.709,
    max: 62.963,
    share_integers: 0,
    share_floats: 0.813,
    share_rank_interval: 0,
    extent_magnitude: 2
  };
  const lifeExpectancy = {
    count: 332,
    uniques: 95,
    min: 72.3,
    max: 85.2,
    share_integers: 0.102,
    share_floats: 0.898,
    share_rank_interval: 0,
    extent_magnitude: 0
  };
  const birthCount = {
    count: 34953,
    uniques: 578,
    min: 0,
    max: 27367,
    share_integers: 1,
    share_floats: 0,
    share_rank_interval: 0.0105,
    extent_magnitude: 5
  };

  it.each([
    ['POP_09_RT_2023', eurostatRate],
    ['AREA_ART_RT', landShare],
    ['LIFE_EXP_2022', lifeExpectancy],
    ['life_expectancy', lifeExpectancy],
    ['UNEMP_25P_2023', lifeExpectancy],
    ['pourcentage_cadres', landShare]
  ])('should read %s confidently as a ratio', (name, stats) => {
    const result = detectSemioType(analysis(name, NUMERIC, stats) as never);
    expect(result.semioType).toBe('QTR');
    expect(result.semioScore).toBeGreaterThanOrEqual(0.5);
  });

  it.each([
    ['naissances', birthCount],
    ['births', birthCount],
    ['deces', birthCount],
    ['deaths', birthCount],
    ['households', birthCount],
    ['logements', birthCount],
    ['jobs', birthCount],
    ['POP_TOT_2023', birthCount]
  ])('should read %s confidently as a stock', (name, stats) => {
    const result = detectSemioType(analysis(name, NUMERIC, stats) as never);
    expect(result.semioType).toBe('QTA');
    expect(result.semioScore).toBeGreaterThanOrEqual(0.8);
  });
});

describe('detectSemioType — metadata columns', () => {
  it.each(['NOMBRE Flag', 'PART FlagD', 'notes', 'commentaire'])(
    'should keep %s qualitative with too little confidence to carry a map',
    (name) => {
      const result = detectSemioType(
        analysis(name, STRING, { count: 227, uniques: 3, nulls: 60 }) as never
      );
      expect(result.semioType).toBe('QL');
      expect(result.semioScore).toBeLessThan(0.3);
    }
  );
});

describe('isYearColumn — display without thousands separator', () => {
  it('should treat an integer column named after a year within range as a year', () => {
    const column = analysis('Année', NUMERIC, {
      min: 1990n,
      max: 2023n,
      share_integers: 1
    }) as never;
    expect(isYearColumn(column)).toBe(true);
    expect(
      formatValueByType(2023, 'number', {
        locale: 'fr-FR',
        useGrouping: !isYearColumn(column)
      })
    ).toBe('2023');
  });

  it('should keep the separator when the column has no year keyword', () => {
    const column = analysis('population', NUMERIC, {
      min: 1990,
      max: 2023,
      share_integers: 1
    }) as never;
    expect(isYearColumn(column)).toBe(false);
  });

  it('should keep the separator when values fall outside the year range', () => {
    const column = analysis('year_total', NUMERIC, {
      min: 0,
      max: 34953,
      share_integers: 1
    }) as never;
    expect(isYearColumn(column)).toBe(false);
  });

  it('should judge a single tooltip value by its column name and range', () => {
    expect(isYearValue('year', 2023)).toBe(true);
    expect(isYearValue('year', 2023.5)).toBe(false);
    expect(isYearValue('pop', 2023)).toBe(false);
  });
});
