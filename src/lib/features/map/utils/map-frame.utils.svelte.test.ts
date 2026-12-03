import { describe, expect, it } from 'vitest';
import { get_max_scale } from '../core/projscreen';
import type { BBox } from '../types';
import {
  measureDrawnExtent,
  resolveDrawnMapView,
  withCompositeLayoutExtent,
  resolveFittedMapFrame
} from './map-frame.utils';

const A4_LANDSCAPE = { width: 842, height: 595 };
const MARGINS = { top: 32, right: 32, bottom: 32, left: 32 };
const BASE = {
  page: A4_LANDSCAPE,
  margins: MARGINS,
  drawnBbox: null,
  fitPaddingPx: 10
};
const FRAME_SIZE = {
  width: A4_LANDSCAPE.width - MARGINS.left - MARGINS.right,
  height: A4_LANDSCAPE.height - MARGINS.top - MARGINS.bottom
};

function renderedSize(
  zoom: number,
  bbox: BBox,
  referenceBbox: BBox
): { width: number; height: number } {
  const scale = get_max_scale(FRAME_SIZE, referenceBbox, 10) * 2 ** zoom;
  return {
    width: (bbox[2] - bbox[0]) * scale,
    height: (bbox[3] - bbox[1]) * scale
  };
}

describe('resolveFittedMapFrame', () => {
  it('should keep the margin box as frame and stretch the longer side of the map to it', () => {
    const referenceBbox: BBox = [0, 0, 200, 100];
    const { frame, zoom, centerRatio } = resolveFittedMapFrame({
      ...BASE,
      referenceBbox
    });

    expect(frame).toEqual(MARGINS);
    const drawn = renderedSize(zoom, referenceBbox, referenceBbox);
    expect(drawn.width).toBeCloseTo(FRAME_SIZE.width, 6);
    expect(drawn.height).toBeLessThan(FRAME_SIZE.height);
    expect(centerRatio).toEqual([0, 0]);
  });

  it('should drop the empty context of a clipped basemap when the geometry is smaller than the reference', () => {
    const referenceBbox: BBox = [0, 0, 240, 120];
    const drawnBbox: BBox = [20, 10, 220, 110];
    const { frame, zoom } = resolveFittedMapFrame({
      ...BASE,
      referenceBbox,
      drawnBbox
    });

    expect(frame).toEqual(MARGINS);
    expect(zoom).toBeGreaterThan(0);
    expect(renderedSize(zoom, drawnBbox, referenceBbox).width).toBeCloseTo(
      FRAME_SIZE.width,
      6
    );
  });

  it('should centre the view on the drawn map when it sits off the reference centre', () => {
    const { frame, centerRatio } = resolveFittedMapFrame({
      ...BASE,
      referenceBbox: [0, 0, 200, 100],
      drawnBbox: [0, 0, 200, 60]
    });

    expect(frame).toEqual(MARGINS);
    expect(centerRatio[0]).toBeCloseTo(0, 6);
    expect(centerRatio[1]).toBeCloseTo(-0.2, 6);
  });

  it('should keep the fit when the drawn map overflows the margin box', () => {
    const { frame, zoom } = resolveFittedMapFrame({
      ...BASE,
      referenceBbox: [0, 0, 200, 100],
      drawnBbox: [-400, -300, 600, 400]
    });

    expect(frame).toEqual(MARGINS);
    expect(zoom).toBeCloseTo(0, 6);
  });

  it('should fall back to the margins when the reference has no area', () => {
    expect(
      resolveFittedMapFrame({ ...BASE, referenceBbox: [5, 5, 5, 5] })
    ).toEqual({ frame: MARGINS, zoom: 0, centerRatio: [0, 0] });
    expect(resolveFittedMapFrame({ ...BASE, referenceBbox: null })).toEqual({
      frame: MARGINS,
      zoom: 0,
      centerRatio: [0, 0]
    });
  });
});

describe('measureDrawnExtent', () => {
  it('should merge the binary positions of visible layers when the layer list is nested', () => {
    const polygon = {
      props: {
        data: {
          attributes: {
            getPolygon: { value: new Float32Array([0, 0, 10, 5]), size: 2 }
          }
        }
      }
    };
    const path = {
      props: {
        data: {
          attributes: {
            getPath: { value: new Float64Array([-3, 2, 4, 12]), size: 2 }
          }
        }
      }
    };
    const hidden = {
      props: {
        visible: false,
        data: {
          attributes: {
            getPosition: { value: new Float32Array([500, 500, 0]), size: 3 }
          }
        }
      }
    };

    expect(
      measureDrawnExtent([polygon, [path, null, hidden], { props: {} }])
    ).toEqual([-3, 0, 10, 12]);
  });
});

describe('resolveDrawnMapView', () => {
  it('zooms the drawn map until it meets the frame, centred on it', () => {
    const frameSize = { width: 400, height: 300 };
    const referenceBbox: BBox = [0, 0, 1000, 1000];
    const drawnBbox: BBox = [100, 200, 500, 400];
    const view = resolveDrawnMapView({
      frameSize,
      referenceBbox,
      drawnBbox,
      fitPaddingPx: 10
    });

    const scale =
      get_max_scale(frameSize, referenceBbox, 10) * 2 ** (view?.zoom ?? 0);
    // The drawn map is 400 x 200: its width meets the frame.
    expect(400 * scale).toBeCloseTo(400);
    expect(200 * scale).toBeLessThanOrEqual(300);
    expect(view?.centerRatio[0]).toBeCloseTo(-0.2);
    expect(view?.centerRatio[1]).toBeCloseTo(-0.2);
  });

  it('should show the reference window when the drawn map overflows it', () => {
    const frameSize = { width: 400, height: 200 };
    const referenceBbox: BBox = [-180, -60, 180, 80];
    // Lines crossing the antimeridian are drawn past the reference.
    const view = resolveDrawnMapView({
      frameSize,
      referenceBbox,
      drawnBbox: [-210, -70, 220, 90],
      fitPaddingPx: 20
    });

    // The fit of the reference already fills the frame: no zoom out.
    expect(view?.zoom).toBeCloseTo(0);
    expect(view?.centerRatio[0]).toBeCloseTo(0);
    expect(view?.centerRatio[1]).toBeCloseTo(0);
  });

  it('should give no view when the frame has no area', () => {
    expect(
      resolveDrawnMapView({
        frameSize: { width: 0, height: 300 },
        referenceBbox: [0, 0, 10, 10],
        drawnBbox: null,
        fitPaddingPx: 0
      })
    ).toBeNull();
  });
});

describe('withCompositeLayoutExtent', () => {
  it('should add the boxes of a composite projection to the drawn extent', () => {
    const projection = {
      getSubProjections: () => [
        {
          id: 'mainland',
          screenExtent: [
            [0, 0],
            [100, 80]
          ]
        },
        {
          id: 'inset',
          screenExtent: [
            [-30, 60],
            [-5, 95]
          ]
        },
        { id: 'unframed' }
      ]
    };

    expect(withCompositeLayoutExtent([10, 5, 90, 70], projection)).toEqual([
      -30, 0, 100, 95
    ]);
  });

  it('should keep the drawn extent of a simple projection', () => {
    expect(withCompositeLayoutExtent([10, 5, 90, 70], {})).toEqual([
      10, 5, 90, 70
    ]);
  });
});
