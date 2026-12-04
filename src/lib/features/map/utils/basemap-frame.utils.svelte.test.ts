import { describe, expect, it } from 'vitest';
import { geoEquirectangular } from 'd3-geo';
import {
  applyBasemapFrame,
  fitFrameToAspect,
  getBasemapFrameBbox,
  isFramedExtent,
  resolveUnprojectedFrameBbox
} from './basemap-frame.utils';

describe('basemap frame', () => {
  it('frames regional and multi-continent extents but not the world', () => {
    expect(isFramedExtent([-5, 41, 10, 51])).toBe(true);
    expect(isFramedExtent([-63, -21, 56, 71])).toBe(true);
    expect(isFramedExtent([-180, 41, 180, 82])).toBe(true);
    expect(isFramedExtent([-180, -60, 180, 84])).toBe(false);
  });

  it('widens the clip to the map frame proportions and keeps the 10% margin extent as reference', () => {
    const projection = geoEquirectangular()
      .scale(180 / Math.PI)
      .translate([0, 0]);

    // Projected extent [0, -20, 10, 0], plus 10%: [-1, -22, 11, 2], 12 × 24.
    const frame = applyBasemapFrame(projection, [0, 0, 10, 20], {
      width: 300,
      height: 200
    });

    expect(frame?.[0][0]).toBeCloseTo(-13, 6);
    expect(frame?.[0][1]).toBeCloseTo(-22, 6);
    expect(frame?.[1][0]).toBeCloseTo(23, 6);
    expect(frame?.[1][1]).toBeCloseTo(2, 6);
    expect(projection.clipExtent()).toEqual(frame);
    const reference = getBasemapFrameBbox(projection);
    expect(reference?.[0]).toBeCloseTo(-1, 6);
    expect(reference?.[1]).toBeCloseTo(-22, 6);
    expect(reference?.[2]).toBeCloseTo(11, 6);
    expect(reference?.[3]).toBeCloseTo(2, 6);
  });

  it('widens only the shorter side of an extent to the frame proportions', () => {
    expect(
      fitFrameToAspect([0, 0, 100, 10], { width: 400, height: 200 })
    ).toEqual([0, -20, 100, 30]);
    expect(
      fitFrameToAspect([0, 0, 10, 100], { width: 400, height: 200 })
    ).toEqual([-95, 0, 105, 100]);
  });

  it('always frames an unprojected source CRS, and lon/lat only below world scale', () => {
    expect(
      resolveUnprojectedFrameBbox([0, 0, 1_000_000, 500_000], 'EPSG:2154')
    ).toEqual([-100_000, -50_000, 1_100_000, 550_000]);
    expect(resolveUnprojectedFrameBbox([0, 0, 10, 20], 'EPSG:4326')).toEqual([
      -1, -2, 11, 22
    ]);
    expect(
      resolveUnprojectedFrameBbox([-180, -90, 180, 90], 'EPSG:4326')
    ).toBeNull();
  });
});
