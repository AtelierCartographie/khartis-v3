import type { GeoProjection } from 'd3-geo';
import * as d3Geo from 'd3-geo';
import * as d3GeoProjection from 'd3-geo-projection';
import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/paraglide/messages', () => {
  const message = () => '';
  return Object.fromEntries(
    [
      'projection_desc_airocean',
      'projection_desc_aitoff',
      'projection_desc_albers',
      'projection_desc_armadillo',
      'projection_desc_atlantis',
      'projection_desc_azimuthal_equal_area',
      'projection_desc_azimuthal_equidistant',
      'projection_desc_bertin_1953',
      'projection_desc_bonne',
      'projection_desc_cassini',
      'projection_desc_cylindrical_equal_area',
      'projection_desc_eckert_4',
      'projection_desc_equal_earth',
      'projection_desc_equidistant_conic',
      'projection_desc_equirectangular',
      'projection_desc_gall_peters',
      'projection_desc_imago',
      'projection_desc_interrupted_mollweide',
      'projection_desc_lambert_conformal',
      'projection_desc_mercator',
      'projection_desc_mollweide',
      'projection_desc_mollweide_hemispheres',
      'projection_desc_mollweide_oceans',
      'projection_desc_natural_earth',
      'projection_desc_orthographic',
      'projection_desc_peirce_quincuncial',
      'projection_desc_robinson',
      'projection_desc_stereographic',
      'projection_desc_times',
      'projection_desc_transverse_mercator',
      'projection_desc_waterman',
      'projection_desc_winkel_tripel',
      'projection_name_airocean',
      'projection_name_aitoff',
      'projection_name_albers',
      'projection_name_armadillo',
      'projection_name_atlantis',
      'projection_name_azimuthal_equal_area',
      'projection_name_azimuthal_equidistant',
      'projection_name_bertin_1953',
      'projection_name_bonne',
      'projection_name_cassini',
      'projection_name_cylindrical_equal_area',
      'projection_name_eckert_4',
      'projection_name_equal_earth',
      'projection_name_equidistant_conic',
      'projection_name_equirectangular',
      'projection_name_gall_peters',
      'projection_name_imago',
      'projection_name_interrupted_mollweide',
      'projection_name_lambert_conformal',
      'projection_name_mercator',
      'projection_name_mollweide',
      'projection_name_mollweide_hemispheres',
      'projection_name_mollweide_oceans',
      'projection_name_natural_earth',
      'projection_name_orthographic',
      'projection_name_peirce_quincuncial',
      'projection_name_robinson',
      'projection_name_stereographic',
      'projection_name_times',
      'projection_name_transverse_mercator',
      'projection_name_waterman',
      'projection_name_winkel_tripel'
    ].map((key) => [key, message])
  );
});

// Antarctica decimated from the world basemap, clockwise as d3 expects: like
// the basemap, its ring runs down the ±180° seam and closes at the South Pole.
const BASEMAP_LIKE_ANTARCTICA: [number, number][] = [
  [-56.92, -63.48],
  [-12.3, -71.46],
  [46.31, -67.36],
  [96.37, -64.97],
  [148.93, -68.44],
  [166.23, -77.54],
  [180, -77.73],
  [180, -90],
  [-180, -90],
  [-180, -89],
  [-180, -77.7],
  [-131.07, -74.42],
  [-79.75, -73.04],
  [-65.22, -66.02],
  [-56.92, -63.48]
];

describe('PROJECTIONS catalogue', () => {
  it('builds a usable projection for every catalogue entry', async () => {
    const { PROJECTIONS } = await import('./projection.utils');

    PROJECTIONS.forEach((info) => {
      const projected = info.projection()([0, 0]);
      expect(projected, info.id).not.toBeNull();
      expect(projected!.every(Number.isFinite), info.id).toBe(true);
    });
  });

  it('offers Eckert IV as an equal-area world projection', async () => {
    const { getProjectionById } = await import('./projection.utils');
    const eckert = getProjectionById('eckert-4');

    expect(eckert?.shape).toBe('round');

    const projection = eckert!.projection().scale(100).translate([0, 0]);
    const [equatorX, equatorY] = projection([90, 0])!;
    const [poleX, poleY] = projection([90, 89.999])!;

    // Equal-area with pole lines: the 90° meridian keeps a non-zero abscissa
    // at the pole, and the pole sits above the equator.
    expect(Math.abs(poleX)).toBeGreaterThan(0.1 * Math.abs(equatorX));
    expect(poleY).toBeLessThan(equatorY);
  });
});

describe('fitProjectionToBbox', () => {
  it('fits small extents without treating them as the spherical complement', async () => {
    const { fitProjectionToBbox } = await import('./projection.utils');
    const projection = (
      d3GeoProjection as unknown as { geoNaturalEarth2: () => GeoProjection }
    ).geoNaturalEarth2();

    fitProjectionToBbox(projection, [0, 0, 5, 1], 778, 531, 40);

    const origin = projection([0, 0]);
    const farCorner = projection([5, 1]);

    expect(origin).not.toBeNull();
    expect(farCorner).not.toBeNull();
    expect(Math.abs(farCorner![0] - origin![0])).toBeGreaterThan(600);
    expect(Math.abs(farCorner![1] - origin![1])).toBeGreaterThan(100);
  });

  it('fits conic projections to Europe without a degenerate projected extent', async () => {
    const { fitProjectionToBbox } = await import('./projection.utils');
    const projection = d3Geo.geoConicConformal();
    const europeBbox: [number, number, number, number] = [
      -24.6, 34.8, 45.8, 71.2
    ];

    fitProjectionToBbox(projection, europeBbox, 800, 600, 40);
    const [west, south, east, north] = europeBbox;
    const projectedBbox = d3Geo.geoPath(projection).bounds({
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [west, south],
            [east, south],
            [east, north],
            [west, north],
            [west, south]
          ]
        ]
      },
      properties: {}
    });
    const [[minX, minY], [maxX, maxY]] = projectedBbox;

    expect([minX, minY, maxX, maxY].every(Number.isFinite)).toBe(true);
    expect(maxX - minX).toBeGreaterThan(600);
    expect(maxY - minY).toBeGreaterThan(250);
  });
});

describe('fitProjectionToBbox on a projection that hides part of the sphere', () => {
  it('fits the visible disc when the extent runs past the horizon', async () => {
    const { fitProjectionToBbox } = await import('./projection.utils');
    const projection = d3Geo.geoOrthographic().rotate([-10, -20]);

    fitProjectionToBbox(projection, [-180, -58, 180, 84], 800, 600, 20);
    const [[minX, minY], [maxX, maxY]] = d3Geo
      .geoPath(projection)
      .bounds({ type: 'Sphere' });

    expect(minX).toBeGreaterThanOrEqual(19.9);
    expect(minY).toBeGreaterThanOrEqual(19.9);
    expect(maxX).toBeLessThanOrEqual(780.1);
    expect(maxY).toBeLessThanOrEqual(580.1);
    expect(maxY - minY).toBeGreaterThan(559);
  });

  it('keeps fitting an extent that lies inside the visible cap', async () => {
    const { fitProjectionToBbox } = await import('./projection.utils');
    const projection = d3Geo.geoOrthographic().rotate([-10, -50]);

    fitProjectionToBbox(projection, [-5, 40, 25, 60], 800, 600, 20);
    const [[minX], [maxX]] = d3Geo
      .geoPath(projection)
      .bounds({ type: 'Sphere' });

    expect(maxX - minX).toBeGreaterThan(1500);
  });
});

describe('resolveProjectionDefaultOrientation', () => {
  it('keeps the intrinsic orientation of a d3 suggestion config', async () => {
    const { resolveProjectionDefaultOrientation } =
      await import('./projection.utils');

    expect(
      resolveProjectionDefaultOrientation({
        suggestionD3Config: { projection: 'geoBertin1953' }
      })
    ).toEqual([16.5, 42]);
  });

  it('keeps the intrinsic orientation of a catalogue projection', async () => {
    const { resolveProjectionDefaultOrientation } =
      await import('./projection.utils');

    const [longitude, latitude] = resolveProjectionDefaultOrientation({
      selected: 'airocean'
    });

    expect(longitude).toBeCloseTo(83.65929, 5);
    expect(latitude).toBeCloseTo(-25.44458, 5);
  });

  it('reports no intrinsic orientation for a user CRS code', async () => {
    const { resolveProjectionDefaultOrientation } =
      await import('./projection.utils');

    expect(
      resolveProjectionDefaultOrientation({
        selected: 'mercator',
        customCode: '+proj=moll'
      })
    ).toEqual([0, 0]);
  });
});

describe('buildProjectionFromCatalogueId', () => {
  it.each([
    ['azimuthal-equal-area', true],
    ['azimuthal-equidistant', true],
    ['orthographic', false],
    ['stereographic', false]
  ])(
    'should draw the far side of the globe for %s only when it maps the whole sphere (%s)',
    async (id, drawsFarSide) => {
      const { buildProjectionFromCatalogueId } =
        await import('./projection.utils');
      const projection = buildProjectionFromCatalogueId(id)!;
      const [lambda, phi] = projection.rotate();
      const nearAntipode: [number, number] = [180 - lambda, phi + 10];

      const [x] = d3Geo
        .geoPath(projection)
        .centroid({ type: 'Point', coordinates: nearAntipode });

      expect(Number.isFinite(x)).toBe(drawsFarSide);
    }
  );

  it.each([
    ['north', [30, 30], [-68, -54], [0, -75]],
    ['south', [-30, -30], [10, 55], [0, 75]]
  ] as const)(
    'should fit the whole %s-apex conformal conic world instead of a pole at infinity',
    async (_apex, parallels, farLand, farPole) => {
      const { buildD3ProjectionFromConfig } =
        await import('./d3-projection-config.utils');
      const projection = buildD3ProjectionFromConfig({
        projection: 'geoConicConformal',
        parallels: [...parallels]
      })!;
      projection.fitExtent(
        [
          [0, 0],
          [1000, 1000]
        ],
        { type: 'Sphere' }
      );
      const path = d3Geo.geoPath(projection);
      const [[minX, minY], [maxX, maxY]] = path.bounds({ type: 'Sphere' });
      const [far] = path.centroid({ type: 'Point', coordinates: [...farLand] });
      const [pole] = path.centroid({
        type: 'Point',
        coordinates: [...farPole]
      });

      expect(maxX - minX).toBeGreaterThan(999);
      expect(maxY - minY).toBeGreaterThan(400);
      expect(Number.isFinite(far)).toBe(true);
      expect(Number.isFinite(pole)).toBe(false);
    }
  );

  it.each([0, 31, -31])(
    'should keep graticule meridians and Antarctica inside the conformal conic tilted by %s°',
    async (tilt) => {
      const { buildD3ProjectionFromConfig } =
        await import('./d3-projection-config.utils');
      const projection = buildD3ProjectionFromConfig({
        projection: 'geoConicConformal'
      })!;
      projection.rotate([0, tilt]);
      projection.fitExtent(
        [
          [0, 0],
          [1000, 1000]
        ],
        { type: 'Sphere' }
      );
      const path = d3Geo.geoPath(projection);
      const [[minX, minY], [maxX, maxY]] = path.bounds({ type: 'Sphere' });
      const sphereArea = path.area({ type: 'Sphere' });

      for (let longitude = -180; longitude <= 180; longitude += 30) {
        const [[x0, y0], [x1, y1]] = path.bounds({
          type: 'LineString',
          coordinates: Array.from({ length: 181 }, (_, i) => [
            longitude,
            -90 + i
          ])
        });
        expect(x0).toBeGreaterThanOrEqual(minX - 1);
        expect(y0).toBeGreaterThanOrEqual(minY - 1);
        expect(x1).toBeLessThanOrEqual(maxX + 1);
        expect(y1).toBeLessThanOrEqual(maxY + 1);
      }
      expect(
        path.area({ type: 'Polygon', coordinates: [BASEMAP_LIKE_ANTARCTICA] })
      ).toBeLessThan(sphereArea / 2);
    }
  );

  it.each([
    ['geoPolyhedralWaterman', 0, 90],
    ['geoPolyhedralWaterman', -20, 80],
    ['geoInterruptedMollweide', -155, 0],
    ['geoInterruptedMollweideHemispheres', -175, 0]
  ] as const)(
    'should keep Antarctica inside %s centred on %s°, %s°',
    async (name, longitude, latitude) => {
      const { buildD3ProjectionFromConfig, CLIP_DEGENERACY_EPSILON } =
        await import('./d3-projection-config.utils');
      const projection = buildD3ProjectionFromConfig({ projection: name })!;
      projection.rotate([-longitude + CLIP_DEGENERACY_EPSILON, -latitude, 0]);
      projection.fitExtent(
        [
          [0, 0],
          [1000, 1000]
        ],
        { type: 'Sphere' }
      );
      const path = d3Geo.geoPath(projection);

      expect(
        path.area({ type: 'Polygon', coordinates: [BASEMAP_LIKE_ANTARCTICA] })
      ).toBeLessThan(path.area({ type: 'Sphere' }) / 2);
    }
  );

  it('applies the Gall-Peters standard parallel through the single-parallel setter', async () => {
    const { buildProjectionFromCatalogueId } =
      await import('./projection.utils');
    const projection = buildProjectionFromCatalogueId('gall-peters');

    expect(projection).toBeDefined();
    const west = projection!([-180, 0])!;
    const east = projection!([180, 0])!;
    const north = projection!([0, 90])!;
    const south = projection!([0, -90])!;

    // A cylindrical equal-area with a 45° standard parallel has a world
    // aspect ratio of pi * cos(45)^2; d3's own default parallel (38.58°)
    // would give 1.92.
    expect(
      Math.abs(east[0] - west[0]) / Math.abs(south[1] - north[1])
    ).toBeCloseTo(Math.PI / 2, 3);
  });

  it('builds the square Peirce quincuncial world map centred on the North Pole', async () => {
    const { buildProjectionFromCatalogueId } =
      await import('./projection.utils');
    const projection = buildProjectionFromCatalogueId('peirce-quincuncial');

    expect(projection).toBeDefined();
    projection!.fitExtent(
      [
        [0, 0],
        [100, 100]
      ],
      { type: 'Sphere' }
    );

    expect(projection!([0, 90])![0]).toBeCloseTo(50, 3);
    expect(projection!([0, 90])![1]).toBeCloseTo(50, 3);
    expect(projection!([0, -90])![0]).toBeCloseTo(0, 3);
    expect(projection!([0, -90])![1]).toBeCloseTo(0, 3);
  });

  it('centres the square world map on lon 25 without the d3 default roll', async () => {
    const {
      buildProjectionFromCatalogueId,
      resolveProjectionDefaultOrientation
    } = await import('./projection.utils');
    const projection = buildProjectionFromCatalogueId('peirce-quincuncial');

    // d3's own default is rotate([-90, -90, 45]); that roll inverts part of
    // the polygon rings, which inflates the projected land area.
    expect(projection!.rotate()).toEqual([-25, -90, 0]);
    expect(
      resolveProjectionDefaultOrientation({ selected: 'peirce-quincuncial' })
    ).toEqual([25, 90]);
  });
});
